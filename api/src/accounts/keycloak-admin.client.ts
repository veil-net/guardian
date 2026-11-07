import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AccountsConfig } from './accounts.config';

/** A user as Keycloak's admin API answers it: only the fields read here. */
export interface KeycloakUser {
  id: string;
  username: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  enabled: boolean;
  createdTimestamp?: number;
  requiredActions?: string[];
  serviceAccountClientId?: string;
}

/** A realm role, as the role-mapping endpoints take and return it. */
export interface KeycloakRole {
  id: string;
  name: string;
}

/** Every role a user holds directly: realm roles, and client roles by client. */
export interface KeycloakRoleMappings {
  realmMappings?: KeycloakRole[];
  clientMappings?: Record<string, { mappings?: KeycloakRole[] }>;
}

/** What a new account is created with. */
export interface NewKeycloakUser {
  username: string;
  firstName: string;
  lastName: string;
  email?: string;
  requiredActions: string[];
}

/**
 * Keycloak's admin API, as the `guardian-accounts` service account.
 *
 * That account holds realm-management `view-users`, `query-users`,
 * `manage-users` and `view-clients` in the guardian realm and nothing else
 * (keycloak/realms/*.json, kept so by setup.sh). It cannot list the realm's
 * roles, so a role to map is read off the user's own `available` list; and no
 * method here builds a client role-mapping URL, so the only roles it can ever
 * grant are realm roles -- of which the service maps only the four guardian
 * ones.
 *
 * Over the internal network, trusting the stack's CA through
 * `NODE_EXTRA_CA_CERTS` like every other TLS call the API makes.
 */
@Injectable()
export class KeycloakAdmin {
  private readonly config: AccountsConfig;

  /** The service account's token, until shortly before it expires. */
  private token?: { value: string; until: number };

  /** One token request at a time, shared by whoever asked while it ran. */
  private pending?: Promise<string>;

  constructor(config: ConfigService) {
    this.config = config.getOrThrow<AccountsConfig>('accounts');
  }

  /** Whether account management can run here at all. */
  get configured(): boolean {
    return Boolean(this.config.keycloakUrl && this.config.clientSecret);
  }

  async listUsers(): Promise<KeycloakUser[]> {
    const out: KeycloakUser[] = [];
    // Paged, because Keycloak caps a page and a guardian realm can outgrow one.
    for (let first = 0; ; first += PAGE) {
      const page = await this.call<KeycloakUser[]>(
        'GET',
        `/users?briefRepresentation=false&first=${first}&max=${PAGE}`,
      );
      out.push(...page);
      if (page.length < PAGE) break;
    }
    // Keycloak leaves service accounts out of a search; this says so too.
    return out.filter(
      (user) =>
        !user.serviceAccountClientId &&
        !user.username.startsWith('service-account-'),
    );
  }

  getUser(id: string): Promise<KeycloakUser> {
    return this.call('GET', `/users/${encodeURIComponent(id)}`);
  }

  roleMappings(id: string): Promise<KeycloakRoleMappings> {
    return this.call('GET', `/users/${encodeURIComponent(id)}/role-mappings`);
  }

  /** Every realm role the user holds, through composites included. */
  effectiveRealmRoles(id: string): Promise<KeycloakRole[]> {
    return this.call(
      'GET',
      `/users/${encodeURIComponent(id)}/role-mappings/realm/composite`,
    );
  }

  /** The realm roles that could be mapped to the user, with their ids. */
  availableRealmRoles(id: string): Promise<KeycloakRole[]> {
    return this.call(
      'GET',
      `/users/${encodeURIComponent(id)}/role-mappings/realm/available`,
    );
  }

  groups(id: string): Promise<{ name: string }[]> {
    return this.call('GET', `/users/${encodeURIComponent(id)}/groups`);
  }

  federatedIdentities(id: string): Promise<{ identityProvider: string }[]> {
    return this.call(
      'GET',
      `/users/${encodeURIComponent(id)}/federated-identity`,
    );
  }

  /** Creates the user and returns its id, which Keycloak answers in `Location`. */
  async createUser(user: NewKeycloakUser): Promise<string> {
    const location = await this.call<string>('POST', '/users', {
      ...user,
      enabled: true,
    });
    const id = location.split('/').pop();
    if (!id) {
      throw new ServiceUnavailableException(
        'Keycloak created the account and did not say what it is called',
      );
    }
    return id;
  }

