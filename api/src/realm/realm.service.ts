import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../database/database.module';
import { confluxes, realms } from '../database/schema';

/**
 * Realms — the virtual networks a deployment is divided into.
 *
 * A realm is a name and an address range. Every conflux belongs to exactly one
 * and consumes one address out of its range, so the realm decides both which
 * network a client is on and what it is called there.
 *
 * **Address arithmetic is Postgres's, not this service's.** The range is a
 * `cidr` column, so containment, the broadcast address and the next free host
 * are computed by the database — for both address families, without this API
 * reimplementing any of it, and with a range that has host bits set rejected at
 * write time rather than accepted and misread later.
 *
 * **A realm is a NATS subject, and the permission boundary is built on it.**
 * `realm.<id>` is the realm's own subject and `realm.<id>.conflux.<id>` is one
 * client's; a conflux is admitted with publish on the realm and on any conflux
 * in it, and subscribe on the realm and on its own subject alone. See
 * `conflux-node/conflux-node.subjects`.
 *
 * That is enforced on this deployment's own node today. At the traveller it is
 * not yet: there the user JWT is signed by a scoped key whose template
 * overrides, and the template currently grants `>`. Guardian already tags every
 * traveller-path user with its realm and its id so that template can be
 * narrowed without changing anything here — see docs/veilnet.md.
 */

export type RealmStatus = 'active' | 'archived';

export interface Realm {
  id: string;
  name: string;
  description: string;
  /** Normalised by Postgres, so it reads back canonical whatever was sent. */
  cidr: string;
  status: RealmStatus;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

const UNIQUE_VIOLATION = '23505';
const EXCLUSION_VIOLATION = '23P01';
/** Postgres raises this class for a malformed cidr literal. */
const INVALID_TEXT_REPRESENTATION = '22P02';

/**
 * Drizzle wraps driver errors, so the Postgres code is one level down.
 *
 * Checked at both levels rather than only the inner one: the wrapping is a
 * library detail, and a version that stops wrapping should not silently turn
 * every constraint violation back into a 500.
 */
function pgErrorCode(err: unknown): string | undefined {
  const direct = (err as { code?: string }).code;
  if (typeof direct === 'string') return direct;

  const cause = (err as { cause?: { code?: string } }).cause;
  return cause?.code;
}

function toRealm(row: typeof realms.$inferSelect): Realm {
  return { ...row, status: row.status as RealmStatus };
}

@Injectable()
export class RealmService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * Creates a realm.
   *
   * The range is checked for being usable at all *before* the insert: a network
   * with no room for two hosts is not a virtual network, and finding that out
   * when the second conflux fails to get an address is a much worse way to
   * learn it. Asked of Postgres rather than computed here, because "how many
   * hosts does this hold" differs by address family and the database knows.
   */
  async create(
    name: string,
    description: string,
    cidr: string,
    createdBy: string,
  ): Promise<Realm> {
    try {
      const usable = await this.db.execute<{ usable: boolean }>(sql`
        SELECT (family(${cidr}::cidr) = 4 AND masklen(${cidr}::cidr) <= 30)
            OR (family(${cidr}::cidr) = 6 AND masklen(${cidr}::cidr) <= 126)
            AS usable
      `);

      if (!usable.rows[0]?.usable) {
        throw new BadRequestException(
          `${cidr} has no room for confluxes. A realm needs at least two host addresses — /30 or larger for IPv4, /126 or larger for IPv6.`,
        );
      }

      const [row] = await this.db
        .insert(realms)
        .values({ name, description, cidr, createdBy })
        .returning();

      return toRealm(row);
    } catch (err) {
      throw this.translate(err, name, cidr);
    }
  }

  /** Newest first. Archived realms are included: they are still records. */
  async findAll(status?: RealmStatus): Promise<Realm[]> {
    const rows = await this.db
      .select()
      .from(realms)
      .where(status ? eq(realms.status, status) : undefined)
      .orderBy(desc(realms.createdAt));

    return rows.map(toRealm);
  }

  async findOne(id: string): Promise<Realm> {
    const [row] = await this.db.select().from(realms).where(eq(realms.id, id));
    if (!row) throw new NotFoundException('Realm not found');

    return toRealm(row);
  }

