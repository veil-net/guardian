import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { recordDownload } from '../audit/evidence/download';
import type { GuardianRole } from '../auth/roles';
import type { Actor } from '../common/actor';
import type { GuardianConfig } from '../config/guardian.config';
import { DRIZZLE, type Database } from '../database/database.module';
import { guardian } from '../database/schema';
import { EndpointsService } from '../pki/pki.endpoints';
import { PkiService } from '../pki/pki.service';
import { RealmService } from '../realm/realm.service';
import { AgentPlanService, type NarrativeView } from './agent-plan.service';
import type { InventoryQuery } from './inventory.dto';
import { InventoryService } from './inventory.service';
import {
  readinessReport,
  type ReadinessReport,
  type ReportNarrative,
} from './report';

/** A report's TLS endpoints and certificates: everyone's, none, or a manager's own. */
export type ReportPki = 'all' | 'none' | { madeBy: string };

/**
 * A readiness report, read once and recorded: one realm's, or every active
 * realm's. Everything it says is read first -- the realms (a realm that is
 * not one is a 404, recorded nowhere), each realm's scope, guardian's
 * endpoints and certificates -- then the read is recorded in
 * `evidence_downloads` (`readiness-report`), and the record's id and time are
 * the report's own. A record that fails sends no report. The AI agent's
 * newest written sections for the same report, if any, go with it, and the
 * record names them; asked for the computed report alone (`narrative`
 * false), it carries none and its record names none.
 */
@Injectable()
export class ReportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly inventory: InventoryService,
    private readonly realms: RealmService,
    private readonly endpoints: EndpointsService,
    private readonly pki: PkiService,
    private readonly config: ConfigService,
    private readonly agentPlans: AgentPlanService,
  ) {}

  async report(
    realmId: string | null,
    q: InventoryQuery,
    actor: Actor,
    role: GuardianRole | null,
    options: {
      includeGlobal?: boolean;
      /**
       * Which TLS endpoints and certificates it lists: everyone's, none, or
       * only those a manager made, whatever its realms (`ReportPki`). None
       * unless asked for: a caller that names nothing shows nobody's.
       */
      pki?: ReportPki;
      narrative?: boolean;
    } = {},
  ): Promise<ReadinessReport> {
    const includeGlobal = options.includeGlobal ?? true;
    const pki = options.pki ?? 'none';
    const pkiShown = pki !== 'none';
    const madeBy = typeof pki === 'object' ? pki.madeBy : null;
    const withNarrative = options.narrative ?? true;
    const [asked, active] = await Promise.all([
      realmId ? this.realms.findOne(realmId).then((r) => [r]) : null,
      includeGlobal ? this.realms.findAll('active') : Promise.resolve([]),
    ]);
    const inScope = asked ?? active;
    const [scopes, endpoints, certificates, deployment, narrative] =
      await Promise.all([
        Promise.all(inScope.map((r) => this.inventory.scope(r.id, q, true))),
        pkiShown ? this.endpoints.list(madeBy) : Promise.resolve([]),
        pkiShown ? this.pki.certificates(madeBy) : Promise.resolve([]),
        this.deployment(includeGlobal ? active : inScope),
        // The realm was read above: its 404 is the report's.
        withNarrative ? this.agentPlans.narrative(realmId, true) : null,
      ]);
    const realms = inScope.map((r, i) => ({
      realm: { id: r.id, name: r.name, cidr: r.cidr },
      scope: scopes[i],
    }));
    const now = scopes[0]?.now ?? Date.now();
    const since = scopes[0]?.since ?? now;

    const { id, at } = await recordDownload(this.db, actor, {
      item: 'readiness-report',
      from: new Date(since),
      to: new Date(now),
      realmId,
      narrativeId: narrative?.id ?? null,
    });
    const settings = this.config.getOrThrow<GuardianConfig>('guardian');
    return readinessReport({
      id,
      generatedAt: at,
      q,
      profile: settings.profile,
      marking: settings.reportMarking,
      deployment,
      preparedBy: { username: actor.username ?? actor.subject, role },
      all: realmId === null,
      realms,
      others:
        asked && includeGlobal
          ? active.filter((r) => r.id !== realmId).map((r) => r.name)
          : [],
      endpoints,
      certificates,
      madeByOnly: madeBy !== null,
      narrative: narrative && withoutRealm(narrative),
    });
  }

  /** What this guardian is called, as its status names it; its root realm's name before a credential is ingested. */
  private async deployment(
    active: { name: string; parentRealmId: string | null }[],
  ): Promise<string> {
    const [row] = await this.db
      .select({ name: guardian.guardianName })
      .from(guardian)
      .limit(1);
    return (
      row?.name ??
      active.find((r) => r.parentRealmId === null)?.name ??
      'guardian'
    );
  }
}

/** The sections as a report carries them: the report already names its realm. */
function withoutRealm(narrative: NarrativeView): ReportNarrative {
  const shown: Partial<NarrativeView> = { ...narrative };
  delete shown.realmId;
  return shown as ReportNarrative;
}
