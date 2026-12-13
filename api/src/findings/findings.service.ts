import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  and,
  arrayContains,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';

import {
  hasPermission,
  resolvePrincipalPermissions,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import type { Transaction } from '../common/csv';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  findingEvents,
  findingEvidence,
  findings,
  nodes,
  type FindingAction,
  type FindingCategory,
  type FindingRow,
  type FindingSeverity,
  type FindingStatus,
  type SavedQuery,
  type SuggestedAction,
} from '../database/schema';
import {
  recordsById,
  type CitedRecord,
} from '../flow-records/flow-query.service';
import {
  MAX_EVIDENCE,
  MAX_QUERY_JSON,
  SEVERITIES,
  type FindingListQueryDto,
  type FindingStatusDto,
  type FindingSummaryQueryDto,
  type ReportFindingDto,
  type UpdateFindingDto,
} from './findings.dto';
import {
  mergeActions,
  mergeQueries,
  placeReport,
  raised,
  seenSpan,
} from './findings.rules';

/** A finding's text, kept this long after its last change. */
export const FINDING_DAYS = 365;
/** A finding's copied records, kept this long after they were cited. */
export const EVIDENCE_DAYS = 90;

const DAY_MS = 86_400_000;
const PRUNE_MS = 60 * 60 * 1000;
const DEFAULT_PAGE = 50;
const SUMMARY_DAYS = 30;
/** How far back "this week" and the median time to acknowledge look. */
const WEEK_MS = 7 * DAY_MS;
const ACK_WINDOW_MS = 30 * DAY_MS;

export interface ReportOutcome {
  id: string;
  /** What the report did: a new finding, added to one, seen again on a closed one, or reopened it. */
  outcome: 'created' | 'added' | 'seen-again' | 'reopened';
  status: FindingStatus;
}

export interface FindingView {
  id: string;
  realmId: string;
  key: string | null;
  title: string;
  summary: string;
  severity: FindingRow['severity'];
  category: FindingRow['category'];
  confidence: FindingRow['confidence'];
  status: FindingStatus;
  /** Who last set the status: a person's choice is the agent's to leave alone. */
  statusBy: 'agent' | 'person';
  nodeIds: string[];
  actions: SuggestedAction[];
  queries: SavedQuery[];
  reportedBy: string;
  previousId: string | null;
  firstSeen: string;
  lastSeen: string;
  createdAt: string;
  updatedAt: string;
  acknowledgedAt: string | null;
  evidenceCount: number;
}

export interface FindingEvent {
  at: string;
  actor: 'agent' | 'person';
  actorName: string;
  action: FindingAction;
  details: Record<string, unknown>;
}

export interface FindingDetail extends FindingView {
  /** The records it cites, each as it was when cited; null without `flow-records:read`. */
  evidence:
    | { recordId: number; record: Record<string, unknown>; addedAt: string }[]
    | null;
  timeline: FindingEvent[];
}

export interface FindingPage {
  findings: FindingView[];
  next: string | null;
}

export type SeverityCounts = Record<FindingSeverity, number>;

/** The caller's realms' findings in figures: what the Agent page's tiles and charts draw. */
export interface FindingSummary {
  /** When the first day of `perDay` starts. */
  from: string;
  days: number;
  /** Open and acknowledged, by severity. */
  open: SeverityCounts;
  /** Open and acknowledged, by category; a category with none is absent. */
  openByCategory: Partial<Record<FindingCategory, number>>;
  /** Findings opened each day, by severity, from `from`. */
  perDay: SeverityCounts[];
  newLastWeek: number;
  /** Closed by the agent as not a threat in the last week. */
  closedByAgentLastWeek: number;
  /** The median minutes from a finding opening to a person acknowledging it, over those acknowledged in the last 30 days. */
  acknowledgeMedianMinutes: number | null;
}

const noCounts = (): SeverityCounts => ({
  critical: 0,
  high: 0,
  medium: 0,
  low: 0,
  info: 0,
});

/**
 * Findings: what an AI agent concluded from the flow store, with the records
 * it rests on and the steps it suggests, and what people decided about it.
 *
 * **The agent reports; people decide.** Only a service account reports and
 * updates; only a person acknowledges, marks not a threat, resolves or ticks
 * a step done. The agent may close its own finding as benign, never one whose
 * status a person set. Nothing here acts on a node: a suggested block is a
 * button a person may press, which the block route logs as any block.
 *
 * **Every change is on the finding's timeline** (`finding_events`), with who
 * made it. Evidence is copied when cited, so it outlives the flow store's
 * retention, and kept {@link EVIDENCE_DAYS} days; a finding is deleted with
 * its timeline {@link FINDING_DAYS} days after its last change.
 */
