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

/** A service account's realm boundary; `owned-nodes`: a user's agent, which sees only its owner's nodes. */
export type RealmScope = 'all' | 'specific' | 'own-created' | 'owned-nodes';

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

/** Where an AI client reads how to sign in to `/mcp` (RFC 9728 3.1). */
export const PROTECTED_RESOURCE_METADATA =
  '/.well-known/oauth-protected-resource/mcp';

/** The challenge for a client that sends its id and secret itself. */
export const BASIC_CHALLENGE = 'Basic realm="guardian"';

/** A token Keycloak issued, and the seconds it said it lives. */
interface Exchanged {
  accessToken: string;
  expiresIn: number;
}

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

    const split = splitAuthorization(authorizationHeader);
    if (!split) {
      throw new UnauthorizedException('Malformed Authorization header');
    }
    const { scheme, credential } = split;
    if (!credential) {
      throw new UnauthorizedException('Empty Authorization credential');
    }

    if (scheme === 'bearer') {
      return this.resolveCaller(credential, sourceAddr);
    }

    if (scheme === 'basic') {
      const { clientId, clientSecret } = decodeBasic(credential);
      checkServiceAccountClient(clientId, clientSecret);
      const cacheKey = hashCredentials(clientId, clientSecret);
      const cached = this.getCachedToken(cacheKey);
      const token =
        cached ??
        (await this.exchangeAndCache(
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
          const fresh = await this.exchangeAndCache(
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
   * secret (`client_credentials`), and the seconds Keycloak says it lives:
   * what `/oauth/token` hands an AI client.
   *
   * Asked of Keycloak every time, never served from the Basic cache: a secret
   * rotated away is refused at once, a token the API has stopped accepting is
   * never handed out again, and the client is told the token's whole life
   * rather than what a shared entry has left. An AI client asks this once per
   * refresh, which is cheap.
   */
  async clientToken(
    clientId: string,
    clientSecret: string,
    sourceAddr?: string,
  ): Promise<Exchanged> {
    checkServiceAccountClient(clientId, clientSecret);
    return this.exchangeClientCredentials(clientId, clientSecret, sourceAddr);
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

  /** A token for Basic, kept until 30 s before it expires. */
  private async exchangeAndCache(
    clientId: string,
    clientSecret: string,
    cacheKey: string,
    sourceAddr?: string,
  ): Promise<string> {
    const { accessToken, expiresIn } = await this.exchangeClientCredentials(
      clientId,
      clientSecret,
      sourceAddr,
    );
    const ttlMs = Math.max(0, expiresIn * 1_000 - TOKEN_EXPIRY_SKEW_MS);
    if (ttlMs > 0) {
      if (this.tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
        const oldestKey = this.tokenCache.keys().next().value;
        if (oldestKey !== undefined) this.tokenCache.delete(oldestKey);
      }
      this.tokenCache.set(cacheKey, {
        accessToken,
        expiresAtMs: Date.now() + ttlMs,
      });
    }
    return accessToken;
  }

  private async exchangeClientCredentials(
    clientId: string,
    clientSecret: string,
    sourceAddr?: string,
  ): Promise<Exchanged> {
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
      if (
        response.status >= 500 ||
        response.status === 429 ||
        response.status === 408
      ) {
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
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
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

    const expiresIn =
      typeof payload.expires_in === 'number' &&
      Number.isFinite(payload.expires_in) &&
      payload.expires_in > 0
        ? Math.floor(payload.expires_in)
        : 300;
    return { accessToken: payload.access_token, expiresIn };
  }
}

/**
 * An Authorization header's scheme, lower-cased, and its credential, split at
 * the first space; null when there is no scheme before one. The one reading
 * of the header: the sign-in check and the 401's challenge both use it.
 */
export function splitAuthorization(
  header: string | undefined,
): { scheme: string; credential: string } | null {
  const trimmed = header?.trim() ?? '';
  const space = trimmed.indexOf(' ');
  if (space <= 0) return null;
  return {
    scheme: trimmed.slice(0, space).toLowerCase(),
    credential: trimmed.slice(space + 1).trim(),
  };
}

/** Only a guardian service account signs in with its id and secret. */
function checkServiceAccountClient(clientId: string, clientSecret: string) {
  if (!clientId.startsWith('guardian-sa-') || !clientSecret) {
    throw new UnauthorizedException(
      'Invalid service account client credentials',
    );
  }
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The id and secret of an `Authorization: Basic` credential. At `/mcp` they
 * are taken as they are; at the OAuth token endpoint (`formEncoded`) each is
 * form-urldecoded first, as RFC 6749 2.3.1 has a client encode them. Guardian's
 * generated secrets are alphanumeric, so both read a real secret the same.
 */
export function decodeBasic(
  encoded: string,
  { formEncoded = false }: { formEncoded?: boolean } = {},
): {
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
  let clientId = decoded.slice(0, sep);
  let clientSecret = decoded.slice(sep + 1);
  if (formEncoded) {
    try {
      clientId = formDecode(clientId);
      clientSecret = formDecode(clientSecret);
    } catch {
      throw new UnauthorizedException(
        'Basic Authorization header must contain client_id:client_secret',
      );
    }
  }
  if (!clientId || !clientSecret) {
    throw new UnauthorizedException(
      'Basic Authorization header must contain non-empty client_id and client_secret',
    );
  }
  return { clientId, clientSecret };
}

const formDecode = (v: string) => decodeURIComponent(v.replace(/\+/g, ' '));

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
