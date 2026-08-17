/**
 * The subject scheme — a **convention**, not a permission boundary.
 *
 * ```
 * realm.<realmId>                  the realm — every node in it
 * realm.<realmId>.node.<nodeId>    one node — one machine
 * _INBOX.<nodeId>.>                that node's replies
 * ```
 *
 * **Isolation is per guardian, and the NATS account already provides it.** Every
 * node of this deployment lands in the guardian's own account, which declares no
 * imports and no exports — so `>` means "everything in this guardian's account"
 * and can never reach another customer's. That boundary is the server's, not a
 * naming rule's, and it holds on both paths without anything here.
 *
 * What this scheme buys is therefore *addressing*, not enforcement: a node knows
 * where to publish to reach its realm, where to publish to reach one machine,
 * and where its replies will land. `transmat` admits nodes with `>` and does not
 * narrow them, so a client that ignores this scheme is not refused — it is
 * simply talking somewhere nobody is listening.
 *
 * **Nothing is addressed by IP.** An address is what a realm allocates and what
 * the overlay routes on; it is not a NATS subject. A client that wants the
 * machines behind an address resolves it to their node subjects over the realm
 * subject, which keeps addressing a matter for the protocol carried on top
 * rather than for the broker underneath.
 *
 * If per-realm enforcement is ever wanted, the mechanism is a templated scoped
 * signing key at the traveller reading `nodeTags` below — see docs/veilnet.md.
 * The subjects here are already the shape that template would expand to.
 */

/** Ids are uuids and already lowercase; normalised anyway, since a subject is
 * matched literally and a stray capital would simply never match. */
const normalise = (id: string): string => id.toLowerCase();

/** The realm's own subject. Publish here to reach every node in the realm. */
export const realmSubject = (realmId: string): string =>
  `realm.${normalise(realmId)}`;

/**
 * One node's subject — where a machine is addressed directly.
 *
 * Nested under the realm rather than flat, so the tree reads as a hierarchy and
 * a wildcard over it (`realm.<r>.node.*`) means "any machine in this realm"
 * rather than "any machine anywhere". That matters if the traveller template is
 * ever adopted, and it reads better regardless.
 */
export const nodeSubject = (realmId: string, nodeId: string): string =>
  `${realmSubject(realmId)}.node.${normalise(nodeId)}`;

/**
 * The prefix a node should set as its client inbox.
 *
 * **Recommended, not required.** With `>` a client works perfectly well on the
 * NATS default of `_INBOX.>`, and request/reply needs nothing special. Setting
 * this keeps a node's replies in its own namespace, which is worth having for
 * telemetry and for reading a busy server — and it is what makes request/reply
 * continue to work unchanged if the traveller template is ever adopted, since
 * that template scopes the inbox.
 */
export const inboxPrefix = (nodeId: string): string =>
  `_INBOX.${normalise(nodeId)}`;

/**
 * Tags naming the realm and the node, carried on every user JWT.
 *
 * Nothing reads them today. They exist because they are the *only* mechanism by
 * which the traveller could ever enforce this scheme without learning anything
 * about this deployment's database: a scoped signing key's template written as
 * `realm.{{tag(realm)}}.node.{{tag(node)}}` expands from these values at connect
 * time, so one account JWT signed once serves every realm and node created
 * afterwards — no re-sign, no push, nothing per customer.
 *
 * Verified against nats-server 2.14.5: a scoped user may carry tags, and the
 * template expands them per connection.
 *
 * Kept because they cost two strings on a JWT that is minted anyway, and because
 * emitting them now means that decision stays available with no change here. A
 * tag nothing substitutes is inert.
 */
export const nodeTags = (realmId: string, nodeId: string): string[] => [
  `realm:${normalise(realmId)}`,
  `node:${normalise(nodeId)}`,
];
