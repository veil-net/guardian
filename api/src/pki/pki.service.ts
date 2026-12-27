import { isIP } from 'node:net';

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { AnchorBinary } from '../anchor/anchor.binary';
import type { Actor } from '../common/actor';
import { streamCsv, type Transaction } from '../common/csv';
import {
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
  type Range,
} from '../common/paging';
import type { GuardianConfig } from '../config/guardian.config';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  certAuthorities,
  certEndpoints,
  certificates,
  pkiEvents,
  type AuthorityTier,
  type CertAuthorityRow,
  type CertEndpointRow,
  type CertificateRow,
  type PkiAction,
  type PkiEventRow,
} from '../database/schema';
import type {
  Algorithm,
  AuthorityFile,
  AuthorityView,
  CertificateDetail,
  CertificateView,
  CertStatus,
  CreateAuthorityDto,
  Download,
  EndpointRef,
  IssueDto,
  IssuedView,
  PkiEventView,
  RenewDto,
  RequestView,
  RevocationReason,
  ToolkitView,
  UpdateAuthorityDto,
} from './pki.dto';
import { EndpointsService, endpointView } from './pki.endpoints';
import {
  CA_PASSPHRASE_ENV,
  CertTool,
  CertToolRefused,
  CertToolUnavailable,
  P12_PASSPHRASE_ENV,
  type Shown,
} from './pki.tool';
import {
  CA_DIR,
  filesOf,
  inWorkspace,
  layOut,
  newPassphrase,
  pemBlocks,
  pemToDer,
  readBack,
  type Workspace,
} from './pki.workspace';

/** A certificate this close to its end is expiring, and the console says renew. */
export const EXPIRING_MS = 30 * 24 * 60 * 60 * 1000;

/** How often a list is published again: daily, and sooner for one made for a day (`crlDue`). */
const REPUBLISH_MS = 24 * 60 * 60 * 1000;

/** How often the lists due are looked for. */
const CRL_TICK_MS = 60 * 60 * 1000;

/**
 * Whether an authority's lists are published again at this look: once a day,
 * and also before the list's `nextUpdate` comes within two looks -- a list made
 * for a day would otherwise pass its `nextUpdate` until the look after it.
 */
export function crlDue(
  row: { crlPublishedAt: Date; crlNextUpdate: Date },
  now: number,
): boolean {
  return (
    row.crlPublishedAt.getTime() < now - REPUBLISH_MS ||
    row.crlNextUpdate.getTime() <= now + 2 * CRL_TICK_MS
  );
}

/** The defaults `conflux cert ca init` makes a CA with. */
const ROOT_ALGORITHM: Algorithm = 'ml-dsa-87';
const ISSUING_ALGORITHM: Algorithm = 'ml-dsa-65';

/** A file to hand over: its bytes, type and name. */
import type { Attachment } from '../common/files';
export type { Attachment };

/**
 * The certificates this guardian issues: its authorities, what they issued and
 * revoked, and their lists. Every key, signature and check is `conflux cert`'s
 * (`pki.tool.ts`); this service keeps the records, and holds a CA's row locked
 * for the length of any command that changes it, as conflux's own `.lock` holds
 * its directory.
 *
 * **One transaction per change.** A command runs in a workspace laid out from
 * the authority's row, which is locked `FOR UPDATE`; what it changed is written
 * back, with the certificate it issued and the record of it, before the lock is
 * let go. So a certificate is recorded before it is handed out, as conflux
 * records one, and a CRL number is used once: a list the database never took
 * was never published, and its number is used again.
 */
