import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  type AnyPgColumn,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Sealed } from '../crypto/seal';
import type { InventoryWindow } from '../inventory/inventory.dto';

/**
 * The database, as TypeScript.
 *
 * This file is the single description of the schema: `pnpm db:generate` turns it
 * into the SQL under `api/drizzle/`, and that SQL is what actually runs. Both
 * are committed, deliberately — an accreditation reviewer reads the SQL rather
 * than trusting a generator, and a diff between the two is a review finding
 * rather than a mystery.
 *
 * **Incremental migrations.** A change here generates the next SQL file under
 * `api/drizzle/` (`pnpm db:generate <name>`), leaving earlier migrations
 * untouched so existing deployments upgrade in place at API boot without
 * resetting Guardian's database. See docs/deployment.md.
 *
 * The Postgres work this schema leans on is `cidr`/`inet` columns and partial
 * indexes over active rows, all of which Drizzle emits; nothing in the SQL is
 * written by hand.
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
 * What this deployment was given, and its one relationship with us.
 *
 * **Exactly one row, ever.** A guardian runs one realm; a second row would be a
 * second tree with the same database behind it, and every question about "the"
 * realm root would have two answers. The unique index on a constant is the
 * cheapest way to make that a rule the database holds rather than a convention
 * three services remember.
 *
 * Everything here comes out of one base64 artifact fed in at deploy time, and is
 * replaced when a fresh credential for the same realm is mounted — except the
 * telemetry secret, which never is. See `guardian/guardian.credential.ts` for
 * the shape and the refusals.
 *
 * **A guardian with no row still runs.** The API boots, Keycloak authenticates,
 * the UI serves, and every route that would mint or renew something refuses with
 * a reason. That is a supported state and not a broken one: an operator stands
 * the stack up, sees it healthy, and then feeds it a credential.
 */
export const guardian = pgTable(
  'guardian',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * Traveller's identifier for this guardian, and the `:id` its renewal URL
     * names. Null for a credential that is anchor's realm manifest alone.
     */
    guardianId: text('guardian_id'),
    guardianName: text('guardian_name').notNull(),

    /**
     * The genesis realm every anchor in the tree pins, hex.
     *
     * Also the root every credential guardian issues is ultimately checked
     * against, which is what makes it the right operand for `InspectCredential`
     * — see `realms.chain`.
     */
    genesis: text('genesis').notNull(),

    /** The realm ours was delegated from. Ours bootstraps and relays through it. */
    parent: text('parent').notNull(),

    /**
     * When the delegation **above** this guardian first lapses, if sooner than
     * its own `notAfter`. Null when nothing above lapses first.
     *
     * A different date and a different remedy, which is why it is not folded
     * into the realm's own expiry. Renewing does not move it: it is the link
     * between us and the realm above this one, and only we can renew that. Past
     * it existing nodes and sub-realms keep running within the cut subtree,
     * while `anchor` (`realm.CanIssue` and `CheckChain`) freezes new issuance
     * and renewal beneath the expired delegation until a fresh one is adopted.
     * It is surfaced to the operator as a reachability date.
     */
    severedAt: timestamp('severed_at', { withTimezone: true }),

    /**
     * Where this stack comes back for a fresh delegation. The one outbound call.
     * Null, with `renewalToken`, for a credential issued for a deployment with
     * no egress: renewal is then offline, which is a state and not a fault.
     */
    renewalUrl: text('renewal_url'),

    /**
     * The `<guardianId>.<secret>` bearer presented to that URL, sealed.
     *
     * Sealed rather than hashed, because it has to be *presented* rather than
     * merely recognised. A node's renewal secret, one table down, is sealed
     * for the same kind of reason: every manifest download hands it back.
     */
    renewalToken: jsonb('renewal_token').$type<Sealed>(),

    /**
     * The issuer's bootstrap addresses, refreshed by every renewal. Listed in
     * manifests after this guardian's own genesis nodes, so a fleet that has
     * been cut from the tree above still bootstraps from its own.
     */
    bootstrap: jsonb('bootstrap').$type<string[]>().notNull().default([]),

    /**
     * The issuer's stream-fallback peers (`[<AnchorID>@](tls|https)://...`),
     * refreshed by every renewal. Listed in manifests after this guardian's
     * own active genesis nodes' derived fallback endpoints.
     */
    fallbackPeers: jsonb('fallback_peers')
      .$type<string[]>()
      .notNull()
      .default([]),

    /**
     * The tree's telemetry secret, hex, sealed. Written into no manifest any
     * more (`docs/contracts/guardian-node.md` §6).
     *
     * **Generated once and never again**, which the single-row rule above
     * already enforces: re-adopting a fresh credential leaves it alone. Current
     * anchor and conflux read no such field — in-band telemetry is gated by
     * `CAPABILITY_TELEMETRY` now, which guardian grants its own admin nodes and
     * no node — so it is kept as the design names it and changes nothing on a
     * node.
     */
    telemetrySecret: jsonb('telemetry_secret').$type<Sealed>().notNull(),

    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true })
      .notNull()
      .defaultNow(),

    /**
     * The last time the delegation renewal ran, and what went wrong if it did.
     *
     * Recorded rather than thrown: existing nodes and sub-realms keep running
     * within the cut subtree, while once the delegation passes `notAfter`,
     * `anchor` (`realm.CanIssue` and `CheckChain`) freezes new issuance and
     * renewal beneath the expired link until a fresh delegation is adopted.
     */
    lastRenewalAt: timestamp('last_renewal_at', { withTimezone: true }),
    lastRenewalError: text('last_renewal_error'),
  },
  (table) => [
    // One row. `(true)` is constant, so a second insert collides with the first
    // whatever it contains.
    uniqueIndex('guardian_singleton').on(sql`(true)`),
    // Both or neither: one half of the pair is a document cut short.
    check(
      'guardian_renewal_pair',
      sql`(${table.renewalUrl} IS NULL) = (${table.renewalToken} IS NULL)`,
    ),
  ],
);

/**
 * A realm — one node of the operator's own subtree of the anchor realm tree.
 *
 * **Not a name and a range.** A realm is a root key, a delegation chain proving
 * where it sits, an expiry this guardian itself renews, and a signed budget
 * saying how much further it may delegate. The separation between two of them is
 * what anchor enforces per frame — `MayExchangeData` is
 * same-realm-and-nothing-else — rather than a naming convention that a client
 * follows and nothing checks.
 *
 * `parentRealmId` is null for exactly one row: the realm the ingested credential
 * delegated, which is this guardian's own. Its nodes are the **genesis tier** —
 * publicly reachable, and the bootstrap list in every manifest this guardian
 * issues. Everything else is a sub-realm beneath it.
 */
export const realms = pgTable(
  'realms',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * Null for the guardian's own realm, set for every sub-realm.
     *
     * RESTRICT rather than CASCADE, matching every other relation here: a realm
     * with children is archived and never deleted, and a delete that took the
     * subtree with it would take the record of who was admitted to what.
     */
    parentRealmId: uuid('parent_realm_id').references(
      (): AnyPgColumn => realms.id,
      { onDelete: 'restrict' },
    ),

    name: text('name').notNull(),
    description: text('description').notNull().default(''),

    /**
     * anchor's own name for this realm — the `realm…` string its root key
     * derives. **An anchor's realm is the issuer of its anchor credential**, so
     * this is the value a peer reads back off the overlay, and the value
     * `InspectCredential` returns in a realm path.
     */
    realmId: text('realm_id').notNull(),

    /** Hex, the public half. Safe to show, and what a node pins nothing against. */
    rootPublicKey: text('root_public_key').notNull(),

    /**
     * The private half, sealed.
     *
     * With it this guardian admits its own anchors and delegates its own
     * sub-realms without asking anybody while its delegation is live. It is
     * passed to the daemon **inline** on every signature and written to no
     * filesystem at any point.
     */
    rootSeed: jsonb('root_seed').$type<Sealed>().notNull(),

    /**
     * The chain from the genesis down to this realm, base64.
     *
     * For the guardian's own realm this is what the ingested credential carried.
     * For a sub-realm it is that chain plus the delegation this guardian signed,
     * and it is the `parentChain` every node credential in that realm is issued
     * against.
     *
     * **It cannot be verified on its own**, and that is anchor's design rather
     * than a gap: `CheckChain` binds a chain to the AnchorID it admits, so one
     * ending in a realm credential has no subject and the daemon says exactly
     * that. It still parses and still reports a `pathLen`, which is the trap.
     * Guardian therefore validates a chain by minting one throwaway anchor
     * credential under it and checking *that* against `guardian.genesis` — see
     * `realm.service.ts`.
     */
    chain: text('chain').notNull(),

    /**
     * When this realm's own delegation lapses.
     *
     * A sub-realm's guardian renews on its own schedule, with its own key; the
     * guardian realm's is the delegation from above, renewed through traveller
     * or a re-issued credential. Past it existing nodes and sub-realms keep
     * running inside the cut subtree, while `anchor` (`realm.CanIssue` and
     * `CheckChain`) refuses new issuance and renewal beneath the expired link
     * until a fresh delegation is adopted. A sub-realm's node credentials are
     * clamped to this date while guardian can re-sign it (`credentialWindow`),
     * so its nodes come back for a fresh chain before it arrives and carry the
     * renewed delegation with them; the guardian realm's never are.
     */
    notAfter: timestamp('not_after', { withTimezone: true }).notNull(),

    /**
     * How many further levels this realm may delegate, read back from a chain
     * that was actually verified.
     *
     * Zero means it may admit anchors and delegate no further: a guardian
     * delegated with pathLen 0 cannot create a sub-realm at all. Guardian says
     * so before an operator designs a tree it cannot build.
     *
     * The guardian realm's is what the delegation from above says, a narrower
     * one included (logged). A sub-realm's is narrowed on a renewal only when
     * the delegation above narrowed first (`renewDelegations`): anchor refuses
     * a renewed link that narrows what the realms beneath it need, and keeps
     * the one it has until it lapses — a cut subtree with nothing in a log
     * connecting it to the renewal that caused it.
     */
    pathLen: integer('path_len').notNull(),

    /** 0 for the guardian's own realm. Denormalised so a listing needs no recursion. */
    depth: integer('depth').notNull().default(0),

    /**
     * The range this realm's operator-assigned overlay IPv4 addresses come out
     * of.
     *
     * **Two realms may use the same range, and there is deliberately no
     * constraint stopping them.** An anchor only ever resolves the addresses of
     * anchors it may exchange data with, and that set is one realm — so the
     * same 10.20.0.5 in two sub-realms is two addresses that never meet.
     * anchor's own container tests exercise exactly that, on purpose. A
     * disjointness constraint would forbid an arrangement the overlay supports.
     */
    cidr: cidr('cidr').notNull(),

    /**
     * Archived rather than deleted. A realm's nodes reference it, and their rows
     * are the record of which machines were admitted to what — withdrawing a
     * realm must not take that with it.
     */
    status: text('status').notNull().default('active'),

    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * When `chain` was last signed, and written by nothing else: a sub-realm
     * older than its parent's is re-signed (`renewDelegations`), so a rename
     * that moved it would re-sign every child, or hide one that is due.
     */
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

    // The root has no parent and sits at depth 0; everything else has both. Two
    // halves of one fact, so a row that satisfies one and not the other cannot
    // exist rather than being caught by whichever service happened to look.
    check(
      'realms_root_is_the_only_orphan',
      sql`(${table.parentRealmId} IS NULL) = (${table.depth} = 0)`,
    ),

    // anchor names a realm by its root key, so two rows sharing one would be one
    // realm wearing two names. Not scoped to active rows: the key still exists.
    uniqueIndex('realms_realm_id').on(table.realmId),

    // Exactly one root, for the same reason `guardian` has exactly one row.
    uniqueIndex('realms_single_root')
      .on(sql`(true)`)
      .where(sql`${table.parentRealmId} IS NULL`),

    // Scoped to active realms, so archiving frees the name for reuse. An
    // archived realm is a record, not a reservation.
    uniqueIndex('realms_active_name')
      .on(sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),

    index('realms_parent').on(table.parentRealmId),
    index('realms_created_by').on(table.createdBy),
  ],
);

/** Stream-fallback carriers a genesis node listens on over TCP. */
export type FallbackCarriers = 'none' | 'tls' | 'https' | 'both';

/** How a genesis node's stream-fallback listener gets its outer TLS certificate. */
export type FallbackTls = 'self-signed' | 'acme';

/**
 * Stream-fallback listener settings for a genesis node.
 *
 * Member nodes dial `fallbackPeers` only and carry null here. Genesis nodes
 * listen on `listenPort` when `carriers !== 'none'` and advertise derived
 * `<anchorId>@tls://...` and/or `<anchorId>@https://...` entries to the fleet.
 */
export interface NodeFallback {
  carriers: FallbackCarriers;
  listenPort: number;
  tls: FallbackTls;
  domain?: string;
  path: string;
}

/**
 * A node — one machine, one identity, one credential.
 *
 * **One row per machine, and there is no second table above it.** A design that
 * groups machines under a shared address does not survive contact with anchor:
 * an anchor's overlay address is derived from its identity, so two machines
 * cannot share one without being the same anchor twice, which anchor reports as
 * a conflict rather than as redundancy. What is left is one row per machine,
 * which is what a machine always was.
 *
 * **What a node does follows from where it sits**, and is derived rather than
 * accepted from a caller, so the combinations that do not exist cannot be asked
 * for. A node in the guardian's own realm is a `genesis` node; a node in a
 * sub-realm is a `member`. See `role`.
 */
