import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { desc, eq, isNull } from 'drizzle-orm';

import type { GuardianPrincipal } from '../auth/roles';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  agentNarratives,
  agentPlans,
  type AgentPlanStep,
} from '../database/schema';
import { RealmService } from '../realm/realm.service';
import type {
  AgentPlanStepDto,
  PublishAgentPlanDto,
  PublishNarrativeDto,
} from './agent-plan.dto';
import { withDefaults, type InventoryWindow } from './inventory.dto';
import { InventoryService } from './inventory.service';
import { serviceOnly } from '../auth/principal-kind';

/** An agent's analysis of a realm's plan, and how many services changed since it was written. */
export interface AgentPlanView {
  id: string;
  realmId: string;
  writtenAt: string;
  basedOn: string;
  window: InventoryWindow;
  summary: string;
  /** In the agent's order. */
  steps: AgentPlanStep[];
  writtenBy: string;
  /**
   * Services that changed since `basedOn`, over every network's traffic:
   * first seen, seen on another machine or with another handshake (how one
   * becomes safe or regresses), or gone quiet (`InventoryService.changedSince`).
   */
  changedSince: number;
}

/** An agent's written analysis for a readiness report. */
export interface NarrativeView {
  id: string;
  /** Null: every realm's report. */
  realmId: string | null;
  writtenAt: string;
  basedOn: string;
  summary: string;
  changes: string;
  risks: string;
  recommendations: string;
  writtenBy: string;
  /** As an agent plan's: across every active realm for every realm's report. */
  changedSince: number;
}

/**
 * What an AI agent adds to Discover: its analysis of a realm's migration
 * plan, and its written sections for a readiness report, each on top of the
 * computed one and never in its place. Written by a service account holding
 * `inventory:write` (an admin's agent, given it with the quantum-safety task,
 * or any service account an admin grants it), never by a person; read by
 * whoever reads the inventory. The newest of each is shown, and each says how
 * many services changed since the inventory it was based on, so a page can
 * offer the computed version.
 */