@Injectable()
export class PkiService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PkiService.name);
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;
  private republishing: Promise<void> | null = null;
  private stopping = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly sealer: SealService,
    private readonly tool: CertTool,
    private readonly config: ConfigService,
    private readonly binary: AnchorBinary,
    private readonly endpoints: EndpointsService,
  ) {}

  onApplicationBootstrap(): void {
    // A first look a minute after boot, then hourly. `unref`, so neither holds
    // the process open at shutdown. A look that fails is logged and the next
    // tries again: nothing awaits a timer, and a rejection nothing handles
    // ends the process.
    const look = () => {
      if (this.stopping || this.republishing) return;
      const job = this.republishDue()
        .catch((error: Error) =>
          this.logger.warn(
            `The revocation lists due were not looked for: ${error.message}`,
          ),
        )
        .finally(() => {
          if (this.republishing === job) this.republishing = null;
        });
      this.republishing = job;
    };
    this.first = setTimeout(look, 60_000);
    this.first.unref();
    this.timer = setInterval(look, CRL_TICK_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    await this.republishing;
  }

  // --- the toolkit ---------------------------------------------------------

  async toolkit(): Promise<ToolkitView> {
    const reason = await this.tool.unavailable();
    return {
      available: reason === null,
      reason,
      conflux: this.binary.status.tag,
    };
  }

  // --- authorities ---------------------------------------------------------

  /** Every authority, or only those `by` made (a manager's). */
  async authorities(by: string | null = null): Promise<AuthorityView[]> {
    if (by) {
      const rows = await this.db
        .select()
        .from(certAuthorities)
        .where(eq(certAuthorities.createdBySubject, by))
        .orderBy(certAuthorities.createdAt);
      if (rows.length === 0) return [];
      const counts = await this.certificateCounts(rows.map((r) => r.id));
      const byId = new Map(counts.map((c) => [c.authorityId, c]));
      return rows.map((row) => this.authorityView(row, byId.get(row.id)));
    }
    const [rows, counts] = await Promise.all([
      this.db.select().from(certAuthorities).orderBy(certAuthorities.createdAt),
      this.certificateCounts(),
    ]);
    const byId = new Map(counts.map((c) => [c.authorityId, c]));
    return rows.map((row) => this.authorityView(row, byId.get(row.id)));
  }

  /** Who made an authority; null for none. */
  async authorityMaker(id: string): Promise<string | null> {
    const [row] = await this.db
      .select({ by: certAuthorities.createdBySubject })
      .from(certAuthorities)
      .where(eq(certAuthorities.id, id));
    return row?.by ?? null;
  }

  async authority(id: string): Promise<AuthorityView> {
    const row = await this.findAuthority(id);
    const [count] = await this.certificateCounts(id);
    return this.authorityView(row, count);
  }

  /** What each authority issued, by how it stands now; or a subset of authorities. */
  private certificateCounts(authorityId?: string | string[]) {
    const filter = Array.isArray(authorityId)
      ? inArray(certificates.authorityId, authorityId)
      : authorityId
        ? eq(certificates.authorityId, authorityId)
        : undefined;
    return this.db
      .select({
        authorityId: certificates.authorityId,
        issued: sql<number>`count(*)::int`,
        revoked: sql<number>`count(*) FILTER (WHERE ${certificates.revokedAt} IS NOT NULL)::int`,
        expired: sql<number>`count(*) FILTER (WHERE ${certificates.revokedAt} IS NULL AND ${certificates.notAfter} < now())::int`,
      })
      .from(certificates)
      .where(filter)
      .groupBy(certificates.authorityId);
  }

  async createAuthority(
    dto: CreateAuthorityDto,
    actor: Actor,
  ): Promise<AuthorityView> {
    await this.requireToolkit();
    const [taken] = await this.db
      .select({ id: certAuthorities.id })
      .from(certAuthorities)
      .where(eq(certAuthorities.name, dto.name));
    if (taken) {
      throw new ConflictException(
        `A certificate authority named ${dto.name} already exists.`,
      );
    }

    const MAX_SLUG_RETRIES = 5;
    let row: CertAuthorityRow | undefined;
    for (let attempt = 1; attempt <= MAX_SLUG_RETRIES; attempt++) {
      const slug = await this.freeSlug(dto.name);
      const passphrase = newPassphrase();
      const crlUrl = this.crlUrl(slug);

      const made = await this.refusals(
        { action: 'authority-created', actor, details: { name: dto.name } },
        () =>
          inWorkspace(async (ws) => {
            const args = [
              'ca',
              'init',
              CA_DIR,
              '--name',
              dto.name,
              '--alg',
              dto.rootAlgorithm ?? ROOT_ALGORITHM,
              '--leaf-days',
              String(dto.leafDays),
              '--crl-days',
              String(dto.crlDays),
              '--crl-url',
              crlUrl,
              '--passphrase-env',
              CA_PASSPHRASE_ENV,
            ];
            if (dto.organization) args.push('--org', dto.organization);
            if (dto.intermediate) {
              args.push(
                '--intermediate',
                '--intermediate-alg',
                dto.issuingAlgorithm ?? ISSUING_ALGORITHM,
              );
            }
            await this.tool.run(args, {
              cwd: ws.dir,
              caPassphrase: passphrase,
            });
            const [files, tiers, crl] = await Promise.all([
              readBack(ws, dto.intermediate),
              this.describeTiers(ws, dto.intermediate),
              this.describeCrl(ws),
            ]);
            return { files, tiers, crl };
          }),
      );

      try {
        row = await this.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(certAuthorities)
            .values({
              name: dto.name,
              slug,
              organization: dto.organization ?? null,
              purpose: dto.purpose || null,
              intermediate: dto.intermediate,
              leafDays: dto.leafDays,
              crlDays: dto.crlDays,
              passphrase: this.sealer.seal(
                Buffer.from(passphrase, 'utf8'),
                sealedAt(certAuthorities.passphrase, slug),
              ),
              ...made.files,
              tiers: made.tiers,
              crlNumber: made.crl.number,
              crlPublishedAt: made.crl.publishedAt,
              crlNextUpdate: made.crl.nextUpdate,
              createdBySubject: actor.subject,
              createdByUsername: actor.username,
            })
            .returning();
          await tx.insert(pkiEvents).values(
            event('authority-created', actor, {
              authorityId: inserted.id,
              details: {
                name: dto.name,
                intermediate: dto.intermediate,
                tiers: made.tiers.map((t) => t.algorithm),
              },
            }),
          );
          return inserted;
        });
        break;
      } catch (error) {
        if (pgErrorCode(error) === UNIQUE_VIOLATION) {
          if (pgErrorConstraint(error) === 'cert_authorities_slug_unique') {
            if (attempt < MAX_SLUG_RETRIES) continue;
            throw new ConflictException(
              'Could not allocate a unique authority slug; please retry.',
            );
          }
          throw new ConflictException(
            `A certificate authority named ${dto.name} already exists.`,
          );
        }
        throw error;
      }
    }
    return this.authorityView(row!, undefined);
  }

  async updateAuthority(
    id: string,
    dto: UpdateAuthorityDto,
    actor: Actor,
  ): Promise<AuthorityView> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(certAuthorities)
        .where(eq(certAuthorities.id, id))
        .for('update');
      if (!row) throw new NotFoundException('Certificate authority not found.');

      // conflux reads ca.json for what it issues and publishes: the two lifetimes
      // are written there too, so a list published by hand says the same.
      const settings = JSON.parse(row.settings) as Record<string, unknown>;
      if (dto.leafDays !== undefined) settings.leafDays = dto.leafDays;
      if (dto.crlDays !== undefined) settings.crlDays = dto.crlDays;

      await tx
        .update(certAuthorities)
        .set({
          purpose:
            dto.purpose === undefined ? row.purpose : dto.purpose || null,
          leafDays: dto.leafDays ?? row.leafDays,
          crlDays: dto.crlDays ?? row.crlDays,
          settings: `${JSON.stringify(settings, null, 2)}\n`,
        })
        .where(eq(certAuthorities.id, id));
      await tx.insert(pkiEvents).values(
        event('authority-changed', actor, {
          authorityId: id,
          details: {
            ...(dto.purpose !== undefined ? { purpose: dto.purpose } : {}),
            ...(dto.leafDays !== undefined ? { leafDays: dto.leafDays } : {}),
            ...(dto.crlDays !== undefined ? { crlDays: dto.crlDays } : {}),
          },
        }),
      );
    });
    return this.authority(id);
  }

  /** Publishes an authority's lists again, numbered on: by hand, or daily. */
  async publishCrl(id: string, actor: Actor | null): Promise<AuthorityView> {
    await this.withAuthority(
      id,
      { action: 'crl-published', actor },
      async ({ tx, row, ws, passphrase }) => {
        await this.tool.run(
          ['ca', 'crl', CA_DIR, '--passphrase-env', CA_PASSPHRASE_ENV],
          { cwd: ws.dir, caPassphrase: passphrase },
        );
        const [files, crl] = await Promise.all([
          readBack(ws, row.intermediate),
          this.describeCrl(ws),
        ]);
        await tx
          .update(certAuthorities)
          .set({
            indexJson: files.indexJson,
            crlPem: files.crlPem,
            rootCrlPem: files.rootCrlPem,
            crlNumber: crl.number,
            crlPublishedAt: crl.publishedAt,
            crlNextUpdate: crl.nextUpdate,
          })
          .where(eq(certAuthorities.id, id));
        await tx.insert(pkiEvents).values(
          event('crl-published', actor, {
            authorityId: id,
            details: { number: crl.number, nextUpdate: crl.nextUpdate },
          }),
        );
      },
    );
    return this.authority(id);
  }

  /** The lists due (`crlDue`), published again. */
  async republishDue(): Promise<void> {
    if (await this.tool.unavailable()) return;
    const now = Date.now();
    const due = (
      await this.db
        .select({
          id: certAuthorities.id,
          name: certAuthorities.name,
          crlPublishedAt: certAuthorities.crlPublishedAt,
          crlNextUpdate: certAuthorities.crlNextUpdate,
        })
        .from(certAuthorities)
    ).filter((row) => crlDue(row, now));
    for (const { id, name } of due) {
      if (this.stopping) break;
      await this.publishCrl(id, null).catch((error: Error) =>
        this.logger.warn(
          `The revocation list of ${name} was not published again: ${error.message}`,
        ),
      );
    }
  }

  async authorityFile(id: string, file: AuthorityFile): Promise<Attachment> {
    return authorityAttachment(await this.findAuthority(id), file);
  }

  /** For the public distribution point: an authority's file by its slug. */
  async publicFile(slug: string, file: AuthorityFile): Promise<Attachment> {
    const [row] = await this.db
      .select()
      .from(certAuthorities)
      .where(eq(certAuthorities.slug, slug));
    if (!row) throw new NotFoundException('Certificate authority not found.');
    return authorityAttachment(row, file);
  }

  // --- certificates ---------------------------------------------------------

  /**
   * Every certificate, or only those `by` issued (a manager's). `changer`:
   * whose renewals and revocations the API takes (`PkiController.mine` for
   * writing: anyone but an admin or a service account of every realm, so an
   * auditor, and a manager who is one too, read more than they may change).
   */
  async certificates(
    by: string | null = null,
    changer: string | null = by,
  ): Promise<CertificateView[]> {
    const [rows, authorities, served] = await Promise.all([
      this.db
        .select()
        .from(certificates)
        .where(by ? eq(certificates.issuedBySubject, by) : undefined)
        .orderBy(certificates.notAfter),
      this.db
        .select({
          id: certAuthorities.id,
          name: certAuthorities.name,
          intermediate: certAuthorities.intermediate,
          by: certAuthorities.createdBySubject,
        })
        .from(certAuthorities),
      this.db
        .select()
        .from(certEndpoints)
        .where(
          by
            ? and(
                isNotNull(certEndpoints.servedSerial),
                eq(certEndpoints.addedBySubject, by),
              )
            : isNotNull(certEndpoints.servedSerial),
        ),
    ]);
    const issuers = new Map(authorities.map((a) => [a.id, issuerName(a)]));
    const makers = new Map(authorities.map((a) => [a.id, a.by]));
    const replacedBy = new Map<string, { serial: string; issuedAt: number }>();
    for (const r of rows) {
      if (!r.replaces) continue;
      const issuedMs = r.issuedAt.getTime();
      const prev = replacedBy.get(r.replaces);
      if (!prev || issuedMs > prev.issuedAt) {
        replacedBy.set(r.replaces, { serial: r.serial, issuedAt: issuedMs });
      }
    }
    // A manager sees only the endpoints they watch serving it (filtered in SQL).
    const servedOn = groupServed(served);
    const now = Date.now();
    return rows.map((row) =>
      certificateView(row, {
        issuer: issuers.get(row.authorityId) ?? '',
        replacedBy: replacedBy.get(row.serial)?.serial ?? null,
        servedOn: servedOn.get(row.serial) ?? [],
        now,
        mayChange: mayChange(
          changer,
          row.issuedBySubject,
          makers.get(row.authorityId),
        ),
      }),
    );
  }

  /** Who issued a certificate; null for none. */
  async certificateIssuer(serial: string): Promise<string | null> {
    const [row] = await this.db
      .select({ by: certificates.issuedBySubject })
      .from(certificates)
      .where(eq(certificates.serial, serial));
    return row?.by ?? null;
  }

  /** Who made the authority that issued a certificate; null for none. */
  async certificateAuthorityMaker(serial: string): Promise<string | null> {
    const [row] = await this.db
      .select({ by: certAuthorities.createdBySubject })
      .from(certificates)
      .innerJoin(
        certAuthorities,
        eq(certAuthorities.id, certificates.authorityId),
      )
      .where(eq(certificates.serial, serial));
    return row?.by ?? null;
  }

  /**
   * One certificate whole. `by`: a manager's subject, to whom only what they
   * made shows: the endpoints they watch serving it, a successor they issued,
   * and of its record only what no other person's endpoint says.
   */
  async certificate(
    serial: string,
    by: string | null = null,
    changer: string | null = by,
  ): Promise<CertificateDetail> {
    const [{ row, authority, endpoints, view }, events] = await Promise.all([
      this.oneCertificate(serial, by, changer),
      this.db
        .select()
        .from(pkiEvents)
        .where(eq(pkiEvents.serial, serial))
        .orderBy(desc(pkiEvents.at))
        .limit(100),
    ]);
    return {
      ...view,
      sha256: row.sha256,
      spkiSha256: row.spkiSha256,
      keyUsage: row.keyUsage,
      extKeyUsage: row.extKeyUsage,
      crlUrls: row.crlUrls,
      sourceAddr: row.sourceAddr,
      verification: await this.verification(row, authority),
      endpoints: endpoints.map((e) =>
        endpointView(e, { serial: row.serial, commonName: row.commonName }),
      ),
      events: events.filter((e) => endpointEventSeen(e, by)).map(eventView),
    };
  }

  /**
   * One certificate as the table lists it, read alone: its row, its issuer,
   * the endpoints serving it and what replaced it.
   */
  private async oneCertificate(
    serial: string,
    by: string | null = null,
    changer: string | null = by,
  ): Promise<{
    row: CertificateRow;
    authority: CertAuthorityRow;
    endpoints: CertEndpointRow[];
    view: CertificateView;
  }> {
    const row = await this.findCertificate(serial);
    const [authority, endpoints, [successor]] = await Promise.all([
      this.findAuthority(row.authorityId),
      this.db
        .select()
        .from(certEndpoints)
        .where(
          by
            ? and(
                eq(certEndpoints.servedSerial, row.serial),
                eq(certEndpoints.addedBySubject, by),
              )
            : eq(certEndpoints.servedSerial, row.serial),
        ),
      this.db
        .select({ serial: certificates.serial })
        .from(certificates)
        .where(
          by
            ? and(
                eq(certificates.replaces, row.serial),
                eq(certificates.issuedBySubject, by),
              )
            : eq(certificates.replaces, row.serial),
        )
        .orderBy(desc(certificates.issuedAt))
        .limit(1),
    ]);
    const view = certificateView(row, {
      issuer: issuerName(authority),
      replacedBy: successor?.serial ?? null,
      servedOn: endpoints.map(endpointRef),
      now: Date.now(),
      mayChange: mayChange(
        changer,
        row.issuedBySubject,
        authority.createdBySubject,
      ),
    });
    return { row, authority, endpoints, view };
  }

  /** What a request asks for, read before anything is issued for it. */
  async inspectRequest(request: string): Promise<RequestView> {
    await this.requireToolkit();
    return this.refusals(null, () =>
      inWorkspace(async (ws) => {
        await ws.write('req.csr', request);
        return requestView(await this.showRequest(ws, 'req.csr'));
      }),
    );
  }

  async issue(
    dto: IssueDto,
    actor: Actor,
    /** A manager's subject: an endpoint someone else watches is not named back. */
    by: string | null = null,
  ): Promise<IssuedView> {
    if ((dto.request === undefined) === (dto.algorithm === undefined)) {
      throw new BadRequestException(
        'Provide either a certificate signing request or a key algorithm, not both.',
      );
    }
    if (dto.algorithm !== undefined && (!dto.commonName || !dto.passphrase)) {
      throw new BadRequestException(
        'A key generated by guardian requires a common name and a passphrase to protect the key file.',
      );
    }
    return this.issueFor(
      dto.authorityId,
      {
        source:
          dto.algorithm !== undefined
            ? { algorithm: dto.algorithm, passphrase: dto.passphrase as string }
            : { request: dto.request as string },
        commonName: dto.commonName,
        names: dto.names,
        profile: dto.profile,
        days: dto.days,
      },
      actor,
      null,
      by,
    );
  }

  /**
   * A new certificate for the same subject, names and use, from the same
   * authority: for the same key when it stayed where it was made, or a new key
   * made here, handed over once, when this guardian made the old one.
   */
  async renew(
    serial: string,
    dto: RenewDto,
    actor: Actor,
    /** A manager's subject: an endpoint someone else watches is not named back. */
    by: string | null = null,
  ): Promise<IssuedView> {
    const row = await this.findCertificate(serial);
    if (row.revokedAt) {
      throw new ConflictException(
        `${row.serial} is revoked. Issue a new certificate instead of renewing it.`,
      );
    }
    if (row.keyOrigin === 'generated' && !dto.passphrase) {
      throw new BadRequestException(
        "This certificate's key was generated by guardian, so renewal generates a new key. Provide a passphrase to protect the key file.",
      );
    }
    return this.issueFor(
      row.authorityId,
      {
        source:
          row.keyOrigin === 'generated'
            ? {
                algorithm: algorithmOf(row.keyAlgorithm),
                passphrase: dto.passphrase as string,
              }
            : { request: row.request },
        subject: row.subject,
        commonName: row.commonName,
        names: row.names,
        profile: row.profile,
        days: dto.days,
      },
      actor,
      row,
      by,
    );
  }

  async revoke(
    serial: string,
    reason: RevocationReason,
    actor: Actor,
    /** A manager's subject: their answer shows only what they made. */
    by: string | null = null,
  ): Promise<CertificateView> {
    const row = await this.findCertificate(serial);
    if (row.revokedAt) {
      throw new ConflictException(`${row.serial} is already revoked.`);
    }
    await this.withAuthority(
      row.authorityId,
      { action: 'revoked', actor, serial: row.serial, details: { reason } },
      async ({ tx, authority, ws, passphrase }) => {
        const [locked] = await tx
          .select({ revokedAt: certificates.revokedAt })
          .from(certificates)
          .where(eq(certificates.serial, row.serial))
          .for('update');
        if (locked?.revokedAt) {
          throw new ConflictException(`${row.serial} is already revoked.`);
        }
        await this.tool.run(
          [
            'ca',
            'revoke',
            CA_DIR,
            row.serial,
            '--reason',
            reason,
            '--passphrase-env',
            CA_PASSPHRASE_ENV,
          ],
          { cwd: ws.dir, caPassphrase: passphrase },
        );
        const [files, crl] = await Promise.all([
          readBack(ws, authority.intermediate),
          this.describeCrl(ws),
        ]);
        await tx
          .update(certAuthorities)
          .set({
            indexJson: files.indexJson,
            crlPem: files.crlPem,
            rootCrlPem: files.rootCrlPem,
            crlNumber: crl.number,
            crlPublishedAt: crl.publishedAt,
            crlNextUpdate: crl.nextUpdate,
          })
          .where(eq(certAuthorities.id, authority.id));
        await tx
          .update(certificates)
          .set({
            revokedAt: new Date(),
            revocationReason: reason,
            revokedBySubject: actor.subject,
            revokedByUsername: actor.username,
          })
          .where(eq(certificates.serial, row.serial));
        await tx.insert(pkiEvents).values(
          event('revoked', actor, {
            authorityId: authority.id,
            serial: row.serial,
            details: { reason, crlNumber: crl.number },
          }),
        );
      },
      [{ serial: row.serial, pem: row.pem }],
    );
    return (await this.oneCertificate(row.serial, by)).view;
  }

  async download(serial: string, form: Download): Promise<Attachment> {
    const row = await this.findCertificate(serial);
    const base = fileName(row.commonName);
    switch (form) {
      case 'pem':
        return pem(row.pem, `${base}.pem`);
      case 'der':
        return {
          body: pemToDer(row.pem),
          type: 'application/pkix-cert',
          name: `${base}.der`,
        };
      case 'chain': {
        const authority = await this.findAuthority(row.authorityId);
        return pem(
          row.pem + (authority.intermediatePem ?? ''),
          `${base}-chain.pem`,
        );
      }
      case 'ca': {
        const authority = await this.findAuthority(row.authorityId);
        return pem(authority.chainPem, `${authority.slug}-ca.pem`);
      }
    }
  }

  /** The record over a period, a page at a time, newest first. */
  /** `by`: only a manager's record, of what they made and did; everyone's when null. */
  async events(
    range: Range,
    by: string | null = null,
  ): Promise<Page<PkiEventView>> {
    const rows = await this.readEvents(this.db, range, range.limit + 1, by);
    return toPage(rows, range.limit, eventView);
  }

  /** The record over a period as CSV, however long; see `streamCsv`. */
  eventsCsv(
    range: Pick<Range, 'from' | 'to'>,
    by: string | null = null,
  ): Readable {
    return streamCsv(this.db, {
      header: [
        'at',
        'actor',
        'action',
        'outcome',
        'authority_id',
        'serial',
        'details',
        'message',
        'source_addr',
      ],
      read: (tx, cursor, limit) =>
        this.readEvents(tx, { ...range, cursor }, limit, by),
      cells: (row) => {
        const e = eventView(row);
        return [
          e.at,
          e.actor,
          e.action,
          e.outcome,
          e.authorityId,
          e.serial,
          JSON.stringify(e.details),
          e.message,
          e.sourceAddr,
        ];
      },
    });
  }

  private readEvents(
    db: Database | Transaction,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    by: string | null = null,
  ) {
    return db
      .select()
      .from(pkiEvents)
      .where(
        and(
          ...rangeWhere(pkiEvents.at, pkiEvents.id, range),
          by
            ? or(
                eq(pkiEvents.actorSubject, by),
                // What the probes found and served, of the endpoints they
                // watched when it was said.
                and(
                  inArray(pkiEvents.action, ENDPOINT_ACTIONS),
                  sql`${pkiEvents.details}->>'watchedBy' = ${by}`,
                ),
                inArray(
                  pkiEvents.authorityId,
                  db
                    .select({ id: certAuthorities.id })
                    .from(certAuthorities)
                    .where(eq(certAuthorities.createdBySubject, by)),
                ),
                and(
                  notInArray(pkiEvents.action, ENDPOINT_ACTIONS),
                  inArray(
                    pkiEvents.serial,
                    db
                      .select({ serial: certificates.serial })
                      .from(certificates)
                      .where(eq(certificates.issuedBySubject, by)),
                  ),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(...newestFirst(pkiEvents.at, pkiEvents.id))
      .limit(limit);
  }

  // --- the work -----------------------------------------------------------

  private async issueFor(
    authorityId: string,
    what: {
      source:
        { request: string } | { algorithm: Algorithm; passphrase: string };
      subject?: string;
      commonName?: string;
      names?: string[];
      profile: CertificateRow['profile'];
      days?: number;
    },
    actor: Actor,
    replaces: CertificateRow | null,
    by: string | null = null,
  ): Promise<IssuedView> {
    const action: PkiAction = replaces ? 'renewed' : 'issued';
    let watching: EndpointRef | null = null;
    let probe: string | null = null;

    const issued = await this.withAuthority(
      authorityId,
      {
        action,
        actor,
        serial: replaces?.serial,
        details: { profile: what.profile, commonName: what.commonName ?? null },
      },
      async ({ tx, authority, ws, passphrase }) => {
        const generated = 'algorithm' in what.source;
        const names = what.names?.map(typedName);
        let csr: Shown | null = null;

        if ('algorithm' in what.source) {
          await this.tool.run(
            ['genkey', '--alg', what.source.algorithm, '--out', 'key.pem'],
            { cwd: ws.dir },
          );
          const req = [
            'req',
            '--key',
            'key.pem',
            '--subject',
            what.subject ?? `CN=${escapeDn(what.commonName as string)}`,
            '--out',
            'req.csr',
          ];
          for (const n of names ?? []) req.push('--san', n);
          await this.tool.run(req, { cwd: ws.dir });
        } else {
          await ws.write('req.csr', what.source.request);
          csr = await this.showRequest(ws, 'req.csr');
          if (csr.status !== 'signature verifies') {
            throw new CertToolRefused(
              `the request signature does not verify: ${csr.status ?? 'no status reported'}`,
            );
          }
        }

        const args = [
          'ca',
          'issue',
          CA_DIR,
          '--csr',
          'req.csr',
          '--profile',
          what.profile,
          '--days',
          String(what.days ?? authority.leafDays),
          '--out',
          'leaf.pem',
          '--passphrase-env',
          CA_PASSPHRASE_ENV,
        ];
        // A request asks only for its subject and names; what the operator
        // changed of them replaces them (docs/cert.md, Profiles). Leaving them
        // off when unchanged preserves OID subject attributes and non-DNS/IP
        // SANs (email, URI) carried by the CSR on renewal.
        if (!generated) {
          args.push(...csrOverrideArgs(what, csr, names));
        }
        await this.tool.run(args, { cwd: ws.dir, caPassphrase: passphrase });

        const [[leaf], chain] = await Promise.all([
          this.tool.show(['leaf.pem'], ws.dir),
          this.tool.verify(
            [
              'leaf.pem',
              '--ca',
              `${CA_DIR}/root.pem`,
              '--untrusted',
              `${CA_DIR}/chain.pem`,
            ],
            ws.dir,
          ),
        ]);

        let pkcs12: string | null = null;
        if ('algorithm' in what.source) {
          await this.tool.run(
            [
              'p12',
              'export',
              '--key',
              'key.pem',
              '--cert',
              'leaf.pem',
              '--chain',
              `${CA_DIR}/chain.pem`,
              '--out',
              'bundle.p12',
              '--p12-passphrase-env',
              P12_PASSPHRASE_ENV,
            ],
            { cwd: ws.dir, p12Passphrase: what.source.passphrase },
          );
          pkcs12 = (await ws.read('bundle.p12')).toString('base64');
        }

        const pem = await ws.text('leaf.pem');
        const request = await ws.text('req.csr');
        const row = certificateRow(leaf, chain.authentication ?? 'classical', {
          authorityId: authority.id,
          pem,
          request,
          profile: what.profile,
          keyOrigin: generated ? 'generated' : 'request',
          replaces: replaces?.serial ?? null,
          actor,
        });

        const [inserted] = await tx
          .insert(certificates)
          .values(row)
          .returning();
        await tx.insert(pkiEvents).values(
          event(action, actor, {
            authorityId: authority.id,
            serial: inserted.serial,
            details: {
              keyOrigin: inserted.keyOrigin,
              profile: inserted.profile,
              notAfter: inserted.notAfter,
              ...(replaces ? { replaces: replaces.serial } : {}),
            },
          }),
        );

        // A server's certificate is watched where it will be served: its
        // name, on 443, unless something watches it there already.
        const host = watchable(inserted);
        if (host) {
          const [endpoint] = await tx
            .insert(certEndpoints)
            .values({
              host,
              port: 443,
              origin: 'issued',
              addedBySubject: actor.subject,
              addedByUsername: actor.username,
            })
            .onConflictDoNothing()
            .returning();
          const [existing] = endpoint
            ? [endpoint]
            : await tx
                .select()
                .from(certEndpoints)
                .where(
                  and(
                    eq(certEndpoints.host, host),
                    eq(certEndpoints.port, 443),
                    eq(certEndpoints.serverName, ''),
                  ),
                );
          if (endpoint) {
            await tx.insert(pkiEvents).values(
              event('endpoint-added', actor, {
                serial: inserted.serial,
                details: {
                  host,
                  port: 443,
                  origin: 'issued',
                  watchedBy: actor.subject,
                },
              }),
            );
          }
          // Probed either way; named back only to one who may see it.
          if (existing) {
            probe = existing.id;
            if (!by || existing.addedBySubject === by) {
              watching = endpointRef(existing);
            }
          }
        }
        return {
          inserted,
          pkcs12,
          issuer: issuerName(authority),
          mayChange: mayChange(by, actor.subject, authority.createdBySubject),
        };
      },
    );

    if (probe) this.endpoints.probeSoon(probe);

    return {
      certificate: certificateView(issued.inserted, {
        issuer: issued.issuer,
        replacedBy: null,
        servedOn: [],
        now: Date.now(),
        mayChange: issued.mayChange,
      }),
      pkcs12: issued.pkcs12,
      watching,
    };
  }

  /**
   * Runs `fn` with an authority's row locked and its directory laid out, in one
   * transaction; a refusal by conflux is recorded, as a failure, after the
   * transaction is rolled back, and answered with conflux's own words.
   */
  private async withAuthority<T>(
    id: string,
    record: {
      action: PkiAction;
      actor: Actor | null;
      serial?: string;
      details?: Record<string, unknown>;
    },
    fn: (ctx: {
      tx: Parameters<Parameters<Database['transaction']>[0]>[0];
      row: CertAuthorityRow;
      authority: CertAuthorityRow;
      ws: Workspace;
      passphrase: string;
    }) => Promise<T>,
    issued: { serial: string; pem: string }[] = [],
  ): Promise<T> {
    await this.requireToolkit();
    return this.refusals({ ...record, authorityId: id }, () =>
      this.db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(certAuthorities)
          .where(eq(certAuthorities.id, id))
          .for('update');
        if (!row)
          throw new NotFoundException('Certificate authority not found.');
        const passphrase = this.sealer
          .open(row.passphrase, sealedAt(certAuthorities.passphrase, row.slug))
          .toString('utf8');
        return inWorkspace(async (ws) => {
          await layOut(ws, filesOf(row), issued);
          return fn({ tx, row, authority: row, ws, passphrase });
        });
      }),
    );
  }

  /**
   * `fn`, with conflux's refusals answered as the operator's to fix (400) and a
   * toolkit that cannot run as the service's (503); a refusal is recorded when
   * `record` names what was being done.
   */
  private async refusals<T>(
    record: {
      action: PkiAction;
      actor: Actor | null;
      authorityId?: string;
      serial?: string;
      details?: Record<string, unknown>;
    } | null,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof CertToolUnavailable) {
        throw new ServiceUnavailableException(error.message);
      }
      if (!(error instanceof CertToolRefused)) throw error;
      if (record) {
        await this.db
          .insert(pkiEvents)
          .values({
            ...event(record.action, record.actor, {
              authorityId: record.authorityId,
              serial: record.serial,
              details: record.details,
            }),
            outcome: 'failed',
            message: error.message,
          })
          .catch((e: Error) =>
            this.logger.error(
              `A failed ${record.action} was not recorded: ${e.message}`,
            ),
          );
      }
      throw new BadRequestException(
        `conflux rejected the request: ${error.message}`,
      );
    }
  }

  private async requireToolkit(): Promise<void> {
    const reason = await this.tool.unavailable();
    if (reason) throw new ServiceUnavailableException(reason);
  }

  private async verification(
    row: CertificateRow,
    authority: CertAuthorityRow,
  ): Promise<CertificateDetail['verification']> {
    if (await this.tool.unavailable()) return null;
    const name =
      row.profile !== 'client' && row.names.length > 0 ? row.names[0] : null;
    const purpose =
      row.profile === 'server'
        ? 'server'
        : row.profile === 'client'
          ? 'client'
          : 'any';
    const result = await inWorkspace(async (ws) => {
      await ws.write('leaf.pem', row.pem);
      await ws.write('root.pem', authority.rootPem);
      await ws.write('chain.pem', authority.chainPem);
      await ws.write('ca.crl', authority.crlPem);
      const args = [
        'leaf.pem',
        '--ca',
        'root.pem',
        '--untrusted',
        'chain.pem',
        '--crl',
        'ca.crl',
        '--purpose',
        purpose,
      ];
      if (authority.rootCrlPem) {
        await ws.write('root.crl', authority.rootCrlPem);
        args.push('--crl', 'root.crl');
      }
      if (name) args.push('--name', name);
      return this.tool.verify(args, ws.dir);
    }).catch((error: Error) => {
      this.logger.warn(`${row.serial} was not verified: ${error.message}`);
      return null;
    });
    if (!result) return null;
    return {
      at: result.at,
      valid: result.valid,
      problem: result.problem ?? null,
      name: result.name ?? null,
      purpose: result.purpose,
      authentication: result.authentication ?? null,
      chain: (result.chain ?? []).map((l) => ({
        subject: l.subject,
        serial: l.serial,
        algorithm: l.key.algorithm,
        signature: l.signature,
        notAfter: l.notAfter,
        root: l.root ?? false,
      })),
      revocation: (result.revocation ?? []).map((r) => ({
        subject: r.subject,
        status: r.status,
        crlNumber: r.crlNumber ?? null,
      })),
    };
  }

  private async showRequest(ws: Workspace, file: string): Promise<Shown> {
    const [shown] = await this.tool.show([file], ws.dir);
    if (!shown || shown.kind !== 'certificate request') {
      throw new CertToolRefused(
        shown?.kind
          ? `the file is a ${shown.kind}, not a certificate signing request`
          : 'the file is not a certificate signing request',
      );
    }
    return shown;
  }

  private async describeTiers(
    ws: Workspace,
    intermediate: boolean,
  ): Promise<AuthorityTier[]> {
    const files = [`${CA_DIR}/root.pem`];
    if (intermediate) files.push(`${CA_DIR}/intermediate.pem`);
    const shown = await this.tool.show(files, ws.dir);
    return shown.map((s, i) => ({
      role: i === 0 ? 'root' : 'issuing',
      subject: s.subject ?? '',
      serial: s.serial ?? '',
      algorithm: s.key?.algorithm ?? '',
      keyClass: s.key?.class ?? 'classical',
      signature: s.signature ?? '',
      notBefore: s.notBefore ?? '',
      notAfter: s.notAfter ?? '',
      pathLen: s.pathLen ?? (s.ca ? 0 : null),
    }));
  }

  private async describeCrl(ws: Workspace): Promise<{
    number: number;
    publishedAt: Date;
    nextUpdate: Date;
  }> {
    const [crl] = await this.tool.show([`${CA_DIR}/crl.pem`], ws.dir);
    return {
      number: Number(crl.crlNumber ?? 0),
      publishedAt: new Date(crl.thisUpdate ?? Date.now()),
      nextUpdate: new Date(crl.nextUpdate ?? Date.now()),
    };
  }

  private async findAuthority(id: string): Promise<CertAuthorityRow> {
    const [row] = await this.db
      .select()
      .from(certAuthorities)
      .where(eq(certAuthorities.id, id));
    if (!row) throw new NotFoundException('Certificate authority not found.');
    return row;
  }

  private async findCertificate(serial: string): Promise<CertificateRow> {
    const [row] = await this.db
      .select()
      .from(certificates)
      .where(eq(certificates.serial, serial));
    if (!row)
      throw new NotFoundException('No certificate has that serial number.');
    return row;
  }

  private async freeSlug(name: string): Promise<string> {
    const base = slugOf(name);
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const [taken] = await this.db
        .select({ id: certAuthorities.id })
        .from(certAuthorities)
        .where(eq(certAuthorities.slug, slug));
      if (!taken) return slug;
    }
  }

  private crlUrl(slug: string): string {
    return `${this.apiUrl()}/ca/${slug}/ca.crl`;
  }

  private apiUrl(): string {
    return this.config.getOrThrow<GuardianConfig['apiUrl']>('guardian.apiUrl');
  }

  private authorityView(
    row: CertAuthorityRow,
    counts: { issued: number; revoked: number; expired: number } | undefined,
  ): AuthorityView {
    const index = JSON.parse(row.indexJson) as { revoked?: unknown[] };
    const issued = counts?.issued ?? 0;
    const revoked = counts?.revoked ?? 0;
    const expired = counts?.expired ?? 0;
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      organization: row.organization,
      purpose: row.purpose,
      intermediate: row.intermediate,
      issuer: issuerName(row),
      tiers: row.tiers,
      pqcThroughout: row.tiers.every((t) => t.keyClass === 'pqc'),
      leafDays: row.leafDays,
      crlDays: row.crlDays,
      crl: {
        number: row.crlNumber,
        publishedAt: row.crlPublishedAt.toISOString(),
        nextUpdate: row.crlNextUpdate.toISOString(),
        revoked: index.revoked?.length ?? 0,
        url: this.crlUrl(row.slug),
        rootUrl: row.intermediate
          ? `${this.apiUrl()}/ca/${row.slug}/root.crl`
          : null,
      },
      counts: { issued, valid: issued - revoked - expired, revoked, expired },
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdByUsername ?? row.createdBySubject,
    };
  }
}

