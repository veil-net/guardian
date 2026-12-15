import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import {
  hasPermission,
  resolveHumanPermissions,
  serviceAccountCatalogue,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import {
  GuardianRole,
  SERVICE_ACCOUNT_SCOPES,
  isUserOnlyRole,
  type PrincipalRole,
} from '../auth/roles';
import { TokenRevocations } from '../auth/token-revocations';
import type { Actor } from '../common/actor';
import { streamCsv } from '../common/csv';
import {
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
  type Range,
} from '../common/paging';
import { Turns } from '../common/turns';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentAccounts,
  realms,
  serviceAccountEvents,
  serviceAccountRealms,
  serviceAccounts,
  type ServiceAccountEventAction,
  type ServiceAccountRealmScope,
  type ServiceAccountRow,
} from '../database/schema';
import {
  KeycloakServiceAccountsClient,
  SERVICE_ACCOUNT_PREFIX,
} from './keycloak-service-accounts.client';
import {
  toServiceAccountEventView,
  toServiceAccountView,
  type CreateServiceAccountDto,
  type CreatedServiceAccountView,
  type RotatedServiceAccountView,
  type ServiceAccountEventView,
  type ServiceAccountView,
  type ServiceAccountsListView,
  type UpdateServiceAccountDto,
} from './service-accounts.dto';

const DAY_MS = 86_400_000;

/**
 * What an admin chose for a person's agent on Service accounts: privileges
 * they took off it, which its tasks never put back, and ones they gave it
 * beyond its tasks, which a task turned off leaves.
 */
export interface AdminChoices {
  withheld: readonly string[];
  granted: readonly string[];
}

const NO_CHOICES: AdminChoices = { withheld: [], granted: [] };

/** How an admin's change of an account is checked, where it needs more than the store. */
export interface AdminChangeOptions {
  /**
   * The roles a person's agent's owner holds now, as Keycloak has them: a
   * privilege an admin gives the agent must be one they hold.
   */
  ownerRoles?: (subject: string) => Promise<readonly PrincipalRole[]>;
}

@Injectable()
export class ServiceAccountsService {
  private readonly logger = new Logger(ServiceAccountsService.name);
  private readonly changes = new Turns();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly keycloak: KeycloakServiceAccountsClient,
    private readonly revocations: TokenRevocations,
    private readonly config: ConfigService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  private endpoints(): { mcpUrl: string; tokenUrl: string } {
    const rawApi = (
      this.config.get<string>('guardian.apiUrl') ?? 'https://localhost'
    ).replace(/\/+$/, '');
    const issuer = (
      this.config.get<string>('oidc.issuer') ?? `${rawApi}/auth/realms/guardian`
    ).replace(/\/+$/, '');
    return {
      mcpUrl: `${rawApi}/mcp`,
      tokenUrl: `${issuer}/protocol/openid-connect/token`,
    };
  }

  async list(): Promise<ServiceAccountsListView> {
    const rows = await this.db
      .select()
      .from(serviceAccounts)
      .orderBy(desc(serviceAccounts.createdAt));

    const realmMap = await this.loadRealmIds(rows.map((r) => r.id));
    const { mcpUrl, tokenUrl } = this.endpoints();
    const now = Date.now();

    return {
      mcpUrl,
      tokenUrl,
      availableScopes: SERVICE_ACCOUNT_SCOPES,
      catalogue: serviceAccountCatalogue(),
      serviceAccounts: rows.map((row) =>
        toServiceAccountView(row, realmMap.get(row.id) ?? [], now),
      ),
    };
  }

  async findOne(id: string): Promise<ServiceAccountView> {
    const row = await this.requireRow(id);
    const realmMap = await this.loadRealmIds([row.id]);
    return toServiceAccountView(row, realmMap.get(row.id) ?? []);
  }

  /** The accounts named that exist, with their realms: two queries, however many. */
  async findMany(ids: readonly string[]): Promise<ServiceAccountView[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .select()
      .from(serviceAccounts)
      .where(inArray(serviceAccounts.id, [...ids]));
    const realmMap = await this.loadRealmIds(rows.map((r) => r.id));
    const now = Date.now();
    return rows.map((row) =>
      toServiceAccountView(row, realmMap.get(row.id) ?? [], now),
    );
  }

