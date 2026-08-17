import type { Permissions } from '@nats-io/jwt';

/**
 * The subject scheme, and the permissions that hold it in place.
 *
 * One place, because three things have to agree exactly and they are written in
 * three different languages: the permissions `TransmatService` signs into a user
 * JWT, the subjects a conflux is told to use in its bundle, and — for the
 * traveller path — a permission template that lives in the traveller's account
 * JWT. A subject that drifts between them is a client that connects fine and
 * then silently cannot talk to anybody.
 *
 * ```
 * realm.<realmId>                        the realm's own subject — broadcast
 * realm.<realmId>.conflux.<confluxId>    one conflux — unicast
 * _INBOX.<confluxId>.>                   that conflux's private replies
 * ```
 *
 * **The unicast subject sits under the realm rather than beside it.** A flat
 * `conflux.<id>` would need `pub` on `conflux.*` for a client to reach a peer,
 * and that wildcard reaches every conflux in the deployment — including other
 * realms'. Nesting it means the same wildcard is bounded by the realm, so the
 * subject tree *is* the isolation rather than something checked on top of it.
 */

/** Ids are uuids and already lowercase; normalised anyway, since a subject is
 * matched literally and a stray capital would simply never match. */
const normalise = (id: string): string => id.toLowerCase();

/** The realm's own subject. Every conflux in the realm may publish and receive here. */
export const realmSubject = (realmId: string): string =>
  `realm.${normalise(realmId)}`;

/** One conflux's subject. Any peer in the realm may publish here; only it receives. */
export const confluxSubject = (realmId: string, confluxId: string): string =>
  `${realmSubject(realmId)}.conflux.${normalise(confluxId)}`;

/**
 * The prefix a conflux must set as its client inbox.
 *
 * **A conflux has to be told this and has to use it.** The NATS default is the
 * shared `_INBOX.>`, and a client left on the default would subscribe to a
 * subject its permissions deny — so every request it made would time out
 * waiting for a reply it was never allowed to receive. Scoping the inbox is
 * also what stops one conflux reading another's replies, which is the whole
 * reason the default is not good enough here.
 */
export const inboxPrefix = (confluxId: string): string =>
  `_INBOX.${normalise(confluxId)}`;

/**
 * Tags naming the realm and the conflux, for the traveller's permission
 * template to substitute.
 *
 * On that path the user JWT is signed by a **scoped** signing key, so it may
 * carry no permissions of its own — the template in the traveller's account JWT
 * governs. Tags are not permissions, so a scoped user may carry them, and
 * `{{tag(realm)}}` / `{{tag(conflux)}}` in the template expand to exactly these
 * values. That is what makes the same subject scheme reachable from a template
 * that cannot know a realm id when it is written.
 *
 * Emitted whether or not the traveller's template reads them yet: a tag nothing
 * substitutes is inert, and emitting it now means the isolation begins the
 * moment that template is updated, with nothing to change here. See
 * docs/veilnet.md.
 */
export const confluxTags = (realmId: string, confluxId: string): string[] => [
  `realm:${normalise(realmId)}`,
  `conflux:${normalise(confluxId)}`,
];

/**
 * How long the server holds a reply permission open after a request arrives,
 * in nanoseconds — the unit NATS serialises a Go duration in.
 *
 * Two minutes: long enough that a slow responder is not cut off mid-answer,
 * short enough that the permission is gone well before the connection is.
 */
const RESPONSE_TTL_NANOS = 2 * 60 * 1_000_000_000;

/**
 * Everything one conflux may publish to and subscribe to.
 *
 * Read the two lists together — the asymmetry is the design:
 *
 * - **publish** covers the realm subject and *any* conflux in the realm, because
 *   sending a peer a message is the point.
 * - **subscribe** covers the realm subject and only *this* conflux's own
 *   subject, so a client receives its own traffic and the realm's, and nobody
 *   else's.
 *
 * `resp` is what makes request/reply work without a hole. A reply goes to the
 * requester's `_INBOX`, which is not on this user's publish list and must not
 * be — allowing `_INBOX.>` would let any conflux publish into any other's
 * replies. Instead the server remembers the reply subject of each request this
 * user received and permits exactly that one response, once, within the TTL.
 *
 * **Applied on the local path only.** The traveller signs with a scoped key
 * whose template overrides — see `confluxTags`.
 */
export function confluxPermissions(
  realmId: string,
  confluxId: string,
): Permissions {
  const realm = realmSubject(realmId);

  return {
    pub: { allow: [realm, `${realm}.conflux.*`] },
    sub: {
      allow: [
        realm,
        confluxSubject(realmId, confluxId),
        `${inboxPrefix(confluxId)}.>`,
      ],
    },
    resp: { max: 1, ttl: RESPONSE_TTL_NANOS },
  };
}
