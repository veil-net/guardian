import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { AccountsService } from '../../accounts/accounts.service';
import {
  EXTERNAL_AUDITOR,
  isUserOnlyRole,
  onTheLadder,
  type GuardianPrincipal,
} from '../../auth/roles';
import type { Actor } from '../../common/actor';
import type { Transaction } from '../../common/csv';
import { checkPeriod } from '../../common/paging';
import {
  DRIZZLE,
  heldOpen,
  type Database,
} from '../../database/database.module';
import {
  auditMembers,
  auditRequestComments,
  auditRequests,
  audits,
  type AuditRequestRow,
  type AuditRow,
} from '../../database/schema';
import { type EvidenceItem, type Framework } from '../catalogue';
import {
  EvidenceService,
  type EvidenceOutput,
} from '../evidence/evidence.service';
import { PackService } from '../evidence/pack.service';

export interface AuditView {
  id: string;
  name: string;
  frameworks: string[];
  period: { from: string; to: string };
  status: 'open' | 'closed';
  createdBy: string;
  createdAt: string;
  closedBy: string | null;
  closedAt: string | null;
}

export interface RequestView {
  id: string;
  title: string;
  body: string;
  raisedBy: string;
  raisedAt: string;
  status: AuditRequestRow['status'];
  answer: string | null;
  evidence: string[];
  answeredBy: string | null;
  answeredAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  comments: { at: string; author: string; body: string }[];
}

/** An audit's requests, how many stand at each status. */
export type RequestCounts = Record<AuditRequestRow['status'], number>;

/**
 * An audit as the list has it: who is admitted now and how many were removed,
 * and its requests counted by status, so the list says how each stands
 * without a read of each audit. Named apart from the detail's `members` and
 * `requests`, which are the rows themselves.
 */
export interface AuditSummary extends AuditView {
  /** The current members' usernames, in the order they were admitted. */
  admitted: string[];
  removed: number;
  requestCounts: RequestCounts;
}

export interface AuditDetail extends AuditView {
  members: {
    subject: string;
    username: string;
    addedBy: string;
    addedAt: string;
    removedBy: string | null;
    removedAt: string | null;
  }[];
  requests: RequestView[];
}

/** Whether the principal holds an internal role above user (admin, manager, or auditor). */
const internal = (user: GuardianPrincipal) =>
  onTheLadder(user.roles) && !isUserOnlyRole(user.roles);
const who = (user: GuardianPrincipal) => user.username ?? user.subject;

/** Every write's refusal once the audit is closed. */
const CLOSED = 'This audit is closed.';

/**
 * Audits an outside auditor works in. An admin opens one -- its frameworks
 * and period -- and admits accounts holding `guardian-external-auditor`.
 *
 * **Access needs both** the Keycloak role and a current membership: an
 * external auditor sees the audits they are in, and gets 404 for any other,
 * so they cannot learn what else exists. Everyone at auditor and above reads
 * every audit. Evidence and packs read through an audit are always for its
 * period and frameworks, whatever is asked.
 *
 * Members raise requests and accept or reject the answers; managers and
 * above answer, pointing at evidence; both comment. A closed audit is read,
 * not written: every write holds the audit open until it commits
 * (`whileOpen`), so a close that lands after the write's own check refuses
 * it, or waits for it. Membership and comments only grow.
 */
@Injectable()
export class WorkspaceService {
  private readonly logger = new Logger(WorkspaceService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
    private readonly evidence: EvidenceService,
    private readonly packs: PackService,
  ) {}

  /** The audit, as the list has it: nobody admitted yet, and nothing raised. */
  async create(
    body: { name: string; frameworks: Framework['id'][]; from: Date; to: Date },
    user: GuardianPrincipal,
  ): Promise<AuditSummary> {
    checkPeriod(body);
    const [row] = await this.db
      .insert(audits)
      .values({
        name: body.name,
        frameworks: body.frameworks,
        periodFrom: body.from,
        periodTo: body.to,
        createdBySubject: user.subject,
        createdByUsername: user.username ?? null,
      })
      .returning();
    this.logger.log(`Audit ${row.id} opened by ${who(user)}`);
    return { ...toView(row), ...untallied() };
  }

