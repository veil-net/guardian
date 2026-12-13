import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mcpConfig } from '../config/mcp.config';
import {
  GuardianApiClient,
  GuardianApiError,
  readBoundedText,
} from '../guardian/guardian-api.client';

export type RealmScope = 'all' | 'specific' | 'own-created';

export interface AuthenticatedCaller {
  accessToken: string;
  subject: string;
  username: string;
  clientId: string;
  serviceAccountId: string;
  scopes: Set<string>;
  realmScope: RealmScope;
  sourceAddr?: string;
}

export function hasPermission(
  held: ReadonlySet<string>,
  required: string,
): boolean {
  if (held.has(required)) return true;
  if (required.endsWith(':read')) {
    const resource = required.slice(0, -':read'.length);
    if (held.has(`${resource}:write`)) return true;
  }
  return false;
}

interface AuthMeResponse {
  subject: string;
  username?: string;
  kind?: 'human' | 'service';
  clientId?: string;
  serviceAccountId?: string;
  scopes?: string[];
  permissions?: string[];
  realmScope?: RealmScope;
}

interface TokenCacheEntry {
  accessToken: string;
  expiresAtMs: number;
}

const TOKEN_EXPIRY_SKEW_MS = 30_000;
const MAX_TOKEN_CACHE_ENTRIES = 512;

/**
 * Authenticates external MCP callers using either:
 *   1. `Authorization: Bearer <keycloak-jwt>` (forwarded directly to the API), or
 *   2. `Authorization: Basic <base64(client_id:client_secret)>` (exchanged
 *      internally against Keycloak's OIDC token endpoint via `client_credentials`
 *      and cached until 30 s before expiry).
 *
 * Every request then resolves live capability scopes and realm limits via
 * `GET /auth/me` on `http://api:3001`, ensuring revoked or edited service
 * accounts take effect immediately and only service accounts may use MCP.
 */
@Injectable()
export class McpAuthService {
  private readonly logger = new Logger(McpAuthService.name);
  private readonly tokenCache = new Map<string, TokenCacheEntry>();

  constructor(
    @Inject(mcpConfig.KEY)
    private readonly config: ConfigType<typeof mcpConfig>,
    private readonly api: GuardianApiClient,
  ) {}

  async authenticate(
    authorizationHeader: string | undefined,
    sourceAddr?: string,
  ): Promise<AuthenticatedCaller> {
    if (!authorizationHeader || !authorizationHeader.trim()) {
      throw new UnauthorizedException(
        'Missing Authorization header (expected Bearer JWT or Basic client credentials)',
      );
    }

    const trimmed = authorizationHeader.trim();
    const space = trimmed.indexOf(' ');
    if (space <= 0) {
      throw new UnauthorizedException('Malformed Authorization header');
    }

    const scheme = trimmed.slice(0, space).toLowerCase();
    const credential = trimmed.slice(space + 1).trim();
    if (!credential) {
      throw new UnauthorizedException('Empty Authorization credential');
    }

    if (scheme === 'bearer') {
      return this.resolveCaller(credential, sourceAddr);
    }

    if (scheme === 'basic') {
      const { clientId, clientSecret } = decodeBasicCredential(credential);
      if (!clientId.startsWith('guardian-sa-')) {
        throw new UnauthorizedException(
          'Invalid service account client credentials',
        );
      }
      const cacheKey = hashCredentials(clientId, clientSecret);
      const cached = this.getCachedToken(cacheKey);
      const token =
        cached ??
        (await this.exchangeClientCredentials(
          clientId,
          clientSecret,
          cacheKey,
          sourceAddr,
        ));

      try {
        return await this.resolveCaller(token, sourceAddr);
      } catch (error) {
        // If a cached token was rejected (e.g. rotated or expired early), evict
        // and exchange once more before failing closed.
        if (cached && error instanceof UnauthorizedException) {
          this.tokenCache.delete(cacheKey);
          const fresh = await this.exchangeClientCredentials(
            clientId,
            clientSecret,
            cacheKey,
            sourceAddr,
          );
          return this.resolveCaller(fresh, sourceAddr);
        }
        throw error;
      }
    }

    throw new UnauthorizedException(
      'Unsupported Authorization scheme (expected Bearer or Basic)',
    );
  }

  /**
   * The access token Keycloak gives a service account for its client id and
   * secret (`client_credentials`), cached as for Basic, and how many seconds
   * it has left: what `/oauth/token` hands an AI client.
   */
  async clientToken(
    clientId: string,
    clientSecret: string,
    sourceAddr?: string,
  ): Promise<{ accessToken: string; expiresIn: number }> {
    if (!clientId.startsWith('guardian-sa-') || !clientSecret) {
      throw new UnauthorizedException(
        'Invalid service account client credentials',
      );
    }
    const cacheKey = hashCredentials(clientId, clientSecret);
    const accessToken =
      this.getCachedToken(cacheKey) ??
      (await this.exchangeClientCredentials(
        clientId,
        clientSecret,
        cacheKey,
        sourceAddr,
      ));
    const entry = this.tokenCache.get(cacheKey);
    const expiresIn = entry
      ? Math.max(1, Math.floor((entry.expiresAtMs - Date.now()) / 1_000))
      : 1;
    return { accessToken, expiresIn };
  }

