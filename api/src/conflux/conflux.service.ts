import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Database } from '../database/database.module';
import { confluxNodes, confluxes } from '../database/schema';
import { RealmService, type Realm } from '../realm/realm.service';

/**
 * Confluxes — **one address each**, run by one or more nodes.
 *
 * The split mirrors the traveller's one level up: a guardian is a NATS account
 * run by many guardian nodes, and a conflux is an address run by many conflux
 * nodes. In both cases the upper record is the identity and the lower ones are
 * the machines holding it, each revocable without touching the others.
 *
 * So **this service issues no credential**. It allocates an address out of a
 * realm and names it; `ConfluxNodeService` issues the machines. That is the
 * whole of the division, and it is why a conflux can be created long before any
 * machine exists to run it.
 */

export type ConfluxStatus = 'active' | 'revoked';

export interface Conflux {
  id: string;
  realmId: string;
  name: string;
  description: string;
  /** The address it holds in its realm. Kept after revocation, as a record. */
  address: string;
  status: ConfluxStatus;
  issuedBy: string;
  issuedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
}

/**
 * `host(address)` rather than the column, so an address reads back as
 * `10.42.0.1` rather than `10.42.0.1/32`. The mask belongs to the realm, and
 * repeating it per row invites a client to believe its own is meaningful.
 */
const ADDRESS = sql<string>`host(${confluxes.address})`.as('address');

const UNIQUE_VIOLATION = '23505';

/** Drizzle wraps driver errors, so the Postgres code may be one level down. */
function pgErrorCode(err: unknown): string | undefined {
  const direct = (err as { code?: string }).code;
  if (typeof direct === 'string') return direct;

  return (err as { cause?: { code?: string } }).cause?.code;
}

const selection = {
  id: confluxes.id,
  realmId: confluxes.realmId,
  name: confluxes.name,
  description: confluxes.description,
  address: ADDRESS,
  status: confluxes.status,
  issuedBy: confluxes.issuedBy,
  issuedAt: confluxes.issuedAt,
  revokedBy: confluxes.revokedBy,
  revokedAt: confluxes.revokedAt,
};

function toConflux(row: Record<string, unknown>): Conflux {
  return { ...(row as unknown as Conflux) };
}

