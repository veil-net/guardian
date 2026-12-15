import {
  BadRequestException,
  ConflictException,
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
  notExists,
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
import {
  decodeCursor,
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
} from '../common/paging';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  findingEvents,
  findingEvidence,
  findings,
  nodes,
  realms,
  type FindingAction,
  type FindingCategory,
  type FindingRow,
  type FindingSeverity,
  type FindingStatus,
  type SavedQuery,
  type SuggestedAction,
} from '../database/schema';
import { kindProblems } from '../flow-records/flow-kinds';
import { flowQueryProblems, type Kind } from '../flow-records/flow-query.dto';
import {
  recordsById,
  type CitedRecord,
} from '../flow-records/flow-query.service';
import {
  MAX_EVIDENCE,
  MAX_FINDING_ACTIONS,
  MAX_FINDING_QUERIES,
  MAX_QUERY_JSON,
  NODE_ACTION_KINDS,
  type FindingListQueryDto,
  type FindingStatusDto,
  type FindingSummaryQueryDto,
  type ReportFindingDto,
  type SavedQueryDto,
  type UpdateFindingDto,
} from './findings.dto';
import {
  mergeActions,
  mergeQueries,
  placeReport,
  raised,
  savedQueryProblem,
  seenSpan,
  spanProblem,
  summaryDays,
  zonedStart,
} from './findings.rules';
import { everyHour, type Hourly } from '../common/hourly';
import { nodeOwnerOf, ownedNodeIds } from '../auth/node-owner';
import { personOnly, serviceOnly } from '../auth/principal-kind';

/**
 * A finding's text, kept this long after its last activity: its last change,
 * or its latest timeline entry (a report seen again on a closed finding moves
 * only that).
 */
export const FINDING_DAYS = 365;
/** A finding's copied records, kept this long after they were cited. */
export const EVIDENCE_DAYS = 90;

const DAY_MS = 86_400_000;
const DEFAULT_PAGE = 50;
const SUMMARY_DAYS = 30;
/** How far back the median time to acknowledge looks. */
const ACK_WINDOW_MS = 30 * DAY_MS;
/** A finding's latest timeline entries one read answers. */
export const MAX_TIMELINE = 500;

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
  /** Its latest {@link MAX_TIMELINE} entries, oldest of them first. */
  timeline: FindingEvent[];
  /** How many entries its timeline has, those not answered included. */
  timelineTotal: number;
}

/** `GET /findings`: a page, as every paged read answers (`common/paging.ts`). */
export type FindingPage = Page<FindingView>;

export type SeverityCounts = Record<FindingSeverity, number>;