  /**
   * Every audit, or an outside auditor's own, each with its tallies. An
   * outside auditor's are only of the audits it is in, and no more than each
   * one's detail already shows it: every member, removed or not, and every
   * request.
   */
  async list(user: GuardianPrincipal): Promise<AuditSummary[]> {
    const rows = await this.readable(user);
    const tallies = await this.tallies(rows.map((r) => r.id));
    return rows.map((r) => ({ ...toView(r), ...tallies.get(r.id)! }));
  }

  async detail(id: string, user: GuardianPrincipal): Promise<AuditDetail> {
    const audit = await this.access(id, user);
    const [members, requests] = await Promise.all([
      this.db
        .select()
        .from(auditMembers)
        .where(eq(auditMembers.auditId, id))
        .orderBy(asc(auditMembers.addedAt)),
      this.requests(id),
    ]);
    return {
      ...toView(audit),
      members: members.map((m) => ({
        subject: m.subject,
        username: m.username,
        addedBy: m.addedByUsername ?? m.addedBySubject,
        addedAt: m.addedAt.toISOString(),
        removedBy: m.removedByUsername ?? m.removedBySubject,
        removedAt: m.removedAt?.toISOString() ?? null,
      })),
      requests,
    };
  }

  async addMember(
    id: string,
    accountId: string,
    user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    const audit = await this.writable(id, user);
    // 404 for an account that is not one, as it was absent from the list.
    const account = await this.accounts.one(accountId, user.subject);
    if (!account.enabled)
      throw new BadRequestException(`${account.username} is disabled.`);
    if (!account.externalAuditor) {
      throw new BadRequestException(
        `${account.username} does not hold the ${EXTERNAL_AUDITOR} role. Grant it in Keycloak first.`,
      );
    }
    // An audit's own auditors are outside it: one who also holds a role of the
    // ladder could answer a request and accept the answer.
    if (account.role !== null) {
      throw new BadRequestException(
        `${account.username} also holds ${account.role}. An external auditor cannot hold a guardian role.`,
      );
    }
    const inserted = await this.whileOpen(audit.id, (tx) =>
      tx
        .insert(auditMembers)
        .values({
          auditId: audit.id,
          subject: account.id,
          username: account.username,
          addedBySubject: user.subject,
          addedByUsername: user.username ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: auditMembers.id }),
    );
    if (!inserted.length)
      throw new ConflictException(
        `${account.username} is already a member of this audit.`,
      );
    this.logger.log(
      `${account.username} admitted to audit ${id} by ${who(user)}`,
    );
    return this.detail(id, user);
  }

  async removeMember(
    id: string,
    subject: string,
    user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    await this.writable(id, user);
    const removed = await this.whileOpen(id, (tx) =>
      tx
        .update(auditMembers)
        .set({
          removedAt: new Date(),
          removedBySubject: user.subject,
          removedByUsername: user.username ?? null,
        })
        .where(
          and(
            eq(auditMembers.auditId, id),
            eq(auditMembers.subject, subject),
            isNull(auditMembers.removedAt),
          ),
        )
        .returning({ id: auditMembers.id }),
    );
    if (!removed.length)
      throw new NotFoundException('This account is not a member of the audit.');
    return this.detail(id, user);
  }

  async close(id: string, user: GuardianPrincipal): Promise<AuditDetail> {
    await this.writable(id, user);
    // Only while it is open, in the same statement: a second close landing
    // between the check above and this write is refused, not stamped again.
    const [closed] = await this.db
      .update(audits)
      .set({
        status: 'closed',
        closedAt: new Date(),
        closedBySubject: user.subject,
        closedByUsername: user.username ?? null,
      })
      .where(and(eq(audits.id, id), eq(audits.status, 'open')))
      .returning({ id: audits.id });
    if (!closed) throw new ConflictException(CLOSED);
    return this.detail(id, user);
  }

