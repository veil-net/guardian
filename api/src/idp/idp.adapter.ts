import { createHmac, timingSafeEqual } from 'node:crypto';

import type { IdpConnectorKind, IdpPostureState } from '../database/schema';
import {
  normalizeGraphBaseUrl,
  safeHttpsFetch,
  scrubExternalError,
  tokenHostForGraph,
  validateHttpsEndpointUrl,
} from './idp.url';

/** One normalized identity/device record fetched from an external IdP. */
export interface IdpSyncedIdentity {
  externalUserId: string | null;
  upn: string | null;
  externalDeviceId: string | null;
  groups?: string[];
  postureState: IdpPostureState;
  userDisabled?: boolean;
}

/** Result of a single delta/full sync pass against an external IdP. */
export interface IdpSyncResult {
  identities: IdpSyncedIdentity[];
  nextCursor: string | null;
  degraded: boolean;
  error: string | null;
}

/** Inbound webhook / CAE / PIM event after normalization. */
export type IdpWebhookEvent =
  | {
      kind: 'posture_changed';
      externalUserId?: string;
      externalDeviceId?: string;
      postureState: IdpPostureState;
      reason?: string;
    }
  | {
      kind: 'user_disabled' | 'cae_revoked';
      externalUserId?: string;
      externalDeviceId?: string;
      reason?: string;
    }
  | {
      kind: 'pim_activated' | 'pim_revoked';
      ticketId: string;
      externalUserId?: string;
      grantId?: string;
      realmId?: string;
      scopeKind?: 'network' | 'data';
      reason?: string;
    };

export interface IdpAdapterContext {
  issuerUrl: string | null;
  tenantId: string | null;
  graphBaseUrl: string | null;
  clientId: string | null;
  clientSecret: string | null;
  syncCursor: string | null;
}

/** Provider-neutral interface implemented by Entra ID, OIDC, and SCIM adapters. */
export interface IdpAdapter {
  readonly kind: IdpConnectorKind;
  syncIdentities(ctx: IdpAdapterContext): Promise<IdpSyncResult>;
}

/**
 * Verifies an HMAC-SHA256 webhook signature (`sha256=<hex>` or bare `<hex>`)
 * using constant-time comparison over the raw request body.
 */