export const nodes = pgTable(
  'nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),

    name: text('name').notNull(),
    description: text('description').notNull().default(''),

    /**
     * anchor's name for this machine, derived from the identity seed below.
     *
     * The thing a renewal is checked against, and the reason renewal never falls
     * back to enrolment: a fresh identity is a fresh AnchorID and a fresh overlay
     * address, and every peer that had the old one is orphaned with nothing said.
     */
    anchorId: text('anchor_id').notNull(),

    /**
     * The 64-byte identity seed, sealed: the signing seed and the transport
     * secret beside it, as anchor draws one.
     *
     * Drawn with no `savePath`, so it comes back in the daemon's reply and the
     * daemon keeps nothing. It leaves here only inside the machine's manifest:
     * handed to the operator at commissioning, and again by `GET
     * …/nodes/:id/manifest` for a manager rebuilding the machine — which is
     * why the manifest is the machine, and why conflux's security
     * documentation says anyone holding it *is* that anchor.
     */
    identitySeed: jsonb('identity_seed').$type<Sealed>().notNull(),

    /**
     * `genesis` or `member`, derived from the realm this node is in.
     *
     * Not a field a caller sets. A genesis node is publicly reachable, relays
     * for and collects from everything beneath it, and is in the bootstrap list
     * of every manifest this guardian issues — and it carries no user data,
     * because `MayExchangeData` is same-realm-only and nothing else is in its
     * realm. A member node is in a sub-realm and is where devices and networks
     * actually connect.
     *
     * Deriving it is what makes the impossible combinations unrepresentable. A
     * genesis node in a sub-realm would be a bootstrap address nothing beneath it
     * can use; a member node in the guardian realm would be a machine in the tier
     * that carries everyone's traffic and can read none of it.
     */
    role: text('role').notNull(),

    /**
     * `host:port`, as a client dials it. Genesis nodes only.
     *
     * Required there and forbidden elsewhere, and the check below makes that a
     * rule rather than a convention: a genesis node exists to be reachable, and
     * one without an address is a bootstrap entry that answers nothing.
     */
    publicAddr: text('public_addr'),

    /**
     * Whether this member node runs in forward-only gateway mode (`gateway: true`
     * in its manifest, no overlay IPv4 allocated). Member nodes only.
     */
    gateway: boolean('gateway').notNull().default(false),

    /**
     * Whether this gateway member is intended to serve internet exit traffic
     * (`exit: true` hint in its manifest for `conflux enrol`). Requires `gateway`.
     */
    exit: boolean('exit').notNull().default(false),

    /**
     * Whether this member was commissioned observer only: it runs `conflux
     * observe`, the observer and no anchor, so it holds no overlay IPv4 and is
     * no gateway. Its manifest is a member's; only its commands differ.
     */
    observer: boolean('observer').notNull().default(false),

    /**
     * Whether this node is commissioned as a PQC RAID data node (`dataNode: true`
     * hint in its manifest for `conflux enrol`). Allowed on genesis, member, and
     * gateway nodes; refused on observer-only nodes.
     */
    dataNode: boolean('data_node').notNull().default(false),

    /**
     * Whether this node is commissioned as a Defence sensor / active-defence
     * node managed under the Defence section. Refused on observer-only nodes.
     */
    defense: boolean('defense').notNull().default(false),

    /** Optional operator-supplied failure-domain / site display label for a data node. */
    dataZone: text('data_zone'),

    /**
     * Optional read-only S3 gateway listen hint (`overlay:<port>` or `<ip>:<port>`).
     * Never holds SigV4 credentials or secrets.
     */
    dataS3Endpoint: text('data_s3_endpoint'),

    /**
     * Optional local storage quota hint (`100GiB`, `500GB`, etc.) for a data node.
     * Passed as `--data-max-size` when enrolling or configuring the node.
     */
    dataMaxSize: text('data_max_size'),

    /**
     * Optional operator-supplied S3 SigV4 access key ID (public half, paired
     * with `dataS3SecretSealed`).
     */
    dataS3AccessKeyId: text('data_s3_access_key_id'),

    /**
     * Optional operator-supplied S3 SigV4 secret access key, sealed with
     * `sealedAt(nodes.dataS3SecretSealed, anchorId)`. Paired with
     * `dataS3AccessKeyId` and never returned in API responses or logs.
     */
    dataS3SecretSealed: jsonb('data_s3_secret_sealed').$type<Sealed>(),

    /**
     * Stream-fallback listener settings. Genesis nodes only (non-null on genesis,
     * null on member). Editable in place via `PATCH /realms/:realmId/nodes/:id`.
     */
    fallback: jsonb('fallback').$type<NodeFallback>(),

    /**
     * The operator-assigned overlay IPv4, out of the realm's range.
     *
     * Optional. anchor derives an IPv6 address from the identity and needs no
     * allocator; this is the planned IPv4 an operator writes into a routing
     * table in advance, which is the only reason `realms.cidr` exists.
     *
     * It reaches the machine in the manifest, and conflux copies it into its own
     * configuration once at import. Kept on the row after revocation so the
     * record still says which address was held, and reusable immediately because
     * the index below covers active rows only.
     */
    address: inet('address'),

    /**
     * The compartments this machine sits in, inside its realm. **Sealed.**
     *
     * **A realm is not a compartment.** anchor's `MayExchangeData` is
     * same-realm-only, which is the outer fence; taints are the finer one inside
     * it, and the rule is containment rather than overlap — two anchors exchange
     * data only if one carries every taint the other does. So a set here is a
     * narrowing, and none is the realm's shared compartment.
     *
     * **Recorded because the alternative is a fleet of one-machine networks.**
     * conflux mints a taint for a machine whose configuration has none, on the
     * argument that "no taint" is not "no restriction" and it will not put a
     * machine in the commons silently. That is right for a laptop drawing its
     * own identity from the public realm, and wrong for a machine an operator
     * commissioned into a fleet: each one would mint a different label, and every
     * node would come up unable to reach any of the others for no visible reason.
     * Carrying the decision in the manifest is what stops that.
     *
     * **Sealed rather than stored as `text[]`, and it costs a constraint.** This
     * is the deployment's compartment map: read the column across the fleet and
     * you know which machines can reach which, which is the one question the
     * overlay exists to make unanswerable from outside. It is worth as much to
     * somebody who has got as far as the database as the addresses are, and it
     * is never queried — written at commissioning, read back into a manifest —
     * so nothing is given up by making it opaque except a CHECK. Postgres cannot
     * bound the cardinality of a value it cannot see, so the whole grammar,
     * anchor's limit of 32 included, is `CommissionNodeDto`'s to enforce.
     *
     * Null is a real answer and is the default: no taints, which is the realm's
     * shared compartment (contract §4). conflux takes an issued manifest's
     * empty set as exactly that (`importedTaints`); it mints a taint only for an
     * identity it draws itself. An empty list is stored as null: one
     * representation of "none" is enough.
     */
    taints: jsonb('taints').$type<Sealed>(),

    /** The current credential chain, base64. Replaced on every renewal. */
    chain: text('chain').notNull(),

    /**
     * When this node's credential stops verifying.
     *
     * `min(the configured window, the realm's own delegation)` — and **not** the
     * guardian's delegation from us. See `conflux-node.credential.ts`, which
     * argues that at length, because it is the decision the whole product turns
     * on.
     */
    notAfter: timestamp('not_after', { withTimezone: true }).notNull(),

    /**
     * The `<nodeId>.<secret>` bearer this machine presents to renew, sealed.
     *
     * **Sealed rather than hashed**, which is the weaker of the two and is
     * forced by one route. A secret handed over once and never reproduced should
     * be hashed. This one is written into a manifest a manager may download
     * again for a machine they are rebuilding —
     * `GET /realms/:id/nodes/:id/manifest` — so it has to survive the round
     * trip. Take that route away and this column should go back to being a
     * hash.
     *
     * The comparison is still constant-time. Sealing changes where the value can
     * be recovered from, not how it is checked.
     */
    renewalSecret: jsonb('renewal_secret').$type<Sealed>().notNull(),

    /**
     * A second per-node secret, for the OTLP collector, sealed.
     *
     * **Deliberately not the renewal one.** The collector is the edge-facing
     * service every node in the fleet talks to, and one secret for both would
     * mean a compromise of it yields credentials that mint anchor chains. Two
     * secrets cost one more column and make that impossible.
     *
     * Per node rather than per realm, because per realm makes revoking one
     * machine mean rotating every machine in its realm — and rotating means
     * restarting each of them, since the export block is start-time
     * configuration.
     */
    collectorSecret: jsonb('collector_secret').$type<Sealed>().notNull(),

    /**
     * Whether this node's manifest carried an export block.
     *
     * Read by the collector's credential file generator, which must not have to
     * unseal a secret to find out whether a row is supposed to have one.
     */
    exports: boolean('exports').notNull().default(false),

    /**
     * Whether this node's export block turns flow records on.
     *
     * On unless the operator unticked it at commissioning. The block is seeded
     * on the machine at enrolment and never again, so this records what the
     * node was told rather than what it does now.
     */
    flows: boolean('flows').notNull().default(true),

    status: text('status').notNull().default('active'),

    // Keycloak subjects, not usernames: stable across a rename, which is what an
    // audit record needs.
    issuedBy: text('issued_by').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedBy: text('revoked_by'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),

    /**
     * Who answers for this machine: a Keycloak `sub`, and the username it had
     * when it was named, for reading without a lookup.
     *
     * The commissioner at first, and a manager can hand it to another enabled
     * account (`PATCH /realms/:realmId/nodes/:id`), which is recorded as an
     * `owner-changed` control event. It grants nothing: who may act on a node
     * is the role ladder's, never the owner's. It is the answer to "whose is
     * this machine?" that an access review and an incident both ask.
     */
    ownerSubject: text('owner_subject').notNull(),
    ownerUsername: text('owner_username'),

    /**
     * When this node last came back for a fresh chain.
     *
     * The closest thing to liveness this table holds, and it is not liveness: a
     * node renews at two thirds of its window, so a healthy machine touches this
     * rarely. What is up and what is not comes from telemetry.
     */
    lastRenewedAt: timestamp('last_renewed_at', { withTimezone: true }),

    /**
     * Where an admin last moved this node with a Taints order, sealed:
     * `{gen, taints}`, the generation anchor granted and the compartments named.
     * Null for a node nobody has moved.
     *
     * **Beside `taints`, never in place of it.** A credential commits to the
     * compartments it was issued with, and anchor refuses a renewal carrying any
     * others (`ErrCredTaints`), so renewals and manifests keep issuing the
     * commissioned set and the move lives on the machine as a grant it wrote
     * down and published to the realm. This is guardian's copy of that grant,
     * for the console to say where the node is; the machine and its realm are
     * what enforce it. Sealed for the reason `taints` is.
     */
    taintGrant: jsonb('taint_grant').$type<Sealed>(),

    /** When the move above was made, and by whom (Keycloak `sub`). */
    taintsMovedAt: timestamp('taints_moved_at', { withTimezone: true }),
    taintsMovedBy: text('taints_moved_by'),
  },
  (table) => [
    check('nodes_status_valid', sql`${table.status} IN ('active', 'revoked')`),
    check(
      'nodes_taint_move_consistent',
      sql`(${table.taintGrant} IS NULL) = (${table.taintsMovedAt} IS NULL)`,
    ),
    check(
      'nodes_revocation_consistent',
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
    check('nodes_role_valid', sql`${table.role} IN ('genesis', 'member')`),

    // A genesis node is reachable or it is not a genesis node. Both directions,
    // so neither "a genesis node nobody can dial" nor "a member node advertising
    // a public address" is a row that can exist.
    check(
      'nodes_public_addr_matches_role',
      sql`(${table.role} = 'genesis') = (${table.publicAddr} IS NOT NULL)`,
    ),

    // Gateway and exit are member-only commissioning shapes; a gateway skips
    // overlay IPv4 allocation, and exit requires gateway mode.
    check(
      'nodes_gateway_member_only',
      sql`NOT ${table.gateway} OR ${table.role} = 'member'`,
    ),
    check(
      'nodes_exit_requires_gateway',
      sql`NOT ${table.exit} OR ${table.gateway}`,
    ),
    check(
      'nodes_gateway_no_address',
      sql`NOT ${table.gateway} OR ${table.address} IS NULL`,
    ),
    // An observer is a member with no anchor: no overlay address, no gateway.
    check(
      'nodes_observer_member_only',
      sql`NOT ${table.observer} OR (${table.role} = 'member' AND ${table.address} IS NULL AND NOT ${table.gateway})`,
    ),

    // Data nodes may be genesis, member, or gateway nodes, never observer-only.
    check(
      'nodes_data_node_constraints',
      sql`(NOT ${table.observer} OR NOT ${table.dataNode}) AND (${table.dataNode} OR (${table.dataZone} IS NULL AND ${table.dataS3Endpoint} IS NULL AND ${table.dataMaxSize} IS NULL AND ${table.dataS3AccessKeyId} IS NULL AND ${table.dataS3SecretSealed} IS NULL))`,
    ),
    // Both halves of saved S3 credentials must be present or both null.
    check(
      'nodes_data_s3_creds_paired',
      sql`(${table.dataS3AccessKeyId} IS NULL) = (${table.dataS3SecretSealed} IS NULL)`,
    ),

    // Only genesis nodes host a stream-fallback listener; member nodes dial
    // fallbackPeers only.
    check(
      'nodes_fallback_genesis_only',
      sql`(${table.role} = 'genesis') = (${table.fallback} IS NOT NULL)`,
    ),

    // Unique among a realm's *active* nodes only, so a revoked name is free for
    // the machine that replaces it.
    uniqueIndex('nodes_active_name')
      .on(table.realmId, sql`lower(${table.name})`)
      .where(sql`${table.status} = 'active'`),

    // An AnchorID is one machine. Two active rows sharing one would be an anchor
    // existing twice, which anchor reports as an address conflict.
    uniqueIndex('nodes_active_anchor_id')
      .on(table.anchorId)
      .where(sql`${table.status} = 'active'`),

    // Per realm, and only where an address was assigned. Two realms holding the
    // same address is the arrangement above; two nodes in one realm holding it
    // is a collision.
    uniqueIndex('nodes_active_address')
      .on(table.realmId, table.address)
      .where(sql`${table.status} = 'active' AND ${table.address} IS NOT NULL`),

    index('nodes_realm_issued_at').on(table.realmId, table.issuedAt.desc()),

    // Fast lookup of nodes allocated to a `guardian-user` across realms.
    index('nodes_owner_subject').on(table.ownerSubject),

    // The genesis tier in the order every manifest lists it: read at each
    // node's renewal and each admin-node round, so not a scan of the fleet.
    index('nodes_active_genesis')
      .on(table.issuedAt)
      .where(sql`${table.role} = 'genesis' AND ${table.status} = 'active'`),
  ],
);

/**
 * Every time a machine came back for a credential, and what it was told.
 *
 * **Append-only, because the alternative was one overwritten timestamp.**
 * `nodes.last_renewed_at` records when a node last succeeded and nothing else —
 * not how often, not from where, and not the refusals in between. A credential
 * system whose only record of issuance is one mutable timestamp cannot answer
 * the question an assessor actually asks, which is what happened and when.
 *
 * What it buys is the difference between "this node is renewing normally" and
 * "this node has been refused every minute for a week", which are the two
 * states an operator most needs to tell apart and which look identical through
 * a single timestamp.
 *
 * **Refusals are recorded, successes are recorded, and unknown nodes are not.**
 * A request naming a node id that does not exist has nothing to attach a row
 * to, and writing one anyway would let an unauthenticated caller grow this
 * table without bound. A request naming a real node is bounded by the fleet
 * size and, since the route is throttled, by a rate — so the worst case is
 * known rather than open.
 *
 * It grows forever by design. Shipping it to a SIEM and expiring it are the
 * deployer's, exactly as the Keycloak audit records already are; see
 * docs/compliance.md.
 */
export const nodeRenewals = pgTable(
  'node_renewals',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * Cascades when a revoked node is permanently deleted; an active node is
     * never deleted directly.
     */
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),

    /**
     * The node's realm, written with the row, so a realm's renewals over a
     * period read through one index rather than a join to every node it ever
     * had. A node never changes realm, so it never goes stale.
     */
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),

    /**
     * Milliseconds, what a JavaScript `Date` holds: a page of the record names
     * its last row exactly (`common/paging.ts`), which microseconds it could
     * not round-trip would not.
     */
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),

    /** `renewed`, or `refused`. */
    outcome: text('outcome').notNull(),

    /**
     * Why it was refused, for an operator rather than for a parser.
     *
     * **Recorded here and never returned to the caller.** Every refusal answers
     * with the same status and the same body, deliberately: which nodes exist,
     * and whether one was revoked rather than never created, are not things a
     * token holder learns from the answer. They are things the operator needs.
     */
    reason: text('reason'),

    /**
     * Where the request came from, as the edge saw it: the API trusts exactly
     * one proxy hop (`trust proxy` in `main.ts`), and caddy, that hop, replaces
     * any `X-Forwarded-For` a client sent with the address it observed. What
     * is recorded is what was observed rather than what was claimed.
     */
    sourceAddr: text('source_addr'),

    /**
     * The AnchorID the caller presented, which may not be the node's.
     *
     * Stored as presented rather than as a boolean, because a token pointed at
     * the wrong anchor is the interesting case and the id it named is the whole
     * of what makes it interesting.
     */
    presentedAnchorId: text('presented_anchor_id'),
  },
  (table) => [
    check(
      'node_renewals_outcome_valid',
      sql`${table.outcome} IN ('renewed', 'refused')`,
    ),

    // The query this table exists to answer: what has this machine been doing,
    // most recent first -- the id breaking ties, as every paged read does.
    index('node_renewals_node_at').on(
      table.nodeId,
      table.at.desc(),
      table.id.desc(),
    ),
    // A realm's renewals over a period, a page at a time.
    index('node_renewals_realm_at').on(
      table.realmId,
      table.at.desc(),
      table.id.desc(),
    ),
  ],
);

/**
 * The admin node guardian runs in each realm: an anchor of its own, admitted
 * with the realm, that orders a report from every member — how the console reads
 * the fleet in-band — and is given a power that acts on members for the length
 * of an operator's action. See `AdminNodeService`.
 *
 * **Not a node.** It is nobody's machine: it has no manifest, no address, no
 * renewal bearer and no collector credential, it is never in the bootstrap list,
 * and a row in `nodes` for the guardian realm would be a genesis node, which it
 * is not. It runs in this container and is re-created from this row.
 */
export const adminNodes = pgTable(
  'admin_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * One per realm. RESTRICT like every relation here; an archived realm's
     * admin node is deleted first, and the realm is never deleted at all.
     */
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),

    /** anchor's name for it, derived from the seed below. */
    anchorId: text('anchor_id').notNull(),

    /**
     * The 64-byte identity seed, sealed. Kept so the admin node is the same
     * anchor across restarts: a fresh identity each boot would leave every
     * member a stale peer record per restart.
     */
    identitySeed: jsonb('identity_seed').$type<Sealed>().notNull(),

    /**
     * The one compartment it runs in: `guardian-admin-` and 32 random hex
     * characters, so no member's taints contain it and it exchanges no data
     * with anything. Orders pass regardless — taints gate data, not control.
     */
    taint: text('taint').notNull(),

    /**
     * Its standing credential, base64, as the realm root signed it. Not a
     * secret. A credential carrying a control power is never stored.
     */
    chain: text('chain').notNull(),
    notAfter: timestamp('not_after', { withTimezone: true }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex('admin_nodes_realm_id').on(table.realmId)],
);