  async raise(
    id: string,
    body: { title: string; body: string },
    user: GuardianPrincipal,
  ): Promise<RequestView> {
    await this.writable(id, user, { memberOnly: true });
    const [row] = await this.whileOpen(
      id,
      (tx) =>
        tx
          .insert(auditRequests)
          .values({
            auditId: id,
            title: body.title,
            body: body.body,
            raisedBySubject: user.subject,
            raisedByUsername: user.username ?? null,
          })
          .returning(),
      user.subject,
    );
    return toRequestView(row, []);
  }

  async comment(
    id: string,
    requestId: string,
    body: string,
    user: GuardianPrincipal,
  ): Promise<RequestView> {
    await this.writable(id, user);
    // A comment changes nothing of the request: answered as it was read.
    const request = await this.request(id, requestId);
    await this.whileOpen(
      id,
      (tx) =>
        tx.insert(auditRequestComments).values({
          requestId,
          authorSubject: user.subject,
          authorUsername: user.username ?? null,
          body,
        }),
      internal(user) ? undefined : user.subject,
    );
    return this.commented(request);
  }

  async answer(
    id: string,
    requestId: string,
    body: { answer: string; evidence: string[] },
    user: GuardianPrincipal,
  ): Promise<RequestView> {
    const audit = await this.writable(id, user);
    const allowed = itemsOf(audit);
    const outside = body.evidence.filter((e) => !allowed.has(e));
    if (outside.length)
      throw new BadRequestException(
        `This audit's frameworks do not include the evidence item ${outside.join(', ')}.`,
      );
    const request = await this.request(id, requestId);
    if (request.status === 'accepted')
      throw new ConflictException(
        'This request has been accepted and can no longer be answered.',
      );
    // The request as it was read, and nothing since: a second answer or a
    // decision landing between the read and this write refuses this one.
    // What it replaces is kept in the request's comments, which only grow.
    const replaced = await this.whileOpen(
      id,
      async (tx) => {
        const [row] = await tx
          .update(auditRequests)
          .set({
            status: 'answered',
            answer: body.answer,
            evidence: body.evidence,
            answeredAt: new Date(),
            answeredBySubject: user.subject,
            answeredByUsername: user.username ?? null,
            decidedAt: null,
            decidedBySubject: null,
            decidedByUsername: null,
          })
          .where(
            and(
              eq(auditRequests.id, requestId),
              eq(auditRequests.status, request.status),
              request.answeredAt
                ? eq(auditRequests.answeredAt, request.answeredAt)
                : isNull(auditRequests.answeredAt),
            ),
          )
          .returning();
        if (!row) return null;
        if (request.answer !== null) {
          await tx.insert(auditRequestComments).values({
            requestId,
            authorSubject: user.subject,
            authorUsername: user.username ?? null,
            body: superseded(request),
          });
        }
        return row;
      },
      internal(user) ? undefined : user.subject,
    );
    if (!replaced)
      throw new ConflictException(
        'This request has changed since it was loaded. Reload it and try again.',
      );
    return this.commented(replaced);
  }

  async decide(
    id: string,
    requestId: string,
    decision: 'accepted' | 'rejected',
    user: GuardianPrincipal,
  ): Promise<RequestView> {
    await this.writable(id, user, { memberOnly: true });
    const request = await this.request(id, requestId);
    if (request.status !== 'answered')
      throw new ConflictException(
        'Only an answered request can be accepted or rejected.',
      );
    if (request.answeredBySubject === user.subject)
      throw new ConflictException(
        'You answered this request. Another auditor on the audit must accept or reject it.',
      );
    // The answer that was read, not one that replaced it since.
    const [row] = await this.whileOpen(
      id,
      (tx) =>
        tx
          .update(auditRequests)
          .set({
            status: decision,
            decidedAt: new Date(),
            decidedBySubject: user.subject,
            decidedByUsername: user.username ?? null,
          })
          .where(
            and(
              eq(auditRequests.id, requestId),
              eq(auditRequests.status, 'answered'),
              eq(auditRequests.answeredAt, request.answeredAt!),
            ),
          )
          .returning(),
      user.subject,
    );
    if (!row)
      throw new ConflictException(
        'This answer has changed since it was loaded. Reload it and try again.',
      );
    return this.commented(row);
  }

