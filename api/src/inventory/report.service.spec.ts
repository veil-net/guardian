import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { GuardianRole } from '../auth/roles';
import type { Database } from '../database/database.module';
import { evidenceDownloads, guardian } from '../database/schema';
import type { EndpointsService } from '../pki/pki.endpoints';
import type { PkiService } from '../pki/pki.service';
import type { RealmService } from '../realm/realm.service';
import type { InventoryService } from './inventory.service';
import type { AgentPlanService, NarrativeView } from './agent-plan.service';
import { ReportService } from './report.service';

const OFFICE = '0b6c1a5e-0000-4000-8000-0000000000aa';
const FIELD = '0b6c1a5e-0000-4000-8000-0000000000bb';
const NOW = Date.UTC(2026, 8, 23, 5, 46);
const AT = new Date('2026-09-23T05:48:00.000Z');
const actor = {
  subject: 'sub-1',
  username: 'r.okafor',
  sourceAddr: '10.4.0.12',
};
const Q = { window: '7d', source: 'all', policy: 'nist' } as const;

/**
 * The service over stand-ins: what it read, in the order it read it, and the
 * one row it records.
 */
function harness({ recordFails = false } = {}) {
  const order: string[] = [];
  const recorded: Record<string, unknown>[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        limit: () => {
          order.push(table === guardian ? 'guardian' : 'other');
          return Promise.resolve([{ name: 'Northern Command' }]);
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => ({
        returning: () => {
          order.push('record');
          if (table !== evidenceDownloads || recordFails)
            return Promise.reject(new Error('database went away'));
          recorded.push(v);
          return Promise.resolve([{ id: 'report-1', at: AT }]);
        },
      }),
    }),
  };
  const office = {
    id: OFFICE,
    name: 'office',
    cidr: '10.20.0.0/24',
    parentRealmId: null,
  };
  const field = { ...office, id: FIELD, name: 'field', parentRealmId: OFFICE };
  const realms = {
    findOne: jest.fn((id: string) => {
      order.push(`realm ${id}`);
      return id === OFFICE
        ? Promise.resolve(office)
        : Promise.reject(new NotFoundException('Realm not found'));
    }),
    findAll: jest.fn(() => Promise.resolve([office, field])),
  };
  const inventory = {
    scope: jest.fn((realmId: string) => {
      order.push(`scope ${realmId}`);
      return Promise.resolve({
        nodes: [],
        rows: [],
        lastRecord: new Map(),
        now: NOW,
        since: NOW - 7 * 86_400_000,
      });
    }),
  };
  const endpoints = { list: jest.fn(() => Promise.resolve([])) };
  const pki = { certificates: jest.fn(() => Promise.resolve([])) };
  const agentPlans = {
    narrative: jest.fn((): Promise<NarrativeView | null> =>
      Promise.resolve(null),
    ),
  };
  const service = new ReportService(
    db as unknown as Database,
    inventory as unknown as InventoryService,
    realms as unknown as RealmService,
    endpoints as unknown as EndpointsService,
    pki as unknown as PkiService,
    new ConfigService({
      guardian: { profile: 'au-ism', reportMarking: 'OFFICIAL: Sensitive' },
    }),
    agentPlans as unknown as AgentPlanService,
  );
  return { service, order, recorded, inventory, agentPlans, endpoints, pki };
}

