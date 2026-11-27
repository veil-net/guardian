import { createHash } from 'node:crypto';
import type { ThrottlerOptions } from '@nestjs/throttler';
import type { Request } from 'express';

import { sourceAddrOf } from './actor';

/**
 * A bearer that is a JWT -- an operator's Keycloak token, which the BFF
 * attaches to every operator route -- as three base64url parts. A machine's
 * renewal bearer (`<nodeId>.<secret>`) is not one, and the two routes reachable
 * without a session count by `addressTracker` whatever their bearer.
 */
const JWT = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Whose a request is, for the per-route limit: the operator's token when it
 * carries one, its address otherwise.
 *
 * By the token rather than the address, because an address is shared: an
 * office behind one NAT, or everyone at all behind a Cloudflare tunnel, where
 * caddy sees cloudflared. A console polls each realm's machines every fifteen
 * seconds on one route, so a few operators behind one address would spend the
 * minute between them and lock each other out.
 *
 * By the whole token, hashed, rather than its `sub`: the throttle runs before
 * the token is checked (`app.module.ts`), so a claim in it is anybody's to
 * write, and keying on one would let a caller spend somebody else's minute.
 * A token is somebody's only if it was issued to them. A caller that writes a
 * fresh token for each request gets a fresh count each time -- and meets the
 * per-address ceiling (`ADDRESS_CEILING`), which no token changes.
 */
export function operatorTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const match = JWT.exec(request.headers.authorization ?? '');
  if (!match) return addressTracker(req);
  return `token:${createHash('sha256').update(match[1]).digest('base64url')}`;
}

/** The address a request came from, as the one proxy hop the API trusts saw it. */
export function addressTracker(req: Record<string, unknown>): string {
  return `address:${sourceAddrOf(req as unknown as Request)}`;
}

/** Requests a minute to one route by one operator's token, or one address without one. */
export const PER_ROUTE = 120;

/**
 * Requests a minute to one route from one address, whoever sends them: a
 * ceiling on a flood, ten times one operator's share, which an office of them
 * behind one NAT stays well inside.
 */
export const ADDRESS_CEILING = 1_200;

/**
 * The API's two limits, each counted per route (the throttler keys on the
 * controller and the handler): `default`, per operator, which `@Throttle`
 * tightens on the routes reachable without a session; and `address`, the
 * flood ceiling.
 */
export function throttlers(
  limits: { route: number; address: number } = {
    route: PER_ROUTE,
    address: ADDRESS_CEILING,
  },
): ThrottlerOptions[] {
  return [
    {
      name: 'default',
      ttl: 60_000,
      limit: limits.route,
      getTracker: operatorTracker,
    },
    {
      name: 'address',
      ttl: 60_000,
      limit: limits.address,
      getTracker: addressTracker,
    },
  ];
}
