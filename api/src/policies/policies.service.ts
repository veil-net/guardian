import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  CryptoGateMode,
  CryptoUnknownAction,
  DNSSinkholeAction,
} from '../anchor/gen/anchor/v1/common';
import {
  CanaryAction,
  MiragePersonaMix,
  PolicyDstMatchKind,
  PolicyPeerMatchKind,
  PolicyRuleAction,
  RedirectFallback,
  TarpitMode,
} from '../anchor/gen/anchor/v1/node';
import type { Actor } from '../common/actor';
import { everyHour, type Hourly } from '../common/hourly';
import { KeyedTurns } from '../common/turns';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  nodes,
  realmPolicies,
  realms,
  type ControlAction,
  type RealmPolicyRow,
  type RealmPolicyStatus,
} from '../database/schema';
import type { AdminNodeClient } from '../observability/admin-node.client';
import { AdminNodeService } from '../observability/admin-node.service';
import type { ControlPower } from '../realm/realm.chain';
import { controlError } from '../realm-control/control.errors';
import { ControlEventsService } from '../realm-control/control-events.service';
import { parseFutureNotAfter } from '../realm-control/realm-control.controller';
import type { BlockedView } from '../realm-control/realm-control.dto';
import {
  RealmControlService,
  scrubBindings,
} from '../realm-control/realm-control.service';
import { toNanos as dateToNanos } from '../realm/realm.chain';
import {
  resolveIdpProvenance,
  shouldClearSourceIdpRuleId,
} from './idp-provenance';
import {
  ACTIVE_DEFENSE_KINDS,
  collectPolicySpecTaints,
  isActiveDefenseKind,
  isRecord,
  isValidUnicastIp,
  MAX_ACTIVE_DEFENSE_TTL_MS,
  PR3_POLICY_KINDS,
  toPolicyView,
  validatePolicySpec,
  type CreatePolicyDto,
  type ExtendPolicyDto,
  type ListPoliciesQueryDto,
  type PolicyView,
  type Pr3PolicyKind,
  type PromoteToBlockDto,
  type SimulateRulesDto,
  type SimulationResult,
  type UpdatePolicyDto,
} from './policies.dto';
import { connectPeerBestEffort } from '../realm-control/control.errors';
import {
  cidrContains,
  DEFENSE_POLICY_KINDS,
  hasCanaryDnsEntry,
  ipInCidr,
  isMissingWirePolicyError,
  runWireAction,
} from './policy-wire';

const SPREAD_MS = 60_000;
/**
 * Rolling wire lease sent to `anchord` for active-defense kinds whose RPCs
 * enforce `MaxActiveDefenseTTL = 7d` (`tarpit`, `mirage`, `freeze-egress`,
 * `redirect`). Keeps a 5-minute safety margin for clock skew and RPC latency
 * while Postgres stores `not_after = NULL` for persistent protections.
 */
export const ACTIVE_DEFENSE_WIRE_LEASE_MS =
  MAX_ACTIVE_DEFENSE_TTL_MS - 5 * 60_000;
/** Re-publish active persistent protections once their last publish is at least this old. */
export const ACTIVE_DEFENSE_RENEW_AFTER_MS = 12 * 3_600_000;

const SYSTEM_ACTOR: Actor = {
  subject: 'system:expiry-reaper',
  username: 'expiry-reaper',
  sourceAddr: null,
};

interface DueActiveDefenseLease {
  id: string;
  realmId: string;
  kind: RealmPolicyRow['kind'];
  targetKey: string;
}

interface NodeRef {
  id: string;
  realmId: string;
  name: string;
  anchorId: string;
  address: string | null;
  status: string;
  defense: boolean;
}

const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : fallback;

const toNanos = (date: Date | null | undefined): bigint =>
  date ? dateToNanos(date) : 0n;

const isPast = (date: Date | null | undefined, now = Date.now()): boolean =>
  date !== null && date !== undefined && date.getTime() <= now;

