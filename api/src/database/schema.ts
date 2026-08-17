import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The database, as TypeScript.
 *
 * This file is the single description of the schema: `drizzle-kit generate`
 * turns it into the SQL under `api/drizzle/`, and that SQL is what actually
 * runs. Both are committed, deliberately — an accreditation reviewer reads the
 * SQL rather than trusting a generator, and a diff between the two is a review
 * finding rather than a mystery.
 *
 * Two Postgres features carry real weight here and neither has a Drizzle
 * builder, so both are hand-written into the generated migration and recorded
 * in the comments below: the exclusion constraint that keeps realm ranges
 * disjoint, and the `host(address)` projection the services read. Editing this
 * file without regenerating leaves them out of step; regenerating without
 * re-applying the hand-written parts drops them.
 */

/**
 * Postgres network types, which Drizzle has no builder for.
 *
 * Modelled rather than stored as text because the database is doing the address
 * arithmetic: containment, the broadcast address, and the next free host are
 * all `cidr`/`inet` operations, for both address families, that this API would
 * otherwise have to reimplement. A `cidr` column also rejects a range with host
 * bits set at write time, which is the most common way an operator gets one
 * wrong.
 */
const cidr = customType<{ data: string; driverData: string }>({
  dataType: () => 'cidr',
});

const inet = customType<{ data: string; driverData: string }>({
  dataType: () => 'inet',
});

/**
 * A realm — one virtual network: a name and an address range.
 *
 * **A realm is a NATS subject, and the permission boundary is built on it.**
 * `realm.<id>` is the realm's own subject and `realm.<id>.conflux.<id>` is one
 * client's; a conflux is admitted with publish on the realm and on any conflux
 * in it, and subscribe on the realm and on its own subject alone. See
 * `conflux/conflux.subjects`.
 *
 * That is enforced on this deployment's own node today. At the traveller it is
 * not yet: there the user JWT is signed by a scoped key whose template
 * overrides, and the template currently grants `>`. Guardian already tags every
 * traveller-path user with its realm and its id so that template can be
 * narrowed without changing anything here — see docs/veilnet.md.
 */
export const realms = pgTable(
  'realms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    cidr: cidr('cidr').notNull(),

    /**
     * Archived rather than deleted. A realm's confluxes reference it, and their
     * rows are the record of who was admitted to what — withdrawing a realm
     * must not take that with it.
     */
    status: text('status').notNull().default('active'),

    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'realms_status_valid',
      sql`${table.status} IN ('active', 'archived')`,
    ),
    check(
      'realms_archival_consistent',
      sql`(${table.status} = 'archived') = (${table.archivedAt} IS NOT NULL)`,
    ),

    // Scoped to active realms, so archiving frees the name for reuse. An
    // archived realm is a record, not a reservation.
    uniqueIndex('realms_active_name')
      .on(sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),

    // The range exclusion — `EXCLUDE USING gist (cidr inet_ops WITH &&)
    // WHERE (status = 'active')` — has no Drizzle builder and lives in the
    // migration SQL. It is what makes non-overlapping ranges a rule the
    // database holds rather than a check the API has to remember to run: two
    // virtual networks sharing addresses would make an address ambiguous, and
    // every question asked of it afterwards would have two answers.
  ],
);

/**
 * A conflux — one client of this guardian's fabric, in exactly one realm.
 *
 * It carries two things unique to it: a token, and a NATS user. Both are minted
 * at issue, handed over once in a bundle, and never reproducible. Nothing
 * durable reaches NATS — what a conflux connects with is a user JWT signed per
 * connection, after the token is resolved against this table.
 */
export const confluxes = pgTable(
  'confluxes',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * RESTRICT rather than CASCADE: a realm with confluxes in it is archived,
     * never deleted, and this is what makes that structural rather than
     * conventional.
     */
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),

    name: text('name').notNull(),
    description: text('description').notNull().default(''),

    /**
     * The address this conflux consumes out of its realm's range.
     *
     * Allocated at issue and kept on the row after revocation, so the record
     * still says which address it held. Reusable immediately, because the
     * uniqueness index below covers active rows only — holding a revoked
     * conflux's address would exhaust a small realm over time.
     */
    address: inet('address').notNull(),

    /**
     * SHA-256 of the secret half of the token, never the secret itself.
     *
     * Hashed rather than encrypted because nothing needs to reproduce a token:
     * one is minted into the issue response and that is the only copy that will
     * ever exist. Plain SHA-256 without a KDF is sufficient — the input is 256
     * bits of CSPRNG output, so there is no dictionary to run against it.
     */
    tokenHash: text('token_hash').notNull(),

    /**
     * The public half of the NATS user minted for *this* conflux.
     *
     * Unique per conflux, which is what makes the credential in its bundle more
     * than packaging: connecting through the traveller, the server has already
     * proven the client holds the matching seed by the time the callout is
     * asked, so requiring this key to be the one presented turns the token into
     * a second factor rather than the only one.
     *
     * Only the public half is stored. The seed exists in the bundle handed over
     * at issue and nowhere else.
     */
    natsUserPublicKey: text('nats_user_public_key').notNull(),

    status: text('status').notNull().default('active'),

    // Keycloak subjects, not usernames: stable across a rename, which is what
    // an audit record needs.
    issuedBy: text('issued_by').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: text('revoked_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),

    /**
     * When the callout last admitted a connection for this conflux. Sampled
     * rather than authoritative: a client that stays connected does not refresh
     * it until its user JWT expires and it comes back through.
     */
    lastAdmittedAt: timestamp('last_admitted_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'confluxes_status_valid',
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      'confluxes_revocation_consistent',
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),

    // Both scoped to active rows, for the same reason: revoking frees the name
    // and the address for the replacement.
    uniqueIndex('confluxes_active_name')
      .on(table.realmId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),

    // The allocator picks the lowest free address inside a transaction that has
    // the realm row locked, so this is a backstop rather than the primary
    // control — but it is the one that holds if the lock is ever lost.
    uniqueIndex('confluxes_active_address')
      .on(table.realmId, table.address)
      .where(sql`${table.status} = 'active'`),

    index('confluxes_realm_issued_at').on(table.realmId, table.issuedAt.desc()),
  ],
);

export type RealmRow = typeof realms.$inferSelect;
export type ConfluxRow = typeof confluxes.$inferSelect;