@Injectable()
export class ConfluxService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realms: RealmService,
  ) {}

  /**
   * Creates a conflux, allocating it the lowest free address in the realm.
   *
   * Runs in a transaction with the realm row locked, because the address has to
   * be chosen against a set that cannot change underneath it — see
   * `RealmService.lockForAllocation`. Two creations racing on one realm both
   * succeed with different addresses rather than one failing on a unique index.
   *
   * **No credential is issued here.** A conflux is an address; the machines
   * that hold it are enrolled one at a time against it.
   */
  async create(
    realmId: string,
    name: string,
    description: string,
    issuedBy: string,
  ): Promise<Conflux> {
    try {
      return await this.db.transaction(async (tx) => {
        const realm = await this.realms.lockForAllocation(tx, realmId);
        const address = await this.allocateAddress(tx, realm);

        const [row] = await tx
          .insert(confluxes)
          .values({ realmId, name, description, address, issuedBy })
          .returning(selection);

        return toConflux(row);
      });
    } catch (err) {
      if (pgErrorCode(err) === UNIQUE_VIOLATION) {
        // The name index is partial, so this can only be a clash with an
        // *active* conflux — worth saying, because "that name is taken" is
        // confusing when the operator can see a revoked one by that name.
        throw new ConflictException(
          `This realm already has an active conflux named "${name}"`,
        );
      }
      throw err;
    }
  }

  /**
   * The lowest free address in the realm, computed by Postgres.
   *
   * Gap-filling rather than sequential: revoking a conflux frees its address,
   * and a realm that only ever counted upwards would exhaust a small range that
   * is mostly empty.
   *
   * The candidate set is "the first host address, plus one past each address
   * already taken" — which is where a gap can begin, and is the size of the
   * *used* set rather than of the range. A /16 holding four confluxes considers
   * five candidates, not sixty-five thousand.
   *
   * Everything below is in *host* space — `host(x)::inet`, so /32 for IPv4 and
   * /128 for IPv6. That normalisation is load-bearing twice over, and both
   * failures are silent:
   *
   *   - `network('10.42.0.0/24') + 1` is `10.42.0.1/24`, whose network is the
   *     realm itself, so `<<` ("is contained by", strictly) reports false and
   *     the realm looks full while empty.
   *   - inet equality compares the mask too, so a `/24` candidate never matches
   *     a stored `/32` address and every gap check passes.
   */
  private async allocateAddress(
    tx: Pick<Database, 'execute'>,
    realm: Realm,
  ): Promise<string> {
    const { rows } = await tx.execute<{ address: string }>(sql`
      WITH net AS (SELECT ${realm.cidr}::cidr AS net),
      used AS (
        SELECT address FROM ${confluxes}
         WHERE realm_id = ${realm.id} AND status = 'active'
      ),
      candidates AS (
        -- The network address itself is never handed out.
        SELECT (host(network((SELECT net FROM net)))::inet + 1) AS addr
        UNION ALL
        SELECT (address + 1) FROM used
      )
      SELECT host(c.addr) AS address
        FROM candidates c, net
       WHERE c.addr << net.net
         -- The broadcast address is excluded for IPv4 only; IPv6 has no such
         -- concept and its last address is an ordinary host.
         AND (family(net.net) = 6 OR c.addr < host(broadcast(net.net))::inet)
         AND NOT EXISTS (SELECT 1 FROM used u WHERE u.address = c.addr)
       ORDER BY c.addr
       LIMIT 1
    `);

    const address = rows[0]?.address;
    if (!address) {
      throw new ConflictException(
        `Realm "${realm.name}" is full: every address in ${realm.cidr} is allocated. Revoke a conflux to free one, or create a realm with a larger range.`,
      );
    }

    return address;
  }

  /** Newest first. Revoked confluxes are included — the row is the record. */
  async findAll(realmId: string, status?: ConfluxStatus): Promise<Conflux[]> {
    const rows = await this.db
      .select(selection)
      .from(confluxes)
      .where(
        status
          ? and(eq(confluxes.realmId, realmId), eq(confluxes.status, status))
          : eq(confluxes.realmId, realmId),
      )
      .orderBy(desc(confluxes.issuedAt));

    return rows.map(toConflux);
  }

  /**
   * Scoped by realm, not just by id.
   *
   * The id alone would find the row, and that is exactly why it is not what is
   * asked: a caller who reached this through the wrong realm should be told the
   * conflux is not there rather than handed it.
   */
  async findOne(realmId: string, id: string): Promise<Conflux> {
    const [row] = await this.db
      .select(selection)
      .from(confluxes)
      .where(and(eq(confluxes.id, id), eq(confluxes.realmId, realmId)));

    if (!row) throw new NotFoundException('Conflux not found');

    return toConflux(row);
  }

  /** The conflux a node may be enrolled against, or a refusal. */
  async findActive(realmId: string, id: string): Promise<Conflux> {
    const conflux = await this.findOne(realmId, id);
    if (conflux.status !== 'active') {
      throw new ConflictException(
        `Conflux "${conflux.name}" is revoked; no more nodes can be enrolled against it`,
      );
    }

    return conflux;
  }

  /**
   * Revokes a conflux **and every node holding its address**, in one
   * transaction.
   *
   * The cascade is the point rather than a convenience: the address is being
   * returned to the realm, and a node still presenting a token for it would be
   * admitted to an address that may already belong to somebody else. Revoking
   * the address without revoking its machines would be the one operation here
   * that produces a wrong answer rather than a refusal.
   *
   * It does not drop live connections. Each affected node stays attached until
   * its user JWT expires and it comes back through the callout — bounded by the
   * conflux auth TTL.
   */
  async revoke(
    realmId: string,
    id: string,
    revokedBy: string,
  ): Promise<{ conflux: Conflux; nodesRevoked: number }> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(confluxes)
        .set({ status: 'revoked', revokedAt: new Date(), revokedBy })
        .where(
          and(
            eq(confluxes.id, id),
            eq(confluxes.realmId, realmId),
            eq(confluxes.status, 'active'),
          ),
        )
        .returning(selection);

      if (rows.length === 0) {
        // Distinguishes "no such conflux" from "already revoked": the second is
        // not something the operator needs to act on, and a 404 would send them
        // looking for a row that is right there.
        const existing = await this.findOne(realmId, id);
        throw new ConflictException(
          `Conflux "${existing.name}" is already revoked`,
        );
      }

      const nodes = await tx
        .update(confluxNodes)
        .set({ status: 'revoked', revokedAt: new Date(), revokedBy })
        .where(
          and(
            eq(confluxNodes.confluxId, id),
            eq(confluxNodes.status, 'active'),
          ),
        )
        .returning({ id: confluxNodes.id });

      return { conflux: toConflux(rows[0]), nodesRevoked: nodes.length };
    });
  }

  /** How many machines currently hold this address. */
  async countActiveNodes(id: string): Promise<number> {
    const rows = await this.db
      .select({ id: confluxNodes.id })
      .from(confluxNodes)
      .where(
        and(eq(confluxNodes.confluxId, id), eq(confluxNodes.status, 'active')),
      );

    return rows.length;
  }
}
