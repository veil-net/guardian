import {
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
  gte,
  inArray,
  isNull,
  lt,
  type SQL,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { AccountsService } from '../../accounts/accounts.service';
import { GuardianRole } from '../../auth/roles';
import { csvLine } from '../../common/files';
import { DRIZZLE, type Database } from '../../database/database.module';
import {
  accessReviewItems,
  accessReviews,
  accountEvents,
  nodes,
  pkiEvents,
  type AccessReviewItemRow,
  type AccessReviewRow,
  type ReviewDecision,
} from '../../database/schema';

/** Who acts, as the request carried them. */
export interface ReviewActor {
  subject: string;
  username: string | null;
}

export interface ReviewView {
  id: string;
  title: string;
  status: 'open' | 'closed';
  period: { from: string | null; to: string | null };
  startedBy: string;
  startedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  noIndependentReviewer: boolean;
  note: string | null;
  /** How many rows, and how many decided. */
  items: number;
  decided: number;
}

export interface ReviewItemView {
  accountId: string;
  username: string;
  role: string | null;
  enabled: boolean;
  pending: string[];
  federated: boolean;
  protected: string | null;
  machines: number;
  certificates: number;
  accessChanges: number;
  lastSignInAt: string | null;
  decision: ReviewDecision | null;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
}

export interface ReviewDetail extends ReviewView {
  rows: ReviewItemView[];
}

/**
 * Access reviews: every account as it stood when a review began, and what a
 * reviewer decided for each -- keep, change or remove.
 *
 * **Separation of duties.** Nobody decides their own row. An admin's row, and
 * closing the review, are for an admin other than the one who started it.
 * Where there is no other enabled admin, the one who started it closes it
 * with their own row undecided, and the review says so
 * (`noIndependentReviewer`): honest evidence rather than a review that can
 * never end. Starting, deciding and closing are admin.
 *
 * **A decision changes nothing.** Removing or re-roling someone is done in
 * People, and recorded there as an account change; the review records that it
 * was decided, by whom and when.
 */
@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly accounts: AccountsService,
  ) {}

  async start(
    body: { title?: string; from?: Date; to?: Date },
    actor: ReviewActor,
  ): Promise<ReviewDetail> {
    const { accounts } = await this.accounts.list(actor.subject);
    const ids = accounts.map((a) => a.id);
    const [machines, certificates, changes] = await Promise.all([
      this.countBy(nodes.issuedBy, ids),
      this.countBy(pkiEvents.actorSubject, ids, [
        eq(pkiEvents.action, 'issued'),
        ...period(pkiEvents.at, body),
      ]),
      this.countBy(
        accountEvents.targetSubject,
        ids,
        period(accountEvents.at, body),
      ),
    ]);

    const review = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(accessReviews)
        .values({
          title:
            body.title?.trim() ||
            `Access review ${new Date().toISOString().slice(0, 10)}`,
          periodFrom: body.from ?? null,
          periodTo: body.to ?? null,
          startedBySubject: actor.subject,
          startedByUsername: actor.username,
        })
        .returning();
      if (accounts.length) {
        await tx.insert(accessReviewItems).values(
          accounts.map((a) => ({
            reviewId: row.id,
            accountSubject: a.id,
            username: a.username,
            role: a.role,
            enabled: a.enabled,
            pending: a.pending,
            federated: a.federated,
            protected: a.protected,
            machines: machines.get(a.id) ?? 0,
            certificates: certificates.get(a.id) ?? 0,
            accessChanges: changes.get(a.id) ?? 0,
            lastSignInAt: a.lastSignInAt ? new Date(a.lastSignInAt) : null,
          })),
        );
      }
      return row;
    });
    this.logger.log(
      `Access review ${review.id} started by ${actor.username ?? actor.subject}: ${accounts.length} accounts`,
    );
    return this.detail(review.id);
  }

  async list(): Promise<ReviewView[]> {
    const rows = await this.db
      .select()
      .from(accessReviews)
      .orderBy(desc(accessReviews.startedAt), desc(accessReviews.id));
    const tallies = await this.tallies(rows.map((r) => r.id));
    return rows.map((r) => toView(r, tallies.get(r.id)));
  }

  async detail(id: string): Promise<ReviewDetail> {
    const review = await this.review(id);
    const items = await this.db
      .select()
      .from(accessReviewItems)
      .where(eq(accessReviewItems.reviewId, id))
      .orderBy(asc(accessReviewItems.username));
    return {
      ...toView(review, {
        items: items.length,
        decided: items.filter((i) => i.decision).length,
      }),
      rows: items.map(toItemView),
    };
  }

  async decide(
    id: string,
    accountId: string,
    body: { decision: ReviewDecision; note?: string },
    actor: ReviewActor,
  ): Promise<ReviewItemView> {
    const review = await this.review(id);
    if (review.status !== 'open') {
      throw new ConflictException('That review is closed.');
    }
    const [item] = await this.db
      .select()
      .from(accessReviewItems)
      .where(
        and(
          eq(accessReviewItems.reviewId, id),
          eq(accessReviewItems.accountSubject, accountId),
        ),
      );
    if (!item) {
      throw new NotFoundException('That account is not in this review.');
    }
    const refused = refusalToDecide(
      item,
      actor,
      review.startedBySubject,
      await this.otherAdmins(review),
    );
    if (refused) throw new ConflictException(refused);
    const [updated] = await this.db
      .update(accessReviewItems)
      .set({
        decision: body.decision,
        note: body.note?.trim() || null,
        decidedBySubject: actor.subject,
        decidedByUsername: actor.username,
        decidedAt: new Date(),
      })
      .where(eq(accessReviewItems.id, item.id))
      .returning();
    return toItemView(updated);
  }

  async close(
    id: string,
    body: { note?: string },
    actor: ReviewActor,
  ): Promise<ReviewDetail> {
    const review = await this.review(id);
    if (review.status !== 'open') {
      throw new ConflictException('That review is already closed.');
    }
    const { refused, alone } = closing(
      actor,
      review.startedBySubject,
      await this.otherAdmins(review),
    );
    if (refused) throw new ConflictException(refused);
    // Every row decided -- but the closing admin's own, when no other admin
    // could decide it: that one stays open, and the review says so.
    const undecided = await this.db
      .select({ subject: accessReviewItems.accountSubject })
      .from(accessReviewItems)
      .where(
        and(
          eq(accessReviewItems.reviewId, id),
          isNull(accessReviewItems.decision),
        ),
      );
    const open = undecided.filter(
      (u) => !(alone && u.subject === actor.subject),
    ).length;
    if (open > 0) {
      throw new ConflictException(
        `${open} account${open === 1 ? ' is' : 's are'} still to be decided.`,
      );
    }
    await this.db
      .update(accessReviews)
      .set({
        status: 'closed',
        closedBySubject: actor.subject,
        closedByUsername: actor.username,
        closedAt: new Date(),
        noIndependentReviewer: alone,
        note: body.note?.trim() || null,
      })
      .where(and(eq(accessReviews.id, id), eq(accessReviews.status, 'open')));
    this.logger.log(
      `Access review ${id} closed by ${actor.username ?? actor.subject}` +
        (alone ? ', with no independent reviewer' : ''),
    );
    return this.detail(id);
  }

  /** A review as CSV: one line per account, with its decision. */
  async csv(id: string): Promise<{ review: ReviewDetail; body: string }> {
    const review = await this.detail(id);
    const lines = [
      csvLine([
        'username',
        'role',
        'enabled',
        'pending',
        'federated',
        'protected',
        'machines',
        'certificates_in_period',
        'access_changes_in_period',
        'last_sign_in_at',
        'decision',
        'decided_by',
        'decided_at',
        'note',
      ]),
      ...review.rows.map((r) =>
        csvLine([
          r.username,
          r.role,
          String(r.enabled),
          r.pending.join(' '),
          String(r.federated),
          r.protected,
          r.machines,
          r.certificates,
          r.accessChanges,
          r.lastSignInAt,
          r.decision,
          r.decidedBy,
          r.decidedAt,
          r.note,
        ]),
      ),
    ];
    return { review, body: lines.join('') };
  }

  /** The latest review closed in a period: what an evidence pack carries. */
  async latestClosed(range: {
    from?: Date;
    to?: Date;
  }): Promise<string | null> {
    const [row] = await this.db
      .select({ id: accessReviews.id })
      .from(accessReviews)
      .where(
        and(
          eq(accessReviews.status, 'closed'),
          ...period(accessReviews.closedAt, range),
        ),
      )
      .orderBy(desc(accessReviews.closedAt))
      .limit(1);
    return row?.id ?? null;
  }

  private async review(id: string): Promise<AccessReviewRow> {
    const [row] = await this.db
      .select()
      .from(accessReviews)
      .where(eq(accessReviews.id, id));
    if (!row) throw new NotFoundException('There is no such access review.');
    return row;
  }

  /** Whether an enabled admin other than the one who started the review exists, as the review saw them. */
  private async otherAdmins(review: AccessReviewRow): Promise<boolean> {
    const rows = await this.db
      .select({ id: accessReviewItems.id })
      .from(accessReviewItems)
      .where(
        and(
          eq(accessReviewItems.reviewId, review.id),
          eq(accessReviewItems.role, GuardianRole.Admin),
          eq(accessReviewItems.enabled, true),
        ),
      );
    // The starter's own row is among them when they are an admin, which they are.
    return rows.length > 1;
  }

  private async countBy(
    column: AnyPgColumn,
    ids: string[],
    where: SQL[] = [],
  ): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.db
      .select({ who: column, n: count() })
      .from(column.table)
      .where(and(inArray(column, ids), ...where))
      .groupBy(column);
    return new Map(rows.map((r) => [r.who as string, r.n]));
  }

  private async tallies(ids: string[]) {
    if (!ids.length)
      return new Map<string, { items: number; decided: number }>();
    const rows = await this.db
      .select({
        review: accessReviewItems.reviewId,
        decision: accessReviewItems.decision,
      })
      .from(accessReviewItems)
      .where(inArray(accessReviewItems.reviewId, ids));
    const out = new Map<string, { items: number; decided: number }>();
    for (const r of rows) {
      const t = out.get(r.review) ?? { items: 0, decided: 0 };
      t.items++;
      if (r.decision) t.decided++;
      out.set(r.review, t);
    }
    return out;
  }
}