/** What an admin did to an account, as `account_events` records it. */
export type AccountAction =
  | 'created'
  | 'role-changed'
  | 'disabled'
  | 'enabled'
  | 'password-reset'
  | 'deleted'
  | 'signed-out'
  | 'unlocked';

/**
 * Every change an admin made to somebody's account through this API: who, to
 * whom, what, when and from where. The AC-2 record for accounts made and
 * changed in the console.
 *
 * **Keycloak records the same changes, and names the wrong actor.** Its admin
 * events say the guardian-accounts service account did each of them, which is
 * true and useless; this says which person asked. Both are kept, and between
 * them a change made here and one made in Keycloak's own console can be told
 * apart.
 *
 * Accounts are Keycloak's, so the people here are by subject and by the
 * username they had at the time, and nothing references a table of users --
 * there is none. Never a password: `details` holds the role before and after,
 * and how Keycloak answered (`outcome`: the row is written before Keycloak is
 * asked, `AccountsService.change`), and nothing else is written to it.
 *
 * Grows forever, like `node_renewals`, and for the same reason: shipping and
 * expiring audit records are the deployer's (docs/compliance.md).
 */
export const accountEvents = pgTable(
  'account_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Milliseconds; see `nodeRenewals.at`. */
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),

    /** The admin: Keycloak `sub`, and the username their token carried. */
    actorSubject: text('actor_subject').notNull(),
    actorUsername: text('actor_username'),

    action: text('action').$type<AccountAction>().notNull(),

    /** Whose account. The username as it was, since the account may be gone. */
    targetSubject: text('target_subject').notNull(),
    targetUsername: text('target_username').notNull(),

    details: jsonb('details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    /** As the API saw it; see `nodeRenewals.sourceAddr`. */
    sourceAddr: text('source_addr'),
  },
  (table) => [
    check(
      'account_events_action_valid',
      sql`${table.action} IN ('created', 'role-changed', 'disabled', 'enabled', 'password-reset', 'deleted', 'signed-out', 'unlocked')`,
    ),
    // The history, newest first, and the window TokenRevocations reads back at
    // boot.
    index('account_events_at').on(table.at.desc(), table.id.desc()),
    // What is read by account, newest first: whether an account being handed
    // a node is being deleted (`holdOwner`, at every commissioning and every
    // hand-over, so never a scan of a table that only grows), who disabled
    // each disabled account (`AccountsService.disables`), and each account's
    // changes over an access review's period (`ReviewsService.start`).
    index('account_events_target').on(
      table.targetSubject,
      table.at.desc(),
      table.id.desc(),
    ),
  ],
);

/**
 * What an operator (or the expiry reaper) did to a node or realm: through its
 * realm's admin node (including policy and JIT lifecycle actions), or, for
 * `owner-changed`, `fallback-changed`, and `node-deleted`, to guardian's own
 * record of it.
 */
export type ControlAction =
  | 'blocked'
  | 'unblocked'
  | 'quarantined'
  | 'unquarantined'
  | 'flows-killed'
  | 'rekeyed'
  | 'snapshot-collected'
  | 'taints-moved'
  | 'subnets-set'
  | 'credential-issued'
  | 'owner-changed'
  | 'fallback-changed'
  | 'storage-changed'
  | 'node-deleted'
  | 'policy-published'
  | 'policy-updated'
  | 'policy-paused'
  | 'policy-resumed'
  | 'policy-deleted'
  | 'policy-expired'
  | 'jit-requested'
  | 'jit-granted'
  | 'jit-approved'
  | 'jit-denied'
  | 'jit-extended'
  | 'jit-revoked'
  | 'jit-expired'
  | 'data-acl-published'
  | 'data-acl-deleted'
  | 'data-freeze-published'
  | 'data-freeze-deleted'
  | 'data-bucket-registered'
  | 'data-bucket-updated'
  | 'data-bucket-deleted'
  | 'data-s3-credentials-saved'
  | 'data-s3-credentials-cleared'
  | 'idp-synced'
  | 'idp-policy-compiled'
  | 'idp-posture-action'
  | 'idp-cae-action'
  | 'idp-pim-action'
  | 'idp-key-rotation-required'
  | 'siem-exported';

/** How it went: done, refused by a rule, or failed on the way. */
export type ControlOutcome = 'done' | 'refused' | 'failed';

/**
 * Every action an operator took on a node through the realm's admin node —
 * a block, a move to other compartments, a change to what it serves — every
 * control credential issued for the CLI, and every change of a node's owner:
 * who, to what, what, when, from where, and how it went. The AU-2 record of
 * realm control.
 *
 * **Refusals are kept, as renewals are.** A block anchor refused is something
 * an assessor asks about as often as one it took, and `outcome` with anchor's
 * own `message` says which and why.
 *
 * **No taint names.** A node's compartments are sealed where they are stored
 * (`nodes.taints`, `nodes.taint_grant`), so `details` holds a move's
 * generation and how many compartments it named, never the names. A block's
 * reason is kept as given; a subnets list keeps each network, and of one bound
 * to compartments only how many (`unbound` in `realm-control.service.ts`).
 *
 * Grows forever, like `node_renewals` and `account_events`, and for the same
 * reason: shipping and expiring audit records are the deployer's
 * (docs/compliance.md). RESTRICT on both relations; neither a realm nor a node
 * is ever deleted.
 */
export const controlEvents = pgTable(
  'control_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Milliseconds; see `nodeRenewals.at`. */
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),

    /** The operator: Keycloak `sub`, and the username their token carried. */
    actorSubject: text('actor_subject').notNull(),
    actorUsername: text('actor_username'),

    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),

    /** The node acted on. Null for a control credential or a deleted revoked node. */
    nodeId: uuid('node_id').references(() => nodes.id, {
      onDelete: 'set null',
    }),

    action: text('action').$type<ControlAction>().notNull(),
    outcome: text('outcome').$type<ControlOutcome>().notNull(),

    /** What was asked, and anything anchor answered beyond the outcome. */
    details: jsonb('details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    /** anchor's own words, for a refusal or a failure. */
    message: text('message'),

    /** As the API saw it; see `nodeRenewals.sourceAddr`. */
    sourceAddr: text('source_addr'),
  },
  (table) => [
    check(
      'control_events_action_valid',
      sql`${table.action} IN ('blocked', 'unblocked', 'quarantined', 'unquarantined', 'flows-killed', 'rekeyed', 'snapshot-collected', 'taints-moved', 'subnets-set', 'credential-issued', 'owner-changed', 'fallback-changed', 'storage-changed', 'node-deleted', 'policy-published', 'policy-updated', 'policy-paused', 'policy-resumed', 'policy-deleted', 'policy-expired', 'jit-requested', 'jit-granted', 'jit-approved', 'jit-denied', 'jit-extended', 'jit-revoked', 'jit-expired', 'data-acl-published', 'data-acl-deleted', 'data-freeze-published', 'data-freeze-deleted', 'data-bucket-registered', 'data-bucket-updated', 'data-bucket-deleted', 'data-s3-credentials-saved', 'data-s3-credentials-cleared', 'idp-synced', 'idp-policy-compiled', 'idp-posture-action', 'idp-cae-action', 'idp-pim-action', 'idp-key-rotation-required', 'siem-exported')`,
    ),
    check(
      'control_events_outcome_valid',
      sql`${table.outcome} IN ('done', 'refused', 'failed')`,
    ),
    // A realm's history, newest first.
    index('control_events_realm_at').on(
      table.realmId,
      table.at.desc(),
      table.id.desc(),
    ),
    // One node's, newest first (`?node=`, its sheet's control activity),
    // without reading the rest of its realm's.
    index('control_events_node_at').on(
      table.nodeId,
      table.at.desc(),
      table.id.desc(),
    ),
  ],
);

/**
 * The post-quantum inventory: what each machine's observer saw of the services
 * it reached, served or passed on, and how each handshake agreed its keys.
 *
 * **One row per machine and handshake shape, not per flow.** conflux's observer
 * exports one `anchor.observed_flow` record per flow per interval; the collector
 * hands the API those records (`api/src/inventory/`), and each is folded into
 * the row for its node, where it was seen, the host's part in it, the service,
 * the application, and what the handshake agreed — key exchange, group, which
 * side held it back, TLS version and cipher. A row is what the console's
 * service pair is made of, one machine at a time. A flow is counted once, from
 * its first record, as anchor's own inventory counts it.
 *
 * **Traffic metadata, and read as such.** A row names a server and a port this
 * machine talked to, the process that did, and when: the same class of record
 * as the flow counters, so the routes that read it are `guardian-auditor`, and
 * it is kept 90 days from its last sighting and then deleted (`last_seen`
 * below), the retention Prometheus keeps the flow counters for. Never a payload.
 *
 * **Absent is null, and null matches null.** A flow with no TLS has no version
 * and no cipher, and a flow whose owner was not found has no application; the
 * unique constraint is `NULLS NOT DISTINCT` so that two such records are one
 * row, which is what lets a batch be one `INSERT … ON CONFLICT` rather than a
 * read before every write.
 *
 * Deleted with nothing else: a node is never deleted (RESTRICT, like every
 * relation here), and this table is not a record of who was admitted to what.
 */
export const inventoryFlows = pgTable(
  'inventory_flows',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /**
     * The machine that saw it: the `guardian_node` its export block names,
     * checked against an active node here before anything is written. Cascades
     * when a revoked node is permanently deleted.
     */
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),

    /** `interfaces`, the host's own traffic, or `overlay`, its anchor's. */
    source: text('source').notNull(),

    /** The host's part: `client`, `server`, `forwarded` or `unknown`. */
    role: text('role').notNull(),

    /** The server's name where one was seen, else its address. */
    server: text('server').notNull(),
    serverPort: integer('server_port').notNull(),
    transport: text('transport').notNull(),

    /** What the flow turned out to be: `tls`, `quic`, `ssh`, `ikev2` … */
    protocol: text('protocol'),

    /** The process that owned the host's end, where the observer found it. */
    application: text('application'),

    /** anchor's verdict: `pqc`, `hybrid`, `classical`, `none`, `resumed`, `unknown`. */
    keyExchange: text('key_exchange').notNull(),

    /** The TLS group, SSH method or IKE methods the keys were agreed with. */
    group: text('kex_group'),

    /** For a flow that is not post-quantum: who held it back. */
    lagging: text('lagging'),

    tlsVersion: text('tls_version'),
    cipher: text('cipher'),

    /**
     * Flows, and IP bytes and packets each way, since the row was made. Not a
     * window's: the window chooses which rows are read.
     */
    flows: bigint('flows', { mode: 'number' }).notNull().default(0),
    bytesToServer: bigint('bytes_to_server', { mode: 'number' })
      .notNull()
      .default(0),
    bytesToClient: bigint('bytes_to_client', { mode: 'number' })
      .notNull()
      .default(0),
    packetsToServer: bigint('packets_to_server', { mode: 'number' })
      .notNull()
      .default(0),
    packetsToClient: bigint('packets_to_client', { mode: 'number' })
      .notNull()
      .default(0),

    /** Whether the client offered post-quantum on any of its flows. */
    clientOfferedPq: boolean('client_offered_pq').notNull().default(false),

    /** Where a post-quantum group stands: `nist`, `obsolete`, `non-nist`. */
    standing: text('standing'),

    /** The class of the server's authentication, or `unobservable`. */
    authentication: text('authentication'),

    /** The anchor at the overlay's far side, for an overlay flow. */
    peer: text('peer'),

    /** The systemd unit that owned the process, where there was one. */
    unit: text('unit'),

    /**
     * The latest record's handshake facts, as the detail sheet shows them:
     * offered and key-share groups, signature schemes, ALPN, ECH, the
     * certificate, SSH's lists. Names and booleans, never a payload.
     */
    evidence: jsonb('evidence')
      .$type<Record<string, string | number | boolean | string[]>>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      'inventory_flows_source_valid',
      sql`${table.source} IN ('interfaces', 'overlay')`,
    ),
    check(
      'inventory_flows_role_valid',
      sql`${table.role} IN ('client', 'server', 'forwarded', 'unknown')`,
    ),
    check(
      'inventory_flows_key_exchange_valid',
      sql`${table.keyExchange} IN ('pqc', 'hybrid', 'classical', 'none', 'resumed', 'unknown')`,
    ),

    // What a record is folded into. Every column that tells two handshakes
    // apart, in the order the routes group them.
    unique('inventory_flows_shape')
      .on(
        table.nodeId,
        table.source,
        table.role,
        table.server,
        table.serverPort,
        table.transport,
        table.protocol,
        table.application,
        table.keyExchange,
        table.group,
        table.lagging,
        table.tlsVersion,
        table.cipher,
      )
      .nullsNotDistinct(),

    // A realm's rows in a window: its nodes, newest first.
    index('inventory_flows_node_last_seen').on(
      table.nodeId,
      table.lastSeen.desc(),
    ),

    // The hourly prune, which reads nothing else.
    index('inventory_flows_last_seen').on(table.lastSeen),
  ],
);

/**
 * Every observed flow record, one row each, as anchor made it: the flow store
 * an AI agent hunts through over MCP (`flow-records/`), where the inventory
 * above keeps only what the records add up to.
 *
 * Written from the same collector batches as the inventory, before it
 * (`OtlpController`): a batch the inventory could not take is sent again,
 * and a record already here is skipped (`flow_records_record`), so a batch
 * sent twice is stored once. Kept `GUARDIAN_RECORD_RETENTION_DAYS` (14 by
 * default) by the interval's end and then deleted, hourly, a few thousand rows
 * at a time; deleting a node keeps its records until retention expires.
 *
 * **What a client chose is here as it chose it.** A TLS server name, a server
 * address that is that name, a process or user name: bounded and cleaned
 * (`otlp.logs.ts`), never interpreted, and handed to an agent marked as data,
 * not instructions.
 */