// --- pure parts ------------------------------------------------------------

/** The CA that signs what an authority issues, as conflux names it. */
export function issuerName(a: { name: string; intermediate: boolean }): string {
  return `${a.name} ${a.intermediate ? 'Issuing CA' : 'Root CA'}`;
}

/** A name as the URL of an authority's lists carries it. */
export function slugOf(name: string): string {
  return (
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'ca'
  );
}

/**
 * A value inside an RFC 4514 name as conflux reads one: a comma, slash, plus,
 * equals or backslash takes a backslash in front (docs/cert.md, Names).
 */
export function escapeDn(value: string): string {
  return value.replace(/([\\,+=/])/g, '\\$1');
}

/** A name as `--san` takes it, typed, so conflux never guesses. */
export function typedName(name: string): string {
  return isIP(name) ? `IP:${name}` : `DNS:${name}`;
}

/** The host a server's certificate is watched on: its CN, a name or an address. */
export function watchable(
  row: Pick<CertificateRow, 'profile' | 'commonName' | 'names'>,
): string | null {
  if (row.profile === 'client') return null;
  const cn = row.commonName.toLowerCase();
  if (cn.includes('*') || !row.names.some((n) => n.toLowerCase() === cn)) {
    return null;
  }
  return cn;
}

/** The `--alg` of a key conflux described: `ML-DSA-65` → `ml-dsa-65`. */
export function algorithmOf(described: string): Algorithm {
  const d = described.toLowerCase();
  if (d.startsWith('ml-dsa-')) return d as Algorithm;
  if (d.startsWith('ecdsa p-'))
    return `ecdsa-p${d.slice('ecdsa p-'.length)}` as Algorithm;
  if (d.startsWith('rsa')) return `rsa-${d.replace(/\D/g, '')}` as Algorithm;
  if (d === 'ed25519') return 'ed25519';
  throw new BadRequestException(`A new ${described} key cannot be generated.`);
}

