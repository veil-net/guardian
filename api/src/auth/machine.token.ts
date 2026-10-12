import { BadRequestException } from '@nestjs/common';

/**
 * The `<id>.<secret>` bearer an **unattended machine** presents.
 *
 * Its own file because two kinds of machine use it: a commissioned node renewing
 * its anchor credential against this guardian, and this guardian renewing its
 * own realm delegation against whoever issued it. Two parsers would eventually
 * differ, and the more permissive one is the way in — which is the whole reason
 * this is one file.
 *
 * It is deliberately not part of `auth/` proper. `JwtAuthGuard` and `RolesGuard`
 * know about people: a session, a Keycloak subject, a role. A machine has none of
 * those, which is why the routes that use this are `@Public()` to the guard and
 * authenticated in their service instead. Marking a route public is not the same
 * as leaving it unauthenticated, and keeping the two mechanisms visibly separate
 * is what stops somebody reading it that way.
 */

/** A node's id, as Postgres keeps it. */
const NODE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Splits `Authorization: Bearer <id>.<secret>` and checks the id in the token
 * against the id in the path.
 *
 * Requiring the two to agree costs an honest caller nothing — the manifest
 * carries both — and means a token cannot be pointed at somebody else's node to
 * see how the answer differs.
 *
 * A malformed header is a **400 rather than a 403**. It is not a failed
 * authentication attempt, and answering it identically to one would tell a
 * caller holding a good token nothing about why it was refused.
 */
export function parseMachineToken(
  header: string | undefined,
  pathId: string,
): { id: string; secret: string } {
  const malformed = () =>
    new BadRequestException('Expected `Authorization: Bearer <id>.<secret>`');

  const [scheme, value] = (header ?? '').split(' ');
  if (!/^bearer$/i.test(scheme ?? '') || !value) throw malformed();

  // The first dot only. A node id is a UUID and the secret is base64url, so
  // neither contains one — but reading it as "everything after the first dot"
  // means a malformed token is refused by the comparison below rather than
  // silently truncated into a shorter one that might match.
  const separator = value.indexOf('.');
  if (separator <= 0) throw malformed();

  // A node id is a UUID, and anything else is malformed here rather than a
  // query Postgres refuses with a 500.
  const id = value.slice(0, separator);
  if (!NODE_ID.test(id)) throw malformed();
  if (id !== pathId) {
    throw new BadRequestException('The token does not name this node');
  }

  return { id, secret: value.slice(separator + 1) };
}

/**
 * Compares two secrets in constant time.
 *
 * So that a caller cannot learn a token by measuring how long a wrong guess
 * takes to be refused. The length check leaks the length, which is fixed and
 * public anyway.
 *
 * Hand-rolled rather than `crypto.timingSafeEqual`, which throws on a length
 * mismatch — and a thrown exception on the exact input an attacker controls is
 * both a timing signal and a 500 where a 403 belongs.
 */
export function secretMatches(expected: string, presented: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');
  if (a.length !== b.length) return false;

  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];

  return mismatch === 0;
}
