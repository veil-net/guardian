import { createHash } from 'node:crypto';
import { normalizeIp, type ThrottlerOptions } from '@nestjs/throttler';
import type { Request } from 'express';

import { UUID } from './paging';
import { sourceAddrOf } from './actor';

/**
 * A bearer that is a JWT -- an operator's Keycloak token, which the BFF
 * attaches to every operator route -- as three base64url parts. A machine's
 * bearer (`<nodeId>.<secret>`) is not one, and the routes reachable without a
 * session count by `addressTracker` and `nodeTracker` whatever their bearer.
 */
const JWT = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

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
 * per-address ceiling (`ADDRESS_CEILING`), which no token changes and which is
 * counted first.
 */
export function operatorTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const match = JWT.exec(request.headers.authorization ?? '');
  if (!match) return addressTracker(req);
  return `token:${createHash('sha256').update(match[1]).digest('base64url')}`;
}

/**
 * The address a request came from, as the one proxy hop the API trusts saw it.
 *
 * An IPv6 address is counted by its /64, as the throttler's own default
 * tracker counts one (`normalizeIp`): a /64 is what one subscriber is given,
 * and a host takes a new address inside its own every so often. Counted
 * whole, every one of those would be a caller nobody had heard from, and no
 * limit here would hold it.
 */
export function addressTracker(req: Record<string, unknown>): string {
  return `address:${normalizeIp(sourceAddrOf(req as unknown as Request) ?? '')}`;
}

/**
 * Whose a request is on a route a node reaches with its own bearer and no
 * session: the node its path names, at the address it came from.
 *
 * By the node as well as the address, because an address is shared here too:
 * the nodes of one site behind its NAT. By the address alone they would
 * spend one minute between them, and one that asked too often would lock the
 * rest out with it.
 *
 * By the id in the path, lower-cased: Postgres reads a UUID in any case, so
 * the same node spelt two ways is one count. The id is the caller's to write
 * and is not checked yet, so a caller that writes a fresh one each time gets a
 * fresh count each time -- and meets the per-address ceiling
 * (`NODE_REQUESTS_PER_ADDRESS`), which is counted first, so that a flood of
 * made-up ids is refused before it has made a count apiece. Anything that is
 * no node id at all is counted by its address, and answered 400.
 */
export function nodeTracker(req: Record<string, unknown>): string {
  const id = (req as unknown as Request).params?.id;
  const address = addressTracker(req);

  return typeof id === 'string' && UUID.test(id)
    ? `${address}|node:${id.toLowerCase()}`
    : address;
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
 * Requests a minute one node makes of a route it reaches with its own bearer,
 * from one address.
 *
 * A machine renews at two thirds of its window -- once every sixty days on the
 * default -- and, at a start, only when that is due or its clock was found
 * off. A running machine retries a failure a minute later (conflux's
 * `minSleep`). One starting on an expired credential renews before each try of
 * its restart loop, which backs off from a second to thirty, so it asks about
 * six times in its first minute and twice a minute after. Ten covers
 * one node's worst case with room over.
 */
export const NODE_REQUESTS = 10;

/**
 * Requests a minute to such a route from one address, whatever nodes they
 * name: ten nodes' share, as `ADDRESS_CEILING` is ten operators'.
 *
 * What it bounds is the cost of being asked on the routes an unauthenticated
 * caller on the internet can reach: a database read each, an unseal for a node
 * that exists, a row in its renewal record, and for a good bearer an ML-DSA
 * signature. A backlog behind one address -- a site's nodes coming back
 * after a guardian outage -- drains at this rate, each of them on its own
 * next try.
 */
export const NODE_REQUESTS_PER_ADDRESS = 10 * NODE_REQUESTS;

/**
 * `@Throttle(NODE_THROTTLE)`: both limits of the route a node reaches with its
 * own bearer.
 */
export const NODE_THROTTLE = {
  default: { limit: NODE_REQUESTS, ttl: 60_000, getTracker: nodeTracker },
  address: { limit: NODE_REQUESTS_PER_ADDRESS },
};

/**
 * Whose a request is on an unauthenticated IdP inbound route (SCIM, webhooks,
 * or workload identity exchange): the connector id in the path when present
 * (with its address), or the address alone otherwise. Never keys on the
 * `Authorization` header, so forged 3-part Bearer JWTs cannot split buckets.
 */
export function idpInboundTracker(req: Record<string, unknown>): string {
  const connectorId = (req as unknown as Request).params?.connectorId;
  const address = addressTracker(req);

  return typeof connectorId === 'string' && UUID.test(connectorId)
    ? `${address}|connector:${connectorId.toLowerCase()}`
    : address;
}

export const IDP_INBOUND_REQUESTS = 30;
export const IDP_INBOUND_REQUESTS_PER_ADDRESS = 60;

/**
 * `@Throttle(IDP_INBOUND_THROTTLE)`: tight limits for unauthenticated IdP
 * SCIM, webhook, and workload-identity routes.
 */
export const IDP_INBOUND_THROTTLE = {
  default: {
    limit: IDP_INBOUND_REQUESTS,
    ttl: 60_000,
    getTracker: idpInboundTracker,
  },
  address: { limit: IDP_INBOUND_REQUESTS_PER_ADDRESS },
};

/**
 * The API's two limits, each counted per route (the throttler keys on the
 * controller and the handler): `address`, the flood ceiling; and `default`,
 * per operator, which `@Throttle` tightens on the routes reachable without a
 * session.
 *
 * In that order, which is the order they are checked in (the guard keeps
 * limits of one ttl as they are listed): a request the ceiling refuses makes
 * no count under the second, so what one address can make the API remember is
 * bounded by its ceiling, however many tokens or node ids it writes. What that
 * costs is that a request the second refuses has already counted against its
 * address.
 */
export function throttlers(
  limits: { route: number; address: number } = {
    route: PER_ROUTE,
    address: ADDRESS_CEILING,
  },
): ThrottlerOptions[] {
  return [
    {
      name: 'address',
      ttl: 60_000,
      limit: limits.address,
      getTracker: addressTracker,
    },
    {
      name: 'default',
      ttl: 60_000,
      limit: limits.route,
      getTracker: operatorTracker,
    },
  ];
}