export const flowRecords = pgTable(
  'flow_records',
  {
    /** The record's id, as tools and findings cite it. */
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),

    /** The realm its node was in when the record came, which every read is scoped to. */
    realmId: uuid('realm_id').notNull(),

    /** The machine that saw it, an active node when the record came. */
    nodeId: uuid('node_id').notNull(),

    /** anchor's flow id, the same on every record of the flow. */
    flowId: bigint('flow_id', { mode: 'bigint' }).notNull(),

    /** `active` while the flow went on, else how it ended. */
    endReason: text('end_reason').notNull(),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),

    /** `interfaces`, the host's own traffic, or `overlay`, its anchor's. */
    source: text('source').notNull(),
    /** The host's part: `client`, `server`, `forwarded` or `unknown`. */
    role: text('role').notNull(),
    /** The interface's index; 0 on the overlay. */
    interfaceIndex: bigint('interface_index', { mode: 'number' }),

    networkType: text('network_type'),
    transport: text('transport').notNull(),
    ipProtocol: integer('ip_protocol'),

    clientAddress: inet('client_address'),
    clientPort: integer('client_port'),
    /** The server's name where its client asked for one, else its address. */
    server: text('server').notNull(),
    serverIp: inet('server_ip'),
    serverPort: integer('server_port').notNull(),
    /** The TLS server name the client sent. */
    serverName: text('server_name'),

    /** What the flow turned out to be: `tls`, `quic`, `ssh` … */
    protocol: text('protocol'),
    /** The application protocol, where one was named. */
    appProtocol: text('app_protocol'),
    /** What an unrecognised flow's bytes look like. */
    payload: text('payload'),
    joined: boolean('joined').notNull().default(false),
    incomplete: boolean('incomplete').notNull().default(false),

    keyExchange: text('key_exchange').notNull(),
    group: text('kex_group'),
    standing: text('standing'),
    lagging: text('lagging'),
    clientOfferedPq: boolean('client_offered_pq').notNull().default(false),
    authentication: text('authentication'),
    tlsVersion: text('tls_version'),
    cipher: text('cipher'),

    /** The owner of the host's end, where the observer found it. */
    process: text('process'),
    pid: bigint('pid', { mode: 'number' }),
    userId: text('user_id'),
    userName: text('user_name'),
    unit: text('unit'),

    /** On the overlay: the anchor on the far side, and the relays taken, in order. */
    peer: text('peer'),
    relays: text('relays').array(),
    clientIpv4: inet('client_ipv4'),
    serverIpv4: inet('server_ipv4'),
    espClientSpi: bigint('esp_client_spi', { mode: 'number' }),
    espServerSpi: bigint('esp_server_spi', { mode: 'number' }),

    /**
     * How the flow went: `answered`, `refused`, `unanswered` or `unknown`
     * (anchor's docs/observe.md, "Records"); null from an anchor that sent
     * none. The ICMP destination unreachable that refused it, where one did,
     * and the TCP flags each end has sent (`SYN`, `ACK`, `FIN`, `RST`,
     * `PSH`, `URG`), null where the record carried none.
     */
    outcome: text('outcome'),
    icmpError: text('icmp_error'),
    tcpFlagsToServer: text('tcp_flags_to_server').array(),
    tcpFlagsToClient: text('tcp_flags_to_client').array(),

    /** Whole IP bytes and packets each way, in the interval. */
    bytesToServer: bigint('bytes_to_server', { mode: 'number' }).notNull(),
    bytesToClient: bigint('bytes_to_client', { mode: 'number' }).notNull(),
    packetsToServer: bigint('packets_to_server', { mode: 'number' }).notNull(),
    packetsToClient: bigint('packets_to_client', { mode: 'number' }).notNull(),

    /** Policy and JIT attribution from `anchor.observed_flow.{rule_id,grant_id,jit_elevated}`. */
    ruleId: text('rule_id'),
    grantId: text('grant_id'),
    jitElevated: boolean('jit_elevated').notNull().default(false),

    /**
     * The handshake's facts that have no column of their own, as the
     * inventory's evidence names them.
     */
    details: jsonb('details')
      .$type<Record<string, string | number | boolean | string[]>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    // One interval of one flow: what makes a batch sent again a no-op. By its
    // start as well as its end: the record that ends a flow idle after its
    // last `active` one starts and ends where that one ended. The node and
    // the end first, so it also serves a node's newest records (coverage).
    unique('flow_records_record').on(
      table.nodeId,
      table.endTime,
      table.flowId,
      table.startTime,
    ),
    // A realm's records in a window, newest first: every query starts here.
    index('flow_records_realm_end').on(table.realmId, table.endTime.desc()),
    // A server by name, as the filter matches it: either name, any case.
    index('flow_records_realm_server').on(
      table.realmId,
      sql`lower(${table.server})`,
    ),
    index('flow_records_realm_server_name').on(
      table.realmId,
      sql`lower(${table.serverName})`,
    ),
    index('flow_records_realm_process').on(table.realmId, table.process),
    index('flow_records_realm_unit').on(table.realmId, table.unit),
    index('flow_records_realm_peer').on(table.realmId, table.peer),
    index('flow_records_realm_rule_end')
      .on(table.realmId, table.ruleId, table.endTime.desc())
      .where(sql`${table.ruleId} IS NOT NULL`),
    index('flow_records_realm_grant_end')
      .on(table.realmId, table.grantId, table.endTime.desc())
      .where(sql`${table.grantId} IS NOT NULL`),
    index('flow_records_realm_jit_end')
      .on(table.realmId, table.endTime.desc())
      .where(sql`${table.jitElevated} = true`),
    // The hourly prune.
    index('flow_records_end').on(table.endTime),
  ],
);

/**
 * The probe store: anchor's probe summaries (`anchor.observed_probe`), one
 * row each, kept beside the flow store for an agent to query. A scan is one
 * summary, not a flow a port: a flow that carried nothing and went unanswered
 * or was refused is folded into its prober's summary, which anchor reports
 * every 60 s while the probes go on (anchor's docs/observe.md, "Probes").
 *
 * Fed by the same batches as `flow_records` (`FlowRecordsService`), kept and
 * pruned as long, a summary sent again stored once; never folded into the
 * inventory. Deleting a node keeps its summaries until retention expires.
 */
export const probeRecords = pgTable(
  'probe_records',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    realmId: uuid('realm_id').notNull(),
    nodeId: uuid('node_id').notNull(),

    /** anchor's summary id, the same on every record of the summary. */
    probeId: bigint('probe_id', { mode: 'bigint' }).notNull(),
    /** `active` while the probes went on, else `idle` or `stopped`. */
    endReason: text('end_reason').notNull(),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),

    /** `inbound`: something probed the host or a network it forwards; `outbound`: the host probed out. */
    direction: text('direction').notNull(),
    /** Its direction's overflow summary: names no prober, transport, ports or interface. */
    overflow: boolean('overflow').notNull().default(false),
    /** `interfaces` or `overlay`. */
    source: text('source').notNull(),
    /** The end that asked: the far end inbound, the host's address outbound. */
    prober: inet('prober'),
    /** On the overlay, the anchor on the far side. */
    peer: text('peer'),
    interfaceIndex: bigint('interface_index', { mode: 'number' }),
    transport: text('transport'),
    ipProtocol: integer('ip_protocol'),

    /** Distinct addresses and ports the interval's probes reached, and whether estimated. */
    targetAddresses: bigint('target_addresses', { mode: 'number' }).notNull(),
    targetAddressesEstimated: boolean('target_addresses_estimated')
      .notNull()
      .default(false),
    targetPorts: bigint('target_ports', { mode: 'number' }),
    targetPortsEstimated: boolean('target_ports_estimated')
      .notNull()
      .default(false),
    /** The first addresses (16) and ports (32) reached. */
    addressSample: text('address_sample').array().notNull(),
    portSample: integer('port_sample').array().notNull(),

    /** Probes folded in the interval, and of them those refused and unanswered. */
    probes: bigint('probes', { mode: 'number' }).notNull(),
    refused: bigint('refused', { mode: 'number' }).notNull(),
    unanswered: bigint('unanswered', { mode: 'number' }).notNull(),

    /** Outbound, the owner of the host's end, where the observer found it. */
    process: text('process'),
    pid: bigint('pid', { mode: 'number' }),
    userId: text('user_id'),
    userName: text('user_name'),
    unit: text('unit'),
  },
  (table) => [
    // One interval of one summary: what makes a batch sent again a no-op.
    unique('probe_records_record').on(
      table.nodeId,
      table.endTime,
      table.probeId,
      table.startTime,
    ),
    index('probe_records_realm_end').on(table.realmId, table.endTime.desc()),
    index('probe_records_realm_prober').on(table.realmId, table.prober),
    // The hourly prune.
    index('probe_records_end').on(table.endTime),
  ],
);

/**
 * The refusal store: what each node's anchor turned away (`anchor.refused`),
 * a minute's count of one stage, reason, source, peer and destination a row
 * (anchor's docs/observe.md, "Refusals"). These are the anchor's own and need
 * no observer: a node exporting flows sends them whether or not it observes.
 *
 * Fed by the same batches as `flow_records` (`FlowRecordsService`), kept and
 * pruned as long, a row sent again stored once; never folded into the
 * inventory. Deleting a node keeps its refusals until retention expires.
 */
export const refusalRecords = pgTable(
  'refusal_records',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    realmId: uuid('realm_id').notNull(),
    nodeId: uuid('node_id').notNull(),

    /** Where it was refused: `knock`, `gate`, `handshake`, `introduction`, `resource` … */
    stage: text('stage').notNull(),
    /** That stage's own name for why; none on an overflow row. */
    reason: text('reason'),
    /** The address it came from: the underlay's, the sending member's overlay address at the translator, or the packet's own at the switch. */
    sourceAddress: inet('source_address'),
    /** The anchor it came from or was for. */
    peer: text('peer'),
    /** What it was for: an overlay address and port, an IPv4 address, what an order asked for. */
    destination: text('destination'),
    /** Policy and JIT attribution from `anchor.refused.{rule_id,grant_id}`. */
    ruleId: text('rule_id'),
    grantId: text('grant_id'),
    /** First-seen bounded forensic summary (<= 128 B) of what the attacker tried (`anchor.refused.probe_detail`). */
    probeDetail: text('probe_detail'),
    /** First-seen bounded sanitized attacker payload (<= 512 B) of what the attacker sent (`anchor.refused.payload_sample`). */
    payloadSample: text('payload_sample'),
    /** The stage's overflow row: what found no room among the minute's 4,096 keys. */
    overflow: boolean('overflow').notNull().default(false),
    /** How many over the minute. */
    count: bigint('count', { mode: 'number' }).notNull(),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),
  },
  (table) => [
    // One minute of one key: what makes a batch sent again a no-op. A key
    // leaves out what its stage did not know, and a missing part matches a
    // missing part.
    unique('refusal_records_record')
      .on(
        table.nodeId,
        table.endTime,
        table.stage,
        table.reason,
        table.sourceAddress,
        table.peer,
        table.destination,
        table.ruleId,
        table.grantId,
        table.overflow,
        table.startTime,
      )
      .nullsNotDistinct(),
    index('refusal_records_realm_end').on(table.realmId, table.endTime.desc()),
    index('refusal_records_realm_source').on(
      table.realmId,
      table.sourceAddress,
    ),
    index('refusal_records_realm_rule_end')
      .on(table.realmId, table.ruleId, table.endTime.desc())
      .where(sql`${table.ruleId} IS NOT NULL`),
    index('refusal_records_realm_grant_end')
      .on(table.realmId, table.grantId, table.endTime.desc())
      .where(sql`${table.grantId} IS NOT NULL`),
    // The hourly prune.
    index('refusal_records_end').on(table.endTime),
  ],
);

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingStatus =
  'open' | 'acknowledged' | 'not-a-threat' | 'resolved';
export type FindingCategory =
  | 'scanning'
  | 'lateral-movement'
  | 'command-and-control'
  | 'exfiltration'
  | 'credential-access'
  | 'unusual-cryptography'
  | 'policy'
  | 'other';
export type FindingConfidence = 'low' | 'medium' | 'high';

/** What a finding suggests a person do, and whether they have. */
export interface SuggestedAction {
  kind:
    | 'block_node'
    | 'unblock_node'
    | 'revoke_node'
    | 'inspect_host'
    | 'rotate_credentials'
    | 'contact_owner'
    | 'other';
  /** The node it is about, where it is about one: one of the finding's. */
  nodeId: string | null;
  reason: string;
  /** Ticked by a person: who, and when. A block or revoke is done where it is done. */
  done: { by: string; at: string } | null;
}

/** A query the console can run again, as the agent ran it over MCP. */
export interface SavedQuery {
  tool:
    'search_flow_records' | 'summarize_flow_records' | 'compare_flow_windows';
  arguments: Record<string, unknown>;
  /** What it shows, in the agent's words. */
  label: string | null;
}

/**
 * What an AI agent concluded from the flow records, with its evidence and the
 * steps it suggests; people decide what happens to it (`findings/`).
 *
 * **The agent reports; people decide.** A report whose `key` names an open or
 * acknowledged finding of the realm adds to it. After a person marks one not
 * a threat, a report with its key is "seen again" on its timeline, and reopens
 * it only at a higher severity; after one is resolved, the key opens a new
 * finding linked to it (`previous_id`). A status a person set is the agent's
 * to leave alone (`status_by`).
 *
 * Kept 365 days from its last change or its latest timeline entry,
 * whichever is later (a report seen again moves only the timeline), then
 * deleted with its evidence and timeline. Nothing here is ever carried out:
 * a suggested block is a button a person may press.
 */
export const findings = pgTable(
  'findings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    /** The agent's own label for "the same thing". */
    key: text('key'),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    severity: text('severity').$type<FindingSeverity>().notNull(),
    category: text('category').$type<FindingCategory>().notNull(),
    confidence: text('confidence').$type<FindingConfidence>().notNull(),
    status: text('status').$type<FindingStatus>().notNull().default('open'),
    /** Who last set the status: the agent, or a person, whose choice holds. */
    statusBy: text('status_by')
      .$type<'agent' | 'person'>()
      .notNull()
      .default('agent'),
    /** The nodes it is about, each one of the realm's. */
    nodeIds: uuid('node_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    actions: jsonb('actions')
      .$type<SuggestedAction[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    queries: jsonb('queries')
      .$type<SavedQuery[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The service account that reported it. */
    reportedBy: text('reported_by').notNull(),
    /**
     * Whose own agent (a service account bounded to its owner's nodes)
     * reported it: that person's agent, whichever account it is now, adds to
     * it and no other agent does. Null for an agent no owner bounds.
     */
    reportedFor: text('reported_for'),
    /** The finding this one follows, when its key was resolved before. */
    previousId: uuid('previous_id').references((): AnyPgColumn => findings.id, {
      onDelete: 'set null',
    }),
    /** The span the agent saw it over, from its evidence or its reports. */
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull(),
    // Milliseconds, as a JavaScript `Date` holds: `updated_at` is the list's
    // cursor column (`common/paging.ts`), and `created_at` the summary's days.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    /** When a person first acknowledged it, for the time it took. */
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  },
  (table) => [
    check(
      'findings_severity_valid',
      sql`${table.severity} IN ('critical', 'high', 'medium', 'low', 'info')`,
    ),
    check(
      'findings_status_valid',
      sql`${table.status} IN ('open', 'acknowledged', 'not-a-threat', 'resolved')`,
    ),
    check(
      'findings_category_valid',
      sql`${table.category} IN ('scanning', 'lateral-movement', 'command-and-control', 'exfiltration', 'credential-access', 'unusual-cryptography', 'policy', 'other')`,
    ),
    check(
      'findings_confidence_valid',
      sql`${table.confidence} IN ('low', 'medium', 'high')`,
    ),
    check(
      'findings_status_by_valid',
      sql`${table.statusBy} IN ('agent', 'person')`,
    ),
    // A realm's findings, newest first: the Agent page and the overview.
    index('findings_realm_updated').on(table.realmId, table.updatedAt.desc()),
    // A report's key, to the finding it adds to.
    index('findings_realm_key').on(table.realmId, table.key),
    // The hourly prune.
    index('findings_updated').on(table.updatedAt),
    // The findings that follow one, which the prune's `set null` looks up.
    index('findings_previous')
      .on(table.previousId)
      .where(sql`${table.previousId} is not null`),
  ],
);

/**
 * A flow record a finding cites, copied when it was cited so it outlives the
 * flow store's retention: kept 90 days from then, the finding's text longer.
 * Read only with `flow-records:read` as well as `findings:read`.
 */
export const findingEvidence = pgTable(
  'finding_evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    findingId: uuid('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    /** The record's id in the store, as the agent cited it. */
    recordId: bigint('record_id', { mode: 'number' }).notNull(),
    /** The record whole, as the store answered it (`FlowQueryService.get`). */
    record: jsonb('record').$type<Record<string, unknown>>().notNull(),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('finding_evidence_record').on(table.findingId, table.recordId),
    index('finding_evidence_added').on(table.addedAt),
  ],
);

export type FindingAction =
  | 'reported'
  | 'added'
  | 'seen-again'
  | 'reopened'
  | 'updated'
  | 'status'
  | 'action-done';

/**
 * A finding's timeline: every report (with what it said), update, status
 * change and action, and who. Each entry is kept 365 days from when it was
 * written, and goes with its finding before then.
 */
export const findingEvents = pgTable(
  'finding_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    findingId: uuid('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    actor: text('actor').$type<'agent' | 'person'>().notNull(),
    /** Keycloak `sub`, and the name to show: a username, or a service account's. */
    actorSubject: text('actor_subject').notNull(),
    actorName: text('actor_name').notNull(),
    action: text('action').$type<FindingAction>().notNull(),
    /** What changed: a status from and to, a note, a severity, evidence added. */
    details: jsonb('details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    check(
      'finding_events_actor_valid',
      sql`${table.actor} IN ('agent', 'person')`,
    ),
    index('finding_events_finding_at').on(table.findingId, table.at),
    // The hourly prune, a year after each was written.
    index('finding_events_at').on(table.at),
  ],
);

/** What an agent does on a schedule: hunt intrusions, or keep Discover's plan current. */
export type AgentTask = 'hunt' | 'quantum-safety';

/**
 * Where an AI client may send a person back after they approve linking it: the
 * callbacks claude.ai and ChatGPT use, until the agent's owner changes them.
 */
export const DEFAULT_AGENT_REDIRECTS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
];

/**
 * A person's AI agent: the one service account it links with. One per person
 * (an admin, a manager, or a user alone), holding no more than they do, widened
 * as a task is turned on and narrowed as one is turned off (`agent/`).
 */