  /** `only`: just these accounts' events (a manager's); every account's when null. */
  private readEvents(
    db: Pick<Database, 'select'>,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    limit: number,
    only: readonly string[] | null = null,
  ) {
    const conditions = rangeWhere(
      serviceAccountEvents.at,
      serviceAccountEvents.id,
      range,
    );
    if (only) {
      conditions.push(
        only.length > 0
          ? inArray(serviceAccountEvents.serviceAccountId, [...only])
          : sql`false`,
      );
    }
    return db
      .select()
      .from(serviceAccountEvents)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(...newestFirst(serviceAccountEvents.at, serviceAccountEvents.id))
      .limit(limit);
  }

  async events(
    range: Range,
    only: readonly string[] | null = null,
  ): Promise<Page<ServiceAccountEventView>> {
    const rows = await this.readEvents(this.db, range, range.limit + 1, only);
    return toPage(rows, range.limit, toServiceAccountEventView);
  }

  eventsCsv(
    range: Pick<Range, 'from' | 'to'>,
    only: readonly string[] | null = null,
  ): Readable {
    return streamCsv(this.db, {
      header: [
        'at',
        'actor',
        'action',
        'name',
        'client_id',
        'outcome',
        'detail',
        'error',
        'source_addr',
      ],
      read: (tx, cursor, limit) =>
        this.readEvents(tx, { ...range, cursor }, limit, only),
      cells: (row) => {
        const e = toServiceAccountEventView(row);
        return [
          e.at,
          e.actor,
          e.action,
          e.name,
          e.clientId,
          e.outcome,
          e.detail ? JSON.stringify(e.detail) : '',
          e.error ?? '',
          e.sourceAddr ?? '',
        ];
      },
    });
  }

