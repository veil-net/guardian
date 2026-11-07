import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { PassThrough, Readable, Transform } from 'node:stream';
import { finished } from 'node:stream/promises';
import { ZipFile } from 'yazl';

import { DRIZZLE, type Database } from '../../database/database.module';
import {
  evidenceDownloads,
  evidencePacks,
  type EvidencePackRow,
  type PackSignature,
} from '../../database/schema';
import { CATALOGUE, type EvidenceId, type Framework } from '../catalogue';
import {
  EvidenceService,
  EvidenceUnavailable,
  type AsOf,
  type EvidenceOutput,
  type EvidenceQuery,
} from './evidence.service';
import { SigningService } from './signing.service';

/** Who asked, as the request carried them. */
export interface EvidenceActor {
  subject: string;
  username: string | null;
  sourceAddr: string | null;
}

/** One file in a manifest. */
export interface ManifestFile {
  path: string;
  item: EvidenceId | 'catalogue';
  sha256: string;
  bytes: number;
}

/** What a pack holds, exactly as it is signed. */
export interface Manifest {
  format: 'guardian-evidence-pack/1';
  pack: string;
  builtAt: string;
  builtBy: string;
  catalogue: string;
  period: { from: string | null; to: string | null };
  frameworks: Framework['id'][];
  realms: string[];
  items: {
    id: EvidenceId;
    asOf: AsOf;
    source: string;
    notes: string[];
    files: string[];
  }[];
  unavailable: { id: EvidenceId; reason: string }[];
  files: ManifestFile[];
  keys: { algorithm: PackSignature['algorithm']; id: string; file: string }[];
}

/** A pack in the record, as the audit area lists it. */
export interface PackView {
  id: string;
  status: EvidencePackRow['status'];
  builtBy: string;
  sourceAddr: string | null;
  startedAt: string;
  finishedAt: string | null;
  period: { from: string | null; to: string | null };
  frameworks: string[];
  realms: string[];
  signatures: { algorithm: string; keyId: string }[];
  error: string | null;
}

const SIG_FILE: Record<PackSignature['algorithm'], string> = {
  ES384: 'manifest.json.es384.sig',
  'ML-DSA-87': 'manifest.json.mldsa87.sig',
};

/**
 * Evidence packs: every item the chosen frameworks call on, for a period and
 * a set of realms, in one zip with a signed manifest.
 *
 * The zip streams as it is built. Each file is hashed as it goes in; the
 * manifest -- every file's SHA-256 and size, how far each item reaches, what
 * could not be made and why -- is written last and signed, its exact bytes,
 * with every signing key in use. The pack is recorded `building` before the
 * first byte, and settled `complete` with the manifest and signatures, or
 * `aborted`: a failure part way destroys the stream, so the download fails
 * rather than ending as if whole.
 */
@Injectable()
export class PackService {
  private readonly logger = new Logger(PackService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly evidence: EvidenceService,
    private readonly signing: SigningService,
  ) {}

  /** The items the frameworks call on, the known gaps always among them. */
  static itemsFor(frameworks: Framework['id'][]): EvidenceId[] {
    const ids = new Set<EvidenceId>(['known-gaps']);
    for (const f of CATALOGUE.frameworks) {
      if (!frameworks.includes(f.id)) continue;
      for (const c of f.controls) for (const e of c.evidence) ids.add(e);
    }
    return CATALOGUE.evidence.map((e) => e.id).filter((id) => ids.has(id));
  }

