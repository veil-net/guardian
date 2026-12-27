import { ForbiddenException } from '@nestjs/common';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { DefenceController } from './defence.controller';
import { buildDefenceOverview, type DefenceService } from './defence.service';

describe('buildDefenceOverview', () => {
  const now = new Date('2026-12-27T12:00:00.000Z');

  it('maps active-defense policies and correlates 24h catches without exposing raw capability bits', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-1',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'SSH tarpit',
          targetKey: 'anchor1',
          targetNodeId: 'n-1',
          spec: {
            id: 'tp-1',
            dstPrefix: '10.20.0.1/32',
            portMin: 2222,
            portMax: 2222,
            mode: 'trickle',
            trickleIntervalMs: 2500,
          },
          notAfter: new Date('2026-12-27T12:20:00.000Z'),
          createdAt: new Date('2026-12-27T11:20:00.000Z'),
        },
        {
          id: 'p-2',
          realmId: 'r-office',
          kind: 'canary',
          name: 'SMB canary',
          targetKey: 'anchor1',
          targetNodeId: 'n-1',
          spec: {
            rules: [
              {
                id: 'cn-1',
                dstPrefix: '10.20.0.250/32',
                portMin: 445,
                action: 'blackhole',
                autoQuarantine: true,
                autoQuarantineTtlSec: 3600,
              },
            ],
          },
          notAfter: null,
          createdAt: new Date('2026-12-26T00:00:00.000Z'),
        },
      ],
      [
        {
          id: 'n-1',
          realmId: 'r-office',
          name: 'gateway-1',
          address: '10.20.0.1',
          defense: true,
        },
      ],
      [
        {
          id: 42,
          realmId: 'r-office',
          nodeId: 'n-1',
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '198.51.100.7',
          destination: '10.20.0.1:2222',
          ruleId: 'tp-1',
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 43,
          realmId: 'r-office',
          nodeId: 'n-1',
          stage: 'policy',
          reason: 'dns-canary',
          sourceAddress: '10.20.0.9',
          destination: '10.20.0.250:53',
          ruleId: 'cn-1',
          count: 2,
          startTime: new Date('2026-12-27T11:58:00.000Z'),
        },
        {
          id: 44,
          realmId: 'r-office',
          nodeId: 'n-1',
          stage: 'host_defense',
          reason: 'host-mirage',
          sourceAddress: '192.168.1.99',
          destination: '192.168.1.250:80',
          ruleId: null,
          count: 1,
          startTime: new Date('2026-12-27T11:59:00.000Z'),
        },
      ],
      now,
    );

    expect(out.bindings).toHaveLength(2);
    expect(out.bindings[0]).toMatchObject({
      id: 'p-1',
      nodeName: 'gateway-1',
      status: 'expiring',
      notAfter: '2026-12-27T12:20:00.000Z',
      ttlLabel: 'Ends in 20m',
      catches24h: 3,
    });
    expect(out.bindings[1]).toMatchObject({
      id: 'p-2',
      status: 'active',
      notAfter: null,
      ttlLabel: 'Persistent',
      catches24h: 2,
    });
    expect(JSON.stringify(out)).not.toMatch(/CAPABILITY_/);
    expect(out.catches[0]).toMatchObject({
      mechanism: 'tarpit',
      severity: 'high',
      sourceAddr: '198.51.100.7',
    });
    expect(out.catches[1]).toMatchObject({
      mechanism: 'canary',
      severity: 'critical',
    });
    expect(out.catches[2]).toMatchObject({
      mechanism: 'mirage',
      severity: 'high',
    });
  });

  it('scopes fallback ruleId matching per realm and keeps newest collision', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-new',
          realmId: 'r-a',
          kind: 'tarpit',
          name: 'Newest A',
          targetKey: 'a1',
          targetNodeId: 'n-a',
          spec: { id: 'shared-id' },
          notAfter: null,
          createdAt: new Date('2026-12-27T11:00:00.000Z'),
        },
        {
          id: 'p-old',
          realmId: 'r-a',
          kind: 'mirage',
          name: 'Older A',
          targetKey: 'a1',
          targetNodeId: 'n-a',
          spec: { id: 'shared-id' },
          notAfter: null,
          createdAt: new Date('2026-12-27T10:00:00.000Z'),
        },
      ],
      [
        { id: 'n-a', realmId: 'r-a', name: 'a', address: null, defense: true },
        { id: 'n-b', realmId: 'r-b', name: 'b', address: null, defense: true },
      ],
      [
        {
          id: 1,
          realmId: 'r-a',
          nodeId: 'n-a',
          stage: 'host_defense',
          reason: null,
          sourceAddress: '10.0.0.1',
          destination: '10.0.0.2',
          ruleId: 'shared-id',
          count: 1,
          startTime: new Date('2026-12-27T11:30:00.000Z'),
        },
        {
          id: 2,
          realmId: 'r-b',
          nodeId: 'n-b',
          stage: 'host_defense',
          reason: null,
          sourceAddress: '10.1.0.1',
          destination: '10.1.0.2',
          ruleId: 'shared-id',
          count: 1,
          startTime: new Date('2026-12-27T11:31:00.000Z'),
        },
      ],
      now,
    );

    expect(out.catches[0].mechanism).toBe('tarpit');
    expect(out.catches[1].mechanism).toBe('host-defense');
  });

  it('refuses node-scoped guardian-user in DefenceController', async () => {
    const realmAccess = {
      isUserOnly: () => true,
      readableRealmIds: jest.fn(),
    } as unknown as RealmAccessService;
    const defence = { overview: jest.fn() } as unknown as DefenceService;
    const controller = new DefenceController(defence, realmAccess);

    await expect(
      controller.overview({ subject: 'u-1', roles: [GuardianRole.User] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