@Injectable()
export class FindingsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FindingsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realmAccess: RealmAccessService,
  ) {}

  onApplicationBootstrap(): void {
    void this.prune();
    this.timer = setInterval(() => void this.prune(), PRUNE_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** An agent's report: a new finding, or more on the one its key names. */
  async report(
    realmId: string,
    who: GuardianPrincipal,
    dto: ReportFindingDto,
  ): Promise<ReportOutcome> {
    agentOnly(who);
    const records = unique(dto.records);
    const queries = dto.queries ?? [];
    if (records.length === 0 && queries.length === 0) {
      throw new BadRequestException(
        'A finding needs evidence: at least one flow record or saved query it rests on.',
      );
    }
    queryArguments(queries);
    const nodeIds = unique(dto.nodes);
    for (const a of dto.actions ?? []) {
      if (a.node && !nodeIds.includes(a.node)) {
        throw new BadRequestException(
          `A suggested ${a.kind} names node ${a.node}, which is not among the finding's nodes.`,
        );
      }
    }
    const now = new Date();

    return this.db.transaction(async (tx) => {
      if (dto.key) {
        // One report of a key at a time, so two reports of the same thing
        // never open two findings.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`finding:${realmId}:${dto.key}`}, 0))`,
        );
      }
      await this.realmNodes(tx, realmId, nodeIds);
      const cited = await this.cited(tx, realmId, records);
      const [latest] = dto.key
        ? await tx
            .select({
              id: findings.id,
              status: findings.status,
              severity: findings.severity,
              actions: findings.actions,
              queries: findings.queries,
            })
            .from(findings)
            .where(
              and(eq(findings.realmId, realmId), eq(findings.key, dto.key)),
            )
            .orderBy(desc(findings.createdAt))
            .limit(1)
        : [];
      const place = placeReport(latest ?? null, dto.severity);
      const span = seenSpan(cited, dto, now);
      const actor = actorOf(who);

      if (place.kind === 'new') {
        const [row] = await tx
          .insert(findings)
          .values({
            realmId,
            key: dto.key ?? null,
            title: dto.title,
            summary: dto.summary,
            severity: dto.severity,
            category: dto.category,
            confidence: dto.confidence,
            nodeIds,
            actions: mergeActions([], dto.actions),
            queries: mergeQueries([], queries),
            reportedBy: actor.name,
            previousId: place.previousId ?? null,
            firstSeen: span.first,
            lastSeen: span.last,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: findings.id });
        await this.addEvidence(tx, row.id, cited, now);
        await this.log(tx, row.id, actor, 'reported', {
          severity: dto.severity,
          records: cited.length,
          queries: queries.length,
          ...(place.previousId ? { previousId: place.previousId } : {}),
        });
        return { id: row.id, outcome: 'created', status: 'open' };
      }

      // `latest` is the finding the key names.
      const had = latest;
      await this.roomFor(tx, had.id, cited.length);
      const reopen = place.kind === 'reopen';
      const severity = raised(had.severity, dto.severity);
      const set: PgUpdateSetSource<typeof findings> = {
        nodeIds: sql`(select coalesce(array_agg(distinct n), '{}') from unnest(${findings.nodeIds} || ${`{${nodeIds.join(',')}}`}::uuid[]) as n)`,
        queries: mergeQueries(had.queries, queries),
        actions: mergeActions(had.actions, dto.actions),
        firstSeen: sql`least(${findings.firstSeen}, ${span.first})`,
        lastSeen: sql`greatest(${findings.lastSeen}, ${span.last})`,
        updatedAt: now,
      };
      if (place.kind === 'add' || reopen) {
        Object.assign(set, {
          title: dto.title,
          summary: dto.summary,
          confidence: dto.confidence,
          severity,
        });
      }
      if (reopen) Object.assign(set, { status: 'open', statusBy: 'agent' });
      await tx.update(findings).set(set).where(eq(findings.id, had.id));
      await this.addEvidence(tx, had.id, cited, now);
      const action: FindingAction =
        place.kind === 'add' ? 'added' : reopen ? 'reopened' : 'seen-again';
      await this.log(tx, had.id, actor, action, {
        severity: dto.severity,
        title: dto.title,
        records: cited.length,
        queries: queries.length,
        ...(reopen ? { from: had.status, to: 'open' } : {}),
      });
      return {
        id: had.id,
        outcome:
          place.kind === 'add' ? 'added' : reopen ? 'reopened' : 'seen-again',
        status: reopen ? 'open' : had.status,
      };
    });
  }

  /** An agent's update: evidence, a note, severity, or closing it as benign. */
  async update(
    realmId: string,
    who: GuardianPrincipal,
    id: string,
    dto: UpdateFindingDto,
  ): Promise<Pick<FindingView, 'id' | 'status' | 'severity'>> {
    agentOnly(who);
    const records = unique(dto.records);
    const queries = dto.queries ?? [];
    if (
      records.length === 0 &&
      queries.length === 0 &&
      !dto.note &&
      !dto.severity &&
      !dto.close
    ) {
      throw new BadRequestException(
        'Nothing to update: give records, queries, a note, a severity or close.',
      );
    }
    queryArguments(queries);
    const now = new Date();

    return this.db.transaction(async (tx) => {
      const had = await this.one(tx, realmId, id);
      if (dto.close && had.statusBy === 'person') {
        throw new ConflictException(
          `A person marked this finding ${had.status}; the agent leaves a person's decision as it is. Add a note instead.`,
        );
      }
      const cited = await this.cited(tx, realmId, records);
      await this.roomFor(tx, id, cited.length);
      const span = seenSpan(cited, {}, now);
      const status: FindingStatus = dto.close ? 'not-a-threat' : had.status;
      const severity = dto.severity ?? had.severity;
      await tx
        .update(findings)
        .set({
          severity,
          queries: mergeQueries(had.queries, queries),
          ...(dto.close ? { status, statusBy: 'agent' as const } : {}),
          ...(cited.length
            ? { lastSeen: sql`greatest(${findings.lastSeen}, ${span.last})` }
            : {}),
          updatedAt: now,
        })
        .where(eq(findings.id, id));
      await this.addEvidence(tx, id, cited, now);
      await this.log(tx, id, actorOf(who), dto.close ? 'status' : 'updated', {
        ...(dto.close ? { from: had.status, to: status } : {}),
        ...(dto.severity && dto.severity !== had.severity
          ? { severity: { from: had.severity, to: dto.severity } }
          : {}),
        ...(dto.note ? { note: dto.note } : {}),
        ...(cited.length ? { records: cited.length } : {}),
        ...(queries.length ? { queries: queries.length } : {}),
      });
      return { id, status, severity };
    });
  }

  /** A person's decision: acknowledge, not a threat, resolve, or open again. */
  async setStatus(
    realmId: string,
    who: GuardianPrincipal,
    id: string,
    dto: FindingStatusDto,
  ): Promise<Pick<FindingView, 'id' | 'status'>> {
    personOnly(who);
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const had = await this.one(tx, realmId, id);
      if (had.status === dto.status && had.statusBy === 'person') {
        return { id, status: had.status };
      }
      await tx
        .update(findings)
        .set({
          status: dto.status,
          statusBy: 'person',
          ...(dto.status === 'acknowledged'
            ? {
                acknowledgedAt: sql`coalesce(${findings.acknowledgedAt}, ${now})`,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(findings.id, id));
      await this.log(tx, id, actorOf(who), 'status', {
        from: had.status,
        to: dto.status,
        ...(dto.note ? { note: dto.note } : {}),
      });
      return { id, status: dto.status };
    });
  }

  /**
   * A person ticks a suggested step done: a checklist item, or a block,
   * unblock or revoke once they have made it where it is made.
   */
  async actionDone(
    realmId: string,
    who: GuardianPrincipal,
    id: string,
    index: number,
  ): Promise<Pick<FindingView, 'id' | 'actions'>> {
    personOnly(who);
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const had = await this.one(tx, realmId, id);
      const step = had.actions[index];
      if (!step) {
        throw new BadRequestException(
          `This finding suggests ${had.actions.length} step(s); there is no step ${index}.`,
        );
      }
      if (step.done) return { id, actions: had.actions };
      const actions = had.actions.map((a, i) =>
        i === index
          ? { ...a, done: { by: actorOf(who).name, at: now.toISOString() } }
          : a,
      );
      await tx
        .update(findings)
        .set({ actions, updatedAt: now })
        .where(eq(findings.id, id));
      await this.log(tx, id, actorOf(who), 'action-done', {
        index,
        kind: step.kind,
        nodeId: step.nodeId,
      });
      return { id, actions };
    });
  }

  /** The caller's realms' findings, most recently changed first. */
  async list(
    who: GuardianPrincipal,
    q: FindingListQueryDto,
  ): Promise<FindingPage> {
    const readable = await this.realmAccess.readableRealmIds(who);
    if (readable !== null && readable.length === 0) {
      return { findings: [], next: null };
    }
    if (q.realm && readable !== null && !readable.includes(q.realm)) {
      return { findings: [], next: null };
    }
    const F = findings;
    const where: SQL[] = [];
    if (readable !== null) where.push(inArray(F.realmId, readable));
    if (q.realm) where.push(eq(F.realmId, q.realm));
    if (q.status?.length) where.push(inArray(F.status, q.status));
    if (q.severity?.length) where.push(inArray(F.severity, q.severity));
    if (q.category?.length) where.push(inArray(F.category, q.category));
    if (q.node) where.push(arrayContains(F.nodeIds, [q.node]));
    if (q.cursor) {
      const c = readCursor(q.cursor);
      where.push(
        or(lt(F.updatedAt, c.at), and(eq(F.updatedAt, c.at), lt(F.id, c.id)))!,
      );
    }
    const limit = q.limit ?? DEFAULT_PAGE;
    const rows = await this.db
      .select({ ...getTableColumns(F), evidenceCount: evidenceCountOf() })
      .from(F)
      .where(and(...where))
      .orderBy(desc(F.updatedAt), desc(F.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      findings: page.map((r) => toView(r, r.evidenceCount)),
      next:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify([last.updatedAt.toISOString(), last.id]),
            ).toString('base64url')
          : null,
    };
  }

  /** The caller's realms' findings in figures, or one realm's. */
  async summary(
    who: GuardianPrincipal,
    q: FindingSummaryQueryDto,
  ): Promise<FindingSummary> {
    const days = q.days ?? SUMMARY_DAYS;
    const now = Date.now();
    const from = q.from
      ? new Date(q.from)
      : new Date(Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS);
    const out: FindingSummary = {
      from: from.toISOString(),
      days,
      open: noCounts(),
      openByCategory: {},
      perDay: Array.from({ length: days }, noCounts),
      newLastWeek: 0,
      closedByAgentLastWeek: 0,
      acknowledgeMedianMinutes: null,
    };
    const readable = await this.realmAccess.readableRealmIds(who);
    if (
      (readable !== null && readable.length === 0) ||
      (q.realm && readable !== null && !readable.includes(q.realm))
    ) {
      return out;
    }
    const F = findings;
    const scope: SQL[] = [];
    if (readable !== null) scope.push(inArray(F.realmId, readable));
    if (q.realm) scope.push(eq(F.realmId, q.realm));
    const until = new Date(from.getTime() + days * DAY_MS);
    const weekAgo = new Date(now - WEEK_MS);
    const day = sql<number>`floor(extract(epoch from (${F.createdAt} - ${from.toISOString()}::timestamptz)) / 86400)::int`;

    const open = await this.db
      .select({ severity: F.severity, category: F.category, n: count() })
      .from(F)
      .where(and(...scope, inArray(F.status, ['open', 'acknowledged'])))
      .groupBy(F.severity, F.category);
    for (const r of open) {
      out.open[r.severity] += r.n;
      out.openByCategory[r.category] =
        (out.openByCategory[r.category] ?? 0) + r.n;
    }

    const opened = await this.db
      .select({ day: day.mapWith(Number), severity: F.severity, n: count() })
      .from(F)
      .where(and(...scope, gte(F.createdAt, from), lt(F.createdAt, until)))
      // By position: the day's expression carries a parameter, and a second
      // copy of it in GROUP BY would be a different expression to Postgres.
      .groupBy(sql`1`, F.severity);
    for (const r of opened) {
      const counts = out.perDay[r.day];
      if (counts && SEVERITIES.includes(r.severity)) counts[r.severity] += r.n;
    }

    const [week] = await this.db
      .select({
        opened:
          sql<number>`count(*) filter (where ${F.createdAt} >= ${weekAgo})`.mapWith(
            Number,
          ),
        closed:
          sql<number>`count(*) filter (where ${F.status} = 'not-a-threat' and ${F.statusBy} = 'agent' and ${F.updatedAt} >= ${weekAgo})`.mapWith(
            Number,
          ),
      })
      .from(F)
      .where(and(...scope, gte(F.updatedAt, weekAgo)));
    out.newLastWeek = week?.opened ?? 0;
    out.closedByAgentLastWeek = week?.closed ?? 0;

    const [ack] = await this.db
      .select({
        minutes: sql<
          number | null
        >`percentile_cont(0.5) within group (order by extract(epoch from (${F.acknowledgedAt} - ${F.createdAt})) / 60)`,
      })
      .from(F)
      .where(
        and(...scope, gte(F.acknowledgedAt, new Date(now - ACK_WINDOW_MS))),
      );
    const minutes = ack?.minutes;
    out.acknowledgeMedianMinutes =
      minutes === null || minutes === undefined ? null : Number(minutes);
    return out;
  }

  /** One finding whole: its timeline, and its evidence for one who may read the store. */
  async get(
    realmId: string,
    who: GuardianPrincipal,
    id: string,
  ): Promise<FindingDetail> {
    const row = await this.one(this.db, realmId, id, false);
    const [{ n }] = await this.db
      .select({ n: count() })
      .from(findingEvidence)
      .where(eq(findingEvidence.findingId, id));
    const mayRead = hasPermission(
      resolvePrincipalPermissions(who),
      'flow-records:read',
    );
    const evidence = mayRead
      ? (
          await this.db
            .select({
              recordId: findingEvidence.recordId,
              record: findingEvidence.record,
              addedAt: findingEvidence.addedAt,
            })
            .from(findingEvidence)
            .where(eq(findingEvidence.findingId, id))
            .orderBy(
              asc(findingEvidence.addedAt),
              asc(findingEvidence.recordId),
            )
        ).map((e) => ({
          recordId: e.recordId,
          record: e.record,
          addedAt: e.addedAt.toISOString(),
        }))
      : null;
    const timeline = (
      await this.db
        .select({
          at: findingEvents.at,
          actor: findingEvents.actor,
          actorSubject: findingEvents.actorSubject,
          actorName: findingEvents.actorName,
          action: findingEvents.action,
          details: findingEvents.details,
        })
        .from(findingEvents)
        .where(eq(findingEvents.findingId, id))
        .orderBy(asc(findingEvents.at), asc(findingEvents.id))
    ).map((e) => ({
      at: e.at.toISOString(),
      actor: e.actor,
      actorName: e.actorName ?? e.actorSubject,
      action: e.action,
      details: e.details,
    }));
    return { ...toView(row, Number(n)), evidence, timeline };
  }

  /** Deletes findings past {@link FINDING_DAYS} and evidence past {@link EVIDENCE_DAYS}. */
  async prune(): Promise<{ findings: number; evidence: number }> {
    const now = Date.now();
    try {
      const gone = await this.db
        .delete(findings)
        .where(lt(findings.updatedAt, new Date(now - FINDING_DAYS * DAY_MS)));
      const old = await this.db
        .delete(findingEvidence)
        .where(
          lt(findingEvidence.addedAt, new Date(now - EVIDENCE_DAYS * DAY_MS)),
        );
      const out = { findings: gone.rowCount ?? 0, evidence: old.rowCount ?? 0 };
      if (out.findings || out.evidence) {
        this.logger.log(
          `Pruned ${out.findings} finding(s) and ${out.evidence} evidence record(s) past retention`,
        );
      }
      return out;
    } catch (error) {
      this.logger.error(
        `Could not prune findings: ${(error as Error).message}`,
      );
      return { findings: 0, evidence: 0 };
    }
  }

  /** The realm's finding, locked for a change; 404 when it is not the realm's. */
  private async one(
    q: Database | Transaction,
    realmId: string,
    id: string,
    lock = true,
  ): Promise<FindingRow> {
    const query = q
      .select()
      .from(findings)
      .where(and(eq(findings.id, id), eq(findings.realmId, realmId)))
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw new NotFoundException(`No finding ${id} in this realm.`);
    return row;
  }

  /** Each node the realm's, or a 400 naming the first that is not. */
  private async realmNodes(tx: Transaction, realmId: string, ids: string[]) {
    if (ids.length === 0) return;
    const rows = await tx
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.realmId, realmId), inArray(nodes.id, ids)));
    const found = new Set(rows.map((r) => r.id));
    const missing = ids.find((n) => !found.has(n));
    if (missing) {
      throw new BadRequestException(
        `Node ${missing} is not one of this realm's.`,
      );
    }
  }

  /** The records cited, each whole, or a 400 naming the first the store lacks. */
  private async cited(
    tx: Transaction,
    realmId: string,
    ids: number[],
  ): Promise<CitedRecord[]> {
    const rows = await recordsById(tx, realmId, ids);
    const found = new Set(rows.map((r) => Number(r.id)));
    const missing = ids.find((n) => !found.has(n));
    if (missing !== undefined) {
      throw new BadRequestException(
        `No flow record ${missing} in this realm: it may have passed the store's retention. Cite records a query returned.`,
      );
    }
    return rows;
  }

  /** Refuses evidence past {@link MAX_EVIDENCE} records a finding. */
  private async roomFor(tx: Transaction, id: string, adding: number) {
    if (adding === 0) return;
    const [{ n }] = await tx
      .select({ n: count() })
      .from(findingEvidence)
      .where(eq(findingEvidence.findingId, id));
    if (Number(n) + adding > MAX_EVIDENCE) {
      throw new BadRequestException(
        `A finding holds at most ${MAX_EVIDENCE} flow records, and this one has ${n}: cite fewer, or a saved query instead.`,
      );
    }
  }

  private async addEvidence(
    tx: Transaction,
    findingId: string,
    cited: CitedRecord[],
    now: Date,
  ) {
    if (cited.length === 0) return;
    await tx
      .insert(findingEvidence)
      .values(
        cited.map((r) => ({
          findingId,
          recordId: Number(r.id),
          record: r,
          addedAt: now,
        })),
      )
      .onConflictDoNothing({
        target: [findingEvidence.findingId, findingEvidence.recordId],
      });
  }

  private async log(
    tx: Transaction,
    findingId: string,
    actor: Actor,
    action: FindingAction,
    details: Record<string, unknown>,
  ) {
    await tx.insert(findingEvents).values({
      findingId,
      actor: actor.kind,
      actorSubject: actor.subject,
      actorName: actor.name,
      action,
      details,
    });
  }
}