/** A certificate's state now. */
export function statusOf(
  row: Pick<CertificateRow, 'revokedAt' | 'notAfter'>,
  now: number,
): CertStatus {
  if (row.revokedAt) return 'revoked';
  const left = row.notAfter.getTime() - now;
  if (left <= 0) return 'expired';
  return left <= EXPIRING_MS ? 'expiring' : 'valid';
}

/** The row for a certificate conflux issued and described. */
export function certificateRow(
  leaf: Shown,
  authentication: 'pqc' | 'classical',
  ctx: {
    authorityId: string;
    pem: string;
    request: string;
    profile: CertificateRow['profile'];
    keyOrigin: CertificateRow['keyOrigin'];
    replaces: string | null;
    actor: Actor;
  },
): typeof certificates.$inferInsert {
  const subject = leaf.subject ?? '';
  return {
    serial: leaf.serial ?? '',
    authorityId: ctx.authorityId,
    commonName: commonNameOf(subject),
    subject,
    names: [...(leaf.dnsNames ?? []), ...(leaf.ipAddresses ?? [])],
    profile: ctx.profile,
    keyAlgorithm: leaf.key?.algorithm ?? '',
    keyClass: leaf.key?.class ?? 'classical',
    signature: leaf.signature ?? '',
    keyUsage: leaf.keyUsage ?? [],
    extKeyUsage: leaf.extKeyUsage ?? [],
    crlUrls: leaf.crlDistributionPoints ?? [],
    authentication,
    notBefore: new Date(leaf.notBefore ?? Date.now()),
    notAfter: new Date(leaf.notAfter ?? Date.now()),
    sha256: leaf.sha256 ?? '',
    spkiSha256: leaf.keySHA256 ?? '',
    pem: ctx.pem,
    request: ctx.request,
    keyOrigin: ctx.keyOrigin,
    replaces: ctx.replaces,
    issuedAt: new Date(),
    issuedBySubject: ctx.actor.subject,
    issuedByUsername: ctx.actor.username,
    sourceAddr: ctx.actor.sourceAddr,
  };
}