  /**
   * The evidence items the audit's frameworks call on, as the catalogue names
   * and describes them: what its auditors may read through it, and what an
   * answer may cite. Whether this guardian makes each one is left out: that
   * is how the deployment is set up, not the audit, and an item it does not
   * make says so when it is read.
   */
  async evidenceItems(
    id: string,
    user: GuardianPrincipal,
  ): Promise<EvidenceItem[]> {
    const allowed = itemsOf(await this.access(id, user));
    return this.evidence
      .items()
      .filter((e) => allowed.has(e.id))
      .map(({ id, name, kind, description }) => ({
        id,
        name,
        kind,
        description,
      }));
  }

  /**
   * One evidence item for the audit's period, and only one its frameworks call
   * on: an outside auditor on a CPS 230 audit reads nothing of who signed in.
   * Recorded.
   */
  async evidenceItem(
    id: string,
    item: string,
    user: GuardianPrincipal,
    actor: Actor,
  ): Promise<{ audit: AuditRow; output: EvidenceOutput }> {
    const audit = await this.access(id, user);
    if (!itemsOf(audit).has(item))
      throw new NotFoundException(
        `This audit's frameworks do not include the evidence item ${item}.`,
      );
    const q = { from: audit.periodFrom, to: audit.periodTo, realmIds: [] };
    return { audit, output: await this.packs.download(item, q, actor) };
  }

  /** A pack for the audit's frameworks and period. */
  async pack(
    id: string,
    user: GuardianPrincipal,
    actor: Actor,
  ): Promise<{ audit: AuditRow; stream: Readable }> {
    const audit = await this.access(id, user);
    const { stream } = await this.packs.build(
      { from: audit.periodFrom, to: audit.periodTo, realmIds: [] },
      audit.frameworks as Framework['id'][],
      actor,
    );
    return { audit, stream };
  }

  // --- access --------------------------------------------------------------

  /** The audits the principal may read, newest first: every one, or those it is a current member of. */
  private async readable(user: GuardianPrincipal): Promise<AuditRow[]> {
    return this.db
      .select()
      .from(audits)
      .where(internal(user) ? undefined : this.memberNow(user))
      .orderBy(desc(audits.createdAt));
  }

  /** The audit, if the principal may read it, in one read; 404 to anyone else. */
  async access(id: string, user: GuardianPrincipal): Promise<AuditRow> {
    const outside = !internal(user);
    if (!outside || user.roles.includes(EXTERNAL_AUDITOR)) {
      const [audit] = await this.db
        .select()
        .from(audits)
        .where(
          and(eq(audits.id, id), outside ? this.memberNow(user) : undefined),
        );
      if (audit) return audit;
    }
    throw new NotFoundException('Audit not found.');
  }

  /** The audit, open, for a write; `memberOnly` for what only its auditors do. */
  private async writable(
    id: string,
    user: GuardianPrincipal,
    { memberOnly = false } = {},
  ): Promise<AuditRow> {
    const audit = await this.access(id, user);
    // An outside auditor's access was its current membership; only someone
    // let in by a ladder role is asked again.
    if (memberOnly && internal(user) && !(await this.isMember(id, user))) {
      throw new ConflictException(
        "Only the audit's external auditors can do this.",
      );
    }
    if (audit.status !== 'open') throw new ConflictException(CLOSED);
    return audit;
  }