  async build(
    q: EvidenceQuery,
    frameworks: Framework['id'][],
    actor: EvidenceActor,
  ): Promise<{ id: string; stream: Readable }> {
    const [pack] = await this.db
      .insert(evidencePacks)
      .values({
        builtBySubject: actor.subject,
        builtByUsername: actor.username,
        sourceAddr: actor.sourceAddr,
        periodFrom: q.from ?? null,
        periodTo: q.to ?? null,
        frameworks,
        realms: q.realmIds,
      })
      .returning({ id: evidencePacks.id, startedAt: evidencePacks.startedAt });

    const zip = new ZipFile();
    const out = new PassThrough();
    zip.outputStream.on('error', (e: Error) => out.destroy(e));
    zip.outputStream.pipe(out);
    const mtime = pack.startedAt;

    const fail = async (error: unknown) => {
      const message = (error as Error).message;
      this.logger.error(`Evidence pack ${pack.id} aborted: ${message}`);
      out.destroy(error as Error);
      await this.db
        .update(evidencePacks)
        .set({ status: 'aborted', finishedAt: new Date(), error: message })
        .where(eq(evidencePacks.id, pack.id))
        .catch(() => undefined);
    };

    void (async () => {
      const files: ManifestFile[] = [];
      const items: Manifest['items'] = [];
      const unavailable: Manifest['unavailable'] = [];

      /** One file into the zip, hashed as yazl reads it; resolves once it is in. */
      const add = async (
        path: string,
        item: ManifestFile['item'],
        body: Readable | Buffer,
      ) => {
        const hash = createHash('sha256');
        let bytes = 0;
        // Hashed on its way through, as yazl pulls it: no listener of its own,
        // which would start it flowing before yazl reads.
        const counted = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            hash.update(chunk);
            bytes += chunk.length;
            done(null, chunk);
          },
        });
        const source = Buffer.isBuffer(body) ? Readable.from([body]) : body;
        source.on('error', (e) => counted.destroy(e));
        zip.addReadStream(source.pipe(counted), path, { mtime });
        await finished(counted);
        files.push({ path, item, sha256: hash.digest('hex'), bytes });
      };

      try {
        const catalogue = {
          version: CATALOGUE.version,
          frameworks: CATALOGUE.frameworks.filter((f) =>
            frameworks.includes(f.id),
          ),
          evidence: CATALOGUE.evidence,
          tests: CATALOGUE.tests,
          gaps: CATALOGUE.gaps,
        };
        await add(
          'catalogue.json',
          'catalogue',
          Buffer.from(JSON.stringify(catalogue, null, 2), 'utf8'),
        );

        for (const id of PackService.itemsFor(frameworks)) {
          let output: EvidenceOutput;
          try {
            output = await this.evidence.produce(id, q);
          } catch (error) {
            // An item this guardian cannot make, or whose source would not
            // answer, is said so in the manifest; anything else stops the pack.
            if (error instanceof EvidenceUnavailable || isUnavailable(error)) {
              unavailable.push({ id, reason: (error as Error).message });
              continue;
            }
            throw error;
          }
          const paths: string[] = [];
          for (const file of output.files) {
            const path = `evidence/${file.path}`;
            await add(path, id, file.body);
            paths.push(path);
          }
          items.push({
            id,
            asOf: output.asOf,
            source: output.source,
            notes: output.notes,
            files: paths,
          });
        }

        await this.signing.ensureKeys();
        const keys = (await this.signing.keys()).filter((k) => !k.retiredAt);
        const manifest: Manifest = {
          format: 'guardian-evidence-pack/1',
          pack: pack.id,
          builtAt: new Date().toISOString(),
          builtBy: actor.username ?? actor.subject,
          catalogue: CATALOGUE.version,
          period: {
            from: q.from?.toISOString() ?? null,
            to: q.to?.toISOString() ?? null,
          },
          frameworks,
          realms: q.realmIds,
          items,
          unavailable,
          files,
          keys: keys.map((k) => ({
            algorithm: k.algorithm,
            id: k.id,
            file: `keys/${k.id}.pem`,
          })),
        };
        const bytes = Buffer.from(
          `${JSON.stringify(manifest, null, 2)}\n`,
          'utf8',
        );
        const signed = await this.signing.sign(bytes);

        zip.addBuffer(bytes, 'manifest.json', { mtime });
        for (const s of signed) {
          zip.addBuffer(
            Buffer.from(s.signature, 'base64'),
            SIG_FILE[s.algorithm],
            { mtime },
          );
        }
        for (const k of keys)
          zip.addBuffer(Buffer.from(k.publicPem, 'utf8'), `keys/${k.id}.pem`, {
            mtime,
          });
        zip.addBuffer(
          Buffer.from(verifyText(manifest, signed), 'utf8'),
          'VERIFY.txt',
          { mtime },
        );
        zip.addBuffer(
          Buffer.from(
            files.map((f) => `${f.sha256}  ${f.path}\n`).join(''),
            'utf8',
          ),
          'SHA256SUMS',
          { mtime },
        );
        zip.end();
        await finished(out);

        await this.db
          .update(evidencePacks)
          .set({
            status: 'complete',
            finishedAt: new Date(),
            manifest: bytes.toString('utf8'),
            signatures: signed,
          })
          .where(eq(evidencePacks.id, pack.id));
        this.logger.log(
          `Evidence pack ${pack.id} built by ${manifest.builtBy}: ${files.length} files`,
        );
      } catch (error) {
        await fail(error);
      }
    })();

    return { id: pack.id, stream: out };
  }

  async list(): Promise<PackView[]> {
    const rows = await this.db
      .select()
      .from(evidencePacks)
      .orderBy(desc(evidencePacks.startedAt), desc(evidencePacks.id))
      .limit(500);
    return rows.map(toView);
  }

  async one(id: string): Promise<EvidencePackRow> {
    const [row] = await this.db
      .select()
      .from(evidencePacks)
      .where(eq(evidencePacks.id, id));
    if (!row) throw new NotFoundException('There is no such evidence pack');
    return row;
  }

  view(row: EvidencePackRow): PackView {
    return toView(row);
  }

  /** Records a single item downloaded. */
  async recordDownload(
    item: string,
    q: EvidenceQuery,
    actor: EvidenceActor,
  ): Promise<void> {
    await this.db.insert(evidenceDownloads).values({
      actorSubject: actor.subject,
      actorUsername: actor.username,
      sourceAddr: actor.sourceAddr,
      item,
      periodFrom: q.from ?? null,
      periodTo: q.to ?? null,
      realmId: q.realmIds.length === 1 ? q.realmIds[0] : null,
    });
  }
}