/** The CN of an RFC 4514 subject as Go writes one, unescaped. */
export function commonNameOf(subject: string): string {
  const parts = subject.match(/(?:[^,\\]|\\.)+/g) ?? [];
  const cn = parts.find((p) => p.startsWith('CN='));
  return cn ? cn.slice(3).replace(/\\(.)/g, '$1') : '';
}

/**
 * `--subject` / `--san` flags to pass to `conflux cert ca issue` for a CSR:
 * emitted only when the requested subject or names differ from the CSR itself,
 * so renewing a CSR-origin certificate preserves OID subject attributes and
 * non-DNS/IP SANs (such as email or URI) without breaking or stripping them.
 * Passing `names: []` throws `400 Bad Request` when the CSR carries DNS/IP
 * SANs; when the CSR has no DNS/IP SANs it emits no `--san` flags (preserving
 * email/URI SANs) and relies on `conflux` `sansFromCN` for generated server
 * keys.
 */
export function csrOverrideArgs(
  what: { subject?: string; commonName?: string },
  csr: Pick<Shown, 'subject' | 'dnsNames' | 'ipAddresses'> | null,
  names?: readonly string[],
): string[] {
  const out: string[] = [];
  if (what.subject && what.subject !== csr?.subject) {
    out.push('--subject', what.subject);
  } else if (
    !what.subject &&
    what.commonName &&
    what.commonName !== commonNameOf(csr?.subject ?? '')
  ) {
    out.push('--subject', `CN=${escapeDn(what.commonName)}`);
  }
  if (names !== undefined) {
    const csrNames = [
      ...(csr?.dnsNames ?? []),
      ...(csr?.ipAddresses ?? []),
    ].map(typedName);
    if (names.length === 0 && csrNames.length > 0) {
      throw new BadRequestException(
        'Cannot clear a certificate request’s subject alternative names; provide at least one name or omit names.',
      );
    }
    const sameNames =
      names.length === csrNames.length &&
      names.every((n, i) => n === csrNames[i]);
    if (!sameNames) {
      for (const n of names) out.push('--san', n);
    }
  }
  return out;
}