/**
 * Why `actor` may not decide `item`'s row, or null when they may: nobody
 * decides their own, and an admin's is for an admin other than the one who
 * started the review -- unless there is no other.
 */
export function refusalToDecide(
  item: { accountSubject: string; username: string; role: string | null },
  actor: ReviewActor,
  startedBy: string,
  otherAdmins: boolean,
): string | null {
  if (item.accountSubject === actor.subject) {
    return 'That is your own account: another admin reviews it.';
  }
  if (
    item.role === GuardianRole.Admin &&
    actor.subject === startedBy &&
    otherAdmins
  ) {
    return `${item.username} is an admin: an admin other than the one who started the review decides it.`;
  }
  return null;
}

/**
 * Whether `actor` may close the review: an admin other than the one who
 * started it, or that one when there is no other -- and then it says so.
 */
export function closing(
  actor: ReviewActor,
  startedBy: string,
  otherAdmins: boolean,
): { refused: string | null; alone: boolean } {
  if (actor.subject !== startedBy) return { refused: null, alone: false };
  if (otherAdmins) {
    return {
      refused: 'An admin other than the one who started the review closes it.',
      alone: false,
    };
  }
  return { refused: null, alone: true };
}

function period(at: AnyPgColumn, q: { from?: Date; to?: Date }): SQL[] {
  const where: SQL[] = [];
  if (q.from) where.push(gte(at, q.from));
  if (q.to) where.push(lt(at, q.to));
  return where;
}

function toView(r: AccessReviewRow, t = { items: 0, decided: 0 }): ReviewView {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    period: {
      from: r.periodFrom?.toISOString() ?? null,
      to: r.periodTo?.toISOString() ?? null,
    },
    startedBy: r.startedByUsername ?? r.startedBySubject,
    startedAt: r.startedAt.toISOString(),
    closedBy: r.closedByUsername ?? r.closedBySubject,
    closedAt: r.closedAt?.toISOString() ?? null,
    noIndependentReviewer: r.noIndependentReviewer,
    note: r.note,
    items: t.items,
    decided: t.decided,
  };
}

function toItemView(i: AccessReviewItemRow): ReviewItemView {
  return {
    accountId: i.accountSubject,
    username: i.username,
    role: i.role,
    enabled: i.enabled,
    pending: i.pending,
    federated: i.federated,
    protected: i.protected,
    machines: i.machines,
    certificates: i.certificates,
    accessChanges: i.accessChanges,
    lastSignInAt: i.lastSignInAt?.toISOString() ?? null,
    decision: i.decision,
    decidedBy: i.decidedByUsername ?? i.decidedBySubject,
    decidedAt: i.decidedAt?.toISOString() ?? null,
    note: i.note,
  };
}
