import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SERVICE_ACCOUNT_ROLE } from '../auth/roles';
import { KeycloakServiceClient, type KeycloakRole } from '../common/keycloak';
import type { ServiceAccountsConfig } from './service-accounts.config';

/** Every dynamic AI/MCP service account client carries this mandatory prefix. */
export const SERVICE_ACCOUNT_PREFIX = 'guardian-sa-';

/** Pre-defined Keycloak client scope providing service-account token claims and role scope mapping. */
export const SERVICE_ACCOUNT_TOKEN_SCOPE = 'guardian-sa-tokens';

/** Default client scopes attached to every dynamic `guardian-sa-*` client (`basic` provides `sub`). */
export const SERVICE_ACCOUNT_DEFAULT_SCOPES = [
  'basic',
  SERVICE_ACCOUNT_TOKEN_SCOPE,
] as const;

/**
 * Hard prefix fence: refuses any operation targeting a system or non-managed
 * Keycloak client (`guardian-app`, `guardian-accounts`, `guardian-audit`,
 * `guardian-api`, `guardian-service-accounts`, etc.).
 */
export function assertServiceAccountClientId(clientId: string): void {
  if (!clientId.startsWith(SERVICE_ACCOUNT_PREFIX)) {
    throw new BadRequestException(
      `Refusing Keycloak client operation: "${clientId}" is not a managed ${SERVICE_ACCOUNT_PREFIX}* service account client.`,
    );
  }
}

export interface CreatedKeycloakServiceAccount {
  clientId: string;
  keycloakClientUuid: string;
  subject: string;
  clientSecret: string;
}

interface KeycloakClientSummary {
  id: string;
  clientId: string;
  enabled?: boolean;
}

interface KeycloakClientScopeSummary {
  id: string;
  name: string;
}

/**
 * Dedicated Keycloak Admin REST client for managing `guardian-sa-*`
 * confidential `client_credentials` clients.
 *
 * Uses `guardian-service-accounts` (holding `manage-clients`, `view-users`,
 * `manage-users` on `realm-management`, isolated from `guardian-accounts` and
 * `guardian-audit`). Every write asserts the `guardian-sa-` prefix before
 * touching Keycloak.
 */
@Injectable()
export class KeycloakServiceAccountsClient extends KeycloakServiceClient {
  constructor(config: ConfigService) {
    const sa = config.getOrThrow<ServiceAccountsConfig>('serviceAccounts');
    super({
      keycloakUrl: sa.keycloakUrl,
      realm: sa.realm,
      clientId: sa.clientId,
      clientSecret: sa.clientSecret,
      purpose: 'Service account management',
      docs: 'docs/mcp.md',
      grants:
        'its service account to manage-clients, view-users and manage-users ' +
        'and its client to the kc-admin-api scope',
      notFound: 'Service account client not found in Keycloak.',
      conflict: 'A Keycloak client with this id already exists.',
    });
  }