/** The caller's realms' findings in figures: what the Agent page's tiles and charts draw. */
export interface FindingSummary {
  /** When the first day of `perDay` starts. */
  from: string;
  days: number;
  /** Open and acknowledged, by severity: of active realms, or of the realm named. */
  open: SeverityCounts;
  /** Open and acknowledged, by category, as `open`; a category with none is absent. */
  openByCategory: Partial<Record<FindingCategory, number>>;
  /** Findings opened each day, by severity, from `from`. */
  perDay: SeverityCounts[];
  /**
   * Opened over the seven days the chart ends with: what its last seven days
   * add up to when it has seven or more (a shorter chart's week reaches back
   * before it).
   */
  newLastWeek: number;
  /** Closed by the agent as not a threat over the same seven days, while the agent's close still stands. */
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
 * its timeline {@link FINDING_DAYS} days after its last change or timeline
 * entry, whichever is later.
 */
@Injectable()
export class FindingsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(FindingsService.name);
  private hourly?: Hourly;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realmAccess: RealmAccessService,
  ) {}

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.prune());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  /** An agent's report: a new finding, or more on the one its key names. */
  async report(
    realmId: string,
    who: GuardianPrincipal,
    dto: ReportFindingDto,
  ): Promise<ReportOutcome> {
    agentOnly(who);
    const owner = nodeOwnerOf(who);
    const records = unique(dto.records);
    const queries = dto.queries ?? [];
    if (owner && unique(dto.nodes).length === 0) {
      throw new BadRequestException(
        'Name the nodes it is about: this agent reports only on its owner’s nodes.',
      );
    }
    if (records.length === 0 && queries.length === 0) {
      throw new BadRequestException(
        'A finding needs evidence: at least one flow record or saved query it rests on.',
      );
    }
    savedQueries(queries);
    const nodeIds = unique(dto.nodes);
    for (const a of dto.actions ?? []) {
      if (NODE_ACTION_KINDS.has(a.kind) && !a.node) {
        throw new BadRequestException(
          `A suggested ${a.kind} needs the node it is about: give its node.`,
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
      await this.realmNodes(tx, realmId, nodeIds, owner);
      const cited = await this.cited(tx, realmId, records, owner);
      const [latest] = dto.key
        ? await tx
            .select({
              id: findings.id,
              status: findings.status,
              severity: findings.severity,
              nodeIds: findings.nodeIds,
              actions: findings.actions,
              queries: findings.queries,
            })
            .from(findings)
            .where(
              and(
                eq(findings.realmId, realmId),
                eq(findings.key, dto.key),
                // Its owner's findings alone: another of the key is not its own.
                owner ? aboutOwnedOnly(owner) : undefined,
                // A person's agent adds only to what it reported itself.
                owner ? reportedBy(who.subject) : undefined,
              ),
            )
            // The open finding with the key first, should a person have opened
            // an older one again after a later one followed it; else the latest.
            .orderBy(
              sql`${findings.status} in ('open', 'acknowledged') desc`,
              desc(findings.createdAt),
            )
            .limit(1)
            // Locked: a person's decision or tick made meanwhile is read here,
            // not written over with what was read before it.
            .for('update')
        : [];
      const place = placeReport(latest ?? null, dto.severity);
      const known =
        place.kind === 'new'
          ? nodeIds
          : unique([...latest.nodeIds, ...nodeIds]);
      for (const a of dto.actions ?? []) {
        if (a.node && !known.includes(a.node)) {
          throw new BadRequestException(
            `A suggested ${a.kind} names node ${a.node}, which is not among this finding's nodes: name it in nodes as well.`,
          );
        }
      }
      const span = seenSpan(cited, dto, now);
      const problem = spanProblem(span, now);
      if (problem) throw new BadRequestException(problem);
      const actor = actorOf(who);
      // What the report said, kept on the timeline whatever becomes of it.
      const said = {
        title: dto.title,
        summary: dto.summary,
        severity: dto.severity,
        category: dto.category,
        confidence: dto.confidence,
        records: cited.length,
        queries: queries.length,
      };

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
          ...said,
          ...(place.previousId ? { previousId: place.previousId } : {}),
        });
        return { id: row.id, outcome: 'created', status: 'open' };
      }

      // `latest` is the finding the key names.
      const had = latest;
      await this.roomFor(tx, had.id, cited);
      const outcome =
        place.kind === 'add'
          ? 'added'
          : place.kind === 'reopen'
            ? 'reopened'
            : 'seen-again';
      const reopen = place.kind === 'reopen';
      const set: PgUpdateSetSource<typeof findings> = {
        firstSeen: sql`least(${findings.firstSeen}, ${span.first})`,
        lastSeen: sql`greatest(${findings.lastSeen}, ${span.last})`,
      };
      const severity = raised(had.severity, dto.severity);
      // Seen again on a finding closed as not a threat: its timeline, its
      // evidence and its span take the report; what a person dismissed, and
      // its place in the list, stay as they left them.
      if (place.kind !== 'seen-again') {
        Object.assign(set, {
          nodeIds: sql`(select coalesce(array_agg(distinct n), '{}') from unnest(${findings.nodeIds} || ${`{${nodeIds.join(',')}}`}::uuid[]) as n)`,
          queries: withRoom(had.queries, mergeQueries(had.queries, queries)),
          actions: withStepRoom(
            had.actions,
            mergeActions(had.actions, dto.actions),
          ),
          title: dto.title,
          summary: dto.summary,
          confidence: dto.confidence,
          severity,
          updatedAt: now,
          ...(reopen ? { status: 'open', statusBy: 'agent' } : {}),
        });
      }
      await tx.update(findings).set(set).where(eq(findings.id, had.id));
      await this.addEvidence(tx, had.id, cited, now);
      await this.log(tx, had.id, actor, outcome, {
        ...said,
        // A severity the report raised is logged as the change it made, as an
        // update's is; the report's own level is then its `to`.
        ...(place.kind !== 'seen-again' && severity !== had.severity
          ? { severity: { from: had.severity, to: severity } }
          : {}),
        ...(reopen ? { from: had.status, to: 'open' } : {}),
      });
      return {
        id: had.id,
        outcome,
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
    const owner = nodeOwnerOf(who);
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
    savedQueries(queries);
    const now = new Date();

    return this.db.transaction(async (tx) => {
      // A person's agent bounded to their nodes changes only what it
      // reported itself: never a finding another agent raised about them.
      const had = await this.one(
        tx,
        realmId,
        id,
        true,
        owner,
        owner ? who.subject : null,
      );
      if (dto.close && had.statusBy === 'person') {
        throw new ConflictException(
          `A person marked this finding ${had.status}; the agent leaves a person's decision as it is. Add a note instead.`,
        );
      }
      // A more severe report reopens what a person marked not a threat, so
      // its severity stays the one they dismissed.
      if (
        dto.severity &&
        dto.severity !== had.severity &&
        had.statusBy === 'person' &&
        had.status === 'not-a-threat'
      ) {
        throw new ConflictException(
          `A person marked this finding not a threat at ${had.severity}; the agent leaves that severity as they decided it. Add a note instead.`,
        );
      }
      const cited = await this.cited(tx, realmId, records, owner);
      await this.roomFor(tx, id, cited);
      const span = seenSpan(cited, {}, now);
      const status: FindingStatus = dto.close ? 'not-a-threat' : had.status;
      const severity = dto.severity ?? had.severity;
      await tx
        .update(findings)
        .set({
          severity,
          queries: withRoom(had.queries, mergeQueries(had.queries, queries)),
          ...(dto.close ? { status, statusBy: 'agent' as const } : {}),
          ...(cited.length
            ? {
                firstSeen: sql`least(${findings.firstSeen}, ${span.first})`,
                lastSeen: sql`greatest(${findings.lastSeen}, ${span.last})`,
              }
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
    decisionOnly(who);
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const had = await this.one(tx, realmId, id);
      if (had.status === dto.status && had.statusBy === 'person') {
        // The same decision again: nothing changes, but a note is kept.
        if (dto.note) {
          await this.log(tx, id, actorOf(who), 'status', {
            from: had.status,
            to: dto.status,
            note: dto.note,
          });
        }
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
    decisionOnly(who);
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

  /**
   * Which findings the caller reads, as conditions: the realms they may read,
   * narrowed to `realm` when named. Null when that is none.
   */
  private async scopeOf(
    who: GuardianPrincipal,
    realm?: string,
  ): Promise<SQL[] | null> {
    const readable = await this.realmAccess.readableRealmIds(who);
    if (readable !== null && readable.length === 0) return null;
    if (realm && readable !== null && !readable.includes(realm)) return null;
    const out: SQL[] = [];
    const owner = nodeOwnerOf(who);
    if (owner) out.push(aboutOwnedOnly(owner));
    if (readable !== null) out.push(inArray(findings.realmId, readable));
    if (realm) out.push(eq(findings.realmId, realm));
    return out;
  }

  /** The caller's realms' findings, most recently changed first, a page at a time. */
  async list(
    who: GuardianPrincipal,
    q: FindingListQueryDto,
  ): Promise<FindingPage> {
    const cursor = q.cursor ? decodeCursor(q.cursor) : undefined;
    const scope = await this.scopeOf(who, q.realm);
    if (!scope) return { items: [], next: null };
    const F = findings;
    const where: SQL[] = rangeWhere(F.updatedAt, F.id, { cursor });
    where.push(...scope);
    // An archived realm's findings are read by naming it, not among the rest.
    if (!q.realm) where.push(activeRealms());
    if (q.status?.length) where.push(inArray(F.status, q.status));
    if (q.severity?.length) where.push(inArray(F.severity, q.severity));
    if (q.category?.length) where.push(inArray(F.category, q.category));
    if (q.node) where.push(arrayContains(F.nodeIds, [q.node]));
    const limit = q.limit ?? DEFAULT_PAGE;
    // A select of one table names its columns bare, so the count is a
    // subquery of its own, which names the finding it counts for in full.
    // A user's count is of what their own nodes recorded, as they read it.
    const owner = nodeOwnerOf(who);
    const evidenceCount = this.db
      .select({ n: count() })
      .from(findingEvidence)
      .where(
        and(
          eq(findingEvidence.findingId, F.id),
          owner
            ? sql`(${findingEvidence.record}->>'nodeId')::uuid in (${ownedNodeIds(owner)})`
            : undefined,
        ),
      );
    const rows = await this.db
      .select({
        ...getTableColumns(F),
        evidenceCount: sql<number>`(${evidenceCount})`.mapWith(Number),
      })
      .from(F)
      .where(and(...where))
      .orderBy(...newestFirst(F.updatedAt, F.id))
      .limit(limit + 1);
    return toPage(
      rows.map((r) => ({ ...r, at: r.updatedAt })),
      limit,
      (r) => toView(r, r.evidenceCount),
    );
  }

  /** The caller's realms' findings in figures, or one realm's. */
  async summary(
    who: GuardianPrincipal,
    q: FindingSummaryQueryDto,
  ): Promise<FindingSummary> {
    const days = q.days ?? SUMMARY_DAYS;
    const now = Date.now();
    const tz = q.tz;
    const from = q.from
      ? new Date(q.from)
      : tz
        ? zonedStart(now, days - 1, tz)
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
    const scope = await this.scopeOf(who, q.realm);
    if (!scope) return out;
    const F = findings;
    // Each day midnight to midnight in the reader's zone, or 24 hours each
    // from `from` without one, its start worked out here: the zone's name
    // never reaches Postgres. "This week" is the chart's last seven days, so
    // a tile's figure and the bars beside it count the same findings.
    const { starts, until, weekStart } = summaryDays(from, days, tz);
    const day = sql<number>`width_bucket(${F.createdAt}, ${sql.param(starts.map((d) => d.toISOString()))}::timestamptz[]) - 1`;
    const E = findingEvents;

    const [open, opened, [week], [closed], [ack]] = await Promise.all([
      this.db
        .select({ severity: F.severity, category: F.category, n: count() })
        .from(F)
        .where(
          and(
            ...scope,
            // An archived realm's open findings count when it is named alone.
            ...(q.realm ? [] : [activeRealms()]),
            inArray(F.status, ['open', 'acknowledged']),
          ),
        )
        .groupBy(F.severity, F.category),
      this.db
        .select({ day: day.mapWith(Number), severity: F.severity, n: count() })
        .from(F)
        .where(and(...scope, gte(F.createdAt, from), lt(F.createdAt, until)))
        // By position: the day's expression carries a parameter, and a second
        // copy of it in GROUP BY would be a different expression to Postgres.
        .groupBy(sql`1`, F.severity),
      this.db
        .select({ n: count() })
        .from(F)
        .where(
          and(...scope, gte(F.createdAt, weekStart), lt(F.createdAt, until)),
        ),
      // A close counts by its own entry on the timeline, never by the
      // finding's last change, which a later report or note moves; and only
      // while the agent's close still stands.
      this.db
        .select({
          n: sql<number>`count(distinct ${E.findingId})`.mapWith(Number),
        })
        .from(E)
        .innerJoin(F, eq(F.id, E.findingId))
        .where(
          and(
            ...scope,
            eq(E.action, 'status'),
            eq(E.actor, 'agent'),
            sql`${E.details}->>'to' = ${'not-a-threat'}`,
            gte(E.at, weekStart),
            lt(E.at, until),
            eq(F.status, 'not-a-threat'),
            eq(F.statusBy, 'agent'),
          ),
        ),
      this.db
        .select({
          minutes: sql<
            number | null
          >`percentile_cont(0.5) within group (order by extract(epoch from (${F.acknowledgedAt} - ${F.createdAt})) / 60)`,
        })
        .from(F)
        .where(
          and(...scope, gte(F.acknowledgedAt, new Date(now - ACK_WINDOW_MS))),
        ),
    ]);
    for (const r of open) {
      out.open[r.severity] += r.n;
      out.openByCategory[r.category] =
        (out.openByCategory[r.category] ?? 0) + r.n;
    }
    for (const r of opened) {
      // The window bounds `day` to the chart's days; a zone whose clock went
      // back is guarded all the same.
      const counts = out.perDay[r.day];
      if (counts) counts[r.severity] += r.n;
    }
    out.newLastWeek = week?.n ?? 0;
    out.closedByAgentLastWeek = closed?.n ?? 0;
    const minutes = ack?.minutes;
    out.acknowledgeMedianMinutes =
      minutes === null || minutes === undefined ? null : Number(minutes);
    return out;
  }

  /** One finding whole: its latest timeline, and its evidence for one who may read the store. */
  async get(
    realmId: string,
    who: GuardianPrincipal,
    id: string,
  ): Promise<FindingDetail> {
    const owner = nodeOwnerOf(who);
    const row = await this.one(this.db, realmId, id, false, owner);
    const mayRead = hasPermission(
      resolvePrincipalPermissions(who),
      'flow-records:read',
    );
    const [evidence, evidenceCount, latest] = await Promise.all([
      mayRead
        ? this.db
            .select({
              recordId: findingEvidence.recordId,
              record: findingEvidence.record,
              addedAt: findingEvidence.addedAt,
            })
            .from(findingEvidence)
            .where(
              and(
                eq(findingEvidence.findingId, id),
                // A user's: what their own nodes recorded, never a peer's.
                owner
                  ? sql`(${findingEvidence.record}->>'nodeId')::uuid in (${ownedNodeIds(owner)})`
                  : undefined,
              ),
            )
            .orderBy(
              asc(findingEvidence.addedAt),
              asc(findingEvidence.recordId),
            )
        : null,
      mayRead
        ? null
        : this.db
            .select({ n: count() })
            .from(findingEvidence)
            .where(eq(findingEvidence.findingId, id))
            .then(([r]) => r.n),
      this.db
        .select({
          at: findingEvents.at,
          actor: findingEvents.actor,
          actorName: findingEvents.actorName,
          action: findingEvents.action,
          details: findingEvents.details,
        })
        .from(findingEvents)
        .where(eq(findingEvents.findingId, id))
        .orderBy(desc(findingEvents.at), desc(findingEvents.id))
        .limit(MAX_TIMELINE),
    ]);
    const timelineTotal =
      latest.length < MAX_TIMELINE
        ? latest.length
        : (
            await this.db
              .select({ n: count() })
              .from(findingEvents)
              .where(eq(findingEvents.findingId, id))
          )[0].n;
    return {
      ...toView(row, evidence ? evidence.length : (evidenceCount ?? 0)),
      evidence:
        evidence?.map((e) => ({
          recordId: e.recordId,
          record: e.record,
          addedAt: e.addedAt.toISOString(),
        })) ?? null,
      timeline: latest.reverse().map((e) => ({
        at: e.at.toISOString(),
        actor: e.actor,
        actorName: e.actorName,
        action: e.action,
        details: e.details,
      })),
      timelineTotal,
    };
  }

  /**
   * Deletes findings past {@link FINDING_DAYS} from their last change and
   * their latest timeline entry, and timeline entries past it from when they
   * were written; evidence past {@link EVIDENCE_DAYS}. Each step counts what
   * it deleted, whatever the others do.
   */
  async prune(): Promise<{
    findings: number;
    evidence: number;
    events: number;
  }> {
    const now = Date.now();
    const yearAgo = new Date(now - FINDING_DAYS * DAY_MS);
    const out = {
      // A report seen again on a finding closed as not a threat leaves its
      // last change, its place in the list, as a person left it; its timeline
      // entry is what keeps the finding, and the decision on it, alive.
      findings: await this.pruneStep('findings', () =>
        this.db.delete(findings).where(
          and(
            lt(findings.updatedAt, yearAgo),
            notExists(
              this.db
                .select({ one: sql`1` })
                .from(findingEvents)
                .where(
                  and(
                    eq(findingEvents.findingId, findings.id),
                    gte(findingEvents.at, yearAgo),
                  ),
                ),
            ),
          ),
        ),
      ),
      evidence: await this.pruneStep('evidence records', () =>
        this.db
          .delete(findingEvidence)
          .where(
            lt(findingEvidence.addedAt, new Date(now - EVIDENCE_DAYS * DAY_MS)),
          ),
      ),
      events: await this.pruneStep('timeline entries', () =>
        this.db.delete(findingEvents).where(lt(findingEvents.at, yearAgo)),
      ),
    };
    if (out.findings || out.evidence || out.events) {
      this.logger.log(
        `Pruned ${out.findings} finding(s), ${out.evidence} evidence record(s) and ${out.events} timeline entries past retention`,
      );
    }
    return out;
  }

  private async pruneStep(
    what: string,
    run: () => Promise<{ rowCount: number | null }>,
  ): Promise<number> {
    try {
      return (await run()).rowCount ?? 0;
    } catch (error) {
      this.logger.error(`Could not prune ${what}: ${(error as Error).message}`);
      return 0;
    }
  }

  /** The realm's finding, locked for a change; 404 when it is not the realm's. */
  private async one(
    q: Database | Transaction,
    realmId: string,
    id: string,
    lock = true,
    owner: string | null = null,
    /** Only a finding this agent (a service account's subject) reported. */
    reporter: string | null = null,
  ): Promise<FindingRow> {
    const query = q
      .select()
      .from(findings)
      .where(
        and(
          eq(findings.id, id),
          eq(findings.realmId, realmId),
          owner ? aboutOwnedOnly(owner) : undefined,
          reporter ? reportedBy(reporter) : undefined,
        ),
      )
      .limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw new NotFoundException(`No finding ${id} in this realm.`);
    return row;
  }

  /** Each node the realm's (and `owner`'s, when given), or a 400 naming the first that is not. */
  private async realmNodes(
    tx: Transaction,
    realmId: string,
    ids: string[],
    owner: string | null,
  ) {
    if (ids.length === 0) return;
    const rows = await tx
      .select({ id: nodes.id })
      .from(nodes)
      .where(
        and(
          eq(nodes.realmId, realmId),
          inArray(nodes.id, ids),
          owner ? eq(nodes.ownerSubject, owner) : undefined,
        ),
      );
    const found = new Set(rows.map((r) => r.id));
    const missing = ids.find((n) => !found.has(n));
    if (missing) {
      throw new BadRequestException(
        `Node ${missing} is not one of this realm's.`,
      );
    }
  }

  /** The records cited, each whole (of `owner`'s nodes, when given), or a 400 naming the first the store lacks. */
  private async cited(
    tx: Transaction,
    realmId: string,
    ids: number[],
    owner: string | null,
  ): Promise<CitedRecord[]> {
    const rows = await recordsById(tx, realmId, ids, owner);
    const found = new Set(rows.map((r) => Number(r.id)));
    const missing = ids.find((n) => !found.has(n));
    if (missing !== undefined) {
      throw new BadRequestException(
        `No flow record ${missing} in this realm: it may have passed the store's retention. Cite records a query returned.`,
      );
    }
    return rows;
  }

  /**
   * Refuses evidence past {@link MAX_EVIDENCE} records a finding, counting
   * only the cited records it does not hold yet.
   */
  private async roomFor(tx: Transaction, id: string, cited: CitedRecord[]) {
    if (cited.length === 0) return;
    const ids = cited.map((r) => Number(r.id));
    const [{ n, held }] = await tx
      .select({
        n: count(),
        held: sql<number>`count(*) filter (where ${inArray(findingEvidence.recordId, ids)})`.mapWith(
          Number,
        ),
      })
      .from(findingEvidence)
      .where(eq(findingEvidence.findingId, id));
    const adding = ids.length - held;
    if (adding > 0 && n + adding > MAX_EVIDENCE) {
      throw new BadRequestException(
        `A finding holds at most ${MAX_EVIDENCE} flow records, and this one has ${n}: cite fewer, the records it already holds, or a saved query instead.`,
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
      // When it is written, after any lock it waited on: the transaction's
      // start would put it before the change it waited behind.
      at: sql`clock_timestamp()`,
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
  serviceOnly(
    who,
    "Findings are reported and updated by the agent's service account; a person acknowledges, marks not a threat or resolves them.",
  );
}

function decisionOnly(who: GuardianPrincipal) {
  personOnly(
    who,
    "A finding's status is a person's decision; the agent closes a finding it judges benign with an update.",
  );
}

function unique<T>(values: T[] | undefined): T[] {
  return [...new Set(values ?? [])];
}

/**
 * Each saved query held to what the console can show and run again: at most
 * {@link MAX_QUERY_JSON} characters, and arguments its tool's route takes as
 * they are, nothing else (no `realmId`: the finding names its realm). A 400
 * names the first that is not, and why.
 */
function savedQueries(queries: SavedQueryDto[]) {
  queries.forEach((q, i) => {
    if (JSON.stringify(q.arguments).length > MAX_QUERY_JSON) {
      throw new BadRequestException(
        `A saved query's arguments are at most ${MAX_QUERY_JSON} characters as JSON.`,
      );
    }
    const problems = flowQueryProblems(q.tool, q.arguments);
    // A search or a summary of one kind takes that kind's filters alone.
    if (!problems.length && q.tool !== 'compare_flow_windows') {
      const args = q.arguments as { kind?: Kind };
      problems.push(
        ...kindProblems(
          args.kind ?? 'flows',
          q.arguments,
          q.tool === 'search_flow_records' ? 'search' : 'summary',
        ).map((p) => `a ${args.kind ?? 'flows'} query ${p}`),
      );
    }
    if (problems.length) {
      throw new BadRequestException(
        `Saved query ${i + 1} (${q.tool}) would not run again as given: ${problems.join('; ')}. Save its arguments as the tool takes them, without realmId.`,
      );
    }
    const problem = savedQueryProblem(q.tool, q.arguments);
    if (problem) {
      throw new BadRequestException(
        `Saved query ${i + 1} (${q.tool}) ${problem}.`,
      );
    }
  });
}

/**
 * A finding about `owner`'s nodes alone, and about one at least: what a
 * person whose role is user alone reads, and their agent reports on.
 */
function aboutOwnedOnly(owner: string): SQL {
  return sql`cardinality(${findings.nodeIds}) > 0 and ${findings.nodeIds} <@ array(${ownedNodeIds(owner)})`;
}

/** Findings the agent with this subject reported. */
function reportedBy(subject: string): SQL {
  return sql`exists (select 1 from ${findingEvents} where ${findingEvents.findingId} = ${findings.id} and ${findingEvents.action} = 'reported' and ${findingEvents.actorSubject} = ${subject})`;
}

/** Findings of realms still active: an archived realm's are read by naming it. */
function activeRealms(): SQL {
  return inArray(
    findings.realmId,
    sql`(select ${realms.id} from ${realms} where ${realms.status} = ${'active'})`,
  );
}

/**
 * What a report's merge leaves a finding, refused past `max` when the report
 * adds to it: a list already that long keeps what it holds.
 */
function capped<T>(had: T[], merged: T[], max: number, refusal: string): T[] {
  if (merged.length > had.length && merged.length > max) {
    throw new BadRequestException(refusal);
  }
  return merged;
}

/** A finding's saved queries, held to {@link MAX_FINDING_QUERIES}. */
function withRoom(had: SavedQuery[], merged: SavedQuery[]): SavedQuery[] {
  return capped(
    had,
    merged,
    MAX_FINDING_QUERIES,
    `A finding holds at most ${MAX_FINDING_QUERIES} saved queries, and this one has ${had.length}: cite records, or a query it already holds, instead.`,
  );
}

/** A finding's suggested steps, held to {@link MAX_FINDING_ACTIONS}. */
function withStepRoom(
  had: SuggestedAction[],
  merged: SuggestedAction[],
): SuggestedAction[] {
  return capped(
    had,
    merged,
    MAX_FINDING_ACTIONS,
    `A finding holds at most ${MAX_FINDING_ACTIONS} suggested steps, and this one has ${had.length}: suggest only steps it does not hold yet when there is room, or none.`,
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