  async create(
    body: CreateServiceAccountDto,
    actor: Actor,
  ): Promise<CreatedServiceAccountView> {
    const realmIds = body.realmIds ?? [];
    this.validateRealmScope(body.realmScope, realmIds);

    return this.changes.run(async () => {
      if (realmIds.length > 0) {
        await this.assertSubRealmsExist(realmIds);
      }

      const [dup] = await this.db
        .select({ id: serviceAccounts.id })
        .from(serviceAccounts)
        .where(
          and(
            sql`lower(${serviceAccounts.name}) = lower(${body.name})`,
            isNull(serviceAccounts.revokedAt),
          ),
        )
        .limit(1);
      if (dup) {
        throw new ConflictException(
          `An active service account named "${body.name}" already exists.`,
        );
      }

      const clientId = `${SERVICE_ACCOUNT_PREFIX}${randomBytes(6).toString('hex')}`;
      const evtId = await this.recordPending(actor, {
        serviceAccountId: null,
        clientId,
        name: body.name,
        action: 'created',
        detail: {
          scopes: body.scopes,
          realmScope: body.realmScope,
          realmIds,
          expiresInDays: body.expiresInDays,
        },
      });

      let kc: Awaited<
        ReturnType<KeycloakServiceAccountsClient['createServiceAccountClient']>
      >;
      try {
        kc = await this.keycloak.createServiceAccountClient(
          clientId,
          body.name,
          body.description ?? '',
        );
      } catch (error) {
        await this.failEvent(evtId, error);
        throw error;
      }

      const expiresAt = new Date(Date.now() + body.expiresInDays * DAY_MS);
      let row: ServiceAccountRow;
      try {
        row = await this.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(serviceAccounts)
            .values({
              name: body.name,
              description: body.description ?? '',
              clientId: kc.clientId,
              keycloakClientUuid: kc.keycloakClientUuid,
              subject: kc.subject,
              scopes: [...body.scopes],
              realmScope: body.realmScope,
              enabled: true,
              expiresAt,
              createdBySubject: actor.subject,
              createdByUsername: actor.username,
            })
            .returning();

          if (realmIds.length > 0) {
            await tx.insert(serviceAccountRealms).values(
              realmIds.map((realmId) => ({
                serviceAccountId: inserted.id,
                realmId,
              })),
            );
          }
          return inserted;
        });
      } catch (error) {
        await this.keycloak
          .deleteServiceAccountClient(kc.clientId, kc.keycloakClientUuid)
          .catch((e: unknown) =>
            this.logger.error(
              `Rollback failed deleting Keycloak client ${kc.clientId}: ${String(e)}`,
            ),
          );
        await this.failEvent(evtId, error);
        throw error;
      }

      await this.settleEvent(evtId, row.id);
      const { mcpUrl, tokenUrl } = this.endpoints();
      this.logger.log(
        `Service account created: ${row.name} (${row.clientId}) by ${actor.username ?? actor.subject}`,
      );

      return {
        serviceAccount: toServiceAccountView(row, realmIds),
        clientSecret: kc.clientSecret,
        mcpUrl,
        tokenUrl,
      };
    });
  }

  /**
   * Changes an account. The change may be worked out from the account as it
   * stands in this change's own turn, so one made meanwhile (an admin's, here,
   * and a person's agent's, `AgentAccountService`) is never written over.
   * For a person's agent, whether guardian paused it is read and written in
   * that turn too: its own disable is guardian's pause, recorded with it; its
   * own enable, or an admin's either way, ends the pause.
   */
  async update(
    id: string,
    change:
      | UpdateServiceAccountDto
      | ((
          current: ServiceAccountView,
          /** For an agent's own change: whether guardian paused it, as this turn finds it. */
          paused: boolean,
          /** For an agent's own change: what an admin took off it and gave it, as this turn finds it. */
          admin: AdminChoices,
        ) => UpdateServiceAccountDto),
    actor: Actor,
    /**
     * `agent`: a person's agent's own change (`AgentAccountService`), worked
     * out from its tasks. `owner`: its owner's change of it from their Agent
     * page, taken as an admin's, but for its end, which stays theirs as
     * guardian's does.
     */
    from: 'admin' | 'owner' | 'agent' = 'admin',
    options: AdminChangeOptions = {},
  ): Promise<ServiceAccountView> {
    if (typeof change !== 'function') assertSomeChange(change);

    return this.changes.run(async () => {
      const existing = await this.requireRow(id);
      if (existing.revokedAt !== null) {
        throw new ConflictException(
          'This service account has been revoked and cannot be modified.',
        );
      }

      const currentRealms =
        (await this.loadRealmIds([existing.id])).get(existing.id) ?? [];
      const record =
        typeof change === 'function' && from === 'agent'
          ? await this.agentRecord(existing.id)
          : null;
      const body =
        typeof change === 'function'
          ? change(
              toServiceAccountView(existing, currentRealms),
              record?.pausedByTasks ?? false,
              record
                ? {
                    withheld: record.withheldScopes ?? [],
                    granted: record.grantedScopes ?? [],
                  }
                : NO_CHOICES,
            )
          : change;
      if (typeof change === 'function') assertSomeChange(body);
      const nextRealmScope = body.realmScope ?? existing.realmScope;
      const nextRealmIds =
        body.realmIds !== undefined
          ? body.realmIds
          : nextRealmScope === 'specific'
            ? currentRealms
            : [];
      // A body that is not valid is answered so before it is refused as a
      // person's agent's.
      this.validateRealmScope(nextRealmScope, nextRealmIds);
      if (body.realmIds !== undefined && nextRealmIds.length > 0) {
        await this.assertSubRealmsExist(nextRealmIds);
      }
      if (
        nextRealmScope === 'owned-nodes' &&
        existing.realmScope !== 'owned-nodes' &&
        !(await this.agentRecord(existing.id))
      ) {
        throw new BadRequestException(
          'Only a person’s AI agent is bounded to its owner’s nodes.',
        );
      }
      const agent =
        from !== 'agent'
          ? await this.agentOf(
              existing,
              currentRealms,
              body,
              nextRealmScope,
              nextRealmIds,
              options,
            )
          : null;

      const action: ServiceAccountEventAction =
        body.enabled === false && existing.enabled
          ? 'disabled'
          : body.enabled === true &&
              !existing.enabled &&
              body.description === undefined &&
              body.scopes === undefined &&
              body.realmScope === undefined &&
              body.realmIds === undefined &&
              body.expiresInDays === undefined
            ? 'enabled'
            : 'updated';

      const evtId = await this.recordPending(actor, {
        serviceAccountId: existing.id,
        clientId: existing.clientId,
        name: existing.name,
        action,
        detail: {
          ...(body.scopes ? { scopes: body.scopes } : {}),
          ...(body.realmScope ? { realmScope: body.realmScope } : {}),
          ...(body.realmIds ? { realmIds: body.realmIds } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.expiresInDays !== undefined
            ? { expiresInDays: body.expiresInDays }
            : {}),
        },
      });

      // Block in-flight JWTs immediately when disabling rather than waiting for
      // Keycloak's round-trip (matches AccountsService.change + endsAccess).
      if (body.enabled === false) {
        this.revocations.revoke(existing.subject);
      }

      let toggledKeycloak = false;
      try {
        if (body.enabled !== undefined && body.enabled !== existing.enabled) {
          await this.keycloak.setEnabled(
            existing.clientId,
            existing.keycloakClientUuid,
            body.enabled,
          );
          toggledKeycloak = true;
        }

        const nextExpiresAt =
          body.expiresInDays !== undefined
            ? new Date(Date.now() + body.expiresInDays * DAY_MS)
            : existing.expiresAt;

        const updated = await this.db.transaction(async (tx) => {
          const [nextRow] = await tx
            .update(serviceAccounts)
            .set({
              description: body.description ?? existing.description,
              scopes: body.scopes ? [...body.scopes] : existing.scopes,
              realmScope: nextRealmScope,
              enabled: body.enabled ?? existing.enabled,
              expiresAt: nextExpiresAt,
              updatedAt: new Date(),
            })
            .where(eq(serviceAccounts.id, existing.id))
            .returning();

          const agentRecord = {
            // The agent's own disable is guardian's pause, which its next task
            // turned on undoes (`AgentAccountService.turnOn`). An admin's
            // enable or disable is theirs, which it does not.
            ...(body.enabled !== undefined &&
            (from === 'agent' ? body.enabled !== existing.enabled : agent)
              ? { pausedByTasks: from === 'agent' && !body.enabled }
              : {}),
            // The end guardian gives its agent, kept with the account's in
            // this turn: one written apart could be lost, and its own end
            // then read as an admin's for good.
            ...(from !== 'admin' && body.expiresInDays !== undefined
              ? { expiresAt: nextExpiresAt }
              : {}),
            // What the admin took off or gave it, kept so its tasks and the
            // hourly follow leave it so.
            ...(agent?.choices ?? {}),
          };
          if (Object.keys(agentRecord).length > 0) {
            await tx
              .update(agentAccounts)
              .set(agentRecord)
              .where(eq(agentAccounts.serviceAccountId, existing.id));
          }
          if (body.realmScope !== undefined || body.realmIds !== undefined) {
            await tx
              .delete(serviceAccountRealms)
              .where(eq(serviceAccountRealms.serviceAccountId, existing.id));
            if (nextRealmIds.length > 0) {
              await tx.insert(serviceAccountRealms).values(
                nextRealmIds.map((realmId) => ({
                  serviceAccountId: existing.id,
                  realmId,
                })),
              );
            }
          }
          return nextRow;
        });
        // Postgres has committed; do not roll back Keycloak if post-commit
        // event logging fails.
        toggledKeycloak = false;

        if (body.enabled === false) {
          this.revocations.revoke(existing.subject);
        }
        await this.settleEvent(evtId);
        return toServiceAccountView(updated, nextRealmIds);
      } catch (error) {
        if (toggledKeycloak) {
          await this.keycloak
            .setEnabled(
              existing.clientId,
              existing.keycloakClientUuid,
              existing.enabled,
            )
            .catch((e: unknown) =>
              this.logger.error(
                `Rollback failed restoring Keycloak enabled=${String(existing.enabled)} for ${existing.clientId}: ${String(e)}`,
              ),
            );
        }
        await this.failEvent(evtId, error);
        throw error;
      }
    });
  }

  /**
   * The person's agent this account is, as this turn finds it: whether
   * guardian paused it (every task went off), and what an admin took off it
   * and gave it. Null for an account that is no person's agent.
   */
  private async agentRecord(serviceAccountId: string) {
    const [agent] = await this.db
      .select({
        pausedByTasks: agentAccounts.pausedByTasks,
        withheldScopes: agentAccounts.withheldScopes,
        grantedScopes: agentAccounts.grantedScopes,
      })
      .from(agentAccounts)
      .where(eq(agentAccounts.serviceAccountId, serviceAccountId))
      .limit(1);
    return agent ?? null;
  }

  /**
   * Whose agent an account a person (an admin, or its owner) is changing is,
   * when that matters. An agent is a service account made for its owner, and
   * either may change it as any other, within what its owner holds: a
   * privilege their role does not hold is refused, naming it, and what they
   * took off or gave is kept (`choices`), so its tasks and the hourly follow
   * leave it so. A change of its realms that adds one its owner, a manager of
   * some realms, does not operate is refused (realms it holds already, sent
   * back unchanged, are no change). Enabling, disabling or revoking it is
   * theirs, whatever its tasks.
   */
  private async agentOf(
    existing: ServiceAccountRow,
    currentRealms: readonly string[],
    body: UpdateServiceAccountDto,
    realmScope: ServiceAccountRealmScope,
    realmIds: readonly string[],
    options: AdminChangeOptions,
  ): Promise<{
    ownerName: string;
    choices?: { withheldScopes: string[]; grantedScopes: string[] };
  } | null> {
    const next = body.scopes;
    const asked: readonly string[] = next ?? [];
    const off = next ? existing.scopes.filter((s) => !asked.includes(s)) : [];
    const on = next ? next.filter((s) => !existing.scopes.includes(s)) : [];
    const scopes = off.length > 0 || on.length > 0;
    const adds = added(existing, currentRealms, realmScope, realmIds);
    if (!scopes && !adds && body.enabled === undefined) return null;
    const [agent] = await this.db
      .select({
        ownerSubject: agentAccounts.ownerSubject,
        ownerName: agentAccounts.ownerName,
        withheldScopes: agentAccounts.withheldScopes,
        grantedScopes: agentAccounts.grantedScopes,
      })
      .from(agentAccounts)
      .where(eq(agentAccounts.serviceAccountId, existing.id))
      .limit(1);
    if (!agent) return null;
    let choices:
      { withheldScopes: string[]; grantedScopes: string[] } | undefined;
    if (scopes) {
      if (on.length > 0) {
        if (!options.ownerRoles) {
          throw new ServiceUnavailableException(
            `Could not check what ${agent.ownerName} holds, so ${existing.name} was not changed.`,
          );
        }
        const held = resolveHumanPermissions(
          await options.ownerRoles(agent.ownerSubject),
        );
        const beyond = on.filter((s) => !hasPermission(held, s));
        if (beyond.length > 0) {
          throw new ConflictException(
            `${existing.name} is ${agent.ownerName}'s AI agent, which never holds more than its owner: ${agent.ownerName} does not hold ${beyond.join(', ')}.`,
          );
        }
      }
      const withheld = agent.withheldScopes ?? [];
      const granted = agent.grantedScopes ?? [];
      // One put back that an admin took off is as it was before; any other
      // one given is the admin's, and stays when a task goes off.
      const given: readonly string[] = on;
      choices = {
        withheldScopes: [
          ...withheld.filter((s) => !given.includes(s)),
          ...off.filter((s) => !withheld.includes(s)),
        ],
        grantedScopes: [
          ...granted.filter((s) => !off.includes(s)),
          ...on.filter((s) => !withheld.includes(s) && !granted.includes(s)),
        ],
      };
    }
    if (adds) {
      // A user's agent, bounded to their nodes, sees no realm beyond them.
      if (existing.realmScope === 'owned-nodes') {
        if (!options.ownerRoles) {
          throw new ServiceUnavailableException(
            `Could not check what ${agent.ownerName} holds, so ${existing.name} was not changed.`,
          );
        }
        if (isUserOnlyRole(await options.ownerRoles(agent.ownerSubject))) {
          throw new ConflictException(
            `${existing.name} is ${agent.ownerName}'s AI agent, which never holds more than its owner: it may see only ${agent.ownerName}'s own nodes.`,
          );
        }
      }
      const operated = await this.operatedBy(agent.ownerSubject);
      const outside =
        operated === null
          ? undefined
          : adds === 'every realm' || adds === 'the realms it creates'
            ? adds
            : adds.find((id) => !operated.includes(id));
      if (outside) {
        throw new ConflictException(
          `${existing.name} is ${agent.ownerName}'s AI agent, which never holds more than its owner: it may see only the realms ${agent.ownerName} operates, and not ${outside}.`,
        );
      }
    }
    return { ownerName: agent.ownerName, ...(choices ? { choices } : {}) };
  }

  /**
   * The realms an agent's owner operates when they are a manager of some
   * realms; null when they may give it every realm. Read from their realm
   * scope: a manager limited to some realms, or an admin whose scope the
   * agency IdP left behind, is held to the realms they operate (a refusal,
   * never a widening, on that guess; their own task turned on re-scopes it).
   */
  private async operatedBy(ownerSubject: string): Promise<string[] | null> {
    const scope = await this.realmAccess.managerRealmScope({
      subject: ownerSubject,
      roles: [GuardianRole.Manager],
    });
    if (scope === 'all') return null;
    return (await this.realmAccess.membershipsForSubject(ownerSubject))
      .filter((m) => m.access === 'operator')
      .map((m) => m.realmId);
  }

  async rotate(id: string, actor: Actor): Promise<RotatedServiceAccountView> {
    return this.changes.run(async () => {
      const existing = await this.requireRow(id);
      if (existing.revokedAt !== null) {
        throw new ConflictException(
          'Cannot rotate secret for a revoked service account.',
        );
      }

      const evtId = await this.recordPending(actor, {
        serviceAccountId: existing.id,
        clientId: existing.clientId,
        name: existing.name,
        action: 'secret-rotated',
        detail: {},
      });

      try {
        const clientSecret = await this.keycloak.rotateSecret(
          existing.clientId,
          existing.keycloakClientUuid,
        );
        this.revocations.revoke(existing.subject);
        await this.settleEvent(evtId);
        return {
          id: existing.id,
          clientId: existing.clientId,
          clientSecret,
        };
      } catch (error) {
        await this.failEvent(evtId, error);
        throw error;
      }
    });
  }

  async revoke(id: string, actor: Actor): Promise<void> {
    await this.changes.run(async () => {
      const existing = await this.requireRow(id);
      if (existing.revokedAt !== null) {
        throw new ConflictException('Service account is already revoked.');
      }

      const evtId = await this.recordPending(actor, {
        serviceAccountId: existing.id,
        clientId: existing.clientId,
        name: existing.name,
        action: 'revoked',
        detail: {},
      });

      try {
        try {
          await this.keycloak.deleteServiceAccountClient(
            existing.clientId,
            existing.keycloakClientUuid,
          );
        } catch (err) {
          // If the Keycloak client was already removed out-of-band or on an
          // earlier partial retry, proceed to mark the DB row revoked.
          if (!(err instanceof NotFoundException)) throw err;
        }
        // Invalidate existing short-lived JWTs immediately after Keycloak deletion
        // so even a transient DB failure cannot leave tokens accepted.
        this.revocations.revoke(existing.subject);
        await this.db
          .update(serviceAccounts)
          .set({
            enabled: false,
            revokedAt: new Date(),
            revokedBySubject: actor.subject,
            revokedByUsername: actor.username,
            updatedAt: new Date(),
          })
          .where(eq(serviceAccounts.id, existing.id));
        await this.settleEvent(evtId);
      } catch (error) {
        await this.failEvent(evtId, error);
        throw error;
      }
    });
  }

  private validateRealmScope(
    scope: ServiceAccountRealmScope,
    realmIds: string[],
  ): void {
    if (scope === 'specific' && realmIds.length === 0) {
      throw new BadRequestException(
        'realmIds must name at least one sub-realm when realmScope is "specific".',
      );
    }
    if (scope !== 'specific' && realmIds.length > 0) {
      throw new BadRequestException(
        'realmIds may only be provided when realmScope is "specific".',
      );
    }
  }

  private async assertSubRealmsExist(realmIds: string[]): Promise<void> {
    const rows = await this.db
      .select({ id: realms.id })
      .from(realms)
      .where(
        and(
          inArray(realms.id, realmIds),
          gt(realms.depth, 0),
          eq(realms.status, 'active'),
        ),
      );
    if (rows.length !== realmIds.length) {
      throw new BadRequestException(
        'Every realmId must reference an active sub-realm (depth > 0).',
      );
    }
  }

  private async requireRow(id: string): Promise<ServiceAccountRow> {
    const [row] = await this.db
      .select()
      .from(serviceAccounts)
      .where(eq(serviceAccounts.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('Service account not found.');
    return row;
  }

  private async loadRealmIds(ids: string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (ids.length === 0) return map;
    const rows = await this.db
      .select({
        serviceAccountId: serviceAccountRealms.serviceAccountId,
        realmId: serviceAccountRealms.realmId,
      })
      .from(serviceAccountRealms)
      .where(inArray(serviceAccountRealms.serviceAccountId, ids));
    for (const row of rows) {
      const list = map.get(row.serviceAccountId) ?? [];
      list.push(row.realmId);
      map.set(row.serviceAccountId, list);
    }
    return map;
  }

  private async recordPending(
    actor: Actor,
    input: {
      serviceAccountId: string | null;
      clientId: string;
      name: string;
      action: ServiceAccountEventAction;
      detail: Record<string, unknown>;
    },
  ): Promise<string> {
    try {
      const [evt] = await this.db
        .insert(serviceAccountEvents)
        .values({
          actorSubject: actor.subject,
          actorUsername: actor.username,
          sourceAddr: actor.sourceAddr,
          serviceAccountId: input.serviceAccountId,
          clientId: input.clientId,
          name: input.name,
          action: input.action,
          outcome: 'pending',
          detail: input.detail,
        })
        .returning({ id: serviceAccountEvents.id });
      return evt.id;
    } catch {
      throw new ServiceUnavailableException(
        'The change could not be recorded, so it was not made.',
      );
    }
  }

  private async finishEvent(
    eventId: string,
    outcome: 'done' | 'failed',
    error: string | null,
    serviceAccountId?: string,
  ): Promise<void> {
    await this.db
      .update(serviceAccountEvents)
      .set({
        outcome,
        error,
        // Record completion time on success so restart-seeded token revocations
        // cover any JWT minted during the Keycloak call window.
        ...(outcome === 'done' ? { at: new Date() } : {}),
        ...(serviceAccountId ? { serviceAccountId } : {}),
      })
      .where(eq(serviceAccountEvents.id, eventId));
  }

  /**
   * Records a change made around the account rather than to it, once it is
   * made: the agent's own settings (`updated`: where its clients may return,
   * how often it runs). One row, settled `done`: there is nothing left to do.
   * An AI client's link and unlink are recorded by `AgentLinksService`, in the
   * transaction that makes them.
   */
  async note(
    serviceAccountId: string,
    action: Extract<ServiceAccountEventAction, 'updated'>,
    actor: Actor,
    detail: Record<string, unknown>,
  ): Promise<void> {
    const existing = await this.requireRow(serviceAccountId);
    try {
      await this.db.insert(serviceAccountEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        sourceAddr: actor.sourceAddr,
        serviceAccountId,
        clientId: existing.clientId,
        name: existing.name,
        action,
        outcome: 'done',
        detail,
      });
    } catch {
      throw new ServiceUnavailableException(
        'The change was made, but it could not be recorded.',
      );
    }
  }

  /**
   * Post-commit settle: Keycloak and the primary Postgres write already
   * succeeded, so a transient error updating the audit row must never throw
   * away a one-time secret response or mark the event failed.
   */
  private async settleEvent(
    eventId: string,
    serviceAccountId?: string,
  ): Promise<void> {
    await this.finishEvent(eventId, 'done', null, serviceAccountId).catch(
      (e: unknown) =>
        this.logger.warn(
          `Failed to settle completed service account event ${eventId}: ${String(e)}`,
        ),
    );
  }

  private async failEvent(eventId: string, error: unknown): Promise<void> {
    await this.finishEvent(eventId, 'failed', String(error)).catch(
      (e: unknown) =>
        this.logger.warn(
          `Failed to record failed service account event ${eventId}: ${String(e)}`,
        ),
    );
  }
}