  /** On a read of `audits`: the principal is one of each audit's current members. */
  private memberNow(user: GuardianPrincipal): SQL {
    return exists(
      this.db
        .select({ id: auditMembers.id })
        .from(auditMembers)
        .where(
          and(
            eq(auditMembers.auditId, audits.id),
            eq(auditMembers.subject, user.subject),
            isNull(auditMembers.removedAt),
          ),
        ),
    );
  }

  /**
   * A write to an open audit, in a transaction that holds the audit open
   * (`FOR SHARE`) until it commits: a close that came first refuses it, and
   * one that lands while it is under way waits for it, since closing takes
   * the audit's row for update. When `memberSubject` is given (an external
   * auditor or a member-only write), also locks that caller's active
   * `audit_members` row `FOR SHARE` and refuses if removed, serializing
   * against `removeMember()`. `writable` read it open; a close or removal
   * landing since is seen here. Every statement `write` makes is in it, so
   * nothing of a write lands after the audit closed or the member was removed.
   */
  private whileOpen<T>(
    id: string,
    write: (tx: Transaction) => Promise<T>,
    memberSubject?: string,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      if (!(await heldOpen(tx, audits, id)))
        throw new ConflictException(CLOSED);
      if (memberSubject) {
        const [member] = await tx
          .select({ id: auditMembers.id })
          .from(auditMembers)
          .where(
            and(
              eq(auditMembers.auditId, id),
              eq(auditMembers.subject, memberSubject),
              isNull(auditMembers.removedAt),
            ),
          )
          .for('share');
        if (!member) throw new NotFoundException('Audit not found.');
      }
      return write(tx);
    });
  }

  private async isMember(
    id: string,
    user: GuardianPrincipal,
  ): Promise<boolean> {
    if (!user.roles.includes(EXTERNAL_AUDITOR)) return false;
    const [row] = await this.db
      .select({ id: auditMembers.id })
      .from(auditMembers)
      .where(
        and(
          eq(auditMembers.auditId, id),
          eq(auditMembers.subject, user.subject),
          isNull(auditMembers.removedAt),
        ),
      );
    return !!row;
  }

  private async request(
    auditId: string,
    requestId: string,
  ): Promise<AuditRequestRow> {
    const [row] = await this.db
      .select()
      .from(auditRequests)
      .where(
        and(
          eq(auditRequests.id, requestId),
          eq(auditRequests.auditId, auditId),
        ),
      );
    if (!row) throw new NotFoundException('Request not found in this audit.');
    return row;
  }

  /**
   * One request, as a write read or wrote it, as the detail shows it: it and
   * its comments, nothing else of the audit's.
   */
  private async commented(request: AuditRequestRow): Promise<RequestView> {
    return (await this.withComments([request]))[0];
  }

  /** Each audit's members and requests, counted for the list. */
  private async tallies(ids: string[]): Promise<Map<string, Tally>> {
    if (!ids.length) return new Map();
    // Counted by the database, a row an audit and a row a status, not a row a
    // member or a request: who is admitted now and how many were removed, and
    // how many requests stand at each status.
    const [members, requests] = await Promise.all([
      this.db
        .select({
          audit: auditMembers.auditId,
          admitted: ADMITTED_NOW,
          removed: count(auditMembers.removedAt),
        })
        .from(auditMembers)
        .where(inArray(auditMembers.auditId, ids))
        .groupBy(auditMembers.auditId),
      this.db
        .select({
          audit: auditRequests.auditId,
          status: auditRequests.status,
          n: count(),
        })
        .from(auditRequests)
        .where(inArray(auditRequests.auditId, ids))
        .groupBy(auditRequests.auditId, auditRequests.status),
    ]);
    const tallies = new Map(ids.map((id) => [id, untallied()]));
    for (const m of members)
      Object.assign(tallies.get(m.audit)!, {
        admitted: m.admitted,
        removed: m.removed,
      });
    for (const r of requests)
      tallies.get(r.audit)!.requestCounts[r.status] = r.n;
    return tallies;
  }

  /** The audit's requests with their comments, newest first. */
  private async requests(auditId: string): Promise<RequestView[]> {
    return this.withComments(
      await this.db
        .select()
        .from(auditRequests)
        .where(eq(auditRequests.auditId, auditId))
        .orderBy(desc(auditRequests.raisedAt)),
    );
  }

  /** Requests with their comments, oldest first, in one read for them all. */
  private async withComments(rows: AuditRequestRow[]): Promise<RequestView[]> {
    if (!rows.length) return [];
    const comments = await this.db
      .select()
      .from(auditRequestComments)
      .where(
        inArray(
          auditRequestComments.requestId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(auditRequestComments.at));
    const byRequest = new Map<string, (typeof comments)[number][]>();
    for (const c of comments) {
      const list = byRequest.get(c.requestId);
      if (list) list.push(c);
      else byRequest.set(c.requestId, [c]);
    }
    return rows.map((r) => toRequestView(r, byRequest.get(r.id) ?? []));
  }
}