/**
 * Whether `changer` may renew or revoke a certificate: anyone who works with
 * everyone's (`null`), or whoever issued it from an authority they made.
 */
function mayChange(
  changer: string | null,
  issuedBy: string,
  authorityMaker: string | undefined,
): boolean {
  return !changer || (issuedBy === changer && authorityMaker === changer);
}

export function certificateView(
  row: CertificateRow,
  ctx: {
    issuer: string;
    replacedBy: string | null;
    servedOn: EndpointRef[];
    now: number;
    mayChange: boolean;
  },
): CertificateView {
  return {
    serial: row.serial,
    authorityId: row.authorityId,
    issuer: ctx.issuer,
    commonName: row.commonName,
    subject: row.subject,
    names: row.names,
    profile: row.profile,
    keyAlgorithm: row.keyAlgorithm,
    keyClass: row.keyClass,
    signature: row.signature,
    authentication: row.authentication,
    notBefore: row.notBefore.toISOString(),
    notAfter: row.notAfter.toISOString(),
    status: statusOf(row, ctx.now),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    revocationReason: row.revocationReason,
    keyOrigin: row.keyOrigin,
    issuedAt: row.issuedAt.toISOString(),
    issuedBy: row.issuedByUsername ?? row.issuedBySubject,
    replaces: row.replaces,
    replacedBy: ctx.replacedBy,
    servedOn: ctx.servedOn,
    mayChange: ctx.mayChange,
  };
}

