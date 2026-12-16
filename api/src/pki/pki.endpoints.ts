import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { inBatches } from '../common/batches';
import { DRIZZLE, type Database } from '../database/database.module';
import { assessEndpoint } from '../inventory/inventory.risk';
import {
  certAuthorities,
  certEndpoints,
  certificates,
  pkiEvents,
  type CertEndpointRow,
  type PkiAction,
  type ProbeOutcome,
  type ProbeReport,
} from '../database/schema';
import type { EndpointView, WatchEndpointDto } from './pki.dto';
import { CertTool, CertToolRefused, type Probed } from './pki.tool';
import { inWorkspace } from './pki.workspace';

/** How often each endpoint is probed. */
export const PROBE_EVERY_MS = 6 * 60 * 60 * 1000;

/** How often the endpoints due are looked for. */
const TICK_MS = 10 * 60 * 1000;

/** How long one handshake may take. */
const HANDSHAKE_TIMEOUT_MS = 10_000;

/** How many endpoints are probed at once. */
const AT_ONCE = 4;

/**
 * The TLS endpoints this guardian watches: probed with `conflux cert probe`
 * every six hours and when asked, from this guardian, against the one
 * requirement the console states, a post-quantum key exchange.
 *
 * **A probe is a handshake and nothing else.** conflux connects as a FIPS 140-3
 * mode client, completes the handshake, sends nothing, and says what was
 * negotiated (conflux's docs/cert.md, Probing a server). The chain is checked
 * against this guardian's own roots alone, so a certificate from here is
 * recognised by its serial, and any other is "not issued here", whatever the
 * system's roots would say of it: named by its issuer and dated from the probe
 * (`judged`), not joined to a certificate.
 *
 * **What is recorded.** Each probe's answer is the endpoint's row. The record
 * (`pki_events`) gets what changed: the first probe, an outcome that turned, or
 * a certificate from here that the endpoint began to serve. So a fleet probed
 * four times a day writes a line when something happened, not every time.
 */
