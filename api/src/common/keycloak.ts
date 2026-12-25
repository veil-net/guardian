import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { readOptionalFile } from '../config/guardian.config';

/** A Keycloak realm/client role, as role-mapping endpoints take and return it. */
export interface KeycloakRole {
  id: string;
  name: string;
}

/** Shared connection & service-client config across `accounts`, `audit`, and `service-accounts`. */
export interface KeycloakClientConfig {
  keycloakUrl: string | null;
  realm: string;
  clientId: string;
  clientSecret: string | null;
}

export function keycloakClientConfig(
  env: NodeJS.ProcessEnv,
  clientIdEnv: string,
  defaultClientId: string,
  secretFileEnv: string,
): KeycloakClientConfig {
  return {
    keycloakUrl: keycloakInternalUrl(env),
    realm: 'guardian',
    clientId: env[clientIdEnv] ?? defaultClientId,
    clientSecret: readOptionalFile(env, secretFileEnv),
  };
}

/**
 * Who a Keycloak service client is, and how its refusals read to an operator.
 *
 * Each client guardian holds -- `guardian-accounts` for account management, and
 * any other with a narrower grant -- signs in as its own service account with
 * its own secret, and fails in its own words, naming what `./setup.sh` puts
 * back. The plumbing under it is this file's.
 */
export interface KeycloakClientSpec {
  /** Keycloak's base on the internal network, `https://keycloak:8443/auth`; null when unset. */
  keycloakUrl: string | null;
  /** The realm the client lives in and acts on. */
  realm: string;
  clientId: string;
  clientSecret: string | null;
  /** What the client is for, as an operator calls it: "Account management". */
  purpose: string;
  /** Where the operator reads about it: `docs/identity.md#accounts-in-the-console`. */
  docs: string;
  /** What `./setup.sh` puts back when Keycloak refuses the client a call. */
  grants: string;
  /** A 404's words: "There is no such account". */
  notFound: string;
  /** A 409's words when Keycloak gives none. */
  conflict: string;
}

/**
 * `KEYCLOAK_INTERNAL_URL` without its trailing slashes, or null when unset: the
 * `keycloakUrl` of every client guardian holds.
 */
export function keycloakInternalUrl(env: NodeJS.ProcessEnv): string | null {
  return (env.KEYCLOAK_INTERNAL_URL ?? '').replace(/\/+$/, '') || null;
}

/** Every request's deadline. */
const TIMEOUT_MS = 10_000;

/**
 * The longest one admin call can be under way: a token and the call, each
 * under its deadline, and both again when Keycloak refuses the token (`call`).
 */
export const CALL_MS = 4 * TIMEOUT_MS;

/**
 * Keycloak's admin API as one service account: a client-credentials token,
 * fetched once for every caller and renewed half a minute early; a token
 * Keycloak stops honouring before it expires dropped and asked for again,
 * once; a deadline on every call; and Keycloak's refusals turned into this
 * API's own exceptions.
 *
 * Over the internal network, trusting the stack's CA through
 * `NODE_EXTRA_CA_CERTS` like every other TLS call the API makes.
 */
export abstract class KeycloakServiceClient {
  /** The service account's token, until shortly before it expires. */
  private token?: { value: string; until: number };

  /** One token request at a time, shared by whoever asked while it ran. */
  private pending?: Promise<string>;

  protected constructor(private readonly spec: KeycloakClientSpec) {}

  /** Whether the client can run here at all. */
  get configured(): boolean {
    return Boolean(this.spec.keycloakUrl && this.spec.clientSecret);
  }

  /** Throws, in the client's own words, what it lacks to run here; nothing when it can. */
  requireConfigured(): void {
    this.base();
  }

  /**
   * One admin API call, under `/admin/realms/<realm>`. `POST /users` answers
   * its new id in `Location`, which is returned in place of a body; everything
   * else that has a body is JSON.
   */
  protected async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const base = this.base();
    const send = async () => {
      const usedToken = await this.serviceToken();
      const response = await this.fetch(
        `${base}/admin/realms/${this.spec.realm}${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${usedToken}`,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
      );
      return { response, usedToken };
    };

    const first = await send();
    let response = first.response;
    // A token Keycloak has stopped honouring before its expiry -- a realm's
    // not-before pushed, the client's secret reset -- is dropped and asked
    // for again, once, rather than kept for the rest of its lifetime. Only
    // drop it if no concurrent call has already refreshed it.
    if (response.status === 401) {
      await response.body?.cancel();
      if (this.token?.value === first.usedToken) this.token = undefined;
      ({ response } = await send());
    }

