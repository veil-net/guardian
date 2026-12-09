import { BadRequestException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';

/**
 * The `<id>.<secret>` bearer a commissioned node presents to renew its anchor
 * credential, and nothing else's. (This guardian's own renewal upward sends
 * traveller's token verbatim and parses none.)
 *
 * Its own file beside the guards rather than in them. `JwtAuthGuard` and
 * `RolesGuard` know about people: a session, a Keycloak subject, a role. A
 * machine has none of those, which is why the route that uses this is
 * `@Public()` to the guard and authenticated in its service instead. Marking a
 * route public is not the same as leaving it unauthenticated, and keeping the
 * two mechanisms visibly separate is what stops somebody reading it that way.
 */

/** A node's id, as Postgres keeps it: a UUID, in either case. */
export const NODE_ID =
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

  const parts = (header ?? '').split(' ');
  const [scheme, value] = parts;
  if (parts.length !== 2 || !/^bearer$/i.test(scheme ?? '') || !value) {
    throw malformed();
  }

  // One dot, with a non-empty secret after it. A node id is a UUID and the
  // secret is base64url, so neither contains a dot; a second makes the bearer
  // a JWT's shape, which is no node's.
  const separator = value.indexOf('.');
  if (
    separator <= 0 ||
    separator >= value.length - 1 ||
    value.includes('.', separator + 1)
  ) {
    throw malformed();
  }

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
 * takes to be refused. The length is compared first -- `timingSafeEqual` throws
 * on a mismatch, which on the exact input an attacker controls would be a 500
 * where a 403 belongs -- and leaks only the length, which is fixed and public
 * anyway.
 */
export function secretMatches(expected: string, presented: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');

  return a.length === b.length && timingSafeEqual(a, b);
}
