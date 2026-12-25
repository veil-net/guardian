import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, lte, or, sql } from 'drizzle-orm';

import { ownedNodeIds } from '../auth/node-owner';
import type { Actor } from '../common/actor';
import { everyHour, type Hourly } from '../common/hourly';
import { KeyedTurns } from '../common/turns';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  jitGrants,
  nodes,
  type ControlAction,
  type JitGrantRow,
  type JitGrantStatus,
} from '../database/schema';
import { AdminNodeService } from '../observability/admin-node.service';
import { ControlEventsService } from '../realm-control/control-events.service';
import { controlError } from '../realm-control/control.errors';
import { parseFutureNotAfter } from '../realm-control/realm-control.controller';
import { scrubBindings } from '../realm-control/realm-control.service';
import { toNanos } from '../realm/realm.chain';
import {
  parseJitProtoNumber,
  toJitGrantView,
  type DenyJitGrantDto,
  type ExtendJitGrantDto,
  type JitGrantView,
  type ListJitGrantsQueryDto,
  type RequestJitGrantDto,
  type RevokeJitGrantDto,
  type RevokeJitGrantResult,
} from './jit.dto';
import { MAX_ACTIVE_DEFENSE_TTL_MS } from './policies.dto';
import { connectPeerBestEffort } from '../realm-control/control.errors';
import { isMissingWireJitError, runWireAction } from './policy-wire';

const SPREAD_MS = 15_000;
const SYSTEM_ACTOR: Actor = {
  subject: 'system',
  username: 'system',
  sourceAddr: null,
};

interface NodeRef {
  id: string;
  realmId: string;
  name: string;
  anchorId: string;
  status: string;
  ownerSubject: string | null;
}