@Injectable()
export class AgentPlanService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly inventory: InventoryService,
    private readonly realms: RealmService,
  ) {}

  /**
   * Keeps the agent's analysis of the realm's plan. Every step names a
   * computed step of the plan over the same window, once: a key the plan
   * does not have is refused, so each claim rests on observed traffic.
   */
  async publishPlan(
    realmId: string,
    who: GuardianPrincipal,
    dto: PublishAgentPlanDto,
  ): Promise<AgentPlanView> {
    agentOnly(who);
    await this.realms.findActive(realmId);
    const window = dto.window ?? '7d';
    // The plan Discover shows, over every network's traffic and under NIST: the one the page lays the steps over.
    const computed = await this.inventory.plan(
      realmId,
      withDefaults({ window, source: 'all' }),
    );
    const known = new Set(computed.steps.map((s) => s.key));
    const seen = new Set<string>();
    const unknown: string[] = [];
    for (const step of dto.steps) {
      if (seen.has(step.key)) {
        throw new BadRequestException(
          `Step ${step.key} is named twice; name each computed step once.`,
        );
      }
      seen.add(step.key);
      if (!known.has(step.key)) unknown.push(step.key);
    }
    if (unknown.length > 0) {
      throw new BadRequestException(
        `${unknown.length === 1 ? 'Step' : 'Steps'} ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''} ${unknown.length === 1 ? 'is' : 'are'} not on the realm's ${window} plan under NIST as Discover shows it. Read get_realm_migration_plan with source all and name its steps by their keys.`,
      );
    }
    const [row] = await this.db
      .insert(agentPlans)
      .values({
        realmId,
        basedOn: notLaterThanNow(dto.basedOn),
        window,
        summary: dto.summary,
        steps: [...dto.steps].sort((a, b) => a.order - b.order).map(stepOf),
        subject: who.subject,
        writtenBy: who.username ?? who.subject,
      })
      .returning();
    return planView(
      row,
      await this.inventory.changedSince(realmId, row.basedOn),
    );
  }

  /** The realm's newest agent plan, or null; 404 for a realm that is not one. */
  async plan(realmId: string): Promise<AgentPlanView | null> {
    const [, [row]] = await Promise.all([
      this.realms.findOne(realmId),
      this.db
        .select()
        .from(agentPlans)
        .where(eq(agentPlans.realmId, realmId))
        .orderBy(desc(agentPlans.at))
        .limit(1),
    ]);
    if (!row) return null;
    return planView(
      row,
      await this.inventory.changedSince(realmId, row.basedOn),
    );
  }

  /** Keeps the agent's sections for one realm's readiness report, or every realm's (`realmId` null). */
  async publishNarrative(
    realmId: string | null,
    who: GuardianPrincipal,
    dto: PublishNarrativeDto,
  ): Promise<NarrativeView> {
    agentOnly(who);
    if (realmId) await this.realms.findActive(realmId);
    const [row] = await this.db
      .insert(agentNarratives)
      .values({
        realmId,
        basedOn: notLaterThanNow(dto.basedOn),
        summary: dto.summary,
        changes: dto.changes,
        risks: dto.risks,
        recommendations: dto.recommendations,
        subject: who.subject,
        writtenBy: who.username ?? who.subject,
      })
      .returning();
    return narrativeView(
      row,
      await this.inventory.changedSince(realmId, row.basedOn),
    );
  }

  /**
   * The newest sections for one realm's report, or every realm's; null when
   * the agent wrote none. A realm that is not one is a 404, unless the caller
   * has read it already (`realmRead`), as a readiness report has.
   */
  async narrative(
    realmId: string | null,
    realmRead = false,
  ): Promise<NarrativeView | null> {
    const [, [row]] = await Promise.all([
      realmId && !realmRead ? this.realms.findOne(realmId) : null,
      this.db
        .select()
        .from(agentNarratives)
        .where(
          realmId
            ? eq(agentNarratives.realmId, realmId)
            : isNull(agentNarratives.realmId),
        )
        .orderBy(desc(agentNarratives.at))
        .limit(1),
    ]);
    if (!row) return null;
    return narrativeView(
      row,
      await this.inventory.changedSince(realmId, row.basedOn),
    );
  }
}

function planView(
  row: typeof agentPlans.$inferSelect,
  changedSince: number,
): AgentPlanView {
  return {
    id: row.id,
    realmId: row.realmId,
    writtenAt: row.at.toISOString(),
    basedOn: row.basedOn.toISOString(),
    window: row.window,
    summary: row.summary,
    steps: row.steps,
    writtenBy: row.writtenBy,
    changedSince,
  };
}

function narrativeView(
  row: typeof agentNarratives.$inferSelect,
  changedSince: number,
): NarrativeView {
  return {
    id: row.id,
    realmId: row.realmId,
    writtenAt: row.at.toISOString(),
    basedOn: row.basedOn.toISOString(),
    summary: row.summary,
    changes: row.changes,
    risks: row.risks,
    recommendations: row.recommendations,
    writtenBy: row.writtenBy,
    changedSince,
  };
}

/**
 * The inventory moment an analysis rests on, never later than now: one in
 * the future would hide every change after it for good. Times the collector
 * sends are clamped the same way (`inventory.ingest.ts`).
 */
function notLaterThanNow(basedOn: string): Date {
  return new Date(Math.min(Date.parse(basedOn), Date.now()));
}

function stepOf(s: AgentPlanStepDto): AgentPlanStep {
  return {
    key: s.key,
    order: s.order,
    reason: s.reason,
    owner: s.owner ?? null,
    targetDate: s.targetDate ?? null,
    guidance: s.guidance,
    sources: [...new Set(s.sources ?? [])],
    group: s.group ?? null,
    blocked: s.blocked ?? null,
  };
}

/** A service account's to publish, never a person's. */
function agentOnly(who: GuardianPrincipal) {
  serviceOnly(
    who,
    "An AI agent's account publishes its analysis; the computed plan and report are everyone's.",
  );
}
