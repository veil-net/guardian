import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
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
import {
  withDefaults,
  type InventoryView,
  type InventoryWindow,
} from './inventory.dto';
import { InventoryService } from './inventory.service';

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
  /** Services that appeared, became safe, regressed or stopped being seen since `basedOn`. */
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
  changedSince: number;
}

/**
 * What an AI agent adds to Discover: its analysis of a realm's migration
 * plan, and its written sections for a readiness report, each on top of the
 * computed one and never in its place. Written only by an agent's service
 * account holding `inventory:write`; read by whoever reads the inventory.
 * The newest of each is shown, and each says how many services changed since
 * the inventory it was based on, so a page can offer the computed version.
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
    const window = dto.window ?? '7d';
    // The plan Discover shows, over every network's traffic: the one the page lays the steps over.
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
        `${unknown.length === 1 ? 'Step' : 'Steps'} ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''} ${unknown.length === 1 ? 'is' : 'are'} not on the realm's ${window} plan as Discover shows it. Read get_realm_migration_plan with source all and name its steps by their keys.`,
      );
    }
    const [row] = await this.db
      .insert(agentPlans)
      .values({
        realmId,
        basedOn: new Date(dto.basedOn),
        window,
        summary: dto.summary,
        steps: [...dto.steps].sort((a, b) => a.order - b.order).map(stepOf),
        subject: who.subject,
        writtenBy: who.username ?? who.subject,
      })
      .returning();
    return this.planView(row, await this.inventoryOf(realmId, window));
  }

  /** The realm's newest agent plan, or null. */
  async plan(realmId: string): Promise<AgentPlanView | null> {
    await this.realms.findOne(realmId);
    const [row] = await this.db
      .select()
      .from(agentPlans)
      .where(eq(agentPlans.realmId, realmId))
      .orderBy(desc(agentPlans.at))
      .limit(1);
    if (!row) return null;
    return this.planView(
      row,
      await this.inventoryOf(realmId, row.window as InventoryWindow),
    );
  }

  /** Keeps the agent's sections for one realm's readiness report, or every realm's (`realmId` null). */
  async publishNarrative(
    realmId: string | null,
    who: GuardianPrincipal,
    dto: PublishNarrativeDto,
  ): Promise<NarrativeView> {
    agentOnly(who);
    if (realmId) await this.realms.findOne(realmId);
    const [row] = await this.db
      .insert(agentNarratives)
      .values({
        realmId,
        basedOn: new Date(dto.basedOn),
        summary: dto.summary,
        changes: dto.changes,
        risks: dto.risks,
        recommendations: dto.recommendations,
        subject: who.subject,
        writtenBy: who.username ?? who.subject,
      })
      .returning();
    return this.narrativeView(
      row,
      await this.changedSince(realmId, row.basedOn),
    );
  }

  /** The newest sections for one realm's report, or every realm's; null when the agent wrote none. */
  async narrative(realmId: string | null): Promise<NarrativeView | null> {
    if (realmId) await this.realms.findOne(realmId);
    const [row] = await this.db
      .select()
      .from(agentNarratives)
      .where(
        realmId
          ? eq(agentNarratives.realmId, realmId)
          : isNull(agentNarratives.realmId),
      )
      .orderBy(desc(agentNarratives.at))
      .limit(1);
    if (!row) return null;
    return this.narrativeView(
      row,
      await this.changedSince(realmId, row.basedOn),
    );
  }

  private inventoryOf(realmId: string, window: InventoryWindow) {
    return this.inventory.inventory(realmId, withDefaults({ window }));
  }

  /** Services changed since `at`, in one realm or across every active realm. */
  private async changedSince(realmId: string | null, at: Date) {
    const ids = realmId
      ? [realmId]
      : (await this.realms.findAll('active')).map((r) => r.id);
    const views = await Promise.all(
      ids.map((id) => this.inventoryOf(id, '30d')),
    );
    return views.reduce((n, v) => n + changedAfter(v, at), 0);
  }

  private planView(
    row: typeof agentPlans.$inferSelect,
    inventory: InventoryView,
  ): AgentPlanView {
    return {
      id: row.id,
      realmId: row.realmId,
      writtenAt: row.at.toISOString(),
      basedOn: row.basedOn.toISOString(),
      window: row.window as InventoryWindow,
      summary: row.summary,
      steps: row.steps,
      writtenBy: row.writtenBy,
      changedSince: changedAfter(inventory, row.basedOn),
    };
  }

  private narrativeView(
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
}

/**
 * Services that changed after `at`: first seen since, or became safe,
 * regressed or stopped being seen since. Each counted once.
 */
export function changedAfter(view: InventoryView, at: Date): number {
  const after = (iso: string) => Date.parse(iso) > at.getTime();
  const ids = new Set<string>();
  for (const s of view.services) if (after(s.firstSeen)) ids.add(s.id);
  for (const list of Object.values(view.changes))
    for (const c of list) if (after(c.at)) ids.add(c.id);
  return ids.size;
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

function agentOnly(who: GuardianPrincipal) {
  if (who.kind !== 'service') {
    throw new ForbiddenException(
      "An AI agent's account publishes its analysis; the computed plan and report are everyone's.",
    );
  }
}
