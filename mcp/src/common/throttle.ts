import { createHash } from 'node:crypto';
import { normalizeIp, type ThrottlerOptions } from '@nestjs/throttler';
import type { Request } from 'express';

import { decodeBasic, splitAuthorization } from '../auth/mcp-auth.service';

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
 * `addressTracker`. Normalises `Bearer` and `Basic` headers with the same
 * parser as `McpAuthService.authenticate` (`formEncoded: false`) so scheme
 * casing or extra whitespace cannot split a credential across buckets.
 */
export function credentialTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const auth = request.headers?.authorization;
  if (typeof auth !== 'string') {
    return addressTracker(req);
  }
  const trimmed = auth.trim();
  if (trimmed.length === 0) {
    return addressTracker(req);
  }
  const split = splitAuthorization(trimmed);
  if (split && split.credential.length > 0) {
    if (split.scheme === 'bearer') {
      return `cred:${createHash('sha256').update(`bearer:${split.credential}`).digest('base64url')}`;
    }
    if (split.scheme === 'basic') {
      try {
        const { clientId, clientSecret } = decodeBasic(split.credential);
        return hashClientCredential(clientId, clientSecret);
      } catch {
        return `cred:${createHash('sha256').update(`basic:${split.credential}`).digest('base64url')}`;
      }
    }
  }
  return `cred:${createHash('sha256').update(`auth:${trimmed}`).digest('base64url')}`;
}

function hashClientCredential(clientId: string, clientSecret: string): string {
  const material = `client:${Buffer.byteLength(clientId)}:${clientId}:${clientSecret}`;
  return `cred:${createHash('sha256').update(material).digest('base64url')}`;
}

/**
 * Per-credential tracker for `POST /oauth/token`, which accepts either HTTP
 * Basic (`client_secret_basic`, RFC 6749 §2.3.1 percent-encoded) or form-body
 * `client_id` + `client_secret` (`client_secret_post`). Decodes Basic with the
 * same parser as `OAuthController` so Basic, percent-encoded Basic, and
 * `client_secret_post` for the same credential share one bucket, avoids
 * collapsing distinct `client_secret_post` callers behind a shared NAT onto one
 * IP bucket, and falls back to `addressTracker` when unauthenticated.
 */
export function oauthTokenTracker(req: Record<string, unknown>): string {
  const request = req as unknown as Request;
  const auth = request.headers?.authorization;
  if (typeof auth === 'string') {
    const trimmed = auth.trim();
    if (trimmed.length > 0) {
      const split = splitAuthorization(trimmed);
      if (split?.scheme === 'basic' && split.credential.length > 0) {
        try {
          const { clientId, clientSecret } = decodeBasic(split.credential, {
            formEncoded: true,
          });
          return hashClientCredential(clientId, clientSecret);
        } catch {
          return `cred:${createHash('sha256').update(`basic:${split.credential}`).digest('base64url')}`;
        }
      }
      return `cred:${createHash('sha256').update(`auth:${trimmed}`).digest('base64url')}`;
    }
  }
  const body = request.body as Record<string, unknown> | undefined;
  if (
    body &&
    typeof body === 'object' &&
    typeof body.client_id === 'string' &&
    body.client_id.length > 0 &&
    typeof body.client_secret === 'string' &&
    body.client_secret.length > 0
  ) {
    return hashClientCredential(body.client_id, body.client_secret);
  }
  return addressTracker(req);
}

/**
 * Tight per-route limits for `POST /oauth/token`, which unauthenticated callers
 * can reach directly: 20 req/min per IP (evaluated first as `address`) and
 * 10 req/min per credential (or IP when unauthenticated).
 */
export const OAUTH_TOKEN_THROTTLE = {
  address: { limit: 20, ttl: 60_000 },
  default: { limit: 10, ttl: 60_000, getTracker: oauthTokenTracker },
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
