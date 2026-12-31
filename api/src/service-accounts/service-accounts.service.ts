import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  delegablePermissions,
  hasPermission,
  serviceAccountCatalogue,
  type Permission,
} from '../auth/permissions';
import {
  RealmAccessService,
  type BoundedServiceAccount,
} from '../auth/realm-access.service';
import {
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

/** How a person's change of an account is checked, where it needs more than the store. */
export interface AdminChangeOptions extends Within {
  /**
   * The roles a person's agent's owner holds now, as Keycloak has them: a
   * privilege an admin gives the agent must be one they hold.
   */
  ownerRoles?: (subject: string) => Promise<readonly PrincipalRole[]>;
}

/** What a person may reach (`RealmAccessService.serviceAccountBound`), checked in the change's own turn. */
export interface Within {
  /**
   * Whether the account is within what the person changing it may reach:
   * as it stands (not found otherwise) and, for a change, as it would be
   * (refused otherwise). Absent: every account (an admin's, or guardian's).
   */
  within?: ((sa: BoundedServiceAccount) => boolean) | null;
}

/** A manager's change that would take an account beyond what they may hand on. */
export const beyondManager = () =>
  new ForbiddenException(
    'A manager gives a service account only the realms they operate and the privileges they hold; PKI, TLS endpoints and audit records are an admin’s to give.',
  );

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

  /** Lightweight listing for scope filtering on events/events.csv without building full views. */
  async listBounded(): Promise<
    Array<{
      id: string;
      realmScope: ServiceAccountRealmScope;
      realmIds: string[];
      scopes: string[];
    }>
  > {
    const rows = await this.db
      .select({
        id: serviceAccounts.id,
        realmScope: serviceAccounts.realmScope,
        scopes: serviceAccounts.scopes,
      })
      .from(serviceAccounts);
    const realmMap = await this.loadRealmIds(rows.map((r) => r.id));
    return rows.map((row) => ({
      id: row.id,
      realmScope: row.realmScope,
      realmIds: realmMap.get(row.id) ?? [],
      scopes: row.scopes,
    }));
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
    this.validateRealmScope(body.realmScope, realmIds, body.scopes);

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
      const revoked = () =>
        new ConflictException(
          'This service account has been revoked and cannot be modified.',
        );
      if (!options.within && existing.revokedAt !== null) throw revoked();

      const [realmMap, agent] = await Promise.all([
        this.loadRealmIds([existing.id]),
        this.agentRecord(existing.id),
      ]);
      const currentRealms = realmMap.get(existing.id) ?? [];
      const agentOwner = this.checkWithin(
        existing,
        currentRealms,
        agent?.ownerSubject ?? null,
        options,
      );
      if (existing.revokedAt !== null) throw revoked();
      const record =
        typeof change === 'function' && from === 'agent' ? agent : null;
      const body =
        typeof change === 'function'
          ? change(
              toServiceAccountView(existing, currentRealms),
              record?.pausedByTasks ?? false,
              record
                ? {
                    withheld: record.withheldScopes,
                    granted: record.grantedScopes,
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
      const nextScopes = body.scopes ?? existing.scopes;
      // A body that is not valid is answered so before it is refused as a
      // person's agent's.
      this.validateRealmScope(nextRealmScope, nextRealmIds, nextScopes);
      if (
        options.within &&
        !options.within({
          realmScope: nextRealmScope,
          realmIds: nextRealmIds,
          scopes: nextScopes,
          agentOwner,
        })
      ) {
        throw beyondManager();
      }
      if (body.realmIds !== undefined && nextRealmIds.length > 0) {
        await this.assertSubRealmsExist(nextRealmIds);
      }
      if (
        nextRealmScope === 'owned-nodes' &&
        existing.realmScope !== 'owned-nodes' &&
        !agent
      ) {
        throw new BadRequestException(
          'Only a person’s AI agent is bounded to its owner’s nodes.',
        );
      }
      const agentUpdate =
        from !== 'agent'
          ? await this.agentOf(
              existing,
              agent,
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
            (from === 'agent' ? body.enabled !== existing.enabled : agentUpdate)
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
            ...(agentUpdate?.choices ?? {}),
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
        ownerSubject: agentAccounts.ownerSubject,
        ownerName: agentAccounts.ownerName,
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
   * either may change it as any other, within what its owner holds now: a
   * privilege or realm it is given must be one its owner's role delegates
   * (`delegablePermissions`) or one they operate, their own nodes alone for
   * a user's; enabling it judges the whole of it so, an owner who holds
   * nothing now included. Refused otherwise, naming what is beyond; what only
   * narrows it never is (a realm it still holds that its owner no longer
   * operates is the hourly follow's). Bounded to its owner's nodes it is a
   * user's alone. What they took off or
   * gave is kept (`choices`), so its tasks and the hourly follow leave it so.
   */
  private async agentOf(
    existing: ServiceAccountRow,
    agent: Awaited<ReturnType<ServiceAccountsService['agentRecord']>>,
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
    const toOwnedNodes =
      realmScope === 'owned-nodes' && existing.realmScope !== 'owned-nodes';
    const enables = body.enabled === true && !existing.enabled;
    if (!scopes && !adds && !toOwnedNodes && body.enabled === undefined) {
      return null;
    }
    if (!agent) return null;
    if (toOwnedNodes || enables || on.length > 0 || adds) {
      const roles = await this.ownerRolesOf(agent, existing, options);
      const refuse = (what: string) =>
        new ConflictException(
          `${existing.name} is ${agent.ownerName}'s AI agent, which never holds more than its owner: ${what}.`,
        );
      const user = isUserOnlyRole(roles);
      if (realmScope === 'owned-nodes' && !user && (toOwnedNodes || enables)) {
        throw refuse(
          `only a user's agent is bounded to their own nodes, and ${agent.ownerName} is not a user alone`,
        );
      }
      // Enabled, the whole of it is judged; otherwise what is given.
      const result: readonly string[] = next ?? existing.scopes;
      const held = delegablePermissions(roles);
      const beyond = (enables ? result : on).filter(
        (s) => !hasPermission(held, s as Permission),
      );
      if (beyond.length > 0) {
        throw refuse(`${agent.ownerName} does not hold ${beyond.join(', ')}`);
      }
      if (enables || adds) {
        if (user) {
          if (realmScope !== 'owned-nodes') {
            throw refuse(`it may see only ${agent.ownerName}'s own nodes`);
          }
        } else {
          const operated = await this.realmAccess.operatedRealmIds({
            subject: agent.ownerSubject,
            roles: [...roles],
          });
          const judged = enables ? whole(realmScope, realmIds) : adds;
          const outside =
            operated === null || judged === null
              ? undefined
              : typeof judged === 'string'
                ? judged
                : judged.find((id) => !operated.includes(id));
          if (outside) {
            throw refuse(
              `it may see only the realms ${agent.ownerName} operates, and not ${outside}`,
            );
          }
        }
      }
    }
    if (!scopes) return { ownerName: agent.ownerName };
    const withheld = agent.withheldScopes;
    const granted = agent.grantedScopes;
    const given: readonly string[] = on;
    // One put back that was taken off is as it was before, its tasks' to
    // decide; any other one given stays when a task goes off.
    return {
      ownerName: agent.ownerName,
      choices: {
        withheldScopes: [
          ...withheld.filter((s) => !given.includes(s)),
          ...off.filter((s) => !withheld.includes(s)),
        ],
        grantedScopes: [
          ...granted.filter((s) => !off.includes(s)),
          ...on.filter((s) => !withheld.includes(s) && !granted.includes(s)),
        ],
      },
    };
  }

  /** The roles an agent's owner holds now; unavailable (503) when they cannot be read. */
  private async ownerRolesOf(
    agent: { ownerSubject: string; ownerName: string },
    existing: ServiceAccountRow,
    { ownerRoles }: AdminChangeOptions,
  ): Promise<readonly PrincipalRole[]> {
    const unavailable = () =>
      new ServiceUnavailableException(
        `Could not check what ${agent.ownerName} holds, so ${existing.name} was not changed.`,
      );
    if (!ownerRoles) throw unavailable();
    try {
      return await ownerRoles(agent.ownerSubject);
    } catch (error) {
      if (error instanceof NotFoundException) return [];
      this.logger.warn(
        `Could not read ${agent.ownerName}'s roles: ${String(error)}`,
      );
      throw unavailable();
    }
  }

  async rotate(
    id: string,
    actor: Actor,
    options: Within = {},
  ): Promise<RotatedServiceAccountView> {
    return this.changes.run(async () => {
      const existing = await this.requireRow(id);
      await this.assertWithin(existing, null, options);
      if (existing.revokedAt !== null) {
        throw new ConflictException(
          'Cannot rotate secret for a revoked service account.',
        );
      }
      return this.rotateInTurn(existing, actor);
    });
  }

  /**
   * Rotates the secret only when `onlyIf` holds for the account as this turn
   * finds it; returns `null` without calling Keycloak or recording an event
   * otherwise.
   */
  async rotateIf(
    id: string,
    onlyIf: (current: ServiceAccountView) => boolean,
    actor: Actor,
    options: Within = {},
  ): Promise<RotatedServiceAccountView | null> {
    return this.changes.run(async () => {
      const existing = await this.requireRow(id);
      const currentRealms =
        options.within || existing.revokedAt === null
          ? ((await this.loadRealmIds([existing.id])).get(existing.id) ?? [])
          : [];
      await this.assertWithin(existing, currentRealms, options);
      if (existing.revokedAt !== null) {
        throw new ConflictException(
          'Cannot rotate secret for a revoked service account.',
        );
      }
      if (!onlyIf(toServiceAccountView(existing, currentRealms))) {
        return null;
      }
      return this.rotateInTurn(existing, actor);
    });
  }

  private async rotateInTurn(
    existing: ServiceAccountRow,
    actor: Actor,
  ): Promise<RotatedServiceAccountView> {
    const evtId = await this.recordPending(actor, {
      serviceAccountId: existing.id,
      clientId: existing.clientId,
      name: existing.name,
      action: 'secret-rotated',
      detail: {},
    });

    let rotated = false;
    try {
      const clientSecret = await this.keycloak.rotateSecret(
        existing.clientId,
        existing.keycloakClientUuid,
      );
      rotated = true;
      await this.settleEvent(evtId);
      return {
        id: existing.id,
        clientId: existing.clientId,
        clientSecret,
      };
    } catch (error) {
      await this.failEvent(evtId, error);
      throw error;
    } finally {
      // Once Keycloak has rotated the secret, drop any cached/live token
      // for this subject even if settling the audit row threw.
      if (rotated) this.revocations.revoke(existing.subject);
    }
  }

  async revoke(id: string, actor: Actor, options: Within = {}): Promise<void> {
    await this.changes.run(async () => {
      const existing = await this.requireRow(id);
      await this.assertWithin(existing, null, options);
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

  /**
   * Whose agent each account named is: the owner, or none for an account
   * that is no person's agent.
   */
  async agentOwners(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({
        serviceAccountId: agentAccounts.serviceAccountId,
        ownerSubject: agentAccounts.ownerSubject,
      })
      .from(agentAccounts)
      .where(inArray(agentAccounts.serviceAccountId, [...ids]));
    return new Map(
      rows.flatMap((r) =>
        r.serviceAccountId ? [[r.serviceAccountId, r.ownerSubject]] : [],
      ),
    );
  }

  private checkWithin(
    existing: ServiceAccountRow,
    realmIds: readonly string[],
    agentOwner: string | null,
    { within }: Within,
  ): string | null {
    if (!within) return null;
    if (
      !within({
        realmScope: existing.realmScope,
        realmIds,
        scopes: existing.scopes,
        agentOwner,
      })
    ) {
      throw new NotFoundException('Service account not found');
    }
    return agentOwner;
  }

  /**
   * Refuses, as not found, an account beyond what the person changing it
   * may reach (`within`), as this turn finds it. Answers whose agent it is.
   */
  private async assertWithin(
    existing: ServiceAccountRow,
    currentRealms: readonly string[] | null,
    options: Within,
  ): Promise<string | null> {
    if (!options.within) return null;
    const [realmMap, owners] = await Promise.all([
      currentRealms === null
        ? this.loadRealmIds([existing.id])
        : Promise.resolve(null),
      this.agentOwners([existing.id]),
    ]);
    const realmIds = currentRealms ?? realmMap?.get(existing.id) ?? [];
    const agentOwner = owners.get(existing.id) ?? null;
    return this.checkWithin(existing, realmIds, agentOwner, options);
  }

  validateRealmScope(
    scope: ServiceAccountRealmScope,
    realmIds: string[],
    scopes?: readonly string[],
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
    if (scope !== 'all' && scopes && hasPermission(scopes, 'compliance:read')) {
      throw new BadRequestException(
        'compliance:read and compliance:write require realmScope "all".',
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
    if (!row) throw new NotFoundException('Service account not found');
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

/** Every realm an account sees, as `added` names them: for an enable, judged whole. */
function whole(
  realmScope: ServiceAccountRealmScope,
  realmIds: readonly string[],
): 'every realm' | 'the realms it creates' | readonly string[] | null {
  if (realmScope === 'all') return 'every realm';
  if (realmScope === 'own-created') return 'the realms it creates';
  if (realmScope === 'owned-nodes') return null;
  return realmIds;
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
  // Its owner's nodes: a user's agent's alone (`agentOf`), never a realm.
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
