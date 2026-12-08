import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SERVICE_ACCOUNT_ROLE } from '../auth/roles';
import { KeycloakServiceClient } from '../common/keycloak';
import type { ServiceAccountsConfig } from './service-accounts.config';

/** Every dynamic AI/MCP service account client carries this mandatory prefix. */
export const SERVICE_ACCOUNT_PREFIX = 'guardian-sa-';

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

interface KeycloakRole {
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
      attributes: {
        'access.token.lifespan': '300',
      },
      protocolMappers: [
        {
          name: 'realm-roles-to-claim',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-usermodel-realm-role-mapper',
          consentRequired: false,
          config: {
            'claim.name': 'guardian_roles',
            'jsonType.label': 'String',
            multivalued: 'true',
            'access.token.claim': 'true',
            'id.token.claim': 'false',
            'userinfo.token.claim': 'false',
          },
        },
        {
          name: 'audience-guardian-api',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-audience-mapper',
          consentRequired: false,
          config: {
            'included.client.audience': 'guardian-api',
            'access.token.claim': 'true',
            'id.token.claim': 'false',
          },
        },
        {
          name: 'principal-type',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-hardcoded-claim-mapper',
          consentRequired: false,
          config: {
            'claim.name': 'guardian_principal_type',
            'claim.value': 'service_account',
            'jsonType.label': 'String',
            'access.token.claim': 'true',
            'id.token.claim': 'false',
            'userinfo.token.claim': 'false',
          },
        },
      ],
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
      await this.call(
        'POST',
        `/clients/${encodeURIComponent(keycloakClientUuid)}/scope-mappings/realm`,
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

  async rotateSecret(
    clientId: string,
    keycloakClientUuid: string,
  ): Promise<string> {
    assertServiceAccountClientId(clientId);
    const current = await this.call<KeycloakClientSummary>(
      'GET',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
    assertServiceAccountClientId(current.clientId);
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
    assertServiceAccountClientId(clientId);
    const current = await this.call<KeycloakClientSummary>(
      'GET',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
    assertServiceAccountClientId(current.clientId);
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
    assertServiceAccountClientId(clientId);
    const current = await this.call<KeycloakClientSummary>(
      'GET',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
    assertServiceAccountClientId(current.clientId);
    await this.call(
      'DELETE',
      `/clients/${encodeURIComponent(keycloakClientUuid)}`,
    );
  }

  private async createClientRaw(
    body: Record<string, unknown>,
  ): Promise<string> {
    const location = await this.call<string>('POST', '/clients', body);
    const id = location.split('/').pop();
    if (!id) {
      throw new ServiceUnavailableException(
        'Keycloak created the service account client without returning its id.',
      );
    }
    return decodeURIComponent(id);
  }
}