/** What the list counts of an audit beside the audit itself. */
type Tally = Pick<AuditSummary, 'admitted' | 'removed' | 'requestCounts'>;

/**
 * An audit's current members' usernames, in the order they were admitted, as
 * a grouped read aggregates them: none, for an audit whose members were all
 * removed.
 */
const ADMITTED_NOW = sql<string[]>`coalesce(
  array_agg(${auditMembers.username} order by ${auditMembers.addedAt})
    filter (where ${auditMembers.removedAt} is null),
  '{}'
)`;

/** An audit with nobody admitted and nothing raised. */
const untallied = (): Tally => ({
  admitted: [],
  removed: 0,
  requestCounts: { open: 0, answered: 0, accepted: 0, rejected: 0 },
});

/** The evidence items an audit's frameworks call on: what it may read, and cite. */
function itemsOf(audit: AuditRow): Set<string> {
  return new Set(PackService.itemsFor(audit.frameworks as Framework['id'][]));
}

/** What an answer replaced, for the request's comments: said, by whom, citing what, and how it was decided. */
function superseded(r: AuditRequestRow): string {
  const by =
    r.answeredByUsername ?? r.answeredBySubject ?? 'an unknown account';
  const cited = r.evidence.length ? r.evidence.join(', ') : 'no evidence';
  const decided =
    r.decidedAt && (r.status === 'rejected' || r.status === 'accepted')
      ? ` It was ${r.status} by ${r.decidedByUsername ?? r.decidedBySubject} on ${r.decidedAt.toISOString()}.`
      : '';
  return `Answer replaced. Previous answer by ${by} on ${r.answeredAt?.toISOString() ?? 'an unknown date'}, citing ${cited}: ${r.answer}${decided}`;
}

function toView(r: AuditRow): AuditView {
  return {
    id: r.id,
    name: r.name,
    frameworks: r.frameworks,
    period: { from: r.periodFrom.toISOString(), to: r.periodTo.toISOString() },
    status: r.status,
    createdBy: r.createdByUsername ?? r.createdBySubject,
    createdAt: r.createdAt.toISOString(),
    closedBy: r.closedByUsername ?? r.closedBySubject,
    closedAt: r.closedAt?.toISOString() ?? null,
  };
}

function toRequestView(
  r: AuditRequestRow,
  comments: {
    at: Date;
    authorUsername: string | null;
    authorSubject: string;
    body: string;
  }[],
): RequestView {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    raisedBy: r.raisedByUsername ?? r.raisedBySubject,
    raisedAt: r.raisedAt.toISOString(),
    status: r.status,
    answer: r.answer,
    evidence: r.evidence,
    answeredBy: r.answeredByUsername ?? r.answeredBySubject,
    answeredAt: r.answeredAt?.toISOString() ?? null,
    decidedBy: r.decidedByUsername ?? r.decidedBySubject,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    comments: comments.map((c) => ({
      at: c.at.toISOString(),
      author: c.authorUsername ?? c.authorSubject,
      body: c.body,
    })),
  };
}
