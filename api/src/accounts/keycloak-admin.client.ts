import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { KeycloakServiceClient } from '../common/keycloak';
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

/**
 * A client's own user rather than a person's account: Keycloak leaves these
 * out of a search, and guardian lists, reads and hands nothing to one.
 */
export function isServiceAccount(
  user: Pick<KeycloakUser, 'username' | 'serviceAccountClientId'>,
): boolean {
  return (
    !!user.serviceAccountClientId ||
    user.username.startsWith('service-account-')
  );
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

/** Keycloak's brute-force detection, for one user. */
export interface KeycloakBruteForce {
  /** Locked out: temporarily, or until an admin lets them in again. */
  disabled: boolean;
  numFailures: number;
  /** Epoch milliseconds; 0 when there is none. */
  lastFailure: number;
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
 * The token, its renewal, the deadline and how a refusal reads are
 * `KeycloakServiceClient`'s.
 */
@Injectable()
export class KeycloakAdmin extends KeycloakServiceClient {
  constructor(config: ConfigService) {
    const accounts = config.getOrThrow<AccountsConfig>('accounts');
    super({
      keycloakUrl: accounts.keycloakUrl,
      realm: accounts.realm,
      clientId: accounts.clientId,
      clientSecret: accounts.clientSecret,
      purpose: 'Account management',
      docs: 'docs/identity.md#accounts-in-the-console',
      grants:
        'its service account to the four roles it requires and its client ' +
        'to the kc-admin-api scope',
      notFound: 'Account not found.',
      conflict: 'This conflicts with an existing account.',
    });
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
    return out.filter((user) => !isServiceAccount(user));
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
        'Keycloak created the account but did not return its ID.',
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

  /** Whether brute-force detection has locked the user out. Needs view-users. */
  bruteForceStatus(id: string): Promise<KeycloakBruteForce> {
    return this.call(
      'GET',
      `/attack-detection/brute-force/users/${encodeURIComponent(id)}`,
    );
  }

  /** Clears the user's failures, which ends a lockout. Needs manage-users. */
  async unlock(id: string): Promise<void> {
    await this.call(
      'DELETE',
      `/attack-detection/brute-force/users/${encodeURIComponent(id)}`,
    );
  }
}

/** Users per page. */
const PAGE = 200;