  async createServiceAccountClient(
    clientId: string,
    displayName: string,
    description: string,
  ): Promise<CreatedKeycloakServiceAccount> {
    assertServiceAccountClientId(clientId);

    // Keycloak silently ignores unknown names in defaultClientScopes on POST
    // /clients, so verify the pre-defined scopes exist before creating a client.
    const scopes = await this.call<unknown>('GET', '/client-scopes');
    if (!Array.isArray(scopes)) {
      throw new ServiceUnavailableException(
        'Keycloak returned an unexpected response while listing client scopes.',
      );
    }
    const scopeList = scopes as Partial<KeycloakClientScopeSummary>[];
    for (const required of SERVICE_ACCOUNT_DEFAULT_SCOPES) {
      if (!scopeList.some((s) => s?.name === required)) {
        throw new ServiceUnavailableException(
          `Keycloak is missing the ${required} client scope required for service accounts. ` +
            'Run ./setup.sh to reconcile Keycloak; see docs/mcp.md.',
        );
      }
    }

    // Attach pre-defined scopes instead of inline protocolMappers or client
    // scope-mappings: Keycloak 26.8.2+ restricts both to manage-realm callers,
    // while guardian-service-accounts intentionally holds only manage-clients,
    // view-users, and manage-users.
    const keycloakClientUuid = await this.createClientRaw({
      clientId,
      name: `Guardian Service Account (${displayName})`,
      description,
      enabled: true,
      protocol: 'openid-connect',
      publicClient: false,
      bearerOnly: false,
      standardFlowEnabled: false,
      implicitFlowEnabled: false,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: true,
      fullScopeAllowed: false,
      defaultClientScopes: [...SERVICE_ACCOUNT_DEFAULT_SCOPES],
      optionalClientScopes: [],
      attributes: {
        'access.token.lifespan': '300',
      },
    });

    try {
      const saUser = await this.call<{ id: string }>(
        'GET',
        `/clients/${encodeURIComponent(keycloakClientUuid)}/service-account-user`,
      );
      const available = await this.call<KeycloakRole[]>(
        'GET',
        `/users/${encodeURIComponent(saUser.id)}/role-mappings/realm/available`,
      );
      const saRole = available.find((r) => r.name === SERVICE_ACCOUNT_ROLE);
      if (!saRole) {
        throw new ConflictException(
          `Keycloak has no ${SERVICE_ACCOUNT_ROLE} role to assign. Run ./setup.sh to reconcile the realm.`,
        );
      }
      await this.call(
        'POST',
        `/users/${encodeURIComponent(saUser.id)}/role-mappings/realm`,
        [saRole],
      );

      const secretRes = await this.call<{ value?: string }>(
        'GET',
        `/clients/${encodeURIComponent(keycloakClientUuid)}/client-secret`,
      );
      if (!secretRes.value) {
        throw new ServiceUnavailableException(
          'Keycloak returned no client secret for the new service account.',
        );
      }

      return {
        clientId,
        keycloakClientUuid,
        subject: saUser.id,
        clientSecret: secretRes.value,
      };
    } catch (error) {
      await this.deleteServiceAccountClient(clientId, keycloakClientUuid).catch(
        () => {},
      );
      throw error;
    }
  }

  private async fetchVerifiedClient(
    clientId: string,
    keycloakClientUuid: string,
  ): Promise<KeycloakClientSummary> {
    assertServiceAccountClientId(clientId);
    const current = await this.call<KeycloakClientSummary>(
      'GET',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
    assertServiceAccountClientId(current.clientId);
    if (current.clientId !== clientId) {
      throw new ConflictException(
        `Keycloak client UUID ${keycloakClientUuid} belongs to "${current.clientId}", not "${clientId}".`,
      );
    }
    return current;
  }

  async rotateSecret(
    clientId: string,
    keycloakClientUuid: string,
  ): Promise<string> {
    await this.fetchVerifiedClient(clientId, keycloakClientUuid);
    const res = await this.call<{ value?: string }>(
      'POST',
      `/clients/${encodeURIComponent(keycloakClientUuid)}/client-secret`,
      {},
    );
    if (!res.value) {
      throw new ServiceUnavailableException(
        'Keycloak returned no rotated secret.',
      );
    }
    return res.value;
  }

  async setEnabled(
    clientId: string,
    keycloakClientUuid: string,
    enabled: boolean,
  ): Promise<void> {
    const current = await this.fetchVerifiedClient(
      clientId,
      keycloakClientUuid,
    );
    await this.call(
      'PUT',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
      { ...current, enabled },
    );
  }

  async deleteServiceAccountClient(
    clientId: string,
    keycloakClientUuid: string,
  ): Promise<void> {
    await this.fetchVerifiedClient(clientId, keycloakClientUuid);
    await this.call(
      'DELETE',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
  }

  private createClientRaw(body: Record<string, unknown>): Promise<string> {
    return this.createAndReadId(
      '/clients',
      body,
      'Keycloak created the service account client without returning its id.',
    );
  }
}