@Injectable()
export class EndpointsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(EndpointsService.name);
  private timer?: NodeJS.Timeout;
  private readonly soonTimers = new Set<NodeJS.Timeout>();
  private running = new Map<string, Promise<EndpointView>>();
  private probingDue: Promise<void> | null = null;
  private stopping = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly tool: CertTool,
  ) {}

  onApplicationBootstrap(): void {
    // Logged and tried at the next tick, as the lists are (`PkiService`).
    this.timer = setInterval(() => {
      if (this.stopping || this.probingDue) return;
      const run = this.probeDue()
        .catch((error: Error) =>
          this.logger.warn(
            `The endpoints due were not looked for: ${error.message}`,
          ),
        )
        .finally(() => {
          if (this.probingDue === run) this.probingDue = null;
        });
      this.probingDue = run;
    }, TICK_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    for (const t of this.soonTimers) clearTimeout(t);
    this.soonTimers.clear();
    await Promise.allSettled([
      ...(this.probingDue ? [this.probingDue] : []),
      ...this.running.values(),
    ]);
  }

  /** Every endpoint watched, or only those `by` added (a manager's). */
  async list(by: string | null = null): Promise<EndpointView[]> {
    const rows = await this.db
      .select()
      .from(certEndpoints)
      .where(by ? eq(certEndpoints.addedBySubject, by) : undefined)
      .orderBy(certEndpoints.host, certEndpoints.port);
    return this.views(rows);
  }

  /** Who added an endpoint; null for none. */
  async addedBy(id: string): Promise<string | null> {
    const [row] = await this.db
      .select({ by: certEndpoints.addedBySubject })
      .from(certEndpoints)
      .where(eq(certEndpoints.id, id));
    return row?.by ?? null;
  }

  /** `by`: a manager's subject, told only that another person watches it; null for an admin. */
  async watch(
    dto: WatchEndpointDto,
    actor: Actor,
    by: string | null,
  ): Promise<EndpointView> {
    const host = dto.host.toLowerCase();
    const rawSni = dto.serverName?.toLowerCase();
    const serverName = rawSni && rawSni !== host ? rawSni : '';
    const [row] = await this.db
      .insert(certEndpoints)
      .values({
        host,
        port: dto.port,
        serverName,
        origin: 'operator',
        addedBySubject: actor.subject,
        addedByUsername: actor.username,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      // Another person's is not in a manager's list: say why it is refused.
      const [existing] = await this.db
        .select({ by: certEndpoints.addedBySubject })
        .from(certEndpoints)
        .where(
          and(
            eq(certEndpoints.host, host),
            eq(certEndpoints.port, dto.port),
            eq(certEndpoints.serverName, serverName),
          ),
        );
      throw new ConflictException(
        by && existing && existing.by !== by
          ? `${host}:${dto.port} is already watched by someone else; an admin sees what it serves.`
          : `${host}:${dto.port} is already watched.`,
      );
    }
    await this.record('endpoint-added', actor, row, null, {});
    return (await this.tool.unavailable())
      ? (await this.views([row]))[0]
      : this.probe(row.id);
  }

  async unwatch(id: string, actor: Actor): Promise<void> {
    const [row] = await this.db
      .delete(certEndpoints)
      .where(eq(certEndpoints.id, id))
      .returning();
    if (!row) throw new NotFoundException('Endpoint not found.');
    await this.record('endpoint-removed', actor, row, null, {});
  }

  /**
   * Probes one endpoint now; a probe of it already running is joined. `roots`
   * as a round read them, or read for this probe alone.
   */
  probe(id: string, roots?: string[]): Promise<EndpointView> {
    const running = this.running.get(id);
    if (running) return running;
    const next = this.probeOne(id, roots).finally(() =>
      this.running.delete(id),
    );
    this.running.set(id, next);
    return next;
  }

  /** Probes it soon, and says nothing: for a certificate just issued. */
  probeSoon(id: string): void {
    if (this.stopping) return;
    const t = setTimeout(() => {
      this.soonTimers.delete(t);
      if (this.stopping) return;
      this.probe(id).catch((error: Error) =>
        this.logger.warn(
          `An endpoint just watched was not probed: ${error.message}`,
        ),
      );
    }, 0);
    t.unref();
    this.soonTimers.add(t);
  }

  /** Probes every endpoint now, or every one `by` added (a manager's). */
  async probeAll(by: string | null = null): Promise<EndpointView[]> {
    await this.requireToolkit();
    const rows = await this.db
      .select({ id: certEndpoints.id })
      .from(certEndpoints)
      .where(by ? eq(certEndpoints.addedBySubject, by) : undefined);
    await this.inTurn(rows.map((r) => r.id));
    return this.list(by);
  }

  /** The endpoints not probed for six hours, probed. */
  async probeDue(): Promise<void> {
    if (await this.tool.unavailable()) return;
    const due = await this.db
      .select({ id: certEndpoints.id })
      .from(certEndpoints)
      .where(
        or(
          isNull(certEndpoints.probedAt),
          lt(certEndpoints.probedAt, new Date(Date.now() - PROBE_EVERY_MS)),
        ),
      );
    await this.inTurn(due.map((r) => r.id));
  }

  private async inTurn(ids: string[]): Promise<void> {
    if (ids.length === 0 || this.stopping) return;
    // Once for the round: no root is made or dropped by a probe.
    const roots = await this.roots();
    await inBatches(ids, AT_ONCE, async (id) => {
      if (this.stopping) return;
      await this.probe(id, roots).catch((error: Error) =>
        this.logger.warn(`An endpoint was not probed: ${error.message}`),
      );
    });
  }

  /** Every authority's root here, PEM: what a served chain is verified against. */
  private async roots(): Promise<string[]> {
    const rows = await this.db
      .select({ rootPem: certAuthorities.rootPem })
      .from(certAuthorities);
    return rows.map((r) => r.rootPem);
  }

  private async probeOne(id: string, given?: string[]): Promise<EndpointView> {
    await this.requireToolkit();
    const [row] = await this.db
      .select()
      .from(certEndpoints)
      .where(eq(certEndpoints.id, id));
    if (!row) throw new NotFoundException('Endpoint not found.');

    const roots = given ?? (await this.roots());
    const result = await inWorkspace(async (ws) => {
      const args = [
        `${row.host.includes(':') ? `[${row.host}]` : row.host}:${row.port}`,
        '--timeout',
        `${HANDSHAKE_TIMEOUT_MS}ms`,
      ];
      if (row.serverName) args.push('--name', row.serverName);
      if (roots.length > 0) {
        await ws.write('roots.pem', roots.join(''));
        args.push('--ca', 'roots.pem');
      }
      return this.tool.probe(args, ws.dir, HANDSHAKE_TIMEOUT_MS);
    }).catch((error: unknown) => {
      if (error instanceof CertToolRefused) return error;
      throw error;
    });

    const { outcome, report } = judged(result, roots.length > 0);
    const served = report.leafSerial
      ? ((
          await this.db
            .select({ serial: certificates.serial })
            .from(certificates)
            .where(eq(certificates.serial, report.leafSerial))
        )[0]?.serial ?? null)
      : null;

    const [updated] = await this.db
      .update(certEndpoints)
      .set({ probedAt: new Date(), outcome, report, servedSerial: served })
      .where(eq(certEndpoints.id, id))
      .returning();
    if (!updated) throw new NotFoundException('Endpoint not found.');

    // What changed, and only that.
    if (served && served !== row.servedSerial) {
      await this.record('served', null, updated, served, {
        replacing: row.servedSerial ?? row.report?.signature ?? null,
      });
    }
    if (outcome !== row.outcome) {
      const action: PkiAction =
        outcome === 'holds'
          ? 'probe-held'
          : outcome === 'fails'
            ? 'probe-failed'
            : 'probe-unreachable';
      await this.record(action, null, updated, served, {
        group: report.group ?? null,
        ...(report.problem ? { problem: report.problem } : {}),
      });
    }
    return (await this.views([updated]))[0];
  }

  private async views(rows: CertEndpointRow[]): Promise<EndpointView[]> {
    const serials = [
      ...new Set(
        rows.map((r) => r.servedSerial).filter((s): s is string => !!s),
      ),
    ];
    const served = serials.length
      ? await this.db
          .select({
            serial: certificates.serial,
            commonName: certificates.commonName,
          })
          .from(certificates)
          .where(inArray(certificates.serial, serials))
      : [];
    const bySerial = new Map(served.map((s) => [s.serial, s]));
    return rows.map((row) =>
      endpointView(
        row,
        row.servedSerial ? (bySerial.get(row.servedSerial) ?? null) : null,
      ),
    );
  }

  private async record(
    action: PkiAction,
    actor: Actor | null,
    row: CertEndpointRow,
    serial: string | null,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.db.insert(pkiEvents).values({
      action,
      outcome: 'done',
      actorSubject: actor?.subject ?? null,
      actorUsername: actor?.username ?? null,
      sourceAddr: actor?.sourceAddr ?? null,
      serial,
      details: {
        host: row.host,
        port: row.port,
        ...(row.serverName ? { serverName: row.serverName } : {}),
        // Whose endpoint it was then: a manager reads their own by this.
        watchedBy: row.addedBySubject,
        ...details,
      },
    });
  }

  private async requireToolkit(): Promise<void> {
    const reason = await this.tool.unavailable();
    if (reason) throw new ServiceUnavailableException(reason);
  }
}

/**
 * A probe's answer against the requirement: a post-quantum key exchange, ML-KEM
 * alone or in a hybrid, which only a classical one fails (`assessEndpoint`,
 * where a probe is rated as a flow is). A handshake that never completed is
 * unreachable, in conflux's words; a chain that verified to a root here names
 * its leaf.
 *
 * **The leaf is dated whatever its chain.** conflux describes the certificate
 * the server sent first whether or not it verified, so a certificate from
 * another CA, or one from here that has expired, still has its dates and its
 * issuer kept, and the console says when it runs out. Its serial is not kept
 * unless the chain verified: a serial is unique only under its issuer, and a
 * chain no root here vouches for could carry any, so taking it would let any
 * server claim a certificate from here. A conflux before 1.1.0 reports no leaf,
 * and the report then dates nothing.
 */
export function judged(
  result: Probed | CertToolRefused,
  withRoots: boolean,
): { outcome: ProbeOutcome; report: ProbeReport } {
  if (result instanceof CertToolRefused) {
    return {
      outcome: 'unreachable',
      report: { problem: result.message.replace(/^\S+:\d+: /, '') },
    };
  }
  const chainValid = withRoots && result.chain.valid;
  const report: ProbeReport = {
    peer: result.peer,
    version: result.version,
    cipher: result.cipher,
    group: result.group,
    groupClass: result.groupClass,
    signature: result.signature,
    signatureClass: result.signatureClass,
    presentedClass: result.presentedClass,
    chainValid,
    ...(chainValid && result.chain.authentication
      ? { authentication: result.chain.authentication }
      : {}),
    ...(chainValid && result.chain.chain?.[0]
      ? { leafSerial: result.chain.chain[0].serial }
      : {}),
    ...(result.leaf
      ? {
          leafNotBefore: result.leaf.notBefore,
          leafNotAfter: result.leaf.notAfter,
          leafIssuer: result.leaf.issuer,
        }
      : {}),
  };
  if (assessEndpoint(result).code === 'endpoint-classical') {
    return {
      outcome: 'fails',
      report: {
        ...report,
        problem: `classical key exchange: ${result.group}`,
      },
    };
  }
  return { outcome: 'holds', report };
}

export function endpointView(
  row: CertEndpointRow,
  served: { serial: string; commonName: string } | null,
): EndpointView {
  return {
    id: row.id,
    host: row.host,
    port: row.port,
    serverName: row.serverName || null,
    origin: row.origin,
    addedAt: row.addedAt.toISOString(),
    addedBy: row.addedByUsername ?? row.addedBySubject,
    probedAt: row.probedAt?.toISOString() ?? null,
    outcome: row.outcome,
    report: row.report,
    served,
  };
}