  /**
   * The realm a conflux may be issued into, or a refusal.
   *
   * Its own method because "exists" and "is still open for business" are
   * different questions, and every issue path needs the second one.
   */
  async findActive(id: string): Promise<Realm> {
    const realm = await this.findOne(id);
    if (realm.status !== 'active') {
      throw new ConflictException(
        `Realm "${realm.name}" is archived; no more confluxes can be issued into it`,
      );
    }

    return realm;
  }

  /**
   * Renames a realm, or edits its description.
   *
   * **The range is not editable, and there is no flag to make it so.** Every
   * address already allocated came out of it, so narrowing one would strand
   * confluxes outside their own realm, and widening one is indistinguishable
   * from making a second realm — which is the supported way to do it.
   */
  async update(
    id: string,
    patch: { name?: string; description?: string },
  ): Promise<Realm> {
    await this.findOne(id);

    try {
      const [row] = await this.db
        .update(realms)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined
            ? { description: patch.description }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(realms.id, id))
        .returning();

      return toRealm(row);
    } catch (err) {
      throw this.translate(err, patch.name ?? '', '');
    }
  }

  /**
   * Archives a realm, refusing while anything is still in it.
   *
   * Archived rather than deleted: its confluxes reference it, and their rows are
   * the record of who was admitted to what. Withdrawing a realm must not take
   * that with it.
   *
   * Archiving *does* free the name and the range for a new realm — an archived
   * realm is a record, not a reservation, and holding its range forever would
   * leak address space out of a deployment that never gets it back.
   */
  async archive(id: string): Promise<Realm> {
    const realm = await this.findOne(id);
    if (realm.status === 'archived') {
      throw new ConflictException(`Realm "${realm.name}" is already archived`);
    }

    const active = await this.db
      .select({ id: confluxes.id })
      .from(confluxes)
      .where(and(eq(confluxes.realmId, id), eq(confluxes.status, 'active')));

    if (active.length > 0) {
      throw new ConflictException(
        `Realm "${realm.name}" still has ${active.length} active conflux(es). Revoke them first — archiving would leave them connected with nothing to describe them.`,
      );
    }

    const [row] = await this.db
      .update(realms)
      .set({
        status: 'archived',
        archivedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(realms.id, id))
      .returning();

    return toRealm(row);
  }

  /**
   * Locks a realm for the duration of an address allocation.
   *
   * Two issues racing on the same realm would otherwise read the same set of
   * used addresses and pick the same free one. The unique index would catch
   * that, but as a failed request rather than as two correct ones — so the lock
   * is what makes concurrent issuing *work*, not merely stay consistent. Per
   * realm, so issuing into one never blocks another.
   *
   * Takes the transaction it must run in rather than opening its own: a lock
   * held outside the transaction that does the insert protects nothing.
   */
  async lockForAllocation(
    tx: Pick<Database, 'execute'>,
    id: string,
  ): Promise<Realm> {
    const { rows } = await tx.execute<{
      id: string;
      name: string;
      cidr: string;
      status: string;
    }>(sql`
      SELECT id, name, cidr::text AS cidr, status
        FROM ${realms} WHERE id = ${id} FOR UPDATE
    `);

    const row = rows[0];
    if (!row) throw new NotFoundException('Realm not found');
    if (row.status !== 'active') {
      throw new ConflictException(
        `Realm "${row.name}" is archived; no more confluxes can be issued into it`,
      );
    }

    // Only the three fields allocation needs are read back, so this returns the
    // shape the caller uses rather than pretending to be a full row.
    return { ...(row as unknown as Realm) };
  }

  /**
   * Turns the database's refusals into answers a caller can act on.
   *
   * Each of these is a legitimate request that lost a race with a rule, not a
   * fault — so each gets the status code that says which rule, rather than a
   * 500 that says only that something went wrong inside.
   */
  private translate(err: unknown, name: string, cidr: string): unknown {
    switch (pgErrorCode(err)) {
      case UNIQUE_VIOLATION:
        return new ConflictException(
          `An active realm named "${name}" already exists`,
        );
      case EXCLUSION_VIOLATION:
        return new ConflictException(
          `${cidr} overlaps an existing realm. Two virtual networks sharing addresses would make an address ambiguous.`,
        );
      case INVALID_TEXT_REPRESENTATION:
        return new BadRequestException(
          `"${cidr}" is not a valid network. Give the network address rather than a host inside it — 10.42.0.0/16, not 10.42.0.1/16.`,
        );
      default:
        return err;
    }
  }
}