function assertSomeChange(body: UpdateServiceAccountDto): void {
  if (
    body.description === undefined &&
    body.scopes === undefined &&
    body.realmScope === undefined &&
    body.realmIds === undefined &&
    body.enabled === undefined &&
    body.expiresInDays === undefined
  ) {
    throw new BadRequestException('Specify at least one field to update.');
  }
}

/**
 * What a change of an account's realms adds to what it sees now: a wider
 * scope (every realm, or those it creates) it does not hold yet, or the realms
 * named that it does not hold; nothing for the same realms sent back, or for
 * fewer than every realm.
 */
function added(
  existing: Pick<ServiceAccountRow, 'realmScope'>,
  currentRealms: readonly string[],
  realmScope: ServiceAccountRealmScope,
  realmIds: readonly string[],
): 'every realm' | 'the realms it creates' | string[] | null {
  // Its owner's nodes are the narrowest any agent sees.
  if (realmScope === 'owned-nodes') return null;
  if (realmScope !== 'specific') {
    if (realmScope === existing.realmScope) return null;
    return realmScope === 'all' ? 'every realm' : 'the realms it creates';
  }
  if (existing.realmScope === 'all') return null;
  const held = existing.realmScope === 'specific' ? currentRealms : [];
  const more = realmIds.filter((id) => !held.includes(id));
  return more.length > 0 ? more : null;
}
