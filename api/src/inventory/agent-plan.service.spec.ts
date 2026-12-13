import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import { agentNarratives, agentPlans } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import type { PublishAgentPlanDto } from './agent-plan.dto';
import { AgentPlanService, changedAfter } from './agent-plan.service';
import type { InventoryView } from './inventory.dto';
import type { InventoryService } from './inventory.service';

const OFFICE = '0b0b0b0b-0000-4000-8000-000000000001';
const BASED_ON = '2026-12-08T06:00:00.000Z';

const agent: GuardianPrincipal = {
  subject: 'sa-sub',
  username: 'agent-r.okafor',
  kind: 'service',
  roles: [],
};
const person: GuardianPrincipal = {
  subject: 'p-sub',
  username: 'r.okafor',
  roles: [GuardianRole.Admin],
};

/** An inventory whose services and changes carry the times given. */
function view(
  seen: string[],
  changes: Partial<InventoryView['changes']> = {},
): InventoryView {
  return {
    services: seen.map((firstSeen, i) => ({ id: `s${i}`, firstSeen })),
    changes: {
      becameSafe: [],
      regressed: [],
      noLongerObserved: [],
      ...changes,
    },
  } as unknown as InventoryView;
}

function harness(rows: Record<string, unknown>[] = []) {
  const written: { table: unknown; values: Record<string, unknown> }[] = [];
  const db = {
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        returning: () => {
          written.push({ table, values });
          return Promise.resolve([
            { id: 'row-1', at: new Date('2026-12-08T06:02:00Z'), ...values },
          ]);
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: () => Promise.resolve(rows) }),
        }),
      }),
    }),
  };
  const inventory = {
    plan: jest.fn(() =>
      Promise.resolve({
        steps: [{ key: 'server|files:443' }, { key: 'server|uplink:500' }],
      }),
    ),
    inventory: jest.fn(() =>
      Promise.resolve(
        view(['2026-12-01T00:00:00Z', '2026-12-09T00:00:00Z'], {
          regressed: [
            {
              id: 's0',
              server: 'files',
              port: 443,
              application: null,
              at: '2026-12-10T00:00:00Z',
            },
          ],
        }),
      ),
    ),
  };
  const realms = {
    findOne: jest.fn(() => Promise.resolve({ id: OFFICE })),
    findAll: jest.fn(() => Promise.resolve([{ id: OFFICE }])),
  };
  const service = new AgentPlanService(
    db as unknown as Database,
    inventory as unknown as InventoryService,
    realms as unknown as RealmService,
  );
  return { service, written, inventory };
}

const step = (key: string, order: number) => ({
  key,
  order,
  reason: 'Exposed now, and the vendor has a fix.',
  guidance: 'Release 4.2 adds X25519MLKEM768; set tls.groups.',
});

const plan = (steps: PublishAgentPlanDto['steps']): PublishAgentPlanDto => ({
  basedOn: BASED_ON,
  summary: 'Fix the file share first.',
  steps,
});

describe('AgentPlanService', () => {
  it('keeps the agent’s plan in its order, over the computed steps it names', async () => {
    const { service, written, inventory } = harness();
    const out = await service.publishPlan(
      OFFICE,
      agent,
      plan([
        step('server|uplink:500', 2),
        {
          ...step('server|files:443', 1),
          owner: 'Office IT',
          targetDate: '2027-02-28',
          sources: ['https://vendor.example/4.2', 'https://vendor.example/4.2'],
        },
      ]),
    );

    // The plan Discover shows: every network's traffic, not the API's default of the interfaces'.
    expect(inventory.plan).toHaveBeenCalledWith(
      OFFICE,
      expect.objectContaining({ window: '7d', source: 'all' }),
    );
    expect(written).toHaveLength(1);
    expect(written[0].table).toBe(agentPlans);
    expect(written[0].values).toMatchObject({
      realmId: OFFICE,
      basedOn: new Date(BASED_ON),
      window: '7d',
      subject: 'sa-sub',
      writtenBy: 'agent-r.okafor',
    });
    expect(out.steps.map((s) => s.key)).toEqual([
      'server|files:443',
      'server|uplink:500',
    ]);
    expect(out.steps[0]).toMatchObject({
      owner: 'Office IT',
      targetDate: '2027-02-28',
      sources: ['https://vendor.example/4.2'],
      group: null,
      blocked: null,
    });
    expect(out.steps[1]).toMatchObject({ owner: null, targetDate: null });
    // First seen 9 Dec, and one regressed 10 Dec: the same service once, and a new one.
    expect(out.changedSince).toBe(2);
  });

  it('refuses a step the computed plan does not have, naming it, and writes nothing', async () => {
    const { service, written } = harness();
    await expect(
      service.publishPlan(
        OFFICE,
        agent,
        plan([step('server|files:443', 1), step('server|made-up:1', 2)]),
      ),
    ).rejects.toThrow(
      new BadRequestException(
        "Step server|made-up:1 is not on the realm's 7d plan as Discover shows it. Read get_realm_migration_plan with source all and name its steps by their keys.",
      ),
    );
    expect(written).toEqual([]);
  });

  it('refuses a step named twice', async () => {
    const { service, written } = harness();
    await expect(
      service.publishPlan(
        OFFICE,
        agent,
        plan([step('server|files:443', 1), step('server|files:443', 2)]),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(written).toEqual([]);
  });

  it('is written by an agent’s account alone, never by a person', async () => {
    const { service, written } = harness();
    await expect(
      service.publishPlan(OFFICE, person, plan([step('server|files:443', 1)])),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.publishNarrative(null, person, {
        basedOn: BASED_ON,
        summary: 's',
        changes: 'c',
        risks: 'r',
        recommendations: 'r',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(written).toEqual([]);
  });

  it('answers null for a realm whose plan no agent wrote', async () => {
    const { service } = harness([]);
    await expect(service.plan(OFFICE)).resolves.toBeNull();
    await expect(service.narrative(null)).resolves.toBeNull();
  });

  it('keeps every realm’s narrative under no realm, counting changes across them', async () => {
    const { service, written } = harness();
    const out = await service.publishNarrative(null, agent, {
      basedOn: BASED_ON,
      summary: 'Readiness rose from 49% to 55%.',
      changes: 'Hybrid groups on the office gateways.',
      risks: 'The file share.',
      recommendations: 'Upgrade it to 4.2.',
    });
    expect(written[0].table).toBe(agentNarratives);
    expect(written[0].values).toMatchObject({ realmId: null });
    expect(out).toMatchObject({ realmId: null, changedSince: 2 });
  });
});

describe('changedAfter', () => {
  it('counts each service once, for appearing or changing after the moment', () => {
    const at = new Date(BASED_ON);
    expect(changedAfter(view([]), at)).toBe(0);
    expect(
      changedAfter(
        view(['2026-12-01T00:00:00Z', '2026-12-08T06:00:00Z'], {
          becameSafe: [
            {
              id: 'gone',
              server: 'a',
              port: 1,
              application: null,
              at: '2026-12-08T07:00:00Z',
            },
          ],
        }),
        at,
      ),
    ).toBe(1);
  });
});