export function requestView(shown: Shown): RequestView {
  const subject = shown.subject ?? '';
  return {
    subject,
    commonName: commonNameOf(subject),
    key: shown.key ?? { algorithm: '', class: 'classical' },
    names: [...(shown.dnsNames ?? []), ...(shown.ipAddresses ?? [])],
    verifies: shown.status === 'signature verifies',
    problem:
      shown.status === 'signature verifies' ? null : (shown.status ?? null),
  };
}

export function eventView(row: PkiEventRow): PkiEventView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorUsername ?? row.actorSubject,
    action: row.action,
    outcome: row.outcome,
    authorityId: row.authorityId,
    serial: row.serial,
    details: row.details,
    message: row.message,
    sourceAddr: row.sourceAddr,
  };
}

export function endpointRef(row: CertEndpointRow): EndpointRef {
  return {
    id: row.id,
    host: row.host,
    port: row.port,
    serverName: row.serverName || null,
  };
}

/** What the record says of an endpoint, named by its host and port. */
const ENDPOINT_ACTIONS: PkiAction[] = [
  'endpoint-added',
  'endpoint-removed',
  'served',
  'probe-held',
  'probe-failed',
  'probe-unreachable',
];

/**
 * Whether a manager (`by`) sees an event of a certificate's record: one they
 * did, or anything but what an endpoint someone else watched said
 * (`details.watchedBy`, kept on each entry when it was written).
 */