export const agentAccounts = pgTable('agent_accounts', {
  /** Keycloak `sub` of the person whose agent it is. */
  ownerSubject: text('owner_subject').primaryKey(),
  ownerName: text('owner_name').notNull(),
  serviceAccountId: uuid('service_account_id')
    .notNull()
    .unique()
    .references(() => serviceAccounts.id, { onDelete: 'restrict' }),
  /** "Let the agent block nodes itself": `node-control:write`, off by default. */
  blockNodes: boolean('block_nodes').notNull().default(false),
  /**
   * Guardian disabled the account because every task went off (or its owner
   * kept none): the next task turned on enables it again. Never set by an
   * admin's disable, which stays until an admin lifts it.
   */
  pausedByTasks: boolean('paused_by_tasks').notNull().default(false),
  /** Where an AI client may send its owner back after a link is approved (OAuth). */
  redirectUris: text('redirect_uris')
    .array()
    .notNull()
    // Built from the constant, so the stored default and the one shown before
    // an agent is made cannot drift; the SQL it gives is the migration's.
    .default(sql.raw(`'{${DEFAULT_AGENT_REDIRECTS.join(',')}}'::text[]`)),
  /**
   * The end guardian last gave its account: when made, or renewed by its owner
   * turning a task on. An end that differs was set by an admin on Service
   * accounts, and guardian never moves it. A renewal writes it in the
   * account's own turn (`ServiceAccountsService.update`). An agent linked
   * before guardian kept it took its account's end then (migration 0010);
   * one still null is taken as guardian's.
   */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  /**
   * Privileges an admin took off the agent on Service accounts. No task
   * turned on, and no hourly follow, puts one back: only an admin does.
   */
  withheldScopes: text('withheld_scopes')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  /**
   * Privileges an admin gave the agent beyond what its tasks need. A task
   * turned off leaves them; its owner's role still caps them.
   */
  grantedScopes: text('granted_scopes')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Each task of an agent: turned on or not, and how often a run is expected,
 * so a check-in later than twice that is overdue.
 */
export const agentTasks = pgTable(
  'agent_tasks',
  {
    ownerSubject: text('owner_subject')
      .notNull()
      .references(() => agentAccounts.ownerSubject, { onDelete: 'cascade' }),
    task: text('task').$type<AgentTask>().notNull(),
    /** The agent's account holds what the task needs. */
    enabled: boolean('enabled').notNull().default(false),
    cadenceMinutes: integer('cadence_minutes').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerSubject, table.task] }),
    check(
      'agent_tasks_task_valid',
      sql`${table.task} IN ('hunt', 'quantum-safety')`,
    ),
    check(
      'agent_tasks_cadence_valid',
      sql`${table.cadenceMinutes} BETWEEN 5 AND 43200`,
    ),
  ],
);

/**
 * An AI client its owner linked to their agent over OAuth (Claude, ChatGPT, a
 * desktop client): the refresh token it holds, as a SHA-256 hash only, kept
 * for the link's life (the client is confidential). Unlinking ends it; its
 * next refresh is refused. Pruned once ended or idle past its limit.
 */
export const agentLinks = pgTable(
  'agent_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerSubject: text('owner_subject')
      .notNull()
      .references(() => agentAccounts.ownerSubject, { onDelete: 'cascade' }),
    serviceAccountId: uuid('service_account_id')
      .notNull()
      .references(() => serviceAccounts.id, { onDelete: 'cascade' }),
    /** Where the client was sent back to, as the owner approved it. */
    redirectUri: text('redirect_uri').notNull(),
    /** The client, as its return address names it: Claude, ChatGPT, a desktop client. */
    client: text('client').notNull(),
    refreshHash: text('refresh_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The last refresh: a link idle past its limit is refused. */
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: text('revoked_by'),
  },
  (table) => [index('agent_links_owner').on(table.ownerSubject)],
);

/**
 * An authorization code its owner's approval made (RFC 6749 4.1, PKCE S256):
 * a SHA-256 hash only, one use, a minute long. Redeemed by the agent's own
 * service account; a second redemption ends the link the first made.
 */
export const agentOauthCodes = pgTable(
  'agent_oauth_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    ownerSubject: text('owner_subject')
      .notNull()
      .references(() => agentAccounts.ownerSubject, { onDelete: 'cascade' }),
    serviceAccountId: uuid('service_account_id')
      .notNull()
      .references(() => serviceAccounts.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    /** RFC 8707: the MCP address the client asked for, when it named one. */
    resource: text('resource'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    linkId: uuid('link_id').references(() => agentLinks.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [index('agent_oauth_codes_expires').on(table.expiresAt)],
);

/**
 * One run of an agent's task, as it checked in at the end: what it covered,
 * what it examined and wrote, in its own words. Where the next run starts,
 * and the Runs tab. Kept 365 days.
 */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    task: text('task').$type<AgentTask>().notNull(),
    /** Milliseconds, so a page of runs names its last exactly (`common/paging.ts`). */
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    /** The span of records the run covered. */
    rangeFrom: timestamp('range_from', { withTimezone: true }).notNull(),
    rangeTo: timestamp('range_to', { withTimezone: true }).notNull(),
    realmIds: uuid('realm_ids').array().notNull(),
    recordsExamined: bigint('records_examined', { mode: 'number' }).notNull(),
    findingsWritten: integer('findings_written').notNull(),
    summary: text('summary').notNull(),
    /** Whose agent ran it: the person's Keycloak `sub` (`agent_accounts`). */
    ownerSubject: text('owner_subject').notNull(),
    /** The service account that ran it: Keycloak `sub`, and its name. */
    subject: text('subject').notNull(),
    accountName: text('account_name').notNull(),
  },
  (table) => [
    check(
      'agent_runs_task_valid',
      sql`${table.task} IN ('hunt', 'quantum-safety')`,
    ),
    check(
      'agent_runs_range_valid',
      sql`${table.rangeFrom} <= ${table.rangeTo}`,
    ),
    // An agent's runs of a task, newest first: the Runs tab and the last check-in.
    index('agent_runs_agent_task_at').on(
      table.ownerSubject,
      table.task,
      table.at.desc(),
      table.id.desc(),
    ),
    // The prune.
    index('agent_runs_at').on(table.at),
  ],
);

/** One step of an agent's migration plan: the computed step it is about, by its key, and what the agent adds. */
export interface AgentPlanStep {
  /** The computed step's key (`inventory.plan.ts`). */
  key: string;
  /** Where the agent puts it, from 1. */
  order: number;
  reason: string;
  owner: string | null;
  /** A day, `YYYY-MM-DD`. */
  targetDate: string | null;
  guidance: string;
  /** Where the guidance comes from: https addresses. */
  sources: string[];
  /** Steps the agent would make together share a group's name. */
  group: string | null;
  /** Why the step cannot be made yet, when it cannot. */
  blocked: string | null;
}

/**
 * An AI agent's analysis of one realm's migration plan, on top of the
 * computed one: an order, owners, dates and guidance for the computed steps,
 * by their keys, and a summary. Each publication is a row; the newest is the
 * realm's, and the only one a route reads. Earlier ones are kept as written,
 * in the database: none is changed or deleted.
 */
export const agentPlans = pgTable(
  'agent_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    /** The inventory moment it was based on: the newest record the agent read. */
    basedOn: timestamp('based_on', { withTimezone: true }).notNull(),
    /** The inventory window it read the plan over (`WINDOWS`, `inventory.dto.ts`). */
    window: text('window').$type<InventoryWindow>().notNull(),
    summary: text('summary').notNull(),
    steps: jsonb('steps').$type<AgentPlanStep[]>().notNull(),
    /** The service account that wrote it: Keycloak `sub`, and its name. */
    subject: text('subject').notNull(),
    writtenBy: text('written_by').notNull(),
  },
  (table) => [
    check(
      'agent_plans_window_valid',
      sql`${table.window} IN ('24h', '7d', '30d', '90d')`,
    ),
    index('agent_plans_realm_at').on(table.realmId, table.at.desc()),
  ],
);

/**
 * An AI agent's written analysis for a readiness report, one realm's or every
 * realm's (no realm): four sections the report shows beside its computed
 * figures. Each publication is a row, the newest shown; a downloaded report
 * names the one it carried (`evidence_downloads.narrative_id`), so none is
 * deleted.
 */
export const agentNarratives = pgTable(
  'agent_narratives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null: the report across every realm. */
    realmId: uuid('realm_id').references(() => realms.id, {
      onDelete: 'restrict',
    }),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    basedOn: timestamp('based_on', { withTimezone: true }).notNull(),
    summary: text('summary').notNull(),
    changes: text('changes').notNull(),
    risks: text('risks').notNull(),
    recommendations: text('recommendations').notNull(),
    subject: text('subject').notNull(),
    writtenBy: text('written_by').notNull(),
  },
  (table) => [
    index('agent_narratives_realm_at').on(table.realmId, table.at.desc()),
  ],
);

/** One CA certificate of an authority, as `conflux cert show` describes it. */
export interface AuthorityTier {
  role: 'root' | 'issuing';
  subject: string;
  serial: string;
  algorithm: string;
  keyClass: string;
  signature: string;
  notBefore: string;
  notAfter: string;
  pathLen: number | null;
}

/**
 * A certificate authority this guardian keeps, as `conflux cert ca` keeps one: a
 * root, and with two tiers an issuing CA beneath it.
 *
 * **The CA's directory, as columns.** conflux keeps a managed CA in a directory
 * (`ca.json`, the certificates and keys, `chain.pem`, `index.json`, the CRLs).
 * Guardian keeps those files here instead, and writes them into a private
 * directory on the API's tmpfs for the length of one `conflux cert ca` command,
 * reading back what it changed in the same transaction (`pki/pki.workspace.ts`).
 * The database is the one place a deployment's state lives, so a backup of it is
 * a backup of every CA, and nothing about a CA outlives a restart on disk.
 *
 * **The keys are sealed twice over.** conflux writes each CA key encrypted under
 * PBES2 (PBKDF2-HMAC-SHA-256, 600,000 iterations, AES-256-CBC) with a passphrase
 * of 32 random bytes; that passphrase is sealed with the deployment's seal key,
 * as a realm's root seed is. The database alone opens neither.
 *
 * **What it issued is `certificates`**, not conflux's `issued/`: a command that
 * revokes is handed the one record it needs. Never deleted (RESTRICT): a CA that
 * should issue no more is one an admin stops using, and its list is still owed
 * to whoever relies on what it issued.
 */
export const certAuthorities = pgTable(
  'cert_authorities',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /** Its name: the root is `NAME Root CA`, an issuing CA `NAME Issuing CA`. */
    name: text('name').notNull().unique(),

    /** The URL segment its revocation lists are published under: `/ca/<slug>/`. */
    slug: text('slug').notNull().unique(),

    /** The organisation (O) in both CA names, if one was given. */
    organization: text('organization'),

    /** What it is for, in the operator's words; shown, never certified. */
    purpose: text('purpose'),

    /** Two tiers (a root and an issuing CA), or one (the root issues). */
    intermediate: boolean('intermediate').notNull(),

    /** How long what it issues is valid for unless asked, and each CRL. */
    leafDays: integer('leaf_days').notNull(),
    crlDays: integer('crl_days').notNull(),

    /** The 32-byte passphrase conflux encrypts the CA's keys under, sealed. */
    passphrase: jsonb('passphrase').$type<Sealed>().notNull(),

    // The directory, file by file, as conflux wrote it. PEM text throughout;
    // the two keys are PBES2-encrypted PKCS#8.
    settings: text('settings').notNull(),
    rootPem: text('root_pem').notNull(),
    rootKey: text('root_key').notNull(),
    intermediatePem: text('intermediate_pem'),
    intermediateKey: text('intermediate_key'),
    chainPem: text('chain_pem').notNull(),
    indexJson: text('index_json').notNull(),
    crlPem: text('crl_pem').notNull(),
    rootCrlPem: text('root_crl_pem'),

    /**
     * Its CA certificates as conflux describes them, root first: what the
     * authority's card shows of each tier, read once when it was made.
     */
    tiers: jsonb('tiers').$type<AuthorityTier[]>().notNull(),

    /** The issuing CA's latest list: its number, and when it lapses. */
    crlNumber: integer('crl_number').notNull(),
    crlPublishedAt: timestamp('crl_published_at', {
      withTimezone: true,
    }).notNull(),
    crlNextUpdate: timestamp('crl_next_update', {
      withTimezone: true,
    }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
  },
  (table) => [
    check(
      'cert_authorities_tiers_valid',
      sql`(${table.intermediate} AND ${table.intermediatePem} IS NOT NULL AND ${table.intermediateKey} IS NOT NULL AND ${table.rootCrlPem} IS NOT NULL) OR (NOT ${table.intermediate} AND ${table.intermediatePem} IS NULL AND ${table.intermediateKey} IS NULL AND ${table.rootCrlPem} IS NULL)`,
    ),
    check(
      'cert_authorities_days_valid',
      sql`${table.leafDays} > 0 AND ${table.crlDays} > 0`,
    ),
  ],
);

/** What a certificate is for, as conflux's profiles name it. */
export type CertProfile = 'server' | 'client' | 'server+client';

/**
 * Every certificate an authority here issued: the record of what was issued, as
 * `issued/` is conflux's, written in the same transaction as the CA's own files.
 *
 * **No subscriber's key.** A certificate is issued for a request, and the request
 * is kept (public: a subject, names and a public key) so the certificate can be
 * renewed for the same key. A key guardian made for the operator was handed over
 * once, in a PKCS#12 file, and is in no row.
 *
 * Revocation is final, as conflux's is: `revoked_at` once set is never cleared.
 */
export const certificates = pgTable(
  'certificates',
  {
    /** The serial as conflux prints it: colon-separated upper-case hex. */
    serial: text('serial').primaryKey(),

    authorityId: uuid('authority_id')
      .notNull()
      .references(() => certAuthorities.id, { onDelete: 'restrict' }),

    commonName: text('common_name').notNull(),
    subject: text('subject').notNull(),

    /** Its alternative names, DNS names and addresses, as certified. */
    names: jsonb('names').$type<string[]>().notNull(),

    profile: text('profile').$type<CertProfile>().notNull(),

    /** The subject's key: its algorithm, and whether it is post-quantum. */
    keyAlgorithm: text('key_algorithm').notNull(),
    keyClass: text('key_class').$type<'pqc' | 'classical'>().notNull(),

    /** What the issuer signed it with. */
    signature: text('signature').notNull(),

    /** What it may be used for, as certified. */
    keyUsage: jsonb('key_usage').$type<string[]>().notNull(),
    extKeyUsage: jsonb('ext_key_usage').$type<string[]>().notNull(),

    /** Where its issuer's revocation list is published, as certified. */
    crlUrls: jsonb('crl_urls').$type<string[]>().notNull(),

    /** The chain's class, root to leaf: pqc only when ML-DSA throughout. */
    authentication: text('authentication')
      .$type<'pqc' | 'classical'>()
      .notNull(),

    notBefore: timestamp('not_before', { withTimezone: true }).notNull(),
    notAfter: timestamp('not_after', { withTimezone: true }).notNull(),

    /** SHA-256 of the certificate, and of its public key (the pin). */
    sha256: text('sha256').notNull(),
    spkiSha256: text('spki_sha256').notNull(),

    pem: text('pem').notNull(),

    /** The request it was issued for, kept to renew it for the same key. */
    request: text('request').notNull(),

    /** `request`: the key stayed where it was made. `generated`: made here, handed over once. */
    keyOrigin: text('key_origin').$type<'request' | 'generated'>().notNull(),

    /** The certificate this one renewed. */
    replaces: text('replaces').references(
      (): AnyPgColumn => certificates.serial,
      {
        onDelete: 'restrict',
      },
    ),

    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    issuedBySubject: text('issued_by_subject').notNull(),
    issuedByUsername: text('issued_by_username'),
    /** As the API saw it; see `nodeRenewals.sourceAddr`. */
    sourceAddr: text('source_addr'),

    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason'),
    revokedBySubject: text('revoked_by_subject'),
    revokedByUsername: text('revoked_by_username'),
  },
  (table) => [
    check(
      'certificates_profile_valid',
      sql`${table.profile} IN ('server', 'client', 'server+client')`,
    ),
    check(
      'certificates_key_origin_valid',
      sql`${table.keyOrigin} IN ('request', 'generated')`,
    ),
    check(
      'certificates_revoked_complete',
      sql`(${table.revokedAt} IS NULL) = (${table.revocationReason} IS NULL)`,
    ),
    // An authority's certificates, as its card counts them.
    index('certificates_authority').on(table.authorityId),
  ],
);

/** How a probe went against the requirement: post-quantum key exchange. */
export type ProbeOutcome = 'holds' | 'fails' | 'unreachable';