export function verifyHmacWebhookSignature(
  rawBody: Buffer | string,
  secret: string,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const cleaned = signatureHeader.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(cleaned, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

/**
 * Microsoft Entra ID + Intune + PIM reference adapter using native `fetch`
 * against the Microsoft Graph API (global or US Gov sovereign cloud via
 * `graphBaseUrl`). Zero external SDK dependencies.
 */
export class EntraIdpAdapter implements IdpAdapter {
  readonly kind = 'entra' as const;

  async syncIdentities(ctx: IdpAdapterContext): Promise<IdpSyncResult> {
    if (!ctx.tenantId || !ctx.clientId || !ctx.clientSecret) {
      return {
        identities: [],
        nextCursor: ctx.syncCursor,
        degraded: true,
        error:
          'Entra connector is missing tenantId, clientId, or clientSecret.',
      };
    }

    const rawGraphBase = ctx.graphBaseUrl || 'https://graph.microsoft.com';
    const graphBase = normalizeGraphBaseUrl(rawGraphBase);
    const tokenHost = graphBase ? tokenHostForGraph(graphBase) : null;
    if (!graphBase || !tokenHost) {
      return {
        identities: [],
        nextCursor: null,
        degraded: false,
        error:
          'Entra graphBaseUrl must be an allowlisted Microsoft Graph origin.',
      };
    }
    const graphOrigin = new URL(graphBase).origin;
    const isValidGraphCursor = (
      candidate: string,
      requiredPathPrefix: string,
    ): boolean => {
      if (validateHttpsEndpointUrl(candidate, 'syncCursor', 4096) !== null) {
        return false;
      }
      try {
        const parsed = new URL(candidate);
        return (
          parsed.origin === graphOrigin &&
          (parsed.pathname === requiredPathPrefix ||
            parsed.pathname.startsWith(`${requiredPathPrefix}/`))
        );
      } catch {
        return false;
      }
    };
    const USERS_DELTA_PREFIX = '/v1.0/users/delta';
    const DEVICES_PREFIX = '/v1.0/deviceManagement/managedDevices';
    const MAX_PAGES = 20;

    try {
      const tokenRes = await safeHttpsFetch(
        `${tokenHost}/${encodeURIComponent(ctx.tenantId)}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: ctx.clientId,
            client_secret: ctx.clientSecret,
            scope: `${graphBase}/.default`,
          }).toString(),
        },
      );
      if (!tokenRes.ok) {
        return {
          identities: [],
          nextCursor: ctx.syncCursor,
          degraded: false,
          error: `Entra token request failed (HTTP ${tokenRes.status}).`,
        };
      }
      const tokenJson = (await tokenRes.json()) as { access_token?: unknown };
      if (
        typeof tokenJson.access_token !== 'string' ||
        !tokenJson.access_token
      ) {
        return {
          identities: [],
          nextCursor: ctx.syncCursor,
          degraded: false,
          error: 'Entra token response did not contain access_token.',
        };
      }
      const headers = {
        authorization: `Bearer ${tokenJson.access_token}`,
        accept: 'application/json',
      };

      const rawUsers: Array<Record<string, unknown>> = [];
      const hasValidStartCursor =
        ctx.syncCursor !== null &&
        isValidGraphCursor(ctx.syncCursor, USERS_DELTA_PREFIX);
      let usersUrl: string | null = hasValidStartCursor
        ? ctx.syncCursor
        : `${graphBase}/v1.0/users/delta?$select=id,userPrincipalName,accountEnabled,memberOf`;
      let nextCursor: string | null = hasValidStartCursor
        ? ctx.syncCursor
        : null;
      let degraded = false;
      let degradedError: string | null = null;
      for (let page = 0; page < MAX_PAGES && usersUrl; page++) {
        const usersRes = await safeHttpsFetch(usersUrl, {
          headers,
          maxUrlLen: 4096,
        });
        if (!usersRes.ok) {
          return {
            identities: [],
            nextCursor: ctx.syncCursor,
            degraded: false,
            error: `Graph users delta failed (HTTP ${usersRes.status}).`,
          };
        }
        const usersBody = (await usersRes.json()) as {
          value?: Array<Record<string, unknown>>;
          '@odata.deltaLink'?: string;
          '@odata.nextLink'?: string;
        };
        if (Array.isArray(usersBody.value)) {
          rawUsers.push(...usersBody.value);
        }
        const delta = usersBody['@odata.deltaLink'];
        const next = usersBody['@odata.nextLink'];
        if (delta !== undefined && delta !== null && delta !== '') {
          if (
            typeof delta === 'string' &&
            isValidGraphCursor(delta, USERS_DELTA_PREFIX)
          ) {
            nextCursor = delta;
          } else {
            degraded = true;
            degradedError = 'Rejected invalid Graph users deltaLink URL.';
            nextCursor = ctx.syncCursor;
          }
          usersUrl = null;
        } else if (next !== undefined && next !== null && next !== '') {
          if (
            typeof next === 'string' &&
            isValidGraphCursor(next, USERS_DELTA_PREFIX)
          ) {
            nextCursor = next;
            usersUrl = next;
          } else {
            degraded = true;
            degradedError = 'Rejected invalid Graph users nextLink URL.';
            nextCursor = ctx.syncCursor;
            usersUrl = null;
          }
        } else {
          usersUrl = null;
        }
      }
      if (usersUrl) {
        degraded = true;
        degradedError =
          degradedError ?? `Graph users delta exceeded ${MAX_PAGES} pages.`;
      }

      // Fetch Intune managed-device compliance state (best-effort — degraded if unavailable or truncated).
      // Aggregate worst-case posture per user (non_compliant > unknown > compliant) so a
      // compliant secondary device never masks a non-compliant device.
      const rank: Record<IdpPostureState, number> = {
        compliant: 0,
        unknown: 1,
        non_compliant: 2,
      };
      const devicePosture = new Map<
        string,
        { deviceId: string; state: IdpPostureState }
      >();
      try {
        let devUrl: string | null =
          `${graphBase}/v1.0/deviceManagement/managedDevices?$select=id,userId,complianceState`;
        for (let page = 0; page < MAX_PAGES && devUrl; page++) {
          const devRes = await safeHttpsFetch(devUrl, {
            headers,
            maxUrlLen: 4096,
          });
          if (!devRes.ok) {
            degraded = true;
            degradedError =
              degradedError ??
              `Intune managedDevices returned HTTP ${devRes.status}.`;
            break;
          }
          const devBody = (await devRes.json()) as {
            value?: Array<Record<string, unknown>>;
            '@odata.nextLink'?: string;
          };
          for (const d of devBody.value ?? []) {
            const uid = typeof d.userId === 'string' ? d.userId : '';
            const did = typeof d.id === 'string' ? d.id : '';
            const cs =
              typeof d.complianceState === 'string'
                ? d.complianceState.toLowerCase()
                : '';
            if (!uid || !did) continue;
            const state: IdpPostureState =
              cs === 'compliant'
                ? 'compliant'
                : cs === 'noncompliant' || cs === 'conflict' || cs === 'error'
                  ? 'non_compliant'
                  : 'unknown';
            const prev = devicePosture.get(uid);
            if (!prev || rank[state] >= rank[prev.state]) {
              devicePosture.set(uid, { deviceId: did, state });
            }
          }
          const next = devBody['@odata.nextLink'];
          if (next !== undefined && next !== null && next !== '') {
            if (
              typeof next === 'string' &&
              isValidGraphCursor(next, DEVICES_PREFIX)
            ) {
              devUrl = next;
            } else {
              degraded = true;
              degradedError =
                degradedError ??
                'Rejected invalid Intune managedDevices nextLink URL.';
              devUrl = null;
            }
          } else {
            devUrl = null;
          }
        }
        if (devUrl) {
          degraded = true;
          degradedError =
            degradedError ??
            `Intune managedDevices exceeded ${MAX_PAGES} pages.`;
        }
      } catch (err) {
        degraded = true;
        degradedError = degradedError ?? scrubExternalError(err);
      }

      const identities: IdpSyncedIdentity[] = [];
      const seenUserIds = new Set<string>();
      for (const u of rawUsers) {
        const id = typeof u.id === 'string' ? u.id : null;
        if (!id) continue;
        seenUserIds.add(id);
        const upn =
          typeof u.userPrincipalName === 'string' ? u.userPrincipalName : null;
        const removed = Boolean(u['@removed']);
        const userDisabled = removed
          ? true
          : typeof u.accountEnabled === 'boolean'
            ? !u.accountEnabled
            : undefined;
        let groups: string[] | undefined;
        if (Array.isArray(u.memberOf)) {
          const seen = new Set<string>();
          for (const g of u.memberOf) {
            if (g && typeof g === 'object') {
              const rec = g as Record<string, unknown>;
              if (
                typeof rec.displayName === 'string' &&
                rec.displayName.trim()
              ) {
                seen.add(rec.displayName.trim());
              } else if (typeof rec.id === 'string' && rec.id.trim()) {
                seen.add(rec.id.trim());
              }
            }
          }
          groups = [...seen];
        }
        const dev = devicePosture.get(id);
        identities.push({
          externalUserId: id,
          upn,
          externalDeviceId: dev?.deviceId ?? null,
          ...(groups !== undefined ? { groups } : {}),
          postureState: dev?.state ?? 'unknown',
          ...(userDisabled !== undefined ? { userDisabled } : {}),
        });
      }

      // Emit posture-only records for users whose Intune compliance changed
      // without a corresponding Entra users/delta entry.
      if (!degraded) {
        for (const [uid, dev] of devicePosture) {
          if (seenUserIds.has(uid)) continue;
          identities.push({
            externalUserId: uid,
            upn: null,
            externalDeviceId: dev.deviceId,
            postureState: dev.state,
          });
        }
      }

      return {
        identities,
        nextCursor: degraded ? ctx.syncCursor : nextCursor,
        degraded,
        error: degradedError,
      };
    } catch (err) {
      return {
        identities: [],
        nextCursor: ctx.syncCursor,
        degraded: false,
        error: scrubExternalError(err),
      };
    }
  }
}

/**
 * Generic OIDC / SCIM adapter. Outbound sync verifies the issuer's OIDC
 * discovery document; identity updates arrive via inbound SCIM 2.0 or webhooks.
 */
export class PassiveIdpAdapter implements IdpAdapter {
  constructor(readonly kind: 'oidc' | 'scim') {}

  async syncIdentities(ctx: IdpAdapterContext): Promise<IdpSyncResult> {
    if (this.kind === 'scim' || !ctx.issuerUrl) {
      return {
        identities: [],
        nextCursor: ctx.syncCursor,
        degraded: false,
        error: null,
      };
    }
    try {
      const wellKnown = `${ctx.issuerUrl.replace(/\/+$/, '')}/.well-known/openid-configuration`;
      const res = await safeHttpsFetch(wellKnown, {
        headers: { accept: 'application/json' },
      });
      if (!res.ok) {
        return {
          identities: [],
          nextCursor: ctx.syncCursor,
          degraded: false,
          error: `OIDC discovery failed (HTTP ${res.status}).`,
        };
      }
      return {
        identities: [],
        nextCursor: ctx.syncCursor,
        degraded: false,
        error: null,
      };
    } catch (err) {
      return {
        identities: [],
        nextCursor: ctx.syncCursor,
        degraded: false,
        error: scrubExternalError(err),
      };
    }
  }
}

export function createIdpAdapter(kind: IdpConnectorKind): IdpAdapter {
  if (kind === 'entra') return new EntraIdpAdapter();
  return new PassiveIdpAdapter(kind);
}