export function endpointEventSeen(
  event: { action: PkiAction; actorSubject: string | null; details: unknown },
  by: string | null,
): boolean {
  if (!by || event.actorSubject === by) return true;
  if (!ENDPOINT_ACTIONS.includes(event.action)) return true;
  return (event.details as { watchedBy?: unknown } | null)?.watchedBy === by;
}

function groupServed(rows: CertEndpointRow[]): Map<string, EndpointRef[]> {
  const out = new Map<string, EndpointRef[]>();
  for (const row of rows) {
    const serial = row.servedSerial as string;
    out.set(serial, [...(out.get(serial) ?? []), endpointRef(row)]);
  }
  return out;
}

function event(
  action: PkiAction,
  actor: Actor | null,
  what: {
    authorityId?: string;
    serial?: string;
    details?: Record<string, unknown>;
  },
): typeof pkiEvents.$inferInsert {
  return {
    action,
    outcome: 'done',
    actorSubject: actor?.subject ?? null,
    actorUsername: actor?.username ?? null,
    sourceAddr: actor?.sourceAddr ?? null,
    authorityId: what.authorityId ?? null,
    serial: what.serial ?? null,
    details: what.details ?? {},
  };
}

function authorityAttachment(
  row: CertAuthorityRow,
  file: AuthorityFile,
): Attachment {
  switch (file) {
    case 'chain':
      return pem(row.chainPem, `${row.slug}-ca.pem`);
    case 'root':
      return pem(row.rootPem, `${row.slug}-root.pem`);
    case 'crl':
      return crl(row.crlPem, `${row.slug}.crl`);
    case 'root-crl':
      if (!row.rootCrlPem) {
        throw new NotFoundException(
          'This certificate authority has a single tier; its root CA publishes the only revocation list.',
        );
      }
      return crl(row.rootCrlPem, `${row.slug}-root.crl`);
  }
}

function pem(body: string, name: string): Attachment {
  return {
    body: Buffer.from(body, 'utf8'),
    type: 'application/x-pem-file',
    name,
  };
}

/** A list as RFC 5280 says one is served over HTTP: one DER CRL. */
function crl(body: string, name: string): Attachment {
  const [block] = pemBlocks(body);
  return { body: pemToDer(block), type: 'application/pkix-crl', name };
}

/** A common name as a file name: what no header or file system minds. */
function fileName(cn: string): string {
  return (
    cn
      .toLowerCase()
      .replace(/^\*\./, 'wildcard.')
      .replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 64) || 'certificate'
  );
}

function pgErrorConstraint(error: unknown): string | undefined {
  const e = error as {
    constraint?: string;
    cause?: { constraint?: string };
  };
  return e?.constraint ?? e?.cause?.constraint;
}