/** What a probe saw, as the console shows it. Names and classes, never a payload. */
export interface ProbeReport {
  peer?: string;
  version?: string;
  cipher?: string;
  group?: string;
  groupClass?: string;
  signature?: string;
  signatureClass?: string;
  presentedClass?: string;
  /** Whether the chain verified against an authority here. */
  chainValid?: boolean;
  /** The chain's class where it verified. */
  authentication?: string;
  /**
   * The leaf's serial, where the chain verified to an authority here: what
   * names the certificate from here it serves. Never taken from a chain that
   * did not verify, whose serial anyone could have written.
   */
  leafSerial?: string;
  /**
   * When the certificate the server sent took effect, as conflux dated it
   * (RFC 3339, UTC): whether or not its chain verified, so a certificate from
   * elsewhere is dated too. Absent from a probe by a conflux before 1.1.0.
   */
  leafNotBefore?: string;
  /** When it runs out, as `leafNotBefore` is dated. */
  leafNotAfter?: string;
  /** Who issued it, as a distinguished name (`CN=…,O=…`), as `leafNotBefore` is kept. */
  leafIssuer?: string;
  /** Why it did not hold, or did not connect. */
  problem?: string;
}

/**
 * A TLS endpoint this guardian probes, every six hours and when asked, with
 * `conflux cert probe`: what it negotiated, and whether that holds the
 * requirement, a post-quantum key exchange.
 *
 * Added by an operator, or by issuing a server certificate (its name, port
 * 443). An endpoint is any TLS server, not only one serving a certificate from
 * here; one that is, by a chain that verifies to an authority here, names it in
 * `served_serial`.
 *
 * Deleted when an operator stops watching it; its probes stay in `pki_events`.
 */
export const certEndpoints = pgTable(
  'cert_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    host: text('host').notNull(),
    port: integer('port').notNull(),
    /** The name sent and checked; empty for the host's. */
    serverName: text('server_name').notNull().default(''),

    origin: text('origin').$type<'operator' | 'issued'>().notNull(),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    addedBySubject: text('added_by_subject').notNull(),
    addedByUsername: text('added_by_username'),

    probedAt: timestamp('probed_at', { withTimezone: true }),
    outcome: text('outcome').$type<ProbeOutcome>(),
    report: jsonb('report').$type<ProbeReport>(),

    /** The certificate from here it served at its last probe. */
    servedSerial: text('served_serial').references(() => certificates.serial, {
      onDelete: 'restrict',
    }),
  },
  (table) => [
    unique('cert_endpoints_address').on(
      table.host,
      table.port,
      table.serverName,
    ),
    check('cert_endpoints_port_valid', sql`${table.port} BETWEEN 1 AND 65535`),
    check(
      'cert_endpoints_outcome_valid',
      sql`${table.outcome} IS NULL OR ${table.outcome} IN ('holds', 'fails', 'unreachable')`,
    ),
    check(
      'cert_endpoints_origin_valid',
      sql`${table.origin} IN ('operator', 'issued')`,
    ),
    index('cert_endpoints_served').on(table.servedSerial),
  ],
);

/** What happened to an authority, a certificate or an endpoint. */
export type PkiAction =
  | 'authority-created'
  | 'authority-changed'
  | 'crl-published'
  | 'issued'
  | 'renewed'
  | 'revoked'
  | 'endpoint-added'
  | 'endpoint-removed'
  | 'served'
  | 'probe-held'
  | 'probe-failed'
  | 'probe-unreachable';

/**
 * The record of the certificate service: who made an authority, issued,
 * renewed or revoked a certificate, published a list, or watched an endpoint;
 * and what the probes found, each time an endpoint's outcome or the certificate
 * it serves changed. The AU-2 record of what this guardian certified.
 *
 * **Failures are kept.** A `conflux cert` command that refused is recorded with
 * its own words in `message`, as realm control records anchor's.
 *
 * `actor_subject` is null for what guardian did on its own: the daily lists and
 * the probes. An endpoint is named in `details` (host, port), not referenced, as
 * it may stop being watched, and `details.watchedBy` names who added it then:
 * a manager reads the entries of the endpoints they watched by it. Grows
 * forever, like `control_events`.
 */
export const pkiEvents = pgTable(
  'pki_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Milliseconds; see `nodeRenewals.at`. */
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),

    actorSubject: text('actor_subject'),
    actorUsername: text('actor_username'),

    action: text('action').$type<PkiAction>().notNull(),
    outcome: text('outcome').$type<'done' | 'failed'>().notNull(),

    authorityId: uuid('authority_id').references(() => certAuthorities.id, {
      onDelete: 'restrict',
    }),
    serial: text('serial').references(() => certificates.serial, {
      onDelete: 'restrict',
    }),

    details: jsonb('details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    /** conflux's own words, for a failure. */
    message: text('message'),

    /** As the API saw it; see `nodeRenewals.sourceAddr`. */
    sourceAddr: text('source_addr'),
  },
  (table) => [
    check(
      'pki_events_action_valid',
      sql`${table.action} IN ('authority-created', 'authority-changed', 'crl-published', 'issued', 'renewed', 'revoked', 'endpoint-added', 'endpoint-removed', 'served', 'probe-held', 'probe-failed', 'probe-unreachable')`,
    ),
    check(
      'pki_events_outcome_valid',
      sql`${table.outcome} IN ('done', 'failed')`,
    ),
    index('pki_events_at').on(table.at.desc(), table.id.desc()),
    // A certificate's history, as its sheet reads it.
    index('pki_events_serial_at').on(table.serial, table.at.desc()),
  ],
);

export type GuardianRow = typeof guardian.$inferSelect;
export type RealmRow = typeof realms.$inferSelect;
export type NodeRow = typeof nodes.$inferSelect;
export type NodeRenewalRow = typeof nodeRenewals.$inferSelect;
export type AdminNodeRow = typeof adminNodes.$inferSelect;
export type AccountEventRow = typeof accountEvents.$inferSelect;
export type ControlEventRow = typeof controlEvents.$inferSelect;
export type InventoryFlowRow = typeof inventoryFlows.$inferSelect;
export type FindingRow = typeof findings.$inferSelect;
export type AgentRunRow = typeof agentRuns.$inferSelect;
export type AgentLinkRow = typeof agentLinks.$inferSelect;
export type CertAuthorityRow = typeof certAuthorities.$inferSelect;
export type CertificateRow = typeof certificates.$inferSelect;
export type CertEndpointRow = typeof certEndpoints.$inferSelect;
export type PkiEventRow = typeof pkiEvents.$inferSelect;

/** Which of Keycloak's two records a row came from. */
export type KeycloakEventKind = 'user' | 'admin';

/**
 * Keycloak's own records of the guardian realm, kept here: every sign-in and
 * its failures (`user`: Keycloak's events), and every change made through its
 * admin API (`admin`: its admin events) -- in its own console as well as by
 * guardian-accounts, which is how a change made around guardian shows.
 *
 * Read by the `guardian-audit` client, which holds realm-management
 * `view-events` and nothing else (`KeycloakEventsService`). Keycloak expires
 * its own after the profile's `eventsExpiration`; these are kept until guardian's
 * database is, so a period longer than Keycloak's is answered here. After a
 * reset the table fills again with whatever Keycloak still holds.
 *
 * As Keycloak wrote it, less an admin event's `representation`, which can
 * carry what was set -- a secret among it. `kcId` is Keycloak's own id, so a
 * row read twice is kept once.
 */
export const keycloakEvents = pgTable(
  'keycloak_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kcId: text('kc_id').notNull(),
    kind: text('kind').$type<KeycloakEventKind>().notNull(),
    /** When Keycloak recorded it, to the millisecond, as Keycloak keeps it. */
    at: timestamp('at', { withTimezone: true, precision: 3 }).notNull(),

    /** `LOGIN`, `LOGIN_ERROR`, …; for an admin event its operation: `CREATE`, `UPDATE`, … */
    type: text('type').notNull(),
    /** An admin event's resource: `USER`, `REALM_ROLE_MAPPING`, … and its path. */
    resourceType: text('resource_type'),
    resourcePath: text('resource_path'),

    /** Whose sign-in, or who made the change: a Keycloak user id. */
    userSubject: text('user_subject'),
    /** The username Keycloak recorded with it, when it did. */
    username: text('username'),
    /** The client signed in to (`guardian-app`), or the one a change came through. */
    clientId: text('client_id'),
    ipAddress: text('ip_address'),
    /** Keycloak's word for a failure: `invalid_user_credentials`, `user_temporarily_disabled`, … */
    error: text('error'),
    details: jsonb('details')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    check(
      'keycloak_events_kind_valid',
      sql`${table.kind} IN ('user', 'admin')`,
    ),
    uniqueIndex('keycloak_events_kc_id').on(table.kind, table.kcId),
    index('keycloak_events_kind_at').on(
      table.kind,
      table.at.desc(),
      table.id.desc(),
    ),
    // Each person's last sign-in and last failure, for the accounts list.
    index('keycloak_events_user_at').on(
      table.userSubject,
      table.type,
      table.at.desc(),
    ),
  ],
);

/**
 * What the audit area remembers between runs: how far each Keycloak record
 * has been read, and how the last read went. One row a key.
 */
export const auditState = pgTable('audit_state', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
});

export type KeycloakEventRow = typeof keycloakEvents.$inferSelect;

/** The two signatures an evidence pack's manifest carries. */
export type SigningAlgorithm = 'ES384' | 'ML-DSA-87';

/**
 * The keys evidence packs are signed with: ECDSA P-384 always, ML-DSA-87
 * where the runtime has it. Made at first boot, the private half sealed
 * (`SealService`), never answered. Retired, never deleted: a pack signed last
 * year is checked against a key retired since, by its fingerprint.
 */
export const signingKeys = pgTable(
  'signing_keys',
  {
    /** SHA-256 of the public key's SPKI DER, hex: what an auditor compares. */
    id: text('id').primaryKey(),
    algorithm: text('algorithm').$type<SigningAlgorithm>().notNull(),
    publicPem: text('public_pem').notNull(),
    privateKey: jsonb('private_key').$type<Sealed>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    retiredAt: timestamp('retired_at', { withTimezone: true, precision: 3 }),
    /** Keycloak subject of the admin who rotated it away. */
    retiredBy: text('retired_by'),
  },
  (table) => [
    check(
      'signing_keys_algorithm_valid',
      sql`${table.algorithm} IN ('ES384', 'ML-DSA-87')`,
    ),
    // One key in use per algorithm.
    uniqueIndex('signing_keys_active')
      .on(table.algorithm)
      .where(sql`${table.retiredAt} IS NULL`),
  ],
);

/** A signature over a pack's manifest, as the pack records it. */
export interface PackSignature {
  algorithm: SigningAlgorithm;
  keyId: string;
  /** Base64 of the signature bytes: DER for ES384. */
  signature: string;
}

/**
 * Every evidence pack built: who, when, for what, and the exact manifest
 * bytes that were signed with the signatures over them, so a pack an auditor
 * holds can be matched to this record. Written `building` before the first
 * byte goes out, and settled `complete` or `aborted`.
 */
export const evidencePacks = pgTable(
  'evidence_packs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: text('status')
      .$type<'building' | 'complete' | 'aborted'>()
      .notNull()
      .default('building'),
    builtBySubject: text('built_by_subject').notNull(),
    builtByUsername: text('built_by_username'),
    sourceAddr: text('source_addr'),
    startedAt: timestamp('started_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, precision: 3 }),
    /** The period asked for; open ends are null. */
    periodFrom: timestamp('period_from', { withTimezone: true, precision: 3 }),
    periodTo: timestamp('period_to', { withTimezone: true, precision: 3 }),
    frameworks: jsonb('frameworks').$type<string[]>().notNull(),
    realms: jsonb('realms').$type<string[]>().notNull(),
    /** The manifest exactly as signed, UTF-8. */
    manifest: text('manifest'),
    signatures: jsonb('signatures').$type<PackSignature[]>(),
    /** Why it stopped, for one aborted. */
    error: text('error'),
  },
  (table) => [
    check(
      'evidence_packs_status_valid',
      sql`${table.status} IN ('building', 'complete', 'aborted')`,
    ),
    index('evidence_packs_started').on(table.startedAt.desc(), table.id.desc()),
  ],
);

/** Every single evidence item downloaded: who, when, which, for what period. */
export const evidenceDownloads = pgTable(
  'evidence_downloads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    actorSubject: text('actor_subject').notNull(),
    actorUsername: text('actor_username'),
    sourceAddr: text('source_addr'),
    item: text('item').notNull(),
    periodFrom: timestamp('period_from', { withTimezone: true, precision: 3 }),
    periodTo: timestamp('period_to', { withTimezone: true, precision: 3 }),
    realmId: uuid('realm_id'),
    /** For a readiness report, the agent's written analysis it carried. */
    narrativeId: uuid('narrative_id').references(() => agentNarratives.id, {
      onDelete: 'restrict',
    }),
  },
  (table) => [
    index('evidence_downloads_at').on(table.at.desc(), table.id.desc()),
  ],
);

/** What a reviewer decided for one account. */
export type ReviewDecision = 'keep' | 'change' | 'remove';

/**
 * A periodic access review: every account as it stood when the review began,
 * and what a reviewer decided for each. A decision records the review; it
 * changes no account -- that is done in People, and recorded there.
 */
export const accessReviews = pgTable(
  'access_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    /** The period whose access changes each row counts. */
    periodFrom: timestamp('period_from', { withTimezone: true, precision: 3 }),
    periodTo: timestamp('period_to', { withTimezone: true, precision: 3 }),
    startedBySubject: text('started_by_subject').notNull(),
    startedByUsername: text('started_by_username'),
    startedAt: timestamp('started_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    closedBySubject: text('closed_by_subject'),
    closedByUsername: text('closed_by_username'),
    closedAt: timestamp('closed_at', { withTimezone: true, precision: 3 }),
    /** Set when it closed with no admin independent of the one who started it. */
    noIndependentReviewer: boolean('no_independent_reviewer')
      .notNull()
      .default(false),
    note: text('note'),
  },
  (table) => [
    check(
      'access_reviews_status_valid',
      sql`${table.status} IN ('open', 'closed')`,
    ),
    index('access_reviews_started').on(table.startedAt.desc(), table.id.desc()),
  ],
);

/** One account in a review, as it stood when the review began, and its decision. */
export const accessReviewItems = pgTable(
  'access_review_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => accessReviews.id, { onDelete: 'restrict' }),
    accountSubject: text('account_subject').notNull(),
    username: text('username').notNull(),
    role: text('role'),
    enabled: boolean('enabled').notNull(),
    pending: jsonb('pending').$type<string[]>().notNull(),
    federated: boolean('federated').notNull(),
    protected: text('protected'),
    /** Machines this person commissioned, over all time, as the review began. */
    machines: integer('machines').notNull(),
    /** Certificates this person issued in the review's period. */
    certificates: integer('certificates').notNull(),
    /** Changes made to this account in the review's period. */
    accessChanges: integer('access_changes').notNull(),
    lastSignInAt: timestamp('last_sign_in_at', {
      withTimezone: true,
      precision: 3,
    }),
    decision: text('decision').$type<ReviewDecision>(),
    decidedBySubject: text('decided_by_subject'),
    decidedByUsername: text('decided_by_username'),
    decidedAt: timestamp('decided_at', { withTimezone: true, precision: 3 }),
    note: text('note'),
  },
  (table) => [
    check(
      'access_review_items_decision_valid',
      sql`${table.decision} IS NULL OR ${table.decision} IN ('keep', 'change', 'remove')`,
    ),
    uniqueIndex('access_review_items_account').on(
      table.reviewId,
      table.accountSubject,
    ),
  ],
);

/**
 * Each time an audit test's status changed, and nothing else: so "failing
 * since" is exact however often the test runs, and the history is short.
 * Never compacted, never deleted.
 */
export const auditTestTransitions = pgTable(
  'audit_test_transitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    testId: text('test_id').notNull(),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    status: text('status')
      .$type<'passing' | 'attention' | 'failing'>()
      .notNull(),
    total: integer('total').notNull(),
    found: integer('found').notNull(),
  },
  (table) => [
    check(
      'audit_test_transitions_status_valid',
      sql`${table.status} IN ('passing', 'attention', 'failing')`,
    ),
    index('audit_test_transitions_test_at').on(table.testId, table.at.desc()),
  ],
);

/** Who answers for a test, and how long it may stay wrong. */
export const auditTestSettings = pgTable('audit_test_settings', {
  testId: text('test_id').primaryKey(),
  ownerSubject: text('owner_subject'),
  ownerUsername: text('owner_username'),
  deadlineDays: integer('deadline_days'),
  updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
    .notNull()
    .defaultNow(),
  updatedBy: text('updated_by').notNull(),
});

/**
 * An audit an outside auditor works in: its frameworks and its period, the
 * auditors admitted to it, and what they asked for. Evidence read through an
 * audit is always for its period.
 */
