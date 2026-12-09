import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import { keycloakInternalUrl } from '../common/keycloak';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  stackChecklistRecords,
  type StackChecklistKey,
  type StackChecklistRow,
} from '../database/schema';
import {
  STACK_CHECKLIST_KEYS,
  type AttestChecklistDto,
  type ReplaceBootstrapAdminDto,
  type ReplaceBootstrapAdminResult,
  type StackChecklistRecordView,
} from './guardian-checklist.dto';

const TIMEOUT_MS = 10_000;

interface MasterUser {
  id: string;
  username: string;
  enabled: boolean;
  firstName?: string;
  lastName?: string;
  email?: string;
  requiredActions?: string[];
}

interface MasterRole {
  id: string;
  name: string;
}

/**
 * Completes and tracks post-install compliance steps directly from Guardian's
 * admin UI without storing standing Keycloak master-realm credentials in the
 * API. For `replaceBootstrapAdmin`, the admin supplies the one-time
 * `bootstrap-admin` password; the API exchanges it with Keycloak's `master`
 * realm over `guardian-edge`, creates the permanent break-glass administrator
 * with `CONFIGURE_TOTP` required, verifies the `admin` role grant, disables
 * `bootstrap-admin`, and discards all credentials immediately.
 */
@Injectable()
export class GuardianChecklistService {
  private readonly logger = new Logger(GuardianChecklistService.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async list(): Promise<StackChecklistRecordView[]> {
    const rows = await this.db.select().from(stackChecklistRecords);
    return rows.map((r) => this.toView(r));
  }

  async attest(
    key: string,
    dto: AttestChecklistDto,
    actor: Actor,
  ): Promise<StackChecklistRecordView> {
    const validKey = this.assertKey(key);
    const note = dto.note?.trim() ?? '';
    const row = await this.upsertRecord(validKey, note, actor);
    this.logger.log(
      `Stack checklist step '${validKey}' attested by ${actor.username ?? actor.subject}`,
    );
    return this.toView(row);
  }

  async clear(key: string, actor: Actor): Promise<void> {
    const validKey = this.assertKey(key);
    await this.db
      .delete(stackChecklistRecords)
      .where(eq(stackChecklistRecords.key, validKey));
    this.logger.log(
      `Stack checklist step '${validKey}' cleared by ${actor.username ?? actor.subject}`,
    );
  }

  async replaceBootstrapAdmin(
    dto: ReplaceBootstrapAdminDto,
    actor: Actor,
  ): Promise<ReplaceBootstrapAdminResult> {
    const keycloakUrl = keycloakInternalUrl(process.env);
    if (!keycloakUrl) {
      throw new ServiceUnavailableException(
        'Keycloak internal URL is not configured on this API instance.',
      );
    }

    const bootstrapUsername = (
      dto.bootstrapUsername ||
      process.env.KC_BOOTSTRAP_ADMIN_USERNAME ||
      'bootstrap-admin'
    ).trim();
    if (dto.username.toLowerCase() === bootstrapUsername.toLowerCase()) {
      throw new BadRequestException(
        'The permanent break-glass username must differ from the bootstrap admin username.',
      );
    }

    const token = await this.requestMasterToken(
      keycloakUrl,
      bootstrapUsername,
      dto.bootstrapPassword,
    );

    const [bootstrapUsers, existing, adminRole] = await Promise.all([
      this.masterCall<MasterUser[]>(
        keycloakUrl,
        token,
        'GET',
        `/users?username=${encodeURIComponent(bootstrapUsername)}&exact=true`,
      ),
      this.masterCall<MasterUser[]>(
        keycloakUrl,
        token,
        'GET',
        `/users?username=${encodeURIComponent(dto.username)}&exact=true`,
      ),
      this.masterCall<MasterRole>(keycloakUrl, token, 'GET', '/roles/admin'),
    ]);
    const bootstrapUser = bootstrapUsers.find(
      (u) => u.username.toLowerCase() === bootstrapUsername.toLowerCase(),
    );
    if (!bootstrapUser) {
      throw new BadRequestException(
        `Bootstrap account '${bootstrapUsername}' was not found in Keycloak's master realm.`,
      );
    }

    if (
      existing.some(
        (u) => u.username.toLowerCase() === dto.username.toLowerCase(),
      )
    ) {
      throw new ConflictException(
        `A master-realm administrator named '${dto.username}' already exists.`,
      );
    }

    const createPayload: Record<string, unknown> = {
      username: dto.username,
      enabled: true,
      requiredActions: ['CONFIGURE_TOTP'],
      credentials: [
        {
          type: 'password',
          value: dto.password,
          temporary: false,
        },
      ],
    };
    if (dto.firstName) createPayload.firstName = dto.firstName;
    if (dto.lastName) createPayload.lastName = dto.lastName;
    if (dto.email) createPayload.email = dto.email;

    const createdLocation = await this.masterCreateUser(
      keycloakUrl,
      token,
      createPayload,
    );

    let newUserId = createdLocation?.split('/').pop() ?? '';
    if (!newUserId) {
      const createdList = await this.masterCall<MasterUser[]>(
        keycloakUrl,
        token,
        'GET',
        `/users?username=${encodeURIComponent(dto.username)}&exact=true`,
      );
      newUserId = createdList[0]?.id ?? '';
    }
    if (!newUserId) {
      throw new ServiceUnavailableException(
        'Keycloak created the break-glass account but did not return its identifier.',
      );
    }

    try {
      await this.masterCall<void>(
        keycloakUrl,
        token,
        'POST',
        `/users/${encodeURIComponent(newUserId)}/role-mappings/realm`,
        [adminRole],
      );

      // Verify the new account holds the admin realm role before disabling
      // bootstrap-admin so the deployment can never be left without a master admin.
      const granted = await this.masterCall<MasterRole[]>(
        keycloakUrl,
        token,
        'GET',
        `/users/${encodeURIComponent(newUserId)}/role-mappings/realm`,
      );
      if (!granted.some((r) => r.name === 'admin')) {
        throw new ServiceUnavailableException(
          'Could not verify the admin role on the new break-glass account.',
        );
      }
    } catch (error) {
      // Roll back the half-configured account and leave bootstrap-admin enabled.
      await this.masterCall<void>(
        keycloakUrl,
        token,
        'DELETE',
        `/users/${encodeURIComponent(newUserId)}`,
      ).catch(() => undefined);
      throw error;
    }

    // Revoke every other active master-realm session of bootstrap-admin BEFORE
    // disabling it — Keycloak rejects bearer tokens of disabled users with 401,
    // so revoking after PUT { enabled: false } would fail on our own token.
    const currentSid = jwtSessionId(token);
    if (!currentSid) {
      this.logger.warn(
        `Could not determine current session ID from master token; skipping pre-disable session revocation for '${bootstrapUsername}' to avoid self-revocation.`,
      );
    } else {
      try {
        const sessions = await this.masterCall<{ id: string }[]>(
          keycloakUrl,
          token,
          'GET',
          `/users/${encodeURIComponent(bootstrapUser.id)}/sessions`,
        );
        for (const s of sessions) {
          if (!s.id || s.id === currentSid) continue;
          try {
            await this.masterCall<void>(
              keycloakUrl,
              token,
              'DELETE',
              `/sessions/${encodeURIComponent(s.id)}`,
            );
          } catch (err: unknown) {
            this.logger.warn(
              `Could not revoke Keycloak session '${s.id}' for '${bootstrapUsername}': ${String(err)}`,
            );
          }
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Could not list existing Keycloak sessions for '${bootstrapUsername}' before disabling: ${String(err)}`,
        );
      }
    }

    // Disable bootstrap-admin only after the replacement is created and verified.
    // Disabling immediately invalidates this admin-cli token on subsequent calls.
    await this.masterCall<void>(
      keycloakUrl,
      token,
      'PUT',
      `/users/${encodeURIComponent(bootstrapUser.id)}`,
      { ...bootstrapUser, enabled: false },
    );

    const note = `Replaced ${bootstrapUsername} with break-glass administrator ${dto.username} (TOTP required at first sign-in).`;
    const row = await this.upsertRecord('bootstrap-admin', note, actor);
    this.logger.log(
      `Bootstrap admin '${bootstrapUsername}' replaced with '${dto.username}' by ${actor.username ?? actor.subject}`,
    );

    return {
      ...this.toView(row),
      breakGlassUsername: dto.username,
      bootstrapDisabled: true,
    };
  }

  private assertKey(key: string): StackChecklistKey {
    if ((STACK_CHECKLIST_KEYS as readonly string[]).includes(key)) {
      return key as StackChecklistKey;
    }
    throw new BadRequestException(`Unknown stack checklist item '${key}'.`);
  }

  private async upsertRecord(
    key: StackChecklistKey,
    note: string,
    actor: Actor,
  ): Promise<StackChecklistRow> {
    const now = new Date();
    const [row] = await this.db
      .insert(stackChecklistRecords)
      .values({
        key,
        note,
        completedBySubject: actor.subject,
        completedByUsername: actor.username,
        completedAt: now,
      })
      .onConflictDoUpdate({
        target: stackChecklistRecords.key,
        set: {
          note,
          completedBySubject: actor.subject,
          completedByUsername: actor.username,
          completedAt: now,
        },
      })
      .returning();
    return row;
  }

  private toView(row: StackChecklistRow): StackChecklistRecordView {
    return {
      key: row.key,
      note: row.note,
      completedByUsername: row.completedByUsername,
      completedAt: row.completedAt.toISOString(),
    };
  }

  private async requestMasterToken(
    keycloakUrl: string,
    username: string,
    password: string,
  ): Promise<string> {
    let response: Response;
    try {
      response = await fetch(
        `${keycloakUrl}/realms/master/protocol/openid-connect/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: 'admin-cli',
            grant_type: 'password',
            username,
            password,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Could not reach Keycloak to verify the bootstrap admin credentials.',
      );
    }

    if (response.status === 400 || response.status === 401) {
      await response.body?.cancel();
      throw new BadRequestException(
        'Keycloak rejected the bootstrap admin credentials. Verify the username and password from secrets/keycloak_bootstrap_password (or attest below if bootstrap-admin is already disabled).',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException(
        `Keycloak returned HTTP ${response.status} while authenticating the bootstrap admin.`,
      );
    }

    let body: { access_token?: string };
    try {
      body = (await response.json()) as { access_token?: string };
    } catch {
      throw new ServiceUnavailableException(
        'Keycloak returned an unreadable token response while authenticating the bootstrap admin.',
      );
    }
    if (!body.access_token) {
      throw new ServiceUnavailableException(
        'Keycloak did not return an access token for the bootstrap admin.',
      );
    }
    return body.access_token;
  }

  private async masterCreateUser(
    keycloakUrl: string,
    token: string,
    payload: Record<string, unknown>,
  ): Promise<string | null> {
    let response: Response;
    try {
      response = await fetch(`${keycloakUrl}/admin/realms/master/users`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Could not reach Keycloak while creating the break-glass administrator.',
      );
    }

    if (response.status === 409) {
      await response.body?.cancel();
      throw new ConflictException(
        'A master-realm administrator with that username or email already exists.',
      );
    }
    if (response.status === 400) {
      const text = await response.text().catch(() => '');
      throw new BadRequestException(
        /password/i.test(text)
          ? 'Keycloak rejected the break-glass password against the master realm password policy.'
          : 'Keycloak rejected the break-glass administrator fields.',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException(
        `Keycloak returned HTTP ${response.status} while creating the break-glass administrator.`,
      );
    }
    const location = response.headers.get('location');
    await response.body?.cancel();
    return location;
  }

  private async masterCall<T>(
    keycloakUrl: string,
    token: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${keycloakUrl}/admin/realms/master${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Could not reach Keycloak while updating the master realm.',
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException(
        `Keycloak returned HTTP ${response.status} on master realm operation.`,
      );
    }
    if (response.status === 204 || method === 'PUT' || method === 'DELETE') {
      await response.body?.cancel();
      return undefined as T;
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new ServiceUnavailableException(
        'Could not read Keycloak response while updating the master realm.',
      );
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ServiceUnavailableException(
        'Keycloak returned malformed JSON on master realm operation.',
      );
    }
  }
}

/** Extracts the `sid` (or legacy `session_state`) claim from a Keycloak JWT without verifying (used only to skip our own admin-cli session before disabling). */
function jwtSessionId(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as { sid?: unknown; session_state?: unknown };
    const candidate = payload.sid ?? payload.session_state;
    return typeof candidate === 'string' && candidate.length > 0
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
}