  /** A temporary password: Keycloak asks for a new one at the next sign-in. */
  async setTemporaryPassword(id: string, value: string): Promise<void> {
    await this.call('PUT', `/users/${encodeURIComponent(id)}/reset-password`, {
      type: 'password',
      value,
      temporary: true,
    });
  }

  async addRealmRoles(id: string, roles: KeycloakRole[]): Promise<void> {
    if (!roles.length) return;
    await this.call(
      'POST',
      `/users/${encodeURIComponent(id)}/role-mappings/realm`,
      roles,
    );
  }

  async removeRealmRoles(id: string, roles: KeycloakRole[]): Promise<void> {
    if (!roles.length) return;
    await this.call(
      'DELETE',
      `/users/${encodeURIComponent(id)}/role-mappings/realm`,
      roles,
    );
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.call('PUT', `/users/${encodeURIComponent(id)}`, { enabled });
  }

  /** Ends every session the user has. */
  async logout(id: string): Promise<void> {
    await this.call('POST', `/users/${encodeURIComponent(id)}/logout`);
  }

  async deleteUser(id: string): Promise<void> {
    await this.call('DELETE', `/users/${encodeURIComponent(id)}`);
  }

  /**
   * One admin API call. `POST /users` answers its new id in `Location`, which
   * is returned in place of a body; everything else that has a body is JSON.
   */
  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const base = this.base();
    const send = async () =>
      this.fetch(`${base}/admin/realms/${this.config.realm}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await this.serviceToken()}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    let response = await send();
    // A token Keycloak has stopped honouring before its expiry -- a realm's
    // not-before pushed, the client's secret reset -- is dropped and asked
    // for again, once, rather than kept for the rest of its lifetime.
    if (response.status === 401) {
      await response.body?.cancel();
      this.token = undefined;
      response = await send();
    }

    if (!response.ok) throw await refusal(response);

    const location = response.headers.get('location');
    if (method === 'POST' && location) {
      await response.body?.cancel();
      return location as T;
    }

    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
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
    const { clientId, clientSecret, realm } = this.config;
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
        `Keycloak refused the ${clientId} client (${response.status}). Run ./setup.sh, ` +
          'which creates it and sets its secret; see docs/identity.md#accounts-in-the-console.',
      );
    }

    const answer = (await response.json()) as {
      access_token: string;
      expires_in?: number;
    };
    // Renewed half a minute early, so a call never leaves with a token that
    // expires on the way.
    this.token = {
      value: answer.access_token,
      until: Date.now() + Math.max(0, (answer.expires_in ?? 60) - 30) * 1000,
    };
    return answer.access_token;
  }

  private base(): string {
    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Account management needs the guardian-accounts client and its secret. ' +
          'Run ./setup.sh, which creates both; see docs/identity.md#accounts-in-the-console.',
      );
    }
    return this.config.keycloakUrl as string;
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Keycloak did not answer. Account management is unavailable until it does; ' +
          'signing in and everything else are unaffected.',
      );
    }
  }
}

/** Users per page. */
const PAGE = 200;

/** Every call's deadline. */
const TIMEOUT_MS = 10_000;

/** Keycloak's answer to a refused call, as this API's own exception. */
async function refusal(response: Response): Promise<Error> {
  const text = await response.text().catch(() => '');
  const message = errorMessageOf(text);

  switch (response.status) {
    case 400:
      return new BadRequestException(message || 'Keycloak refused the request');
    case 404:
      return new NotFoundException('There is no such account');
    case 409:
      return new ConflictException(
        message || 'That conflicts with an existing account',
      );
    // 401 after a fresh token: the client lacks the kc-admin-api scope, which
    // the admin API requires of every token since Keycloak 26.8.2. 403: its
    // service account lacks one of its roles.
    case 401:
    case 403:
      return new ServiceUnavailableException(
        'Keycloak refused the guardian-accounts client this call. Run ./setup.sh, ' +
          'which puts its service account back to the four roles it needs and its ' +
          'client to the kc-admin-api scope.',
      );
    default:
      return new ServiceUnavailableException(
        `Keycloak answered ${response.status}${message ? `: ${message}` : ''}`,
      );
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