    if (!response.ok) throw await this.refusal(response);

    const location = response.headers.get('location');
    if (method === 'POST' && location) {
      await response.body?.cancel();
      return location as T;
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new ServiceUnavailableException(
        `Keycloak is not responding. ${this.spec.purpose} is unavailable until it ` +
          'responds; sign-in and other functions are unaffected.',
      );
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ServiceUnavailableException(
        `Keycloak returned malformed JSON while performing ${this.spec.purpose.toLowerCase()}.`,
      );
    }
  }

  /**
   * Creates a Keycloak resource via `POST` and returns the trailing ID segment
   * from its `Location` header, failing with 503 if Keycloak omits it.
   */
  protected async createAndReadId(
    path: string,
    body: unknown,
    missingMessage: string,
  ): Promise<string> {
    const location = await this.call<unknown>('POST', path, body);
    const id =
      typeof location === 'string' ? location.split('/').pop() : undefined;
    if (!id) {
      throw new ServiceUnavailableException(missingMessage);
    }
    return decodeURIComponent(id);
  }

  private serviceToken(): Promise<string> {
    if (this.token && Date.now() < this.token.until) {
      return Promise.resolve(this.token.value);
    }
    this.pending ??= this.fetchToken().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async fetchToken(): Promise<string> {
    const base = this.base();
    const { clientId, clientSecret, realm, docs } = this.spec;
    // RFC 6749 §2.3.1: each half form-encoded before the two are joined.
    const basic = Buffer.from(
      `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret ?? '')}`,
    ).toString('base64');

    const response = await this.fetch(
      `${base}/realms/${realm}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${basic}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException(
        `Keycloak rejected the ${clientId} client credentials (HTTP ${response.status}). ` +
          `Run ./setup.sh to create the client and set its secret; see ${docs}.`,
      );
    }

    let answer: { access_token?: unknown; expires_in?: unknown };
    try {
      answer = (await response.json()) as {
        access_token?: unknown;
        expires_in?: unknown;
      };
    } catch {
      throw new ServiceUnavailableException(
        `Keycloak returned an unreadable token response for the ${clientId} client.`,
      );
    }
    if (typeof answer.access_token !== 'string' || !answer.access_token) {
      throw new ServiceUnavailableException(
        `Keycloak did not return an access token for the ${clientId} client.`,
      );
    }
    const expiresIn =
      typeof answer.expires_in === 'number' &&
      Number.isFinite(answer.expires_in)
        ? answer.expires_in
        : 60;
    // Renewed half a minute early, so a call never leaves with a token that
    // expires on the way.
    this.token = {
      value: answer.access_token,
      until: Date.now() + Math.max(0, expiresIn - 30) * 1000,
    };
    return answer.access_token;
  }

  private base(): string {
    if (!this.configured) {
      const { purpose, clientId, docs } = this.spec;
      throw new ServiceUnavailableException(
        `${purpose} requires the ${clientId} client and its secret. ` +
          `Run ./setup.sh to create both; see ${docs}.`,
      );
    }
    return this.spec.keycloakUrl as string;
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        `Keycloak is not responding. ${this.spec.purpose} is unavailable until it ` +
          'responds; sign-in and other functions are unaffected.',
      );
    }
  }

  /** Keycloak's answer to a refused call, as this API's own exception. */
  private async refusal(response: Response): Promise<Error> {
    const text = await response.text().catch(() => '');
    const message = errorMessageOf(text);
    const { clientId, grants, notFound, conflict } = this.spec;

    switch (response.status) {
      case 400:
        return new BadRequestException(
          message || 'Keycloak rejected the request.',
        );
      case 404:
        return new NotFoundException(notFound);
      case 409:
        return new ConflictException(message || conflict);
      // 401 after a fresh token: the client lacks the kc-admin-api scope, which
      // the admin API requires of every token since Keycloak 26.8.2. 403: its
      // service account lacks one of its roles.
      case 401:
      case 403:
        return new ServiceUnavailableException(
          `Keycloak denied this call to the ${clientId} client. Run ./setup.sh ` +
            `to reset ${grants}.`,
        );
      default:
        return new ServiceUnavailableException(
          `Keycloak returned HTTP ${response.status}${message ? `: ${message}` : ''}`,
        );
    }
  }
}

/** Keycloak's own words for a refusal: `errorMessage`, `error`, or the text. */
function errorMessageOf(text: string): string {
  try {
    const body = JSON.parse(text) as { errorMessage?: string; error?: string };
    return body.errorMessage ?? body.error ?? '';
  } catch {
    return text.slice(0, 200);
  }
}