/** A source that did not answer: Keycloak's records unread, a 503 from a dependency. */
function isUnavailable(error: unknown): boolean {
  return (error as { getStatus?: () => number }).getStatus?.() === 503;
}

function toView(row: EvidencePackRow): PackView {
  return {
    id: row.id,
    status: row.status,
    builtBy: row.builtByUsername ?? row.builtBySubject,
    sourceAddr: row.sourceAddr,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    period: {
      from: row.periodFrom?.toISOString() ?? null,
      to: row.periodTo?.toISOString() ?? null,
    },
    frameworks: row.frameworks,
    realms: row.realms,
    signatures: (row.signatures ?? []).map((s) => ({
      algorithm: s.algorithm,
      keyId: s.keyId,
    })),
    error: row.error,
  };
}

/** How an auditor checks the pack, with this pack's own file names. */
function verifyText(manifest: Manifest, signed: PackSignature[]): string {
  const key = (alg: PackSignature['algorithm']) =>
    `keys/${signed.find((s) => s.algorithm === alg)?.keyId ?? '<id>'}.pem`;
  const lines = [
    `Evidence pack ${manifest.pack}, built ${manifest.builtAt} by ${manifest.builtBy}.`,
    '',
    "1. Check that the key is guardian's. Compare its fingerprint with the one",
    '   guardian shows you under your own account (Audit, signing keys, or',
    '   GET /api/guardian/audit/signing-keys) -- never only the copy in this pack:',
    '',
    `   openssl pkey -pubin -in ${key('ES384')} -outform DER | sha256sum`,
    '',
    "2. Check the manifest's signature:",
    '',
    `   openssl dgst -sha384 -verify ${key('ES384')} -signature manifest.json.es384.sig manifest.json`,
  ];
  if (signed.some((s) => s.algorithm === 'ML-DSA-87')) {
    lines.push(
      '',
      '   and, with OpenSSL 3.5 or later, the ML-DSA-87 one:',
      '',
      `   openssl pkeyutl -verify -pubin -inkey ${key('ML-DSA-87')} -rawin -in manifest.json -sigfile manifest.json.mldsa87.sig`,
    );
  }
  lines.push(
    '',
    '3. Check every file against the manifest. SHA256SUMS lists the same hashes',
    '   as manifest.json, for sha256sum:',
    '',
    '   sha256sum -c SHA256SUMS',
    '',
    'manifest.json also says how far each item reaches (asOf), where it came',
    'from, and which items could not be made, and why.',
    '',
  );
  return lines.join('\n');
}