interface Actor {
  kind: 'agent' | 'person';
  subject: string;
  name: string;
}

function actorOf(who: GuardianPrincipal): Actor {
  return {
    kind: who.kind === 'service' ? 'agent' : 'person',
    subject: who.subject,
    name: who.username ?? who.subject,
  };
}

function agentOnly(who: GuardianPrincipal) {
  if (who.kind !== 'service') {
    throw new ForbiddenException(
      "Findings are reported and updated by the agent's service account; a person acknowledges, marks not a threat or resolves them.",
    );
  }
}

function personOnly(who: GuardianPrincipal) {
  if (who.kind === 'service') {
    throw new ForbiddenException(
      "A finding's status is a person's decision; the agent closes a finding it judges benign with an update.",
    );
  }
}

function unique<T>(values: T[] | undefined): T[] {
  return [...new Set(values ?? [])];
}

/** A saved query's arguments, held to a size the console can show and rerun. */
function queryArguments(queries: { arguments: Record<string, unknown> }[]) {
  for (const q of queries) {
    if (JSON.stringify(q.arguments).length > MAX_QUERY_JSON) {
      throw new BadRequestException(
        `A saved query's arguments are at most ${MAX_QUERY_JSON} characters as JSON.`,
      );
    }
  }
}

function evidenceCountOf() {
  return sql<number>`(select count(*) from ${findingEvidence} where ${findingEvidence.findingId} = ${findings.id})::int`.mapWith(
    Number,
  );
}

function toView(row: FindingRow, evidenceCount: number): FindingView {
  const iso = (d: Date) => d.toISOString();
  return {
    id: row.id,
    realmId: row.realmId,
    key: row.key,
    title: row.title,
    summary: row.summary,
    severity: row.severity,
    category: row.category,
    confidence: row.confidence,
    status: row.status,
    statusBy: row.statusBy,
    nodeIds: row.nodeIds,
    actions: row.actions,
    queries: row.queries,
    reportedBy: row.reportedBy,
    previousId: row.previousId,
    firstSeen: iso(row.firstSeen),
    lastSeen: iso(row.lastSeen),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    acknowledgedAt: row.acknowledgedAt ? iso(row.acknowledgedAt) : null,
    evidenceCount,
  };
}

function readCursor(cursor: string): { at: Date; id: string } {
  try {
    const [at, id] = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      typeof at === 'string' &&
      typeof id === 'string' &&
      !Number.isNaN(Date.parse(at))
    ) {
      return { at: new Date(at), id };
    }
  } catch {
    // Falls through to the refusal.
  }
  throw new BadRequestException(
    'cursor is not one a page of findings gave: pass `next` unchanged.',
  );
}