  private async resolveCaller(
    accessToken: string,
    sourceAddr?: string,
  ): Promise<AuthenticatedCaller> {
    let me: AuthMeResponse;
    try {
      me = await this.api.get<AuthMeResponse>('/auth/me', {
        accessToken,
        sourceAddr,
      });
    } catch (error) {
      if (error instanceof GuardianApiError) {
        if (error.status === 401) {
          throw new UnauthorizedException(error.message);
        }
        if (error.status === 403) {
          throw new ForbiddenException(error.message);
        }
      }
      throw error;
    }

    if (me.kind !== 'service' || !me.clientId || !me.serviceAccountId) {
      throw new ForbiddenException(
        'MCP access requires a Guardian service account',
      );
    }

    const raw = Array.isArray(me.permissions)
      ? me.permissions
      : Array.isArray(me.scopes)
        ? me.scopes
        : [];
    return {
      accessToken,
      subject: me.subject,
      username: me.username ?? me.clientId,
      clientId: me.clientId,
      serviceAccountId: me.serviceAccountId,
      scopes: new Set(raw),
      realmScope: me.realmScope ?? 'specific',
      sourceAddr,
    };
  }

  private getCachedToken(cacheKey: string): string | null {
    const entry = this.tokenCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAtMs) {
      this.tokenCache.delete(cacheKey);
      return null;
    }
    return entry.accessToken;
  }

  private async exchangeClientCredentials(
    clientId: string,
    clientSecret: string,
    cacheKey: string,
    sourceAddr?: string,
  ): Promise<string> {
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    });

    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };
    if (sourceAddr) {
      headers['X-Forwarded-For'] = sourceAddr;
    }

    let response: Response;
    try {
      response = await fetch(this.config.keycloakTokenUrl, {
        method: 'POST',
        headers,
        body: form.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Keycloak token exchange failed for ${clientId}: ${detail}`,
      );
      throw new ServiceUnavailableException(
        'Unable to reach identity provider',
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 500) {
        this.logger.warn(
          `Keycloak token endpoint returned ${response.status} for ${clientId}`,
        );
        throw new ServiceUnavailableException(
          'Identity provider temporarily unavailable',
        );
      }
      throw new UnauthorizedException(
        'Invalid service account client credentials',
      );
    }

    let body: unknown;
    try {
      const raw = await readBoundedText(response, 64 * 1024);
      body = JSON.parse(raw);
    } catch {
      this.logger.warn(
        `Keycloak returned non-JSON token response for ${clientId}`,
      );
      throw new ServiceUnavailableException(
        'Invalid identity provider response',
      );
    }
    if (!body || typeof body !== 'object') {
      this.logger.warn(
        `Keycloak returned non-object token response for ${clientId}`,
      );
      throw new ServiceUnavailableException(
        'Invalid identity provider response',
      );
    }
    const payload = body as { access_token?: unknown; expires_in?: unknown };
    if (typeof payload.access_token !== 'string' || !payload.access_token) {
      throw new UnauthorizedException(
        'Identity provider returned no access token',
      );
    }

    const expiresInSec =
      typeof payload.expires_in === 'number' &&
      Number.isFinite(payload.expires_in)
        ? payload.expires_in
        : 300;
    const ttlMs = Math.max(0, expiresInSec * 1_000 - TOKEN_EXPIRY_SKEW_MS);

    if (ttlMs > 0) {
      if (this.tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
        const oldestKey = this.tokenCache.keys().next().value;
        if (oldestKey !== undefined) this.tokenCache.delete(oldestKey);
      }
      this.tokenCache.set(cacheKey, {
        accessToken: payload.access_token,
        expiresAtMs: Date.now() + ttlMs,
      });
    }

    return payload.access_token;
  }
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBasicCredential(encoded: string): {
  clientId: string;
  clientSecret: string;
} {
  if (!encoded || encoded.length % 4 !== 0 || !BASE64_PATTERN.test(encoded)) {
    throw new UnauthorizedException('Malformed Basic Authorization header');
  }
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep <= 0) {
    throw new UnauthorizedException(
      'Basic Authorization header must contain client_id:client_secret',
    );
  }
  const clientId = decoded.slice(0, sep);
  const clientSecret = decoded.slice(sep + 1);
  if (!clientId || !clientSecret) {
    throw new UnauthorizedException(
      'Basic Authorization header must contain non-empty client_id and client_secret',
    );
  }
  return { clientId, clientSecret };
}

function hashCredentials(clientId: string, clientSecret: string): string {
  const idBuf = Buffer.from(clientId, 'utf8');
  return createHash('sha256')
    .update(String(idBuf.length))
    .update(':')
    .update(idBuf)
    .update(':')
    .update(clientSecret, 'utf8')
    .digest('hex');
}