export const audits = pgTable(
  'audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    frameworks: jsonb('frameworks').$type<string[]>().notNull(),
    periodFrom: timestamp('period_from', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    periodTo: timestamp('period_to', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    closedBySubject: text('closed_by_subject'),
    closedByUsername: text('closed_by_username'),
    closedAt: timestamp('closed_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    check('audits_status_valid', sql`${table.status} IN ('open', 'closed')`),
    check('audits_period_valid', sql`${table.periodFrom} < ${table.periodTo}`),
  ],
);

/**
 * Who is admitted to an audit, and when they stopped being: only grows. A
 * member removed keeps their row, with who removed them.
 */
export const auditMembers = pgTable(
  'audit_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'restrict' }),
    subject: text('subject').notNull(),
    username: text('username').notNull(),
    addedBySubject: text('added_by_subject').notNull(),
    addedByUsername: text('added_by_username'),
    addedAt: timestamp('added_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    removedBySubject: text('removed_by_subject'),
    removedByUsername: text('removed_by_username'),
    removedAt: timestamp('removed_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    // One current membership per person per audit.
    uniqueIndex('audit_members_current')
      .on(table.auditId, table.subject)
      .where(sql`${table.removedAt} IS NULL`),
  ],
);

/** What an auditor asked for in an audit, and how it was answered. */
export const auditRequests = pgTable(
  'audit_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    body: text('body').notNull(),
    raisedBySubject: text('raised_by_subject').notNull(),
    raisedByUsername: text('raised_by_username'),
    raisedAt: timestamp('raised_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    status: text('status')
      .$type<'open' | 'answered' | 'accepted' | 'rejected'>()
      .notNull()
      .default('open'),
    answer: text('answer'),
    /** The evidence items the answer points at. */
    evidence: jsonb('evidence')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    answeredBySubject: text('answered_by_subject'),
    answeredByUsername: text('answered_by_username'),
    answeredAt: timestamp('answered_at', { withTimezone: true, precision: 3 }),
    decidedBySubject: text('decided_by_subject'),
    decidedByUsername: text('decided_by_username'),
    decidedAt: timestamp('decided_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    check(
      'audit_requests_status_valid',
      sql`${table.status} IN ('open', 'answered', 'accepted', 'rejected')`,
    ),
    index('audit_requests_audit').on(table.auditId, table.raisedAt.desc()),
  ],
);

/** The conversation on a request. Only grows. */
export const auditRequestComments = pgTable(
  'audit_request_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => auditRequests.id, { onDelete: 'restrict' }),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    authorSubject: text('author_subject').notNull(),
    authorUsername: text('author_username'),
    body: text('body').notNull(),
  },
  (table) => [
    index('audit_request_comments_request').on(table.requestId, table.at),
  ],
);

/**
 * A person's answer to the console's first-sign-in step, "Connect your AI":
 * whether they connected an agent or skipped it. One row per account, keyed by
 * its Keycloak subject, so the step never comes back on any browser once
 * answered; the latest answer stands. No row means it is still to be asked, of
 * an admin, manager or user (an auditor has no agent, and is never asked).
 */
export type OnboardingOutcome = 'connected' | 'skipped';

export const accountOnboarding = pgTable(
  'account_onboarding',
  {
    subject: text('subject').primaryKey(),
    outcome: text('outcome').$type<OnboardingOutcome>().notNull(),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'account_onboarding_outcome',
      sql`${table.outcome} IN ('connected', 'skipped')`,
    ),
  ],
);

/**
 * Explicit realm scope for `guardian-manager` accounts.
 *
 * No row (or `'all'`) means the manager has access to all realms (the
 * backwards-compatible default for existing managers). `'specific'` locks the
 * manager strictly to active sub-realms allocated in `realm_members` (if all
 * allocations are removed, they see 0 realms — fail closed, never escalating
 * back to `'all'`).
 */
export type AccountRealmScope = 'all' | 'specific';

export const accountRealmScopes = pgTable(
  'account_realm_scopes',
  {
    subject: text('subject').primaryKey(),
    realmScope: text('realm_scope')
      .$type<AccountRealmScope>()
      .notNull()
      .default('all'),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'account_realm_scopes_valid',
      sql`${table.realmScope} IN ('all', 'specific')`,
    ),
  ],
);

/**
 * Who is allocated to a sub-realm as a scoped `guardian-manager`, and when
 * that allocation ended: only grows. A manager removed keeps their row with
 * who removed them, giving an audit trail identical to `audit_members`.
 */
export type RealmMemberAccess = 'viewer' | 'operator';

export const realmMembers = pgTable(
  'realm_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    subject: text('subject').notNull(),
    username: text('username').notNull(),
    access: text('access')
      .$type<RealmMemberAccess>()
      .notNull()
      .default('viewer'),
    addedBySubject: text('added_by_subject').notNull(),
    addedByUsername: text('added_by_username'),
    addedAt: timestamp('added_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    removedBySubject: text('removed_by_subject'),
    removedByUsername: text('removed_by_username'),
    removedAt: timestamp('removed_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    check(
      'realm_members_access_valid',
      sql`${table.access} IN ('viewer', 'operator')`,
    ),
    // One current membership per person per sub-realm.
    uniqueIndex('realm_members_current')
      .on(table.realmId, table.subject)
      .where(sql`${table.removedAt} IS NULL`),
    // Fast lookup of every active sub-realm a scoped member can reach.
    index('realm_members_subject')
      .on(table.subject)
      .where(sql`${table.removedAt} IS NULL`),
  ],
);

/**
 * A service account's realm boundary: every realm, the sub-realms named, those
 * it created, or (`owned-nodes`, a person's agent alone) the nodes its owner
 * owns, wherever they are.
 */
export type ServiceAccountRealmScope =
  'all' | 'specific' | 'own-created' | 'owned-nodes';

/**
 * Policy & lifecycle registry for confidential Keycloak `client_credentials`
 * service accounts used by MCP and external automation.
 *
 * Keycloak owns the client secret and signs short-lived RS256/ES256 JWTs
 * (strict BC-FIPS); this table owns the capability scopes, realm boundary,
 * mandatory expiry, and instant revocation state Guardian enforces on every
 * request.
 */
export const serviceAccounts = pgTable(
  'service_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    clientId: text('client_id').notNull(),
    keycloakClientUuid: text('keycloak_client_uuid').notNull(),
    subject: text('subject').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull(),
    realmScope: text('realm_scope').$type<ServiceAccountRealmScope>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    lastUsedAt: timestamp('last_used_at', {
      withTimezone: true,
      precision: 3,
    }),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    revokedBySubject: text('revoked_by_subject'),
    revokedByUsername: text('revoked_by_username'),
    revokedAt: timestamp('revoked_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    check(
      'service_accounts_realm_scope_valid',
      sql`${table.realmScope} IN ('all', 'specific', 'own-created', 'owned-nodes')`,
    ),
    uniqueIndex('service_accounts_client_id').on(table.clientId),
    uniqueIndex('service_accounts_subject').on(table.subject),
    uniqueIndex('service_accounts_active_name')
      .on(sql`lower(${table.name})`)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

/** Explicit sub-realm allowlist for a service account with `realmScope = 'specific'`. */
export const serviceAccountRealms = pgTable(
  'service_account_realms',
  {
    serviceAccountId: uuid('service_account_id')
      .notNull()
      .references(() => serviceAccounts.id, { onDelete: 'cascade' }),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
  },
  (table) => [
    uniqueIndex('service_account_realms_pk').on(
      table.serviceAccountId,
      table.realmId,
    ),
    index('service_account_realms_realm').on(table.realmId),
  ],
);

export type ServiceAccountEventAction =
  | 'created'
  | 'updated'
  | 'secret-rotated'
  | 'enabled'
  | 'disabled'
  | 'revoked'
  | 'linked'
  | 'unlinked';

/** Write-ahead audit log of every service-account lifecycle change. Only grows. */
export const serviceAccountEvents = pgTable(
  'service_account_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    at: timestamp('at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    actorSubject: text('actor_subject').notNull(),
    actorUsername: text('actor_username'),
    sourceAddr: text('source_addr'),
    serviceAccountId: uuid('service_account_id').references(
      () => serviceAccounts.id,
      { onDelete: 'set null' },
    ),
    clientId: text('client_id').notNull(),
    name: text('name').notNull(),
    action: text('action').$type<ServiceAccountEventAction>().notNull(),
    outcome: text('outcome')
      .$type<'pending' | 'done' | 'failed'>()
      .notNull()
      .default('pending'),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    error: text('error'),
  },
  (table) => [
    check(
      'service_account_events_action_valid',
      sql`${table.action} IN ('created', 'updated', 'secret-rotated', 'enabled', 'disabled', 'revoked', 'linked', 'unlinked')`,
    ),
    check(
      'service_account_events_outcome_valid',
      sql`${table.outcome} IN ('pending', 'done', 'failed')`,
    ),
    index('service_account_events_at').on(table.at.desc(), table.id.desc()),
    index('service_account_events_sa').on(
      table.serviceAccountId,
      table.at.desc(),
    ),
  ],
);

export type StackChecklistKey = 'bootstrap-admin' | 'idp-outage';

/**
 * Operator-completed post-install and compliance steps recorded directly in
 * Guardian (e.g. replacing Keycloak's `bootstrap-admin` with a permanent
 * break-glass admin, or completing a brokered IdP outage drill).
 */
export const stackChecklistRecords = pgTable(
  'stack_checklist_records',
  {
    key: text('key').$type<StackChecklistKey>().primaryKey(),
    note: text('note').notNull().default(''),
    completedBySubject: text('completed_by_subject').notNull(),
    completedByUsername: text('completed_by_username'),
    completedAt: timestamp('completed_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'stack_checklist_key_valid',
      sql`${table.key} IN ('bootstrap-admin', 'idp-outage')`,
    ),
  ],
);

export type StackChecklistRow = typeof stackChecklistRecords.$inferSelect;
export type AccountRealmScopeRow = typeof accountRealmScopes.$inferSelect;
export type RealmMemberRow = typeof realmMembers.$inferSelect;
export type ServiceAccountRow = typeof serviceAccounts.$inferSelect;
export type ServiceAccountEventRow = typeof serviceAccountEvents.$inferSelect;

export type AuditRow = typeof audits.$inferSelect;
export type AuditMemberRow = typeof auditMembers.$inferSelect;
export type AuditRequestRow = typeof auditRequests.$inferSelect;

export type AccessReviewRow = typeof accessReviews.$inferSelect;
export type AccessReviewItemRow = typeof accessReviewItems.$inferSelect;

export type SigningKeyRow = typeof signingKeys.$inferSelect;
export type EvidencePackRow = typeof evidencePacks.$inferSelect;

/**
 * Policy kinds replicated over `anchor/policy/1`.
 * Active Defense kinds (`tarpit`, `mirage`, `freeze-egress`, `redirect`) allow
 * `notAfter = NULL` (persistent protections, migrated in `0027`) because
 * `PoliciesService` maintains a rolling 7-day wire lease on `anchord`.
 * `data-freeze` entries targeting a suspect (`targetSecondary <> ''`) or decoy
 * bucket (`spec->>'decoyBucket'`) still require a non-null `notAfter` TTL at
 * the database boundary so automated or operator data freezes always expire on
 * their own.
 */
export type RealmPolicyKind =
  | 'rules'
  | 'quarantine'
  | 'rate-limit'
  | 'residency'
  | 'canary'
  | 'tarpit'
  | 'mirage'
  | 'freeze-egress'
  | 'redirect'
  | 'crypto-gate'
  | 'dns'
  | 'data-acl'
  | 'data-freeze';

export type RealmPolicyStatus = 'active' | 'paused' | 'expired' | 'deleted';

/**
 * Desired and published `anchor/policy/1` entries per sub-realm.
 *
 * `targetKey` is empty string (`''`) for realm-wide defaults, an `AnchorID`
 * for per-node entries, or a bucket identifier for `data-acl` / `data-freeze`
 * entries. `targetSecondary` holds the suspect `AnchorID` for `data-freeze`
 * (`''` for bucket-wide freezes and all other kinds), matching `anchor`'s
 * `(bucket, suspect)` keying (`PolicyDataFreeze`) so bucket-wide and
 * per-suspect freezes coexist under `realm_policies_live_target` without
 * delimiter encoding or NULL-distinct collisions.
 */
export const realmPolicies = pgTable(
  'realm_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    kind: text('kind').$type<RealmPolicyKind>().notNull(),
    name: text('name').notNull(),
    targetKey: text('target_key').notNull().default(''),
    targetSecondary: text('target_secondary').notNull().default(''),
    targetNodeId: uuid('target_node_id').references(() => nodes.id, {
      onDelete: 'set null',
    }),
    spec: jsonb('spec').$type<Record<string, unknown>>().notNull(),
    status: text('status')
      .$type<RealmPolicyStatus>()
      .notNull()
      .default('active'),
    notAfter: timestamp('not_after', { withTimezone: true, precision: 3 }),
    publishedAt: timestamp('published_at', {
      withTimezone: true,
      precision: 3,
    }),
    reached: integer('reached'),
    sourceIdpRuleId: text('source_idp_rule_id'),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    deletedBySubject: text('deleted_by_subject'),
    deletedByUsername: text('deleted_by_username'),
    deletedAt: timestamp('deleted_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    check(
      'realm_policies_kind_valid',
      sql`${table.kind} IN ('rules', 'quarantine', 'rate-limit', 'residency', 'canary', 'tarpit', 'mirage', 'freeze-egress', 'redirect', 'crypto-gate', 'dns', 'data-acl', 'data-freeze')`,
    ),
    check(
      'realm_policies_status_valid',
      sql`${table.status} IN ('active', 'paused', 'expired', 'deleted')`,
    ),
    check(
      'realm_policies_spec_object',
      sql`jsonb_typeof(${table.spec}) = 'object'`,
    ),
    check(
      'realm_policies_target_secondary_scope',
      sql`${table.kind} = 'data-freeze' OR ${table.targetSecondary} = ''`,
    ),
    check(
      'realm_policies_deleted_at_consistent',
      sql`(${table.status} = 'deleted' AND ${table.deletedAt} IS NOT NULL) OR (${table.status} <> 'deleted' AND ${table.deletedAt} IS NULL)`,
    ),
    check(
      'realm_policies_active_defense_ttl',
      sql`NOT (${table.kind} = 'data-freeze' AND (${table.targetSecondary} <> '' OR coalesce(${table.spec}->>'decoyBucket', '') <> '' OR coalesce(${table.spec}->>'decoy_bucket', '') <> '')) OR ${table.notAfter} IS NOT NULL`,
    ),
    uniqueIndex('realm_policies_live_target')
      .on(table.realmId, table.kind, table.targetKey, table.targetSecondary)
      .where(sql`${table.status} IN ('active', 'paused')`),
    index('realm_policies_realm_kind').on(
      table.realmId,
      table.kind,
      table.updatedAt.desc(),
    ),
    index('realm_policies_expiry')
      .on(table.notAfter)
      .where(sql`${table.status} = 'active' AND ${table.notAfter} IS NOT NULL`),
    index('realm_policies_source_idp_rule')
      .on(table.realmId, table.sourceIdpRuleId)
      .where(sql`${table.sourceIdpRuleId} IS NOT NULL`),
    index('realm_policies_target_node')
      .on(table.targetNodeId)
      .where(sql`${table.targetNodeId} IS NOT NULL`),
  ],
);

export type JitGrantScopeKind = 'network' | 'data';

export type JitGrantStatus =
  'pending' | 'active' | 'denied' | 'revoked' | 'expired';

/**
 * Time-bounded just-in-time access grants supporting both standalone Console
 * approval and external PIM tickets (`externalTicketId` stays strictly in
 * Postgres and never travels on `anchor`'s wire).
 *
 * - `'network'` grants publish via `Node.GrantJIT` (`proto` mapped to IANA
 *   protocol number).
 * - `'data'` grants publish time-bounded `PolicyDataACL` entries via
 *   `Node.PublishDataACL` (`targetAnchorId` is `''` for bucket-wide grants;
 *   current `node.proto` `JITGrantEntry` carries network fields only).
 */
