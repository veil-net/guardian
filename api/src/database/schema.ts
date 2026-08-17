import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Sealed } from '../crypto/seal';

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
 * **A realm is a NATS subject, and addressing is built on it** — `realm.<id>`
 * for the realm and `realm.<id>.node.<id>` for one machine. It is a convention
 * a client follows, not a fence: nodes are admitted with `>` and nothing
 * narrows them. See `conflux-node/conflux-node.subjects`.
 *
 * **Isolation is per guardian, and the NATS account provides it.** Every node
 * of this deployment lands in the one account it owns, which declares no
 * imports and no exports — so no realm's traffic can reach another customer,
 * and realms do not separate traffic from each other within this one.
 */
export const realms = pgTable(
  'realms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    cidr: cidr('cidr').notNull(),

    /**
     * The realm's shared secret, sealed with AES-256-GCM.
     *
     * Generated when the realm is created and handed to every conflux node in
     * it, which use it to encrypt message headers between themselves. So it is
     * **sealed rather than hashed**: everything in the realm has to be given the
     * same value, which means it must survive the round trip — unlike a node's
     * token, which nothing ever needs to reproduce.
     *
     * Never returned by any read of a realm. Its only exit is a node's
     * credentials, the same rule the traveller applies to the signing seed in a
     * guardian credential.
     *
     * Rotating it is not implemented, and would mean re-enrolling every node in
     * the realm — the value is baked into credentials that are issued once. A
     * realm that needs a new secret is a new realm.
     */
    secret: jsonb('secret').$type<Sealed>().notNull(),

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
 * A conflux — **one address** in a realm, run by one or more nodes.
 *
 * The split mirrors the one above it exactly: a guardian is a NATS account run
 * by many guardian nodes, and a conflux is an address run by many conflux
 * nodes. In both cases the upper row is the identity and the lower rows are the
 * machines holding it, each with its own credential and each revocable without
 * touching the others.
 *
 * So this table holds **no credential at all**. It owns a name and an address;
 * `conflux_nodes` owns everything a machine presents.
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
     * The address this conflux consumes out of its realm's range, and the thing
     * its nodes are addressed by: the subject they all listen on is built from
     * the realm and this.
     *
     * Allocated at issue and kept on the row after revocation, so the record
     * still says which address was held. Reusable immediately, because the
     * uniqueness index below covers active rows only — holding a revoked
     * conflux's address would exhaust a small realm over time.
     */
    address: inet('address').notNull(),

    status: text('status').notNull().default('active'),

    // Keycloak subjects, not usernames: stable across a rename, which is what
    // an audit record needs.
    issuedBy: text('issued_by').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: text('revoked_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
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

    // Both scoped to active rows: revoking a conflux frees its name and its
    // address for whatever replaces it.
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

/**
 * A conflux node — one machine holding a conflux's address.
 *
 * **Many nodes may share one address**, exactly as many guardian nodes share
 * one guardian account at the traveller. Each holds its own token and its own
 * NATS user, so a stolen machine costs that node rather than the address, and
 * revoking one leaves the others connected.
 *
 * All of a conflux's nodes subscribe to the same address subject, so a message
 * sent to the address reaches every one of them. Whether that is fan-out or
 * one-of-N is the client's decision — a queue group makes it the second — and
 * nothing here forces either.
 */
export const confluxNodes = pgTable(
  'conflux_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * RESTRICT, matching the realm relation above: a conflux with nodes is
     * revoked rather than deleted, and its rows stay as the record of which
     * machines held its address.
     */
    confluxId: uuid('conflux_id')
      .notNull()
      .references(() => confluxes.id, { onDelete: 'restrict' }),

    name: text('name').notNull(),
    description: text('description').notNull().default(''),

    /**
     * SHA-256 of the secret half of the token, never the secret itself.
     *
     * **Hashed rather than sealed, which is the stronger of the two.** Nothing
     * needs to reproduce a token: credentials are handed over once, at
     * enrolment, and saving them is the operator's job. So there is no path
     * back from this table to a working credential — not for an attacker, and
     * not for us.
     *
     * Plain SHA-256 without a KDF is sufficient: the input is 256 bits of
     * CSPRNG output, so there is no dictionary to run against it.
     */
    tokenHash: text('token_hash').notNull(),

    /**
     * The public half of the NATS user minted for *this node*.
     *
     * Unique per node, which is what makes the credential in its credential more
     * than packaging: connecting through the traveller, the server has already
     * proven the client holds the matching seed by the time the callout is
     * asked, so requiring this key to be the one presented turns the token into
     * a second factor rather than the only one.
     *
     * Only the public half is stored. The seed exists in the credential handed over
     * at issue and nowhere else.
     */
    natsUserPublicKey: text('nats_user_public_key').notNull(),

    status: text('status').notNull().default('active'),

    issuedBy: text('issued_by').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: text('revoked_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),

    /**
     * When the callout last admitted a connection for this node. Sampled rather
     * than authoritative: a node that stays connected does not refresh it until
     * its user JWT expires and it comes back through.
     */
    lastAdmittedAt: timestamp('last_admitted_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'conflux_nodes_status_valid',
      sql`${table.status} IN ('active', 'revoked')`,
    ),
    check(
      'conflux_nodes_revocation_consistent',
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),

    // Unique among a conflux's *active* nodes only, so a revoked name is free
    // for the machine that replaces it.
    uniqueIndex('conflux_nodes_active_name')
      .on(table.confluxId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),

    index('conflux_nodes_conflux_issued_at').on(
      table.confluxId,
      table.issuedAt.desc(),
    ),
  ],
);

export type ConfluxNodeRow = typeof confluxNodes.$inferSelect;
