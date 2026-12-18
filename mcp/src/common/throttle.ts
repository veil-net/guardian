import { createHash } from 'node:crypto';
import { normalizeIp, type ThrottlerOptions } from '@nestjs/throttler';
import type { Request } from 'express';

/**
 * Per-address flood ceiling tracker, collapsing IPv6 addresses to /64 via
 * `@nestjs/throttler`'s `normalizeIp` (matching `api/src/common/throttle.ts`).
 */
export function addressTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const ip = typeof request.ip === 'string' ? request.ip : '';
  return `address:${normalizeIp(ip)}`;
}

/**
 * Per-credential tracker so multiple service accounts behind a shared corporate
 * NAT do not starve one another, while unauthenticated callers fall back to
 * `addressTracker`.
 */
export function credentialTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const auth = request.headers?.authorization;
  if (typeof auth !== 'string' || auth.trim().length === 0) {
    return addressTracker(req);
  }
  return `cred:${createHash('sha256').update(auth.trim()).digest('base64url')}`;
}

/**
 * Tight per-route limits for `POST /oauth/token`, which unauthenticated callers
 * can reach directly: 20 req/min per IP (evaluated first as `address`) and
 * 10 req/min per credential (or IP when unauthenticated).
 */
export const OAUTH_TOKEN_THROTTLE = {
  address: { limit: 20, ttl: 60_000 },
  default: { limit: 10, ttl: 60_000 },
};

export function mcpThrottlers(): ThrottlerOptions[] {
  return [
    {
      name: 'address',
      ttl: 60_000,
      limit: 1_200,
      getTracker: addressTracker,
    },
    {
      name: 'default',
      ttl: 60_000,
      limit: 300,
      getTracker: credentialTracker,
    },
  ];
}
