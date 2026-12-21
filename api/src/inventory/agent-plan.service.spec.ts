import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import { agentNarratives, agentPlans } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import type { PublishAgentPlanDto } from './agent-plan.dto';
import { AgentPlanService } from './agent-plan.service';
import type { InventoryService } from './inventory.service';

const OFFICE = '0b0b0b0b-0000-4000-8000-000000000001';
const BASED_ON = '2026-12-08T06:00:00.000Z';
const WRITTEN = new Date('2026-12-08T06:02:00Z');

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

/** A stored step, as the table holds it. */
const stored = (key: string, order: number) => ({
  key,
  order,
  reason: 'Exposed now.',
  owner: null,
  targetDate: null,
  guidance: 'Upgrade.',
  sources: [],
  group: null,
  blocked: null,
});

/**
 * The service over stand-ins: the rows a read answers, what it writes, and an
 * inventory that counts 2 services changed since whatever moment it is asked.
 */
function harness(rows: Record<string, unknown>[] = []) {
  const written: { table: unknown; values: Record<string, unknown> }[] = [];
  const read: unknown[] = [];
  const db = {
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        returning: () => {
          written.push({ table, values });
          return Promise.resolve([{ id: 'row-1', at: WRITTEN, ...values }]);
        },
      }),
    }),
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          orderBy: () => ({
            limit: () => {
              read.push(table);
              return Promise.resolve(rows);
            },
          }),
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
    inventory: jest.fn(),
    changedSince: jest.fn(() => Promise.resolve(2)),
  };
  const realms = {
    findOne: jest.fn((id: string) =>
      id === OFFICE
        ? Promise.resolve({ id: OFFICE })
        : Promise.reject(new NotFoundException('Realm not found')),
    ),
    findActive: jest.fn((id: string) =>
      id === OFFICE
        ? Promise.resolve({ id: OFFICE })
        : Promise.reject(new NotFoundException('Realm not found')),
    ),
    findAll: jest.fn(() => Promise.resolve([{ id: OFFICE }])),
  };
  const service = new AgentPlanService(
    db as unknown as Database,
    inventory as unknown as InventoryService,
    realms as unknown as RealmService,
  );
  return { service, written, read, inventory, realms };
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