describe('ReportService', () => {
  it('reads everything, records the read, and carries the record’s id and time', async () => {
    const { service, order, recorded } = harness();
    const report = await service.report(OFFICE, Q, actor, GuardianRole.Auditor);

    expect(order.at(-1)).toBe('record');
    expect(order).toEqual(
      expect.arrayContaining([
        `realm ${OFFICE}`,
        `scope ${OFFICE}`,
        'guardian',
      ]),
    );
    expect(recorded).toEqual([
      {
        actorSubject: 'sub-1',
        actorUsername: 'r.okafor',
        sourceAddr: '10.4.0.12',
        item: 'readiness-report',
        periodFrom: new Date(NOW - 7 * 86_400_000),
        periodTo: new Date(NOW),
        realmId: OFFICE,
        narrativeId: null,
      },
    ]);
    expect(report.narrative).toBeNull();
    expect(report).toMatchObject({
      id: 'report-1',
      generatedAt: AT.toISOString(),
      profile: { id: 'au-ism' },
      marking: 'OFFICIAL: Sensitive',
      deployment: 'Northern Command',
      preparedBy: { username: 'r.okafor', role: GuardianRole.Auditor },
      scope: { all: false },
    });
    expect(report.scope.exclusions).toContainEqual({
      what: 'Realm field',
      why: 'Outside the selected scope: this report covers one realm.',
    });
  });

  it('reads every active realm for every realm, recorded with none named', async () => {
    const { service, inventory, recorded, agentPlans } = harness();
    const report = await service.report(null, Q, actor, GuardianRole.Admin);

    expect(inventory.scope.mock.calls.map((c) => c[0])).toEqual([
      OFFICE,
      FIELD,
    ]);
    // Every realm's report carries every realm's sections, not one realm's.
    expect(agentPlans.narrative).toHaveBeenCalledWith(null, true);
    expect(recorded[0]).toMatchObject({ realmId: null });
    expect(report.scope).toMatchObject({ all: true });
    expect(report.scope.realms.map((r) => r.name)).toEqual(['office', 'field']);
  });

  it('lists every TLS endpoint and certificate, or only those of who made them', async () => {
    const all = harness();
    await all.service.report(OFFICE, Q, actor, GuardianRole.Auditor, {
      pki: 'all',
    });
    expect(all.endpoints.list).toHaveBeenCalledWith(null);
    expect(all.pki.certificates).toHaveBeenCalledWith(null);

    // A caller that names nothing shows nobody's (R3 B-4).
    const unnamed = harness();
    await unnamed.service.report(OFFICE, Q, actor, GuardianRole.Auditor);
    expect(unnamed.endpoints.list).not.toHaveBeenCalled();
    expect(unnamed.pki.certificates).not.toHaveBeenCalled();

    // A manager's, whatever their realms: what they made, and nothing else.
    const mine = harness();
    await mine.service.report(OFFICE, Q, actor, GuardianRole.Manager, {
      includeGlobal: false,
      pki: { madeBy: 'sub-1' },
    });
    expect(mine.endpoints.list).toHaveBeenCalledWith('sub-1');
    expect(mine.pki.certificates).toHaveBeenCalledWith('sub-1');

    // A scoped manager who is an auditor too: everyone's, beside their realms (R2E-5).
    const audits = harness();
    await audits.service.report(OFFICE, Q, actor, GuardianRole.Manager, {
      includeGlobal: false,
      pki: 'all',
    });
    expect(audits.endpoints.list).toHaveBeenCalledWith(null);
    expect(audits.pki.certificates).toHaveBeenCalledWith(null);

    // A service account bound to some realms reads neither.
    const bound = harness();
    await bound.service.report(OFFICE, Q, actor, null, {
      includeGlobal: false,
      pki: 'none',
    });
    expect(bound.endpoints.list).not.toHaveBeenCalled();
    expect(bound.pki.certificates).not.toHaveBeenCalled();
  });

  it('carries the AI agent’s newest sections for the same report, and its record names them', async () => {
    const { service, recorded, agentPlans } = harness();
    const written: NarrativeView = {
      id: 'narrative-1',
      realmId: OFFICE,
      writtenAt: '2026-12-08T06:02:00.000Z',
      basedOn: '2026-12-08T06:00:00.000Z',
      summary: 'Readiness rose from 49% to 55%.',
      changes: 'Hybrid groups on the office gateways.',
      risks: 'The file share’s RSA key transport.',
      recommendations: 'Upgrade the file share to 4.2.',
      writtenBy: 'agent-r.okafor',
      changedSince: 3,
    };
    agentPlans.narrative.mockResolvedValueOnce(written);
    const report = await service.report(OFFICE, Q, actor, GuardianRole.Admin);

    // The realm is read once, by the report: the sections ask it nothing more.
    expect(agentPlans.narrative).toHaveBeenCalledWith(OFFICE, true);
    expect(recorded[0]).toMatchObject({ narrativeId: 'narrative-1' });
    expect(report.narrative).toEqual({ ...written, realmId: undefined });
    expect(report.narrative).not.toHaveProperty('realmId');
  });

  it('carries no agent sections when asked for the computed report alone, and its record names none', async () => {
    const { service, recorded, agentPlans } = harness();
    agentPlans.narrative.mockResolvedValue({
      id: 'narrative-1',
    } as NarrativeView);
    const one = await service.report(OFFICE, Q, actor, GuardianRole.Admin, {
      narrative: false,
    });
    const all = await service.report(null, Q, actor, GuardianRole.Admin, {
      narrative: false,
    });

    expect(agentPlans.narrative).not.toHaveBeenCalled();
    expect(recorded.map((r) => r.narrativeId)).toEqual([null, null]);
    expect(one.narrative).toBeNull();
    expect(all.narrative).toBeNull();
  });

  it('records nothing for a realm that is not one', async () => {
    const { service, order } = harness();
    await expect(
      service.report(FIELD.replace('bb', 'cc'), Q, actor, null),
    ).rejects.toThrow(NotFoundException);
    expect(order).not.toContain('record');
  });

  it('sends no report when its record fails', async () => {
    const { service } = harness({ recordFails: true });
    await expect(
      service.report(OFFICE, Q, actor, GuardianRole.Auditor),
    ).rejects.toThrow('database went away');
  });
});