@Injectable()
export class PoliciesService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PoliciesService.name);
  private readonly turns = new KeyedTurns();
  private hourly?: Hourly;
  private stopping = false;
  private firstRoundSettled = false;
  private renewalInFlight: Promise<number> | null = null;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly adminNodes: AdminNodeService,
    private readonly events: ControlEventsService,
    private readonly realmControl: RealmControlService,
  ) {}

  onApplicationBootstrap(): void {
    this.stopping = false;
    const firstRound = this.adminNodes.firstRound as Promise<void> | undefined;
    this.firstRoundSettled = firstRound === undefined;
    this.hourly = everyHour(async () => {
      await this.sweepExpired();
      if (this.firstRoundSettled) {
        await this.renewActiveDefenseLeases();
      }
    });
    void firstRound
      ?.catch((err: unknown) => {
        this.logger.warn(
          `Waiting for admin node startup before active-defense lease renewal failed: ${String(err)}`,
        );
      })
      .then(() => {
        this.firstRoundSettled = true;
        if (!this.stopping) return this.renewActiveDefenseLeases();
        return 0;
      })
      .catch((err: unknown) => {
        this.logger.warn(
          `Startup active-defense lease renewal failed: ${String(err)}`,
        );
      });
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.hourly?.stop();
    if (this.renewalInFlight) {
      try {
        await this.renewalInFlight;
      } catch (error) {
        this.logger.warn(
          `Active-defense lease renewal ended with error during shutdown: ${String(error)}`,
        );
      }
    }
  }

  /**
   * Re-publishes active persistent (or long-dated) active-defense policies
   * (`tarpit`, `mirage`, `freeze-egress`, `redirect`) whose wire lease is
   * older than `ACTIVE_DEFENSE_RENEW_AFTER_MS`, because `anchord` caps their
   * wire `NotAfter` at 7 days (`MaxActiveDefenseTTL`).
   */
  renewActiveDefenseLeases(now = new Date()): Promise<number> {
    if (this.stopping || !this.adminNodes.consoleActs) {
      return Promise.resolve(0);
    }
    if (this.renewalInFlight) {
      return this.renewalInFlight;
    }
    const run = this.doRenewActiveDefenseLeases(now).finally(() => {
      if (this.renewalInFlight === run) this.renewalInFlight = null;
    });
    this.renewalInFlight = run;
    return run;
  }

  private async doRenewActiveDefenseLeases(now: Date): Promise<number> {
    const staleBefore = now.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS;
    let due: DueActiveDefenseLease[];
    try {
      due = await this.findDueActiveDefenseLeases(now);
    } catch (error) {
      this.logger.error(
        `Could not query active-defense leases for renewal: ${String(error)}`,
      );
      return 0;
    }

    let renewed = 0;
    for (const row of due) {
      if (this.stopping) break;
      const kind = row.kind as Pr3PolicyKind;
      if (!isActiveDefenseKind(kind)) continue;
      let sensitive: readonly string[] = [];
      try {
        const didRenew = await this.turns.run(
          `${row.realmId}:${kind}:${row.targetKey}`,
          async () => {
            if (this.stopping) return false;
            const existing = await this.findRow(row.realmId, row.id);
            if (
              !existing ||
              existing.status !== 'active' ||
              isPast(existing.notAfter, Date.now())
            ) {
              return false;
            }
            if (
              existing.publishedAt &&
              existing.publishedAt.getTime() > staleBefore
            ) {
              return false;
            }
            if (
              existing.notAfter &&
              existing.publishedAt &&
              existing.notAfter.getTime() <=
                existing.publishedAt.getTime() + ACTIVE_DEFENSE_WIRE_LEASE_MS
            ) {
              return false;
            }
            sensitive = collectPolicySpecTaints(kind, existing.spec);
            const { honeypotAnchorId, honeypotAddr } =
              await this.resolveTargets(
                existing.realmId,
                kind,
                existing.targetNodeId,
                existing.spec,
                false,
              );
            await this.connectTarget(existing.realmId, existing.targetKey);
            await this.connectTarget(existing.realmId, honeypotAnchorId ?? '');
            const publishStart = new Date();
            const reached = await this.adminNodes.withPower(
              existing.realmId,
              policyPowers(kind, existing.spec),
              (client) =>
                this.publishOnWire(
                  client,
                  kind,
                  existing.targetKey,
                  existing.spec,
                  existing.notAfter,
                  honeypotAddr,
                  publishStart.getTime(),
                ),
            );
            await this.updateRow(
              existing.id,
              { publishedAt: publishStart, reached },
              ['active'],
            );
            return true;
          },
        );
        if (didRenew) renewed++;
      } catch (error) {
        const msg = scrubBindings(
          error instanceof Error ? error.message : String(error),
          sensitive,
        );
        if (
          error instanceof NotFoundException ||
          error instanceof BadRequestException
        ) {
          this.logger.warn(
            `Skipping rolling lease renewal for ${kind} policy ${row.id} in realm ${row.realmId} due to invalid/unavailable target: ${msg}`,
          );
        } else {
          this.logger.warn(
            `Could not renew rolling lease for ${kind} policy ${row.id} in realm ${row.realmId}: ${msg}`,
          );
        }
      }
    }
    return renewed;
  }

  async sweepExpired(): Promise<number> {
    try {
      return await this.sweepExpiredInDb(new Date());
    } catch (error) {
      this.logger.error(`Could not sweep expired policies: ${String(error)}`);
      return 0;
    }
  }

  async list(
    realmId: string,
    query: ListPoliciesQueryDto,
    includeTaints: boolean,
    includeIdpProvenance = false,
  ): Promise<PolicyView[]> {
    await this.sweepExpiredInDb(new Date(), realmId);
    const rows = await this.listRows(realmId, query);
    const provenance = includeIdpProvenance
      ? await resolveIdpProvenance(this.db, rows)
      : null;
    return rows.map((r) =>
      toPolicyView(
        r,
        includeTaints,
        provenance?.get(r.id) ?? [],
        includeIdpProvenance,
      ),
    );
  }

  async get(
    realmId: string,
    policyId: string,
    includeTaints: boolean,
    includeIdpProvenance = false,
  ): Promise<PolicyView> {
    await this.sweepExpiredInDb(new Date(), realmId);
    const row = await this.findRow(realmId, policyId);
    if (!row) throw new NotFoundException('Policy not found.');
    const provenance = includeIdpProvenance
      ? await resolveIdpProvenance(this.db, [row])
      : null;
    return toPolicyView(
      row,
      includeTaints,
      provenance?.get(row.id) ?? [],
      includeIdpProvenance,
    );
  }

  async create(
    realmId: string,
    dto: CreatePolicyDto,
    actor: Actor,
    includeTaints: boolean,
    canRedirect: boolean,
    createOnly = false,
    includeIdpProvenance = false,
    sourceIdpRuleId?: string | null,
  ): Promise<PolicyView> {
    if (dto.kind === 'redirect' && !canRedirect) {
      throw new ForbiddenException(
        'Honeypot redirect policies require node-control:write permission.',
      );
    }

    const specErrors = validatePolicySpec(dto.kind, dto.spec, dto.targetNodeId);
    if (specErrors.length > 0) {
      throw new BadRequestException(specErrors.join('; '));
    }

    const notAfter = parseFutureNotAfter(dto.notAfter, dto.kind);
    const { targetNode, targetKey, honeypotAnchorId, honeypotAddr } =
      await this.resolveTargets(realmId, dto.kind, dto.targetNodeId, dto.spec);
    const sensitive = collectPolicySpecTaints(dto.kind, dto.spec);

    return this.turns.run(`${realmId}:${dto.kind}:${targetKey}`, async () => {
      await this.sweepExpiredInDb(new Date(), realmId);

      if (createOnly) {
        const [live] = await this.db
          .select({ id: realmPolicies.id })
          .from(realmPolicies)
          .where(
            and(
              eq(realmPolicies.realmId, realmId),
              eq(realmPolicies.kind, dto.kind),
              eq(realmPolicies.targetKey, targetKey),
              eq(realmPolicies.targetSecondary, ''),
              inArray(realmPolicies.status, ['active', 'paused']),
            ),
          )
          .limit(1);
        if (live) {
          throw new ConflictException(
            'Policy changed concurrently; please reload and retry.',
          );
        }
      }

      let publishStart = new Date();
      const reached = await this.runPolicyAction(
        realmId,
        targetNode?.id ?? null,
        'policy-published',
        actor,
        { kind: dto.kind, targetKey, taintCount: sensitive.length },
        sensitive,
        async () => {
          await this.connectTarget(realmId, targetKey);
          await this.connectTarget(realmId, honeypotAnchorId ?? '');
          publishStart = new Date();
          return this.adminNodes.withPower(
            realmId,
            policyPowers(dto.kind, dto.spec),
            (client) =>
              this.publishOnWire(
                client,
                dto.kind,
                targetKey,
                dto.spec,
                notAfter,
                honeypotAddr,
                publishStart.getTime(),
              ),
          );
        },
      );

      let saved: RealmPolicyRow;
      try {
        saved = await this.upsertActiveRow(
          {
            realmId,
            kind: dto.kind,
            name: dto.name.trim(),
            targetKey,
            targetSecondary: '',
            targetNodeId: targetNode?.id ?? null,
            spec: dto.spec,
            notAfter,
            publishedAt: publishStart,
            reached,
            ...(sourceIdpRuleId !== undefined ? { sourceIdpRuleId } : {}),
            createdBySubject: actor.subject,
            createdByUsername: actor.username,
            updatedBySubject: actor.subject,
            updatedByUsername: actor.username,
          },
          createOnly,
        );
      } catch (dbError) {
        await this.reconcileWireToDb(realmId, dto.kind, targetKey, dto.spec);
        if (pgErrorCode(dbError) === UNIQUE_VIOLATION) {
          throw new ConflictException(
            'A live policy for this target was published concurrently; please refresh and retry.',
          );
        }
        throw dbError;
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: targetNode?.id ?? null,
        action: 'policy-published',
        outcome: 'done',
        details: {
          policyId: saved.id,
          kind: dto.kind,
          targetKey,
          reached,
          notAfter: notAfter ? notAfter.toISOString() : null,
          taintCount: sensitive.length,
        },
      });

      const provenance = includeIdpProvenance
        ? await resolveIdpProvenance(this.db, [saved])
        : null;
      return toPolicyView(
        saved,
        includeTaints,
        provenance?.get(saved.id) ?? [],
        includeIdpProvenance,
      );
    });
  }

  async update(
    realmId: string,
    policyId: string,
    dto: UpdatePolicyDto,
    actor: Actor,
    includeTaints: boolean,
    canRedirect: boolean,
    expectedUpdatedAt?: Date,
    includeIdpProvenance = false,
  ): Promise<PolicyView> {
    const existing = await this.findRow(realmId, policyId);
    if (!existing || existing.status === 'deleted') {
      throw new NotFoundException('Policy not found.');
    }
    return this.updateLoaded(
      realmId,
      existing,
      dto,
      actor,
      includeTaints,
      canRedirect,
      expectedUpdatedAt,
      includeIdpProvenance,
    );
  }

  private async updateLoaded(
    realmId: string,
    loaded: RealmPolicyRow,
    dto: UpdatePolicyDto,
    actor: Actor,
    includeTaints: boolean,
    canRedirect: boolean,
    expectedUpdatedAt?: Date,
    includeIdpProvenance = false,
  ): Promise<PolicyView> {
    if (loaded.kind === 'redirect' && !canRedirect) {
      throw new ForbiddenException(
        'Honeypot redirect policies require node-control:write permission.',
      );
    }

    return this.turns.run(
      `${realmId}:${loaded.kind}:${loaded.targetKey}`,
      async () => {
        const existing = await this.findRow(realmId, loaded.id);
        if (!existing || existing.status === 'deleted') {
          throw new NotFoundException('Policy not found.');
        }
        if (
          expectedUpdatedAt &&
          existing.updatedAt instanceof Date &&
          existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()
        ) {
          throw new ConflictException(
            'Policy changed concurrently; please refresh and retry.',
          );
        }
        if (
          existing.status === 'expired' ||
          (existing.status === 'active' && isPast(existing.notAfter))
        ) {
          throw new ConflictException(
            'Expired policies cannot be modified; publish a new policy instead.',
          );
        }

        const kind = existing.kind as Pr3PolicyKind;
        const nextSpec = dto.spec ?? existing.spec;
        const nextName = dto.name?.trim() ?? existing.name;
        const nextStatus =
          dto.status ?? (existing.status === 'paused' ? 'paused' : 'active');
        const nextNotAfter =
          dto.notAfter !== undefined
            ? parseFutureNotAfter(dto.notAfter, kind)
            : existing.notAfter;

        if (dto.spec !== undefined) {
          const errs = validatePolicySpec(
            kind,
            nextSpec,
            existing.targetNodeId,
          );
          if (errs.length > 0) throw new BadRequestException(errs.join('; '));
        }

        const sensitive = collectPolicySpecTaints(kind, nextSpec);
        let reached = existing.reached;
        let publishStart: Date | null = null;
        let action: ControlAction = 'policy-updated';

        if (nextStatus === 'paused' && existing.status !== 'paused') {
          action = 'policy-paused';
          reached = await this.runPolicyAction(
            realmId,
            existing.targetNodeId,
            action,
            actor,
            {
              policyId: existing.id,
              kind,
              targetKey: existing.targetKey,
              taintCount: sensitive.length,
            },
            sensitive,
            () =>
              this.adminNodes.withPower(
                realmId,
                policyPowers(kind, existing.spec),
                (client) =>
                  this.deleteOnWire(client, kind, existing.targetKey, true),
              ),
          );
        } else if (nextStatus === 'active') {
          action =
            existing.status === 'paused' ? 'policy-resumed' : 'policy-updated';
          const { honeypotAnchorId, honeypotAddr } = await this.resolveTargets(
            realmId,
            kind,
            existing.targetNodeId,
            nextSpec,
          );
          if (isPast(nextNotAfter)) {
            throw new BadRequestException(
              `Policy ${kind} notAfter has already passed; set a future notAfter or clear it before resuming.`,
            );
          }
          reached = await this.runPolicyAction(
            realmId,
            existing.targetNodeId,
            action,
            actor,
            {
              policyId: existing.id,
              kind,
              targetKey: existing.targetKey,
              taintCount: sensitive.length,
            },
            sensitive,
            async () => {
              await this.connectTarget(realmId, existing.targetKey);
              await this.connectTarget(realmId, honeypotAnchorId ?? '');
              publishStart = new Date();
              return this.adminNodes.withPower(
                realmId,
                mergePowers(
                  policyPowers(kind, existing.spec),
                  policyPowers(kind, nextSpec),
                ),
                (client) =>
                  this.publishOnWire(
                    client,
                    kind,
                    existing.targetKey,
                    nextSpec,
                    nextNotAfter,
                    honeypotAddr,
                    publishStart!.getTime(),
                  ),
              );
            },
          );
        }

        const wireChanged =
          (nextStatus === 'paused' && existing.status !== 'paused') ||
          nextStatus === 'active';
        const clearSourceIdpRuleId = shouldClearSourceIdpRuleId(
          existing.sourceIdpRuleId,
          nextSpec,
          kind === 'rules' && dto.spec !== undefined,
        );
        let updated: RealmPolicyRow | null;
        try {
          updated = await this.updateRow(
            existing.id,
            {
              name: nextName,
              spec: nextSpec,
              status: nextStatus,
              notAfter: nextNotAfter,
              reached,
              ...(clearSourceIdpRuleId ? { sourceIdpRuleId: null } : {}),
              publishedAt:
                nextStatus === 'active'
                  ? (publishStart ?? new Date())
                  : existing.publishedAt,
              updatedBySubject: actor.subject,
              updatedByUsername: actor.username,
            },
            ['active', 'paused'],
            expectedUpdatedAt ??
              (existing.updatedAt instanceof Date
                ? existing.updatedAt
                : undefined),
          );
        } catch (dbError) {
          if (wireChanged) {
            await this.reconcileWireToDb(
              realmId,
              kind,
              existing.targetKey,
              nextSpec,
              existing.spec,
            );
          }
          throw dbError;
        }
        if (!updated) {
          if (wireChanged) {
            await this.reconcileWireToDb(
              realmId,
              kind,
              existing.targetKey,
              nextSpec,
              existing.spec,
            );
          }
          throw new ConflictException(
            'Policy state changed concurrently; please refresh and retry.',
          );
        }

        await this.events.record({
          actor,
          realmId,
          nodeId: existing.targetNodeId,
          action,
          outcome: 'done',
          details: {
            policyId: existing.id,
            kind,
            targetKey: existing.targetKey,
            reached,
            notAfter: nextNotAfter ? nextNotAfter.toISOString() : null,
            taintCount: sensitive.length,
          },
        });

        const provenance = includeIdpProvenance
          ? await resolveIdpProvenance(this.db, [updated])
          : null;
        return toPolicyView(
          updated,
          includeTaints,
          provenance?.get(updated.id) ?? [],
          includeIdpProvenance,
        );
      },
    );
  }

  async remove(
    realmId: string,
    policyId: string,
    actor: Actor,
    canRedirect: boolean,
    expectedUpdatedAt?: Date,
  ): Promise<{ id: string; status: RealmPolicyStatus; reached: number }> {
    const existing = await this.findRow(realmId, policyId);
    if (!existing || existing.status === 'deleted') {
      throw new NotFoundException('Policy not found.');
    }
    const { reached } = await this.removeLoaded(
      realmId,
      existing,
      actor,
      canRedirect,
      expectedUpdatedAt,
    );
    return { id: policyId, status: 'deleted', reached };
  }

  private async removeLoaded(
    realmId: string,
    loaded: RealmPolicyRow,
    actor: Actor,
    canRedirect: boolean,
    expectedUpdatedAt?: Date,
  ): Promise<{ row: RealmPolicyRow; reached: number }> {
    if (loaded.kind === 'redirect' && !canRedirect) {
      throw new ForbiddenException(
        'Honeypot redirect policies require node-control:write permission.',
      );
    }

    return this.turns.run(
      `${realmId}:${loaded.kind}:${loaded.targetKey}`,
      async () => {
        const existing = await this.findRow(realmId, loaded.id);
        if (!existing) {
          throw new NotFoundException('Policy not found.');
        }
        if (
          expectedUpdatedAt &&
          existing.updatedAt instanceof Date &&
          existing.updatedAt.getTime() !== expectedUpdatedAt.getTime()
        ) {
          throw new ConflictException(
            'Policy changed concurrently; please reload and retry.',
          );
        }
        return this.removeUnlocked(realmId, existing, actor, expectedUpdatedAt);
      },
    );
  }

  private async removeUnlocked(
    realmId: string,
    existing: RealmPolicyRow,
    actor: Actor,
    expectedUpdatedAt?: Date,
  ): Promise<{ row: RealmPolicyRow; reached: number }> {
    if (existing.status === 'deleted') {
      throw new ConflictException('Policy has already been deleted.');
    }

    const kind = existing.kind as Pr3PolicyKind;
    const sensitive = collectPolicySpecTaints(kind, existing.spec);
    let reached = 0;

    const wireDeleted =
      existing.status === 'active' && !isPast(existing.notAfter);
    if (wireDeleted) {
      reached = await this.runPolicyAction(
        realmId,
        existing.targetNodeId,
        'policy-deleted',
        actor,
        {
          policyId: existing.id,
          kind,
          targetKey: existing.targetKey,
          taintCount: sensitive.length,
        },
        sensitive,
        () =>
          this.adminNodes.withPower(
            realmId,
            policyPowers(kind, existing.spec),
            (client) =>
              this.deleteOnWire(client, kind, existing.targetKey, true),
          ),
      );
    }

    const deletedAt = new Date();
    // When expectedUpdatedAt is omitted, guard against concurrent edits/resumes
    // on active, paused, and unswept-expired rows while still tolerating
    // sweepExpiredInDb transitioning an active row to 'expired' mid-deleteOnWire.
    const casWhere =
      !expectedUpdatedAt && existing.updatedAt instanceof Date
        ? or(
            eq(realmPolicies.status, 'expired'),
            and(
              eq(realmPolicies.status, existing.status),
              eq(realmPolicies.updatedAt, existing.updatedAt),
            ),
          )
        : undefined;
    let updated: RealmPolicyRow | null;
    try {
      updated = await this.updateRow(
        existing.id,
        {
          status: 'deleted',
          deletedAt,
          deletedBySubject: actor.subject,
          deletedByUsername: actor.username,
          updatedBySubject: actor.subject,
          updatedByUsername: actor.username,
        },
        ['active', 'paused', 'expired'],
        expectedUpdatedAt,
        casWhere,
      );
    } catch (dbError) {
      if (wireDeleted) {
        await this.reconcileWireToDb(
          realmId,
          kind,
          existing.targetKey,
          existing.spec,
        );
      }
      throw dbError;
    }
    if (!updated) {
      if (wireDeleted || expectedUpdatedAt || casWhere) {
        if (wireDeleted) {
          await this.reconcileWireToDb(
            realmId,
            kind,
            existing.targetKey,
            existing.spec,
          );
        }
        throw new ConflictException(
          'Policy changed concurrently; please reload and retry.',
        );
      }
      throw new ConflictException('Policy has already been deleted.');
    }

    await this.events.record({
      actor,
      realmId,
      nodeId: existing.targetNodeId,
      action: 'policy-deleted',
      outcome: 'done',
      details: {
        policyId: existing.id,
        kind,
        targetKey: existing.targetKey,
        reached,
        taintCount: sensitive.length,
      },
    });

    return { row: updated, reached };
  }

  async extend(
    realmId: string,
    policyId: string,
    dto: ExtendPolicyDto,
    actor: Actor,
    includeTaints: boolean,
    canRedirect: boolean,
    includeIdpProvenance = false,
  ): Promise<PolicyView> {
    const existing = await this.findRow(realmId, policyId);
    if (!existing || existing.status === 'deleted') {
      throw new NotFoundException('Policy not found.');
    }
    return this.updateLoaded(
      realmId,
      existing,
      { notAfter: dto.notAfter, status: 'active' },
      actor,
      includeTaints,
      canRedirect,
      undefined,
      includeIdpProvenance,
    );
  }

  async promoteToBlock(
    realmId: string,
    policyId: string,
    dto: PromoteToBlockDto,
    actor: Actor,
    includeTaints: boolean,
    includeIdpProvenance = false,
  ): Promise<{ blocked: BlockedView; policy: PolicyView }> {
    const loaded = await this.findRow(realmId, policyId);
    if (!loaded || loaded.status === 'deleted') {
      throw new NotFoundException('Policy not found.');
    }

    return this.turns.run(
      `${realmId}:${loaded.kind}:${loaded.targetKey}`,
      async () => {
        const existing = await this.findRow(realmId, loaded.id);
        if (!existing) {
          throw new NotFoundException('Policy not found.');
        }
        if (existing.status === 'deleted') {
          throw new ConflictException('Policy has already been deleted.');
        }
        if (existing.status === 'expired' || isPast(existing.notAfter)) {
          throw new ConflictException(
            'Expired policies cannot be promoted to a block.',
          );
        }
        if (!isActiveDefenseKind(existing.kind) || !existing.targetNodeId) {
          throw new BadRequestException(
            'Only node-targeted active-defense policies can be promoted to a block.',
          );
        }

        const blocked = await this.realmControl.block(
          realmId,
          existing.targetNodeId,
          { reason: dto.reason, notAfter: null },
          actor,
        );

        const { row } = await this.removeUnlocked(realmId, existing, actor);
        const provenance = includeIdpProvenance
          ? await resolveIdpProvenance(this.db, [row])
          : null;
        return {
          blocked,
          policy: toPolicyView(
            row,
            includeTaints,
            provenance?.get(row.id) ?? [],
            includeIdpProvenance,
          ),
        };
      },
    );
  }

  async simulateRules(
    realmId: string,
    dto: SimulateRulesDto,
    includeTaints: boolean,
  ): Promise<SimulationResult> {
    if (!includeTaints && dto.sourceKind === 'taint') {
      throw new ForbiddenException(
        'Simulating compartment sources requires policies:write permission and operator access to this realm.',
      );
    }
    await this.sweepExpiredInDb(new Date(), realmId);
    const rows = await this.listRows(realmId, {
      kind: 'rules',
      status: 'active',
    });
    let targetNode: NodeRef | null = null;
    if (dto.targetNodeId) {
      targetNode = await this.findNode(realmId, dto.targetNodeId);
      if (!targetNode) {
        throw new NotFoundException('Target node not found in realm.');
      }
    }

    const chosen =
      (targetNode && rows.find((r) => r.targetKey === targetNode.anchorId)) ||
      rows.find((r) => r.targetKey === '') ||
      null;

    if (!chosen) {
      return {
        verdict: 'allow',
        matchedRuleId: null,
        matchedRuleName: null,
        reason: 'No active rule set found; default allow.',
        trace: [],
        shadowedRules: [],
      };
    }

    const spec = chosen.spec;
    const defaultDeny = Boolean(spec.defaultDeny);
    const outboundOnly = Boolean(spec.outboundOnly);
    const rawRules = Array.isArray(spec.rules) ? spec.rules : [];

    const activeRules = rawRules
      .filter(
        (r): r is Record<string, unknown> => isRecord(r) && r.enabled !== false,
      )
      .map((r) => ({
        id: str(r.id),
        name: typeof r.name === 'string' ? r.name : null,
        action: r.action === 'deny' ? ('deny' as const) : ('allow' as const),
        peerKind: str(r.peerKind, 'any'),
        peerId: typeof r.peerId === 'string' ? r.peerId : '',
        realmId: typeof r.realmId === 'string' ? r.realmId : '',
        taint: typeof r.taint === 'string' ? r.taint : '',
        dstKind: str(r.dstKind, 'any'),
        dstPrefix: typeof r.dstPrefix === 'string' ? r.dstPrefix : '',
        proto: Number(r.proto ?? 0),
        portMin: Number(r.portMin ?? 0),
        portMax: Number(r.portMax ?? 0),
        priority: Number(r.priority ?? 0),
      }))
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        if (a.action !== b.action) return a.action === 'deny' ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    // Detect shadowed rules (broader earlier rule with equal/higher priority).
    // Skip taint-to-taint pairs when `!includeTaints` so callers without
    // `policies:write` cannot use shadowing as a taint-equality oracle.
    const shadowedRules: SimulationResult['shadowedRules'] = [];
    for (let j = 1; j < activeRules.length; j++) {
      const lo = activeRules[j];
      for (let i = 0; i < j; i++) {
        const hi = activeRules[i];
        if (
          !includeTaints &&
          hi.peerKind === 'taint' &&
          lo.peerKind === 'taint'
        ) {
          continue;
        }
        const samePeerScope =
          hi.peerKind === 'any' ||
          (hi.peerKind === lo.peerKind &&
            ((hi.peerKind === 'id' && hi.peerId === lo.peerId) ||
              (hi.peerKind === 'realm' && hi.realmId === lo.realmId) ||
              (hi.peerKind === 'taint' && hi.taint === lo.taint)));
        const sameDstScope =
          hi.dstKind === 'any' ||
          (hi.dstKind === lo.dstKind &&
            (hi.dstKind !== 'prefix' ||
              cidrContains(hi.dstPrefix, lo.dstPrefix)));
        const sameProto = hi.proto === 0 || hi.proto === lo.proto;
        const samePorts =
          (hi.portMin === 0 && hi.portMax === 0) ||
          (lo.portMin >= hi.portMin && lo.portMax <= hi.portMax);
        if (samePeerScope && sameDstScope && sameProto && samePorts) {
          shadowedRules.push({
            ruleId: lo.id,
            shadowedByRuleId: hi.id,
            reason: `Matched first by higher/tie-break priority rule ${hi.id}`,
          });
          break;
        }
      }
    }

    const trace: SimulationResult['trace'] = [];
    let matched: (typeof activeRules)[number] | null = null;

    for (const rule of activeRules) {
      const peerMatch =
        rule.peerKind === 'any' ||
        (rule.peerKind === dto.sourceKind &&
          ((rule.peerKind === 'id' &&
            rule.peerId === (dto.sourceValue ?? '')) ||
            (rule.peerKind === 'realm' &&
              rule.realmId === (dto.sourceValue ?? '')) ||
            (rule.peerKind === 'taint' &&
              rule.taint === (dto.sourceValue ?? ''))));
      const dstMatch =
        rule.dstKind === 'any' ||
        rule.dstKind === 'self' ||
        (rule.dstKind === 'prefix' && ipInCidr(dto.dstIp, rule.dstPrefix));
      const protoMatch = rule.proto === 0 || rule.proto === dto.proto;
      const portMatch =
        (rule.portMin === 0 && rule.portMax === 0) ||
        (dto.port >= rule.portMin && dto.port <= rule.portMax);

      const hit = peerMatch && dstMatch && protoMatch && portMatch;
      let reason = hit ? `Matched (${rule.action})` : 'Did not match';
      if (!includeTaints && rule.peerKind === 'taint') {
        reason = hit
          ? `Matched compartment rule (${rule.action})`
          : 'Compartment rule did not match';
      }
      trace.push({
        ruleId: rule.id,
        name: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: hit,
        reason,
      });
      if (hit && !matched) matched = rule;
    }

    if (matched) {
      return {
        verdict: matched.action,
        matchedRuleId: matched.id,
        matchedRuleName: matched.name,
        reason:
          !includeTaints && matched.peerKind === 'taint'
            ? `Matched compartment rule ${matched.id}`
            : `Matched rule ${matched.id} (priority ${matched.priority})`,
        trace,
        shadowedRules,
      };
    }

    if (outboundOnly || defaultDeny) {
      return {
        verdict: 'deny',
        matchedRuleId: null,
        matchedRuleName: null,
        reason: outboundOnly
          ? 'No rule matched; outbound-only mode denied inbound flow.'
          : 'No rule matched; default-deny posture rejected flow.',
        trace,
        shadowedRules,
      };
    }

    return {
      verdict: 'allow',
      matchedRuleId: null,
      matchedRuleName: null,
      reason: 'No rule matched; default-allow posture permitted flow.',
      trace,
      shadowedRules,
    };
  }

  private wireNotAfter(
    kind: Pr3PolicyKind,
    notAfter: Date | null,
    nowMs = Date.now(),
  ): Date | null {
    if (!isActiveDefenseKind(kind)) return notAfter;
    const maxWire = new Date(nowMs + ACTIVE_DEFENSE_WIRE_LEASE_MS);
    return !notAfter || notAfter.getTime() > maxWire.getTime()
      ? maxWire
      : notAfter;
  }

  private async resolveTargets(
    realmId: string,
    kind: Pr3PolicyKind,
    targetNodeId: string | null | undefined,
    spec: Record<string, unknown>,
    enforceDefenseCap = true,
  ): Promise<{
    targetNode: NodeRef | null;
    targetKey: string;
    honeypotAnchorId: string | null;
    honeypotAddr: string | null;
  }> {
    let targetNode: NodeRef | null = null;
    if (isActiveDefenseKind(kind) && !targetNodeId) {
      throw new BadRequestException(
        `Active defense policy ${kind} requires targetNodeId.`,
      );
    }
    if (targetNodeId) {
      targetNode = await this.findNode(realmId, targetNodeId);
      if (!targetNode || targetNode.status !== 'active') {
        throw new NotFoundException('Active target node not found in realm.');
      }
    }
    if (
      enforceDefenseCap &&
      (kind === 'canary' || isActiveDefenseKind(kind)) &&
      targetNode &&
      !targetNode.defense
    ) {
      throw new BadRequestException(
        `Target node "${targetNode.name}" does not have the defence capability enabled.`,
      );
    }

    let honeypotAnchorId: string | null = null;
    let honeypotAddr: string | null = null;
    if (kind === 'redirect') {
      const hpId = str(spec.honeypotNodeId);
      if (hpId === targetNode?.id) {
        throw new BadRequestException(
          'honeypotNodeId must differ from targetNodeId.',
        );
      }
      const hpNode = await this.findNode(realmId, hpId);
      if (!hpNode || hpNode.status !== 'active') {
        throw new NotFoundException('Active honeypot node not found in realm.');
      }
      if (enforceDefenseCap && !hpNode.defense) {
        throw new BadRequestException(
          `Honeypot node "${hpNode.name}" does not have the defence capability enabled.`,
        );
      }
      const rawIp = hpNode.address?.split('/')[0]?.trim() ?? '';
      if (!isValidUnicastIp(rawIp)) {
        throw new BadRequestException(
          'Honeypot node must have a valid unicast overlay IP address.',
        );
      }
      honeypotAnchorId = hpNode.anchorId;
      honeypotAddr = rawIp;
    }

    return {
      targetNode,
      targetKey: targetNode?.anchorId ?? '',
      honeypotAnchorId,
      honeypotAddr,
    };
  }

  private async publishOnWire(
    client: AdminNodeClient,
    kind: Pr3PolicyKind,
    targetKey: string,
    spec: Record<string, unknown>,
    notAfter: Date | null,
    honeypotAddr: string | null,
    publishStartMs?: number,
  ): Promise<number> {
    const endNanos = toNanos(this.wireNotAfter(kind, notAfter, publishStartMs));
    switch (kind) {
      case 'rules': {
        const rules = (Array.isArray(spec.rules) ? spec.rules : [])
          .filter(
            (r): r is Record<string, unknown> =>
              isRecord(r) && r.enabled !== false,
          )
          .map((r) => ({
            id: String(r.id),
            action:
              r.action === 'deny'
                ? PolicyRuleAction.POLICY_RULE_ACTION_DENY
                : PolicyRuleAction.POLICY_RULE_ACTION_ALLOW,
            peerKind:
              r.peerKind === 'id'
                ? PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ID
                : r.peerKind === 'realm'
                  ? PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_REALM
                  : r.peerKind === 'taint'
                    ? PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_TAINT
                    : PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ANY,
            peerId: r.peerKind === 'id' ? str(r.peerId) : '',
            realmId: r.peerKind === 'realm' ? str(r.realmId) : '',
            taint: r.peerKind === 'taint' ? str(r.taint) : '',
            dstKind:
              r.dstKind === 'prefix'
                ? PolicyDstMatchKind.POLICY_DST_MATCH_KIND_PREFIX
                : r.dstKind === 'self'
                  ? PolicyDstMatchKind.POLICY_DST_MATCH_KIND_SELF
                  : PolicyDstMatchKind.POLICY_DST_MATCH_KIND_ANY,
            dstPrefix: r.dstKind === 'prefix' ? str(r.dstPrefix) : '',
            proto: Number(r.proto ?? 0),
            portMin: Number(r.portMin ?? 0),
            portMax: Number(r.portMax ?? 0),
            priority: Number(r.priority ?? 0),
          }));
        const res = await client.publishPolicyRules(
          targetKey,
          {
            defaultDeny: Boolean(spec.defaultDeny),
            outboundOnly: Boolean(spec.outboundOnly),
            rules,
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'rate-limit': {
        const res = await client.publishRateLimit(
          targetKey,
          {
            packetsPerSec: Number(spec.packetsPerSec ?? 0),
            packetsBurst: Number(spec.packetsBurst ?? 0),
            newFlowsPerSec: Number(spec.newFlowsPerSec ?? 0),
            newFlowsBurst: Number(spec.newFlowsBurst ?? 0),
            synsPerSec: Number(spec.synsPerSec ?? 0),
            synsBurst: Number(spec.synsBurst ?? 0),
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'residency': {
        const arr = (v: unknown): string[] =>
          Array.isArray(v) ? v.map(String) : [];
        const rules = (Array.isArray(spec.rules) ? spec.rules : [])
          .filter(isRecord)
          .map((r) => ({
            id: String(r.id),
            matchTaints: arr(r.matchTaints),
            matchRealms: arr(r.matchRealms),
            requireRelayTaints: arr(r.requireRelayTaints),
            requireRelayRealms: arr(r.requireRelayRealms),
            denyRelayTaints: arr(r.denyRelayTaints),
            denyRelayRealms: arr(r.denyRelayRealms),
            requireExitTaints: arr(r.requireExitTaints),
            requireExitRealms: arr(r.requireExitRealms),
            denyExitTaints: arr(r.denyExitTaints),
            denyExitRealms: arr(r.denyExitRealms),
          }));
        const res = await client.publishResidency(
          targetKey,
          { rules },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'canary': {
        const rules = (Array.isArray(spec.rules) ? spec.rules : [])
          .filter(isRecord)
          .map((r) => ({
            id: String(r.id),
            dstPrefix: str(r.dstPrefix),
            proto: Number(r.proto ?? 0),
            portMin: Number(r.portMin ?? 0),
            portMax: Number(r.portMax ?? 0),
            action:
              r.action === 'banner'
                ? CanaryAction.CANARY_ACTION_BANNER
                : CanaryAction.CANARY_ACTION_BLACKHOLE,
            banner: str(r.banner),
            autoQuarantine: Boolean(r.autoQuarantine),
            autoQuarantineTtlSec: Number(r.autoQuarantineTtlSec ?? 0),
          }));
        const res = await client.publishCanary(
          targetKey,
          { rules },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'tarpit': {
        const res = await client.publishTarpit(
          targetKey,
          {
            id: String(spec.id),
            dstPrefix: str(spec.dstPrefix),
            portMin: Number(spec.portMin ?? 0),
            portMax: Number(spec.portMax ?? 0),
            windowSize: Number(spec.windowSize ?? 0),
            banner: str(spec.banner),
            trickleIntervalMs: Number(spec.trickleIntervalMs ?? 0),
            mode:
              spec.mode === 'labrea'
                ? TarpitMode.TARPIT_MODE_LABREA
                : spec.mode === 'trickle'
                  ? TarpitMode.TARPIT_MODE_TRICKLE
                  : spec.mode === 'hybrid'
                    ? TarpitMode.TARPIT_MODE_HYBRID
                    : spec.mode === 'auto'
                      ? TarpitMode.TARPIT_MODE_AUTO
                      : TarpitMode.TARPIT_MODE_UNSPECIFIED,
            jitterPct: Number(spec.jitterPct ?? 0),
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'mirage': {
        const res = await client.publishMirage(
          targetKey,
          {
            id: String(spec.id),
            prefixes: Array.isArray(spec.prefixes)
              ? spec.prefixes.map(String)
              : [],
            ports: Array.isArray(spec.ports) ? spec.ports.map(Number) : [],
            banners: Array.isArray(spec.banners)
              ? spec.banners.map(String)
              : [],
            densityPct: Number(spec.densityPct ?? 0),
            personaMix:
              spec.personaMix === 'linux'
                ? MiragePersonaMix.MIRAGE_PERSONA_MIX_LINUX
                : spec.personaMix === 'windows'
                  ? MiragePersonaMix.MIRAGE_PERSONA_MIX_WINDOWS
                  : spec.personaMix === 'mixed'
                    ? MiragePersonaMix.MIRAGE_PERSONA_MIX_MIXED
                    : MiragePersonaMix.MIRAGE_PERSONA_MIX_UNSPECIFIED,
            respondIcmp: Boolean(spec.respondIcmp),
            simulateGateway: Boolean(spec.simulateGateway),
            jitterRtt: Boolean(spec.jitterRtt),
            dnsZone: str(spec.dnsZone),
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'freeze-egress': {
        const res = await client.publishFreezeEgress(
          targetKey,
          {
            id: String(spec.id),
            reason: String(spec.reason),
            sendIcmp: Boolean(spec.sendIcmp),
            allowPrefixes: Array.isArray(spec.allowPrefixes)
              ? spec.allowPrefixes.map(String)
              : [],
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'redirect': {
        if (!honeypotAddr) {
          throw new BadRequestException(
            'Missing resolved honeypot IP address.',
          );
        }
        const res = await client.publishRedirect(
          targetKey,
          {
            id: String(spec.id),
            rules: [
              {
                id: String(spec.id),
                dstPrefix: str(spec.dstPrefix),
                proto: Number(spec.proto ?? 0),
                portMin: Number(spec.portMin ?? 0),
                portMax: Number(spec.portMax ?? 0),
                honeypotAddr,
                honeypotPort: Number(spec.honeypotPort ?? 0),
                fallback:
                  spec.fallback === 'decoy'
                    ? RedirectFallback.REDIRECT_FALLBACK_DECOY
                    : spec.fallback === 'tarpit'
                      ? RedirectFallback.REDIRECT_FALLBACK_TARPIT
                      : spec.fallback === 'drop'
                        ? RedirectFallback.REDIRECT_FALLBACK_DROP
                        : RedirectFallback.REDIRECT_FALLBACK_UNSPECIFIED,
              },
            ],
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'crypto-gate': {
        const res = await client.publishCryptoGate(
          targetKey,
          {
            id: String(spec.id),
            mode:
              spec.mode === 'enforce'
                ? CryptoGateMode.CRYPTO_GATE_MODE_ENFORCE
                : CryptoGateMode.CRYPTO_GATE_MODE_AUDIT,
            denyPlaintext: Boolean(spec.denyPlaintext),
            minTlsVersion: Number(spec.minTlsVersion ?? 0),
            requirePqc: Boolean(spec.requirePqc),
            unknownAction:
              spec.unknownAction === 'deny'
                ? CryptoUnknownAction.CRYPTO_UNKNOWN_ACTION_DENY
                : CryptoUnknownAction.CRYPTO_UNKNOWN_ACTION_ALLOW,
            exemptDns: Boolean(spec.exemptDns ?? true),
            allowPorts: Array.isArray(spec.allowPorts)
              ? spec.allowPorts.map(Number)
              : [],
            matchTaints: Array.isArray(spec.matchTaints)
              ? spec.matchTaints.map(String)
              : [],
          },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }

      case 'dns': {
        const records = (Array.isArray(spec.records) ? spec.records : [])
          .filter(isRecord)
          .map((r) => ({
            name: String(r.name),
            target: String(r.targetAnchorId),
            ttl: Number(r.ttl ?? 60),
            canary: r.canary === true,
            autoQuarantine: r.autoQuarantine === true,
            autoQuarantineTtlSec: Number(r.autoQuarantineTtlSec ?? 0),
          }));
        const splitZones = (
          Array.isArray(spec.splitZones) ? spec.splitZones : []
        )
          .filter(isRecord)
          .map((z) => ({
            zone: String(z.zone),
            upstreams: Array.isArray(z.upstreams)
              ? z.upstreams.map(String)
              : [],
          }));
        const sinkholes = (Array.isArray(spec.sinkholes) ? spec.sinkholes : [])
          .filter(isRecord)
          .map((s) => ({
            id: String(s.id),
            domain: String(s.domain),
            action:
              s.action === 'redirect'
                ? DNSSinkholeAction.DNS_SINKHOLE_ACTION_REDIRECT
                : s.action === 'zero'
                  ? DNSSinkholeAction.DNS_SINKHOLE_ACTION_ZERO
                  : DNSSinkholeAction.DNS_SINKHOLE_ACTION_NXDOMAIN,
            redirectIp: s.action === 'redirect' ? String(s.redirectIp) : '',
            canary: s.canary === true,
          }));
        const res = await client.publishDns(
          targetKey,
          { id: String(spec.id), records, splitZones, sinkholes },
          endNanos,
          SPREAD_MS,
        );
        return res.reached;
      }
    }
  }

  private async deleteOnWire(
    client: AdminNodeClient,
    kind: Pr3PolicyKind,
    targetKey: string,
    tolerateMissing: boolean,
  ): Promise<number> {
    try {
      switch (kind) {
        case 'rules':
          return (await client.deletePolicyRules(targetKey, SPREAD_MS)).reached;
        case 'rate-limit':
          return (await client.deleteRateLimit(targetKey, SPREAD_MS)).reached;
        case 'residency':
          return (await client.deleteResidency(targetKey, SPREAD_MS)).reached;
        case 'canary':
          return (await client.deleteCanary(targetKey, SPREAD_MS)).reached;
        case 'tarpit':
          return (await client.deleteTarpit(targetKey, SPREAD_MS)).reached;
        case 'mirage':
          return (await client.deleteMirage(targetKey, SPREAD_MS)).reached;
        case 'freeze-egress':
          return (await client.deleteFreezeEgress(targetKey, SPREAD_MS))
            .reached;
        case 'redirect':
          return (await client.deleteRedirect(targetKey, SPREAD_MS)).reached;
        case 'crypto-gate':
          return (await client.deleteCryptoGate(targetKey, SPREAD_MS)).reached;
        case 'dns':
          return (await client.deleteDns(targetKey, SPREAD_MS)).reached;
      }
    } catch (error) {
      if (tolerateMissing && isMissingWirePolicyError(error)) {
        return 0;
      }
      throw error;
    }
  }

  private connectTarget(realmId: string, targetKey: string): Promise<void> {
    return connectPeerBestEffort(this.adminNodes, realmId, targetKey);
  }

  private async reconcileWireToDb(
    realmId: string,
    kind: Pr3PolicyKind,
    targetKey: string,
    attemptedSpec?: Record<string, unknown>,
    previousSpec?: Record<string, unknown>,
  ): Promise<void> {
    let live: RealmPolicyRow | null;
    try {
      live = await this.findLiveRowByTarget(realmId, kind, targetKey);
    } catch (readErr) {
      this.logger.error(
        `Failed to read DB truth while reconciling wire policy ${kind} for ${realmId}: ${scrubBindings(readErr instanceof Error ? readErr.message : String(readErr))}`,
      );
      return;
    }

    const sensitive = live ? collectPolicySpecTaints(kind, live.spec) : [];
    const fallbackPowers = mergePowers(
      policyPowers(kind, previousSpec),
      policyPowers(kind, attemptedSpec),
    );
    if (live && live.status === 'active' && !isPast(live.notAfter)) {
      let honeypotAnchorId: string | null = null;
      let honeypotAddr: string | null = null;
      let targetResolved = false;
      try {
        ({ honeypotAnchorId, honeypotAddr } = await this.resolveTargets(
          realmId,
          kind,
          live.targetNodeId,
          live.spec,
          false,
        ));
        targetResolved = true;
      } catch (targetErr) {
        const unresolvable =
          targetErr instanceof BadRequestException ||
          targetErr instanceof NotFoundException;
        this.logger.error(
          `Failed to resolve targets while reconciling wire policy ${kind} for ${realmId}: ${scrubBindings(targetErr instanceof Error ? targetErr.message : String(targetErr), sensitive)}`,
        );
        if (!unresolvable) return;
      }

      if (targetResolved) {
        try {
          await this.connectTarget(realmId, targetKey);
          await this.connectTarget(realmId, honeypotAnchorId ?? '');
          await this.adminNodes.withPower(
            realmId,
            mergePowers(policyPowers(kind, live.spec), fallbackPowers),
            (client) =>
              this.publishOnWire(
                client,
                kind,
                targetKey,
                live.spec,
                live.notAfter,
                honeypotAddr,
              ),
          );
          return;
        } catch (publishErr) {
          const mapped = controlError(publishErr);
          const unpublishable =
            isPast(live.notAfter) || mapped instanceof BadRequestException;
          this.logger.error(
            `Failed to re-publish wire policy ${kind} for ${realmId}: ${scrubBindings(publishErr instanceof Error ? publishErr.message : String(publishErr), sensitive)}`,
          );
          if (!unpublishable) return;
        }
      }
    }

    try {
      await this.adminNodes.withPower(
        realmId,
        mergePowers(policyPowers(kind, live?.spec), fallbackPowers),
        (client) => this.deleteOnWire(client, kind, targetKey, true),
      );
    } catch (deleteErr) {
      this.logger.error(
        `Failed to delete orphaned wire policy ${kind} for ${realmId}: ${scrubBindings(deleteErr instanceof Error ? deleteErr.message : String(deleteErr), sensitive)}`,
      );
    }
  }

  private runPolicyAction<T>(
    realmId: string,
    nodeId: string | null,
    action: ControlAction,
    actor: Actor,
    details: Record<string, unknown>,
    sensitive: readonly string[],
    fn: () => Promise<T>,
  ): Promise<T> {
    return runWireAction({
      events: this.events,
      logger: this.logger,
      realmId,
      nodeId,
      action,
      actor,
      details,
      sensitive,
      fallbackMessage: 'Policy operation failed.',
      fn,
    });
  }

  private async sweepExpiredInDb(now: Date, realmId?: string): Promise<number> {
    const conds = [
      eq(realmPolicies.status, 'active'),
      lte(realmPolicies.notAfter, now),
    ];
    if (realmId) conds.push(eq(realmPolicies.realmId, realmId));
    const expired = await this.db
      .update(realmPolicies)
      .set({ status: 'expired', updatedAt: now })
      .where(and(...conds))
      .returning({
        id: realmPolicies.id,
        realmId: realmPolicies.realmId,
        kind: realmPolicies.kind,
        targetNodeId: realmPolicies.targetNodeId,
        targetKey: realmPolicies.targetKey,
      });

    for (const row of expired) {
      try {
        await this.events.record({
          actor: SYSTEM_ACTOR,
          realmId: row.realmId,
          nodeId: row.targetNodeId,
          action: 'policy-expired',
          outcome: 'done',
          details: {
            policyId: row.id,
            kind: row.kind,
            targetKey: row.targetKey,
          },
        });
      } catch (error) {
        this.logger.warn(
          `Could not record expiry event for policy ${row.id}: ${String(error)}`,
        );
      }
    }
    return expired.length;
  }

  private async findDueActiveDefenseLeases(
    now: Date,
  ): Promise<DueActiveDefenseLease[]> {
    const staleBefore = new Date(now.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS);
    return this.db
      .select({
        id: realmPolicies.id,
        realmId: realmPolicies.realmId,
        kind: realmPolicies.kind,
        targetKey: realmPolicies.targetKey,
      })
      .from(realmPolicies)
      .innerJoin(
        realms,
        and(eq(realms.id, realmPolicies.realmId), eq(realms.status, 'active')),
      )
      .innerJoin(
        nodes,
        and(
          eq(nodes.id, realmPolicies.targetNodeId),
          eq(nodes.status, 'active'),
        ),
      )
      .where(
        and(
          eq(realmPolicies.status, 'active'),
          inArray(realmPolicies.kind, [...ACTIVE_DEFENSE_KINDS]),
          or(isNull(realmPolicies.notAfter), gt(realmPolicies.notAfter, now)),
          or(
            isNull(realmPolicies.publishedAt),
            lte(realmPolicies.publishedAt, staleBefore),
          ),
          // Skip legacy and new finite active-defense rows whose window (<= 7d - 5m) already fits in a single wire lease.
          or(
            isNull(realmPolicies.notAfter),
            isNull(realmPolicies.publishedAt),
            sql`${realmPolicies.notAfter} > ${realmPolicies.publishedAt} + (${ACTIVE_DEFENSE_WIRE_LEASE_MS} * interval '1 millisecond')`,
          ),
        ),
      );
  }

  private async findNode(
    realmId: string,
    nodeId: string,
  ): Promise<NodeRef | null> {
    const [found] = await this.db
      .select({
        id: nodes.id,
        realmId: nodes.realmId,
        name: nodes.name,
        anchorId: nodes.anchorId,
        address: nodes.address,
        status: nodes.status,
        defense: nodes.defense,
      })
      .from(nodes)
      .where(and(eq(nodes.id, nodeId), eq(nodes.realmId, realmId)))
      .limit(1);
    return found ?? null;
  }

  private async listRows(
    realmId: string,
    filter?: ListPoliciesQueryDto,
  ): Promise<RealmPolicyRow[]> {
    const conds = [
      eq(realmPolicies.realmId, realmId),
      inArray(realmPolicies.kind, [...PR3_POLICY_KINDS]),
    ];
    if (filter?.kind) conds.push(eq(realmPolicies.kind, filter.kind));
    if (filter?.status) {
      conds.push(eq(realmPolicies.status, filter.status));
    } else {
      conds.push(inArray(realmPolicies.status, ['active', 'paused']));
    }
    return this.db
      .select()
      .from(realmPolicies)
      .where(and(...conds))
      .orderBy(desc(realmPolicies.updatedAt));
  }

  private async findRow(
    realmId: string,
    policyId: string,
  ): Promise<RealmPolicyRow | null> {
    const [found] = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.id, policyId),
          inArray(realmPolicies.kind, [...PR3_POLICY_KINDS]),
        ),
      )
      .limit(1);
    return found ?? null;
  }

  private async findLiveRowByTarget(
    realmId: string,
    kind: Pr3PolicyKind,
    targetKey: string,
  ): Promise<RealmPolicyRow | null> {
    const [found] = await this.db
      .select()
      .from(realmPolicies)
      .where(
        and(
          eq(realmPolicies.realmId, realmId),
          eq(realmPolicies.kind, kind),
          eq(realmPolicies.targetKey, targetKey),
          eq(realmPolicies.targetSecondary, ''),
          inArray(realmPolicies.status, ['active', 'paused']),
        ),
      )
      .limit(1);
    return found ?? null;
  }

  private async upsertActiveRow(
    values: typeof realmPolicies.$inferInsert,
    createOnly = false,
  ): Promise<RealmPolicyRow> {
    const now = new Date();
    const publishedAt = values.publishedAt ?? now;
    const targetKey = values.targetKey ?? '';
    const targetSecondary = values.targetSecondary ?? '';
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(realmPolicies)
        .where(
          and(
            eq(realmPolicies.realmId, values.realmId),
            eq(realmPolicies.kind, values.kind),
            eq(realmPolicies.targetKey, targetKey),
            eq(realmPolicies.targetSecondary, targetSecondary),
            inArray(realmPolicies.status, ['active', 'paused']),
          ),
        )
        .for('update')
        .limit(1);

      if (existing) {
        if (createOnly) {
          throw new ConflictException(
            'Policy changed concurrently; please reload and retry.',
          );
        }
        const nextSourceIdpRuleId =
          values.sourceIdpRuleId !== undefined
            ? values.sourceIdpRuleId
            : shouldClearSourceIdpRuleId(
                  existing.sourceIdpRuleId,
                  values.spec,
                  true,
                )
              ? null
              : existing.sourceIdpRuleId;
        const [updated] = await tx
          .update(realmPolicies)
          .set({
            name: values.name,
            targetNodeId: values.targetNodeId ?? null,
            spec: values.spec,
            status: 'active',
            notAfter: values.notAfter ?? null,
            publishedAt,
            reached: values.reached ?? 0,
            sourceIdpRuleId: nextSourceIdpRuleId,
            updatedBySubject: values.updatedBySubject,
            updatedByUsername: values.updatedByUsername,
            updatedAt: now,
          })
          .where(eq(realmPolicies.id, existing.id))
          .returning();
        return updated;
      }

      const [inserted] = await tx
        .insert(realmPolicies)
        .values({ ...values, status: 'active', publishedAt })
        .returning();
      return inserted;
    });
  }

  private async updateRow(
    policyId: string,
    patch: Partial<typeof realmPolicies.$inferInsert>,
    allowedStatuses?: readonly RealmPolicyStatus[],
    expectedUpdatedAt?: Date,
    extraWhere?: SQL,
  ): Promise<RealmPolicyRow | null> {
    const statusCond = allowedStatuses
      ? inArray(realmPolicies.status, [...allowedStatuses])
      : ne(realmPolicies.status, 'deleted');
    const conds = [eq(realmPolicies.id, policyId), statusCond];
    if (expectedUpdatedAt) {
      conds.push(eq(realmPolicies.updatedAt, expectedUpdatedAt));
    }
    if (extraWhere) {
      conds.push(extraWhere);
    }
    const [updated] = await this.db
      .update(realmPolicies)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(...conds))
      .returning();
    return updated ?? null;
  }
}

function mergePowers(
  a: ControlPower | readonly ControlPower[],
  b: ControlPower | readonly ControlPower[],
): ControlPower | readonly ControlPower[] {
  const listA = typeof a === 'string' ? [a] : a;
  const listB = typeof b === 'string' ? [b] : b;
  const merged = [...new Set([...listA, ...listB])];
  return merged.length === 1 ? merged[0] : merged;
}

/**
 * Anchor capabilities required to publish or delete a replicated policy entry.
 * Active-defense and deception policies require `defense` (anchor/defense.go);
 * DNS policies carrying canary records or sinkholes require both `policy` and
 * `defense` (anchor/dns.go).
 */
export function policyPowers(
  kind: Pr3PolicyKind,
  spec: Record<string, unknown> | undefined,
): ControlPower | readonly ControlPower[] {
  if (
    DEFENSE_POLICY_KINDS.has(
      kind as 'canary' | 'tarpit' | 'mirage' | 'freeze-egress' | 'redirect',
    )
  )
    return 'defense';
  if (kind === 'dns' && hasCanaryDnsEntry(spec)) {
    return ['policy', 'defense'];
  }
  return 'policy';
}