const sections = {
  basedOn: BASED_ON,
  summary: 'Readiness rose from 49% to 55%.',
  changes: 'Hybrid groups on the office gateways.',
  risks: 'The file share.',
  recommendations: 'Upgrade it to 4.2.',
};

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
    expect(out.changedSince).toBe(2);
  });

  it('counts what changed since the moment it was based on, over every network, without reading the inventory again', async () => {
    const { service, inventory } = harness();
    await service.publishPlan(
      OFFICE,
      agent,
      plan([step('server|files:443', 1)]),
    );

    expect(inventory.changedSince).toHaveBeenCalledWith(
      OFFICE,
      new Date(BASED_ON),
    );
    // One read of the inventory, for the plan it checks the steps against.
    expect(inventory.plan).toHaveBeenCalledTimes(1);
    expect(inventory.inventory).not.toHaveBeenCalled();
  });

  it('takes no moment later than now, which would hide every change after it', async () => {
    const { service, written, inventory } = harness();
    const before = Date.now();
    await service.publishPlan(OFFICE, agent, {
      ...plan([step('server|files:443', 1)]),
      basedOn: '2099-01-01T00:00:00Z',
    });
    await service.publishNarrative(null, agent, {
      ...sections,
      basedOn: '2099-01-01T00:00:00Z',
    });

    for (const { values } of written) {
      const at = (values.basedOn as Date).getTime();
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
    }
    for (const [, at] of inventory.changedSince.mock.calls as unknown as [
      unknown,
      Date,
    ][]) {
      expect(at.getTime()).toBeLessThanOrEqual(Date.now());
    }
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
        "Step server|made-up:1 is not on the realm's 7d plan under NIST as Discover shows it. Read get_realm_migration_plan with source all and name its steps by their keys.",
      ),
    );
    expect(written).toEqual([]);
  });

  it('names five unknown steps, and counts the rest', async () => {
    const { service } = harness();
    const made = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      step(`server|made-up:${n}`, n),
    );
    await expect(
      service.publishPlan(OFFICE, agent, plan(made)),
    ).rejects.toThrow(
      new BadRequestException(
        "Steps server|made-up:1, server|made-up:2, server|made-up:3, server|made-up:4, server|made-up:5 and 2 more are not on the realm's 7d plan under NIST as Discover shows it. Read get_realm_migration_plan with source all and name its steps by their keys.",
      ),
    );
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

  it('is written by a service account alone, never by a person', async () => {
    const { service, written } = harness();
    await expect(
      service.publishPlan(OFFICE, person, plan([step('server|files:443', 1)])),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.publishNarrative(null, person, sections),
    ).rejects.toThrow(ForbiddenException);
    expect(written).toEqual([]);
  });

  it('answers null for a realm whose plan no agent wrote', async () => {
    const { service, inventory } = harness([]);
    await expect(service.plan(OFFICE)).resolves.toBeNull();
    await expect(service.narrative(null)).resolves.toBeNull();
    expect(inventory.changedSince).not.toHaveBeenCalled();
  });

  it('reads the realm’s newest plan back as it was kept, with what changed since', async () => {
    const steps = [
      stored('server|uplink:500', 1),
      stored('server|files:443', 2),
    ];
    const { service, read, inventory, realms } = harness([
      {
        id: 'plan-1',
        realmId: OFFICE,
        at: WRITTEN,
        basedOn: new Date(BASED_ON),
        window: '30d',
        summary: 'Fix the uplink first.',
        steps,
        subject: 'sa-sub',
        writtenBy: 'agent-r.okafor',
      },
    ]);

    await expect(service.plan(OFFICE)).resolves.toEqual({
      id: 'plan-1',
      realmId: OFFICE,
      writtenAt: WRITTEN.toISOString(),
      basedOn: BASED_ON,
      window: '30d',
      summary: 'Fix the uplink first.',
      steps,
      writtenBy: 'agent-r.okafor',
      changedSince: 2,
    });
    expect(read).toEqual([agentPlans]);
    expect(inventory.changedSince).toHaveBeenCalledWith(
      OFFICE,
      new Date(BASED_ON),
    );
    expect(realms.findOne).toHaveBeenCalledTimes(1);
    expect(inventory.inventory).not.toHaveBeenCalled();
  });

  it('is 404 for a realm that is not one', async () => {
    const { service } = harness([]);
    const NONE = OFFICE.replace('01', '09');
    await expect(service.plan(NONE)).rejects.toThrow(NotFoundException);
    await expect(service.narrative(NONE)).rejects.toThrow(NotFoundException);
  });

  it('reads a realm’s newest sections back, and asks nothing of the realm for a caller that read it', async () => {
    const { service, read, inventory, realms } = harness([
      {
        id: 'narrative-1',
        realmId: OFFICE,
        at: WRITTEN,
        ...sections,
        basedOn: new Date(BASED_ON),
        subject: 'sa-sub',
        writtenBy: 'agent-r.okafor',
      },
    ]);

    await expect(service.narrative(OFFICE)).resolves.toEqual({
      id: 'narrative-1',
      realmId: OFFICE,
      writtenAt: WRITTEN.toISOString(),
      basedOn: BASED_ON,
      summary: sections.summary,
      changes: sections.changes,
      risks: sections.risks,
      recommendations: sections.recommendations,
      writtenBy: 'agent-r.okafor',
      changedSince: 2,
    });
    expect(read).toEqual([agentNarratives]);
    expect(inventory.changedSince).toHaveBeenCalledWith(
      OFFICE,
      new Date(BASED_ON),
    );
    expect(realms.findOne).toHaveBeenCalledTimes(1);

    // A readiness report has read the realm already.
    await service.narrative(OFFICE, true);
    expect(realms.findOne).toHaveBeenCalledTimes(1);
  });

  it('keeps every realm’s narrative under no realm, counting changes across them', async () => {
    const { service, written, inventory, realms } = harness();
    const out = await service.publishNarrative(null, agent, sections);
    expect(written[0].table).toBe(agentNarratives);
    expect(written[0].values).toMatchObject({ realmId: null });
    expect(out).toMatchObject({ realmId: null, changedSince: 2 });
    expect(inventory.changedSince).toHaveBeenCalledWith(
      null,
      new Date(BASED_ON),
    );
    expect(realms.findAll).not.toHaveBeenCalled();
    expect(inventory.inventory).not.toHaveBeenCalled();
  });
});