export const jitGrants = pgTable(
  'jit_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    grantId: text('grant_id').notNull(),
    scopeKind: text('scope_kind')
      .$type<JitGrantScopeKind>()
      .notNull()
      .default('network'),
    status: text('status').$type<JitGrantStatus>().notNull().default('pending'),
    requesterSubject: text('requester_subject').notNull(),
    requesterUsername: text('requester_username'),
    approverSubject: text('approver_subject'),
    approverUsername: text('approver_username'),
    approvedAt: timestamp('approved_at', { withTimezone: true, precision: 3 }),
    externalTicketId: text('external_ticket_id'),
    reason: text('reason').notNull(),
    targetNodeId: uuid('target_node_id').references(() => nodes.id, {
      onDelete: 'set null',
    }),
    targetAnchorId: text('target_anchor_id').notNull(),
    clientNodeId: uuid('client_node_id').references(() => nodes.id, {
      onDelete: 'set null',
    }),
    clientAnchorId: text('client_anchor_id').notNull(),
    dstCidr: text('dst_cidr'),
    proto: text('proto'),
    portStart: integer('port_start'),
    portEnd: integer('port_end'),
    dataBucket: text('data_bucket'),
    dataPrefix: text('data_prefix'),
    dataOps: jsonb('data_ops').$type<string[]>(),
    notBefore: timestamp('not_before', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    notAfter: timestamp('not_after', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    reached: integer('reached'),
    revokedBySubject: text('revoked_by_subject'),
    revokedByUsername: text('revoked_by_username'),
    revokedAt: timestamp('revoked_at', { withTimezone: true, precision: 3 }),
    revokeReason: text('revoke_reason'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'jit_grants_scope_kind_valid',
      sql`${table.scopeKind} IN ('network', 'data')`,
    ),
    check(
      'jit_grants_status_valid',
      sql`${table.status} IN ('pending', 'active', 'denied', 'revoked', 'expired')`,
    ),
    check(
      'jit_grants_window_valid',
      sql`${table.notAfter} > ${table.notBefore}`,
    ),
    check(
      'jit_grants_active_approved',
      sql`${table.status} <> 'active' OR (${table.approverSubject} IS NOT NULL AND btrim(${table.approverSubject}) <> '' AND ${table.approvedAt} IS NOT NULL)`,
    ),
    check(
      'jit_grants_ports_valid',
      sql`(${table.portStart} IS NULL AND ${table.portEnd} IS NULL) OR (${table.portStart} IS NOT NULL AND ${table.portEnd} IS NOT NULL AND ${table.portStart} >= 1 AND ${table.portStart} <= 65535 AND ${table.portEnd} >= ${table.portStart} AND ${table.portEnd} <= 65535)`,
    ),
    check(
      'jit_grants_scope_fields_valid',
      sql`(${table.scopeKind} = 'network' AND ${table.dataBucket} IS NULL AND ${table.dataPrefix} IS NULL AND ${table.dataOps} IS NULL) OR (${table.scopeKind} = 'data' AND ${table.dataBucket} IS NOT NULL AND btrim(${table.dataBucket}) <> '' AND (${table.dataOps} IS NULL OR jsonb_typeof(${table.dataOps}) = 'array') AND ${table.dstCidr} IS NULL AND ${table.proto} IS NULL AND ${table.portStart} IS NULL AND ${table.portEnd} IS NULL)`,
    ),
    uniqueIndex('jit_grants_realm_grant_id').on(table.realmId, table.grantId),
    index('jit_grants_realm_status_created').on(
      table.realmId,
      table.status,
      table.createdAt.desc(),
    ),
    index('jit_grants_requester_created').on(
      table.requesterSubject,
      table.createdAt.desc(),
    ),
    index('jit_grants_active_expiry')
      .on(table.notAfter)
      .where(sql`${table.status} = 'active'`),
    index('jit_grants_target_node')
      .on(table.targetNodeId)
      .where(sql`${table.targetNodeId} IS NOT NULL`),
    index('jit_grants_client_node')
      .on(table.clientNodeId)
      .where(sql`${table.clientNodeId} IS NOT NULL`),
  ],
);

export type RealmPolicyRow = typeof realmPolicies.$inferSelect;
export type JitGrantRow = typeof jitGrants.$inferSelect;

/**
 * Per-realm PQC RAID bucket metadata registry. Auto-populated when
 * `anchor.data_op` records arrive or registered explicitly by operators.
 */
export const dataBuckets = pgTable(
  'data_buckets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description'),
    lastKeyEpoch: integer('last_key_epoch').notNull().default(1),
    resilienceNote: text('resilience_note'),
    createdBySubject: text('created_by_subject'),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'data_buckets_name_len',
      sql`char_length(${table.name}) BETWEEN 1 AND 63`,
    ),
    check('data_buckets_key_epoch_pos', sql`${table.lastKeyEpoch} >= 1`),
    uniqueIndex('data_buckets_realm_name').on(table.realmId, table.name),
    index('data_buckets_realm_updated').on(
      table.realmId,
      table.updatedAt.desc(),
    ),
  ],
);

/**
 * Observed `anchor.data_op` audit records ingested from the OTel collector.
 * `dedupeKey` guarantees idempotent writes across collector retries.
 */
export const dataOpRecords = pgTable(
  'data_op_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'restrict' }),
    nodeId: uuid('node_id').references(() => nodes.id, {
      onDelete: 'set null',
    }),
    op: text('op').notNull(),
    outcome: text('outcome').notNull(),
    callerAnchorId: text('caller_anchor_id'),
    callerRealmPath: text('caller_realm_path'),
    bucket: text('bucket'),
    objectId: text('object_id'),
    manifestVersion: text('manifest_version'),
    shardIndex: integer('shard_index'),
    bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
    latencyMs: doublePrecision('latency_ms'),
    ruleId: text('rule_id'),
    grantId: text('grant_id'),
    pqcSuite: text('pqc_suite'),
    observedAt: timestamp('observed_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    dedupeKey: text('dedupe_key').notNull(),
  },
  (table) => [
    check('data_op_records_bytes_nonneg', sql`${table.bytes} >= 0`),
    uniqueIndex('data_op_records_dedupe_key').on(table.dedupeKey),
    index('data_op_records_realm_observed').on(
      table.realmId,
      table.observedAt.desc(),
      table.id.desc(),
    ),
    index('data_op_records_realm_bucket_observed').on(
      table.realmId,
      table.bucket,
      table.observedAt.desc(),
    ),
    index('data_op_records_realm_outcome_observed').on(
      table.realmId,
      table.outcome,
      table.observedAt.desc(),
    ),
    index('data_op_records_node_observed').on(
      table.nodeId,
      table.observedAt.desc(),
    ),
    index('data_op_records_observed_at').on(table.observedAt),
  ],
);

export type DataBucketRow = typeof dataBuckets.$inferSelect;
export type DataOpRecordRow = typeof dataOpRecords.$inferSelect;

// --- PR 5: Optional Enterprise IdP, Posture, PIM, SCIM, Workload JWT & SIEM ---

export type IdpConnectorKind = 'entra' | 'oidc' | 'scim';
export type IdpFailMode = 'fail-open-offline' | 'fail-closed';
export type IdpSyncStatus = 'never' | 'ok' | 'degraded' | 'error';
export type IdpPostureState = 'compliant' | 'non_compliant' | 'unknown';
export type IdpMappingTargetKind = 'network-rules' | 'data-acl';
export type SiemForwarderKind = 'webhook' | 'sentinel' | 'splunk';

/**
 * Optional external IdP, SCIM, posture, PIM, and CAE connectors. All secrets
 * are sealed via `SealService` (AES-256-GCM bound to table/column/row id).
 * Unused when `GUARDIAN_IDP_CONNECTORS=off`.
 */
export const idpConnectors = pgTable(
  'idp_connectors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    kind: text('kind').$type<IdpConnectorKind>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    issuerUrl: text('issuer_url'),
    tenantId: text('tenant_id'),
    graphBaseUrl: text('graph_base_url'),
    jwksUrl: text('jwks_url'),
    clientId: text('client_id'),
    sealedClientSecret: jsonb('sealed_client_secret').$type<Sealed>(),
    sealedWebhookSecret: jsonb('sealed_webhook_secret').$type<Sealed>(),
    sealedScimToken: jsonb('sealed_scim_token').$type<Sealed>(),
    failMode: text('fail_mode')
      .$type<IdpFailMode>()
      .notNull()
      .default('fail-open-offline'),
    autoQuarantineOnNonCompliant: boolean('auto_quarantine_on_non_compliant')
      .notNull()
      .default(true),
    autoBlockOnRevoke: boolean('auto_block_on_revoke').notNull().default(false),
    autoRotateKeysOnRevoke: boolean('auto_rotate_keys_on_revoke')
      .notNull()
      .default(false),
    syncIntervalMinutes: integer('sync_interval_minutes').notNull().default(15),
    syncCursor: text('sync_cursor'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true, precision: 3 }),
    lastSyncStatus: text('last_sync_status')
      .$type<IdpSyncStatus>()
      .notNull()
      .default('never'),
    lastSyncError: text('last_sync_error'),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('idp_connectors_name_key').on(table.name),
    check(
      'idp_connectors_kind_valid',
      sql`${table.kind} IN ('entra', 'oidc', 'scim')`,
    ),
    check(
      'idp_connectors_fail_mode_valid',
      sql`${table.failMode} IN ('fail-open-offline', 'fail-closed')`,
    ),
    check(
      'idp_connectors_sync_status_valid',
      sql`${table.lastSyncStatus} IN ('never', 'ok', 'degraded', 'error')`,
    ),
    check(
      'idp_connectors_sync_interval_bounds',
      sql`${table.syncIntervalMinutes} >= 5 AND ${table.syncIntervalMinutes} <= 1440`,
    ),
  ],
);

/**
 * Strictly Postgres-local mapping between an overlay node (`AnchorID`) and an
 * external IdP user, device, group list, and cached posture state. Zero PII
 * ever leaves Postgres onto `anchor`'s wire.
 */
export const idpIdentityLinks = pgTable(
  'idp_identity_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectorId: uuid('connector_id')
      .notNull()
      .references(() => idpConnectors.id, { onDelete: 'cascade' }),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => nodes.id, { onDelete: 'cascade' }),
    anchorId: text('anchor_id').notNull(),
    externalUserId: text('external_user_id'),
    upn: text('upn'),
    externalDeviceId: text('external_device_id'),
    groups: jsonb('groups').$type<string[]>().notNull().default([]),
    postureState: text('posture_state')
      .$type<IdpPostureState>()
      .notNull()
      .default('unknown'),
    userDisabled: boolean('user_disabled').notNull().default(false),
    revocationEnforcementPending: boolean('revocation_enforcement_pending')
      .notNull()
      .default(false),
    postureEnforcementPending: boolean('posture_enforcement_pending')
      .notNull()
      .default(false),
    lastVerifiedAt: timestamp('last_verified_at', {
      withTimezone: true,
      precision: 3,
    }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('idp_identity_links_connector_node').on(
      table.connectorId,
      table.nodeId,
    ),
    index('idp_identity_links_realm_anchor').on(table.realmId, table.anchorId),
    index('idp_identity_links_connector_user')
      .on(table.connectorId, table.externalUserId)
      .where(sql`${table.externalUserId} IS NOT NULL`),
    index('idp_identity_links_connector_device')
      .on(table.connectorId, table.externalDeviceId)
      .where(sql`${table.externalDeviceId} IS NOT NULL`),
    index('idp_identity_links_node').on(table.nodeId),
    check(
      'idp_identity_links_posture_valid',
      sql`${table.postureState} IN ('compliant', 'non_compliant', 'unknown')`,
    ),
  ],
);

/**
 * Group-to-policy mapping compiled into standard `realm_policies` entries
 * (`source_idp_rule_id = mapping.id`) targeting resolved `AnchorID`s.
 */
export const idpPolicyMappings = pgTable(
  'idp_policy_mappings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectorId: uuid('connector_id')
      .notNull()
      .references(() => idpConnectors.id, { onDelete: 'cascade' }),
    realmId: uuid('realm_id')
      .notNull()
      .references(() => realms.id, { onDelete: 'cascade' }),
    groupName: text('group_name').notNull(),
    targetKind: text('target_kind').$type<IdpMappingTargetKind>().notNull(),
    targetKey: text('target_key').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    specTemplate: jsonb('spec_template')
      .$type<Record<string, unknown>>()
      .notNull(),
    lastCompiledAt: timestamp('last_compiled_at', {
      withTimezone: true,
      precision: 3,
    }),
    lastCompiledCount: integer('last_compiled_count').notNull().default(0),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('idp_policy_mappings_unique_target').on(
      table.connectorId,
      table.realmId,
      table.groupName,
      table.targetKind,
      table.targetKey,
    ),
    check(
      'idp_policy_mappings_target_kind_valid',
      sql`${table.targetKind} IN ('network-rules', 'data-acl')`,
    ),
    check(
      'idp_policy_mappings_template_object',
      sql`jsonb_typeof(${table.specTemplate}) = 'object'`,
    ),
  ],
);

/**
 * Per-realm short-lived node credential lifetime, cached-posture renewal gate,
 * and optional Workload Identity OIDC JWT exchange settings.
 */
export const idpRealmSettings = pgTable(
  'idp_realm_settings',
  {
    realmId: uuid('realm_id')
      .primaryKey()
      .references(() => realms.id, { onDelete: 'cascade' }),
    credentialLifetimeHours: integer('credential_lifetime_hours'),
    requireCompliantPostureOnRenew: boolean(
      'require_compliant_posture_on_renew',
    )
      .notNull()
      .default(false),
    workloadIdentityEnabled: boolean('workload_identity_enabled')
      .notNull()
      .default(false),
    workloadIssuerUrl: text('workload_issuer_url'),
    workloadAudience: text('workload_audience'),
    workloadJwksUrl: text('workload_jwks_url'),
    workloadAllowedTaints: jsonb('workload_allowed_taints')
      .$type<string[]>()
      .notNull()
      .default([]),
    workloadDefaultRole: text('workload_default_role')
      .$type<'member' | 'gateway' | 'observer'>()
      .notNull()
      .default('member'),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'idp_realm_settings_lifetime_bounds',
      sql`${table.credentialLifetimeHours} IS NULL OR (${table.credentialLifetimeHours} >= 1 AND ${table.credentialLifetimeHours} <= 2160)`,
    ),
    check(
      'idp_realm_settings_workload_role_valid',
      sql`${table.workloadDefaultRole} IN ('member', 'gateway', 'observer')`,
    ),
  ],
);

/**
 * Optional outbound SIEM webhook forwarders (generic JSON/OTLP, Microsoft
 * Sentinel Data Collector/Logs Ingestion, Splunk HEC) enriching events with
 * Postgres-local identity & PIM ticket fields before egress.
 */
export const siemForwarders = pgTable(
  'siem_forwarders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    kind: text('kind').$type<SiemForwarderKind>().notNull(),
    enabled: boolean('enabled').notNull().default(false),
    endpointUrl: text('endpoint_url').notNull(),
    sealedAuthToken: jsonb('sealed_auth_token').$type<Sealed>(),
    enrichIdentity: boolean('enrich_identity').notNull().default(true),
    eventTypes: jsonb('event_types')
      .$type<string[]>()
      .notNull()
      .default(['control_event', 'data_op']),
    lastExportAt: timestamp('last_export_at', {
      withTimezone: true,
      precision: 3,
    }),
    lastControlEventAt: timestamp('last_control_event_at', {
      withTimezone: true,
      precision: 3,
    }),
    lastControlEventId: uuid('last_control_event_id'),
    lastDataOpAt: timestamp('last_data_op_at', {
      withTimezone: true,
      precision: 3,
    }),
    lastDataOpId: uuid('last_data_op_id'),
    lastExportStatus: text('last_export_status')
      .$type<IdpSyncStatus>()
      .notNull()
      .default('never'),
    lastExportError: text('last_export_error'),
    lastExportCount: integer('last_export_count').notNull().default(0),
    createdBySubject: text('created_by_subject').notNull(),
    createdByUsername: text('created_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    updatedBySubject: text('updated_by_subject').notNull(),
    updatedByUsername: text('updated_by_username'),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('siem_forwarders_name_key').on(table.name),
    check(
      'siem_forwarders_kind_valid',
      sql`${table.kind} IN ('webhook', 'sentinel', 'splunk')`,
    ),
    check(
      'siem_forwarders_export_status_valid',
      sql`${table.lastExportStatus} IN ('never', 'ok', 'degraded', 'error')`,
    ),
  ],
);

export type IdpConnectorRow = typeof idpConnectors.$inferSelect;
export type IdpIdentityLinkRow = typeof idpIdentityLinks.$inferSelect;
export type IdpPolicyMappingRow = typeof idpPolicyMappings.$inferSelect;
export type IdpRealmSettingsRow = typeof idpRealmSettings.$inferSelect;
export type SiemForwarderRow = typeof siemForwarders.$inferSelect;