@Injectable()
export class JitService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(JitService.name);
  private readonly turns = new KeyedTurns();
  private hourly: Hourly | undefined;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly adminNodes: AdminNodeService,
    private readonly events: ControlEventsService,
  ) {}

  onApplicationBootstrap(): void {
    this.hourly = everyHour(() => this.sweepExpired());
  }

  onApplicationShutdown(): void {
    this.hourly?.stop();
  }

  async sweepExpired(): Promise<number> {
    try {
      return await this.sweepExpiredInDb(new Date());
    } catch (error) {
      this.logger.error(`Could not sweep expired JIT grants: ${String(error)}`);
      return 0;
    }
  }

  async list(
    realmId: string,
    query: ListJitGrantsQueryDto,
    ownerSubject: string | null,
  ): Promise<JitGrantView[]> {
    await this.sweepExpiredInDb(new Date(), realmId);
    const rows = await this.listRows(realmId, {
      status: query.status,
      ownerSubject: ownerSubject ?? undefined,
    });
    return rows.map(toJitGrantView);
  }

  async request(
    realmId: string,
    dto: RequestJitGrantDto,
    actor: Actor,
    ownerSubject: string | null,
  ): Promise<JitGrantView> {
    const validated = await this.validateNetworkRequest(
      realmId,
      dto,
      ownerSubject,
    );
    const grantId = `jit-${randomUUID()}`;
    const row = await this.insertRow({
      realmId,
      grantId,
      scopeKind: 'network',
      status: 'pending',
      requesterSubject: actor.subject,
      requesterUsername: actor.username,
      externalTicketId: dto.externalTicketId?.trim() || null,
      reason: dto.reason.trim(),
      targetNodeId: validated.target.id,
      targetAnchorId: validated.target.anchorId,
      clientNodeId: validated.client.id,
      clientAnchorId: validated.client.anchorId,
      dstCidr: dto.dstCidr?.trim() || null,
      proto: validated.protoLabel,
      portStart: validated.portStart,
      portEnd: validated.portEnd,
      notBefore: validated.notBefore,
      notAfter: validated.notAfter,
      reached: null,
    });

    await this.events.record({
      actor,
      realmId,
      nodeId: validated.target.id,
      action: 'jit-requested',
      outcome: 'done',
      details: {
        id: row.id,
        grantId,
        targetNodeId: validated.target.id,
        clientNodeId: validated.client.id,
        notBefore: validated.notBefore.toISOString(),
        notAfter: validated.notAfter.toISOString(),
      },
    });

    return toJitGrantView(row);
  }

  async approve(
    realmId: string,
    id: string,
    actor: Actor,
  ): Promise<JitGrantView> {
    return this.turns.run(`${realmId}:${id}`, async () => {
      await this.sweepExpiredInDb(new Date(), realmId);
      const existing = await this.findRow(realmId, id);
      if (!existing) throw new NotFoundException('JIT grant not found.');
      if (existing.status !== 'pending') {
        throw new ConflictException(
          `Only pending JIT grants can be approved (current status: ${existing.status}).`,
        );
      }
      // Separation of duties: strict 403 self-approval block for ALL roles including guardian-admin.
      if (existing.requesterSubject === actor.subject) {
        throw new ForbiddenException(
          'A requester cannot approve their own JIT access request.',
        );
      }
      if (existing.scopeKind !== 'network') {
        throw new BadRequestException(
          'Data-scoped JIT grants are not enabled yet.',
        );
      }
      if (existing.notAfter.getTime() <= Date.now()) {
        throw new ConflictException('JIT request window has already expired.');
      }

      const protoNum = parseJitProtoNumber(existing.proto);
      if (protoNum < 0) {
        throw new BadRequestException('Invalid protocol on JIT grant.');
      }
      await this.assertActiveGrantNodes(realmId, existing);

      const reached = await this.publishOnWire(
        realmId,
        existing.targetNodeId,
        'jit-approved',
        actor,
        {
          grantId: existing.grantId,
          target: existing.targetAnchorId,
          peer: existing.clientAnchorId,
          dstPrefix: existing.dstCidr ?? '',
          proto: protoNum,
          portMin: existing.portStart ?? 0,
          portMax: existing.portEnd ?? 0,
          notBeforeUnixNanos: toNanos(existing.notBefore),
          notAfterUnixNanos: toNanos(existing.notAfter),
        },
      );

      let updated: JitGrantRow | null;
      try {
        updated = await this.updateRow(existing.id, 'pending', {
          status: 'active',
          approverSubject: actor.subject,
          approverUsername: actor.username,
          approvedAt: new Date(),
          reached,
        });
      } catch (dbError) {
        await this.reconcileWireGrant(realmId, existing);
        throw dbError;
      }
      if (!updated) {
        await this.reconcileWireGrant(realmId, existing);
        throw new ConflictException(
          'JIT grant state changed concurrently; please refresh and retry.',
        );
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: existing.targetNodeId,
        action: 'jit-approved',
        outcome: 'done',
        details: {
          id: existing.id,
          grantId: existing.grantId,
          reached,
        },
      });

      return toJitGrantView(updated);
    });
  }

  async deny(
    realmId: string,
    id: string,
    dto: DenyJitGrantDto,
    actor: Actor,
  ): Promise<JitGrantView> {
    return this.turns.run(`${realmId}:${id}`, async () => {
      const existing = await this.findRow(realmId, id);
      if (!existing) throw new NotFoundException('JIT grant not found.');
      if (existing.status !== 'pending') {
        throw new ConflictException(
          `Only pending JIT grants can be denied (current status: ${existing.status}).`,
        );
      }

      const updated = await this.updateRow(existing.id, 'pending', {
        status: 'denied',
        approverSubject: actor.subject,
        approverUsername: actor.username,
        approvedAt: new Date(),
        revokeReason: dto.reason?.trim() || null,
      });
      if (!updated) {
        throw new ConflictException(
          'JIT grant state changed concurrently; please refresh and retry.',
        );
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: existing.targetNodeId,
        action: 'jit-denied',
        outcome: 'done',
        details: { id: existing.id, grantId: existing.grantId },
      });

      return toJitGrantView(updated);
    });
  }

  async extend(
    realmId: string,
    id: string,
    dto: ExtendJitGrantDto,
    actor: Actor,
  ): Promise<JitGrantView> {
    return this.turns.run(`${realmId}:${id}`, async () => {
      await this.sweepExpiredInDb(new Date(), realmId);
      const existing = await this.findRow(realmId, id);
      if (!existing) throw new NotFoundException('JIT grant not found.');
      if (existing.status !== 'active') {
        throw new ConflictException(
          `Only active JIT grants can be extended (current status: ${existing.status}).`,
        );
      }
      // Separation of duties: requesters cannot self-extend their own grant.
      if (existing.requesterSubject === actor.subject) {
        throw new ForbiddenException(
          'A requester cannot extend their own JIT access grant.',
        );
      }

      const nextNotAfter = this.parseExpiry(dto.notAfter);
      if (nextNotAfter.getTime() <= existing.notAfter.getTime()) {
        throw new ConflictException(
          'Extended notAfter must be later than the current expiry.',
        );
      }

      const protoNum = parseJitProtoNumber(existing.proto);
      if (protoNum < 0) {
        throw new BadRequestException('Invalid protocol on JIT grant.');
      }
      await this.assertActiveGrantNodes(realmId, existing);

      const reached = await this.publishOnWire(
        realmId,
        existing.targetNodeId,
        'jit-extended',
        actor,
        {
          grantId: existing.grantId,
          target: existing.targetAnchorId,
          peer: existing.clientAnchorId,
          dstPrefix: existing.dstCidr ?? '',
          proto: protoNum,
          portMin: existing.portStart ?? 0,
          portMax: existing.portEnd ?? 0,
          notBeforeUnixNanos: toNanos(existing.notBefore),
          notAfterUnixNanos: toNanos(nextNotAfter),
        },
      );

      let updated: JitGrantRow | null;
      try {
        updated = await this.updateRow(existing.id, 'active', {
          notAfter: nextNotAfter,
          reached,
        });
      } catch (dbError) {
        await this.reconcileWireGrant(realmId, existing);
        throw dbError;
      }
      if (!updated) {
        await this.reconcileWireGrant(realmId, existing);
        throw new ConflictException(
          'JIT grant state changed concurrently; please refresh and retry.',
        );
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: existing.targetNodeId,
        action: 'jit-extended',
        outcome: 'done',
        details: {
          id: existing.id,
          grantId: existing.grantId,
          reached,
          notAfter: nextNotAfter.toISOString(),
        },
      });

      return toJitGrantView(updated);
    });
  }

  async revoke(
    realmId: string,
    id: string,
    dto: RevokeJitGrantDto,
    actor: Actor,
  ): Promise<RevokeJitGrantResult> {
    return this.turns.run(`${realmId}:${id}`, async () => {
      await this.sweepExpiredInDb(new Date(), realmId);
      const existing = await this.findRow(realmId, id);
      if (!existing) throw new NotFoundException('JIT grant not found.');
      if (existing.status !== 'active') {
        throw new ConflictException(
          `Only active JIT grants can be revoked (current status: ${existing.status}).`,
        );
      }

      let reached = 0;
      let flowsKilled = 0;
      let killFlowsError: string | null = null;

      await runWireAction({
        events: this.events,
        logger: this.logger,
        realmId,
        nodeId: existing.targetNodeId,
        action: 'jit-revoked',
        actor,
        details: { id: existing.id, grantId: existing.grantId },
        fallbackMessage: 'Temporary access revocation failed.',
        fn: () =>
          this.adminNodes.withPower(realmId, 'policy', async (client) => {
            try {
              const rev = await client.revokeJit(
                existing.targetAnchorId,
                existing.grantId,
                SPREAD_MS,
              );
              reached = rev.reached;
            } catch (error) {
              if (isMissingWireJitError(error)) {
                reached = 0;
              } else {
                throw error;
              }
            }

            try {
              const killed = await client.killFlows(
                existing.targetAnchorId,
                { grantId: existing.grantId },
                SPREAD_MS,
              );
              flowsKilled = killed.flowsKilled;
            } catch (error) {
              const mapped = controlError(error);
              const rawMsg =
                mapped instanceof Error ? mapped.message : String(mapped);
              killFlowsError =
                mapped instanceof HttpException
                  ? scrubBindings(mapped.message)
                  : 'Failed to terminate active flows.';
              this.logger.warn(
                `JIT ${existing.grantId} revoked, but killFlows failed: ${scrubBindings(rawMsg)}`,
              );
            }
          }),
      });

      const updated = await this.updateRow(existing.id, 'active', {
        status: 'revoked',
        reached,
        revokedBySubject: actor.subject,
        revokedByUsername: actor.username,
        revokedAt: new Date(),
        revokeReason: dto.reason?.trim() || null,
      });
      if (!updated) {
        throw new ConflictException(
          'JIT grant state changed concurrently; please refresh and retry.',
        );
      }

      await this.events.record({
        actor,
        realmId,
        nodeId: existing.targetNodeId,
        action: 'jit-revoked',
        outcome: 'done',
        details: {
          id: existing.id,
          grantId: existing.grantId,
          reached,
          flowsKilled,
          ...(killFlowsError ? { killFlowsError } : {}),
        },
      });

      return {
        ...toJitGrantView(updated),
        flowsKilled,
        killFlowsError,
      };
    });
  }

  private async reconcileWireGrant(
    realmId: string,
    grant: JitGrantRow,
  ): Promise<void> {
    let current: JitGrantRow | null;
    try {
      current = await this.findRow(realmId, grant.id);
    } catch (readErr) {
      this.logger.error(
        `Failed to read DB truth while reconciling JIT grant ${grant.grantId}: ${scrubBindings(readErr instanceof Error ? readErr.message : String(readErr))}`,
      );
      return;
    }

    if (
      current &&
      current.status === 'active' &&
      current.notAfter.getTime() > Date.now()
    ) {
      const protoNum = parseJitProtoNumber(current.proto);
      if (protoNum < 0) {
        this.logger.error(
          `Corrupted protocol on active JIT grant ${current.grantId}; revoking unpersisted wire change.`,
        );
      } else {
        try {
          await connectPeerBestEffort(
            this.adminNodes,
            realmId,
            current.targetAnchorId,
          );
          await this.adminNodes.withPower(realmId, 'policy', (client) =>
            client.grantJit(
              {
                grantId: current.grantId,
                target: current.targetAnchorId,
                peer: current.clientAnchorId,
                dstPrefix: current.dstCidr ?? '',
                proto: protoNum,
                portMin: current.portStart ?? 0,
                portMax: current.portEnd ?? 0,
                notBeforeUnixNanos: toNanos(current.notBefore),
                notAfterUnixNanos: toNanos(current.notAfter),
              },
              SPREAD_MS,
            ),
          );
          return;
        } catch (publishErr) {
          const mapped = controlError(publishErr);
          const unpublishable =
            current.notAfter.getTime() <= Date.now() ||
            mapped instanceof BadRequestException;
          this.logger.error(
            `Failed to re-publish JIT grant ${current.grantId}: ${scrubBindings(publishErr instanceof Error ? publishErr.message : String(publishErr))}`,
          );
          if (!unpublishable) return;
        }
      }
    }

    try {
      await this.adminNodes.withPower(realmId, 'policy', async (client) => {
        try {
          await client.revokeJit(
            grant.targetAnchorId,
            grant.grantId,
            SPREAD_MS,
          );
        } catch (err) {
          if (!isMissingWireJitError(err)) throw err;
        }
      });
    } catch (revokeErr) {
      this.logger.error(
        `Failed to revoke orphaned JIT grant ${grant.grantId}: ${scrubBindings(revokeErr instanceof Error ? revokeErr.message : String(revokeErr))}`,
      );
    }
  }

  private async validateNetworkRequest(
    realmId: string,
    dto: RequestJitGrantDto,
    ownerSubject: string | null,
  ): Promise<{
    target: NodeRef;
    client: NodeRef;
    protoLabel: string | null;
    protoNum: number;
    portStart: number | null;
    portEnd: number | null;
    notBefore: Date;
    notAfter: Date;
  }> {
    if (dto.scopeKind === 'data') {
      throw new BadRequestException(
        'Data-scoped JIT grants are not supported yet.',
      );
    }
    if (!dto.reason?.trim()) {
      throw new BadRequestException('A reason is required.');
    }
    if (dto.targetNodeId === dto.clientNodeId) {
      throw new BadRequestException(
        'targetNodeId and clientNodeId must be different nodes.',
      );
    }

    const protoLabel = dto.proto?.trim().toLowerCase() || null;
    const protoNum = parseJitProtoNumber(protoLabel);
    if (protoNum < 0) {
      throw new BadRequestException(
        'proto must be any, tcp, udp, icmp, icmpv6, or an IANA number (0..255).',
      );
    }

    const portStart = dto.portStart ?? null;
    const portEnd = dto.portEnd ?? null;
    if ((portStart === null) !== (portEnd === null)) {
      throw new BadRequestException(
        'portStart and portEnd must both be provided or both omitted.',
      );
    }
    if (
      portStart !== null &&
      portEnd !== null &&
      (portStart < 1 || portEnd > 65_535 || portEnd < portStart)
    ) {
      throw new BadRequestException(
        'portStart/portEnd must be within 1..65535 with portEnd >= portStart.',
      );
    }

    const notAfter = this.parseExpiry(dto.notAfter);
    const nowMs = Date.now();
    const notBefore = dto.notBefore ? new Date(dto.notBefore) : new Date(nowMs);
    if (Number.isNaN(notBefore.getTime())) {
      throw new BadRequestException('notBefore must be a valid ISO timestamp.');
    }
    if (notBefore.getTime() < nowMs - 5 * 60_000) {
      throw new BadRequestException(
        'notBefore must not be more than 5 minutes in the past.',
      );
    }
    if (notAfter.getTime() <= notBefore.getTime()) {
      throw new BadRequestException('notAfter must be after notBefore.');
    }
    if (notAfter.getTime() - notBefore.getTime() > MAX_ACTIVE_DEFENSE_TTL_MS) {
      throw new BadRequestException(
        'JIT grant duration must not exceed 7 days.',
      );
    }

    const target = await this.findNode(realmId, dto.targetNodeId);
    if (!target || target.status !== 'active') {
      throw new NotFoundException('Active target node not found in realm.');
    }
    const client = await this.findNode(realmId, dto.clientNodeId);
    if (!client || client.status !== 'active') {
      throw new NotFoundException('Active client node not found in realm.');
    }

    if (
      ownerSubject &&
      target.ownerSubject !== ownerSubject &&
      client.ownerSubject !== ownerSubject
    ) {
      throw new ForbiddenException(
        'You may only request temporary access involving a node you own.',
      );
    }

    return {
      target,
      client,
      protoLabel,
      protoNum,
      portStart,
      portEnd,
      notBefore,
      notAfter,
    };
  }

  private async assertActiveGrantNodes(
    realmId: string,
    grant: JitGrantRow,
  ): Promise<void> {
    if (!grant.targetNodeId || !grant.clientNodeId) {
      throw new ConflictException(
        'One or both nodes on this JIT grant no longer exist.',
      );
    }
    const target = await this.findNode(realmId, grant.targetNodeId);
    if (!target || target.status !== 'active') {
      throw new ConflictException(
        'Target node on this JIT grant is no longer active in this realm.',
      );
    }
    const client = await this.findNode(realmId, grant.clientNodeId);
    if (!client || client.status !== 'active') {
      throw new ConflictException(
        'Client node on this JIT grant is no longer active in this realm.',
      );
    }
  }

  private parseExpiry(raw: string): Date {
    const candidate = new Date(raw);
    if (Number.isNaN(candidate.getTime())) {
      throw new BadRequestException('notAfter must be a valid timestamp.');
    }
    if (candidate.getTime() - Date.now() > MAX_ACTIVE_DEFENSE_TTL_MS) {
      throw new BadRequestException('JIT grant TTL must not exceed 7 days.');
    }
    const parsed = parseFutureNotAfter(raw, 'jit');
    if (!parsed) {
      throw new BadRequestException('notAfter is required.');
    }
    return parsed;
  }

  /**
   * Publishes ONLY anchor's zero-PII network L4 grant fields on the wire.
   * `externalTicketId`, `reason`, and requester/approver identities stay in Postgres.
   */
  private publishOnWire(
    realmId: string,
    targetNodeId: string | null,
    action: ControlAction,
    actor: Actor,
    request: {
      grantId: string;
      target: string;
      peer: string;
      dstPrefix: string;
      proto: number;
      portMin: number;
      portMax: number;
      notBeforeUnixNanos: bigint;
      notAfterUnixNanos: bigint;
    },
  ): Promise<number> {
    return runWireAction({
      events: this.events,
      logger: this.logger,
      realmId,
      nodeId: targetNodeId,
      action,
      actor,
      details: { grantId: request.grantId },
      fallbackMessage: 'Temporary access operation failed.',
      fn: async () => {
        await connectPeerBestEffort(this.adminNodes, realmId, request.target);
        const res = await this.adminNodes.withPower(
          realmId,
          'policy',
          (client) =>
            client.grantJit(
              {
                grantId: request.grantId,
                target: request.target,
                peer: request.peer,
                dstPrefix: request.dstPrefix,
                proto: request.proto,
                portMin: request.portMin,
                portMax: request.portMax,
                notBeforeUnixNanos: request.notBeforeUnixNanos,
                notAfterUnixNanos: request.notAfterUnixNanos,
              },
              SPREAD_MS,
            ),
        );
        return res.reached;
      },
    });
  }

  private async sweepExpiredInDb(now: Date, realmId?: string): Promise<number> {
    const conds = [
      eq(jitGrants.status, 'active'),
      lte(jitGrants.notAfter, now),
    ];
    if (realmId) conds.push(eq(jitGrants.realmId, realmId));
    const expired = await this.db
      .update(jitGrants)
      .set({ status: 'expired', updatedAt: now })
      .where(and(...conds))
      .returning({
        id: jitGrants.id,
        realmId: jitGrants.realmId,
        grantId: jitGrants.grantId,
        targetNodeId: jitGrants.targetNodeId,
      });

    for (const row of expired) {
      try {
        await this.events.record({
          actor: SYSTEM_ACTOR,
          realmId: row.realmId,
          nodeId: row.targetNodeId,
          action: 'jit-expired',
          outcome: 'done',
          details: { id: row.id, grantId: row.grantId },
        });
      } catch (error) {
        this.logger.warn(
          `Could not record expiry event for JIT grant ${row.id}: ${String(error)}`,
        );
      }
    }
    return expired.length;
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
        status: nodes.status,
        ownerSubject: nodes.ownerSubject,
      })
      .from(nodes)
      .where(and(eq(nodes.id, nodeId), eq(nodes.realmId, realmId)))
      .limit(1);
    return found ?? null;
  }

  private async listRows(
    realmId: string,
    filter: {
      status?: JitGrantStatus;
      ownerSubject?: string;
    },
  ): Promise<JitGrantRow[]> {
    const conds = [eq(jitGrants.realmId, realmId)];
    if (filter.status) conds.push(eq(jitGrants.status, filter.status));
    if (filter.ownerSubject) {
      const owned = ownedNodeIds(filter.ownerSubject);
      conds.push(
        or(
          eq(jitGrants.requesterSubject, filter.ownerSubject),
          sql`${jitGrants.targetNodeId} in (${owned})`,
          sql`${jitGrants.clientNodeId} in (${owned})`,
        )!,
      );
    }
    return this.db
      .select()
      .from(jitGrants)
      .where(and(...conds))
      .orderBy(desc(jitGrants.createdAt));
  }

  private async findRow(
    realmId: string,
    id: string,
  ): Promise<JitGrantRow | null> {
    const [found] = await this.db
      .select()
      .from(jitGrants)
      .where(and(eq(jitGrants.realmId, realmId), eq(jitGrants.id, id)))
      .limit(1);
    return found ?? null;
  }

  private async insertRow(
    values: typeof jitGrants.$inferInsert,
  ): Promise<JitGrantRow> {
    const [inserted] = await this.db
      .insert(jitGrants)
      .values(values)
      .returning();
    return inserted;
  }

  private async updateRow(
    id: string,
    expectedStatus: JitGrantStatus,
    patch: Partial<typeof jitGrants.$inferInsert>,
  ): Promise<JitGrantRow | null> {
    const [updated] = await this.db
      .update(jitGrants)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(jitGrants.id, id), eq(jitGrants.status, expectedStatus)))
      .returning();
    return updated ?? null;
  }
}
