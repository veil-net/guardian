import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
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
 * rather than ending as if whole, and a reader that goes part way ends the
 * build where it stands.
 */
@Injectable()
export class PackService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PackService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly evidence: EvidenceService,
    private readonly signing: SigningService,
  ) {}

  /**
   * A pack still `building` when the API starts was being streamed by the one
   * before it, which stopped part way: nothing will finish it. One API runs a
   * deployment (it supervises the signer), so none is another's in progress.
   */
  async onApplicationBootstrap(): Promise<void> {
    const swept = await this.db
      .update(evidencePacks)
      .set({
        status: 'aborted',
        finishedAt: new Date(),
        error: 'The API stopped before the pack was complete.',
      })
      .where(eq(evidencePacks.status, 'building'))
      .returning({ id: evidencePacks.id });
    if (swept.length > 0)
      this.logger.warn(
        `${swept.length} evidence pack(s) left building by the last start recorded aborted`,
      );
  }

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

    // The reader going -- a cancelled download, a dropped connection -- is seen
    // here and nowhere else. The zip stops being read, so the file going in
    // would wait for ever, holding open the read it streams from (a log's
    // read-only transaction among them) and the pack at `building`.
    const gone = new AbortController();
    out.once('close', () =>
      gone.abort(new Error('The download ended before the pack was complete.')),
    );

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
        try {
          await finished(counted, { signal: gone.signal });
        } catch (error) {
          throw gone.signal.aborted ? gone.signal.reason : error;
        }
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
          if (gone.signal.aborted) throw gone.signal.reason;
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
          try {
            for (const file of output.files) {
              const path = `evidence/${file.path}`;
              await add(path, id, file.body);
              paths.push(path);
            }
          } catch (error) {
            // Every read the item opened ends with it, the ones not reached
            // yet included: a log's stream ends its transaction as it goes.
            for (const file of output.files)
              if (!Buffer.isBuffer(file.body)) file.body.destroy();
            throw error;
          }
          items.push({
            id,
            asOf: output.asOf,
            source: output.source,
            notes: output.notes,
            files: paths,
          });
        }

        const keys = await this.signing.current();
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
        const signed = this.signing.sign(bytes, keys);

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
  /**
   * One item to download, recorded before a byte of it goes. An item this
   * guardian cannot make, or that has nothing to give (no realm to read), is a
   * 404 and is not recorded. Its reads are open by the time it is recorded --
   * a log's transaction among them -- so a record that fails ends them first.
   */
  async download(
    item: string,
    q: EvidenceQuery,
    actor: EvidenceActor,
  ): Promise<EvidenceOutput> {
    let output: EvidenceOutput;
    try {
      output = await this.evidence.produce(item, q);
    } catch (error) {
      if (error instanceof EvidenceUnavailable)
        throw new NotFoundException(error.message);
      throw error;
    }
    if (output.files.length === 0)
      throw new NotFoundException(
        `There is nothing of ${item} to download: no realm is active.`,
      );
    try {
      await this.db.insert(evidenceDownloads).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        sourceAddr: actor.sourceAddr,
        item,
        periodFrom: q.from ?? null,
        periodTo: q.to ?? null,
        realmId: q.realmIds.length === 1 ? q.realmIds[0] : null,
      });
    } catch (error) {
      for (const file of output.files)
        if (!Buffer.isBuffer(file.body)) file.body.destroy();
      throw error;
    }
    return output;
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
    '   guardian shows you under your own account (Audit, signing keys;',
    "   GET /api/guardian/audit/signing-keys, or an audit's own auditors",
    '   GET /api/guardian/audit/audits/<audit>/signing-keys) -- never only',
    '   the copy in this pack:',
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
