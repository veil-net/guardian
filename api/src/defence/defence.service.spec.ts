import { ForbiddenException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { requestPipe } from '../common/dto';
import { DefenceController } from './defence.controller';
import {
  ListDefenceCatchesQueryDto,
  ListDefenceProtectionsQueryDto,
} from './defence.dto';
import {
  ACTIVE_DEFENSE_POLICY_REASONS,
  buildDefenceBindings,
  buildDefenceOverview,
  DefenceService,
} from './defence.service';

function makeQueuedDb(results: readonly unknown[]) {
  const queue = [...results];
  return {
    select: () => {
      const obj = {
        from: () => obj,
        where: () => obj,
        orderBy: () => obj,
        limit: () => obj,
        groupBy: () => obj,
        then: (
          resolve: (v: unknown) => unknown,
          reject?: (e: unknown) => unknown,
        ) => {
          const next = queue.length > 0 ? queue.shift() : [];
          return next instanceof Error ? reject?.(next) : resolve(next);
        },
      };
      return obj;
    },
  };
}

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
        },
      ],
      [
        {
          id: 42,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: 'anchor1',
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '198.51.100.7',
          destination: '10.20.0.1:2222',
          ruleId: 'tp-1',
          probeDetail: 'SSH-2.0-OpenSSH_8.9 banner trickle',
          payloadSample: 'SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6',
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 43,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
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
          peer: null,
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
      source: 'guardian',
      managed: true,
      status: 'expiring',
      notAfter: '2026-12-27T12:20:00.000Z',
      ttlLabel: 'Ends in 20m',
      catches24h: 3,
    });
    expect(out.bindings[1]).toMatchObject({
      id: 'p-2',
      source: 'guardian',
      managed: true,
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
      stage: 'policy',
      reason: 'tarpit',
      ruleId: 'tp-1',
      count: 3,
      probeDetail: 'SSH-2.0-OpenSSH_8.9 banner trickle',
      payloadSample: 'SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6',
    });
    expect(out.catches[1]).toMatchObject({
      mechanism: 'canary',
      severity: 'critical',
      stage: 'policy',
      reason: 'canary',
      ruleId: 'cn-1',
      count: 2,
      probeDetail: null,
      payloadSample: null,
    });
    expect(out.catches[2]).toMatchObject({
      mechanism: 'mirage',
      severity: 'high',
      proto: '—',
    });
    expect(out.totalCatches24h).toBe(6);
    expect(out.catchesByNode24h).toEqual({ 'n-1': 3, 'n-2': 3 });
  });

  it('aggregates catches24h for realm-wide bindings and sums rolled-up hit counts', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-rw',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'c1', dstPrefix: '10.20.0.250/32' }] },
          notAfter: null,
          createdAt: new Date('2026-12-26T00:00:00.000Z'),
        },
      ],
      [{ id: 'n-1', realmId: 'r-office', name: 'gateway-1' }],
      [
        {
          id: 99,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.8',
          destination: '10.20.0.250:445',
          ruleId: 'c1',
          count: 15,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings[0]?.catches24h).toBe(15);
    expect(out.totalCatches24h).toBe(15);
    expect(out.catchesByNode24h).toEqual({ 'n-1': 15 });
    expect(out.catches[0]?.proto).toBe('—');
  });

  it('attributes matched ruleId refusals only to their owning binding without double-counting realm-wide', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-realm',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'c-realm', dstPrefix: '10.20.0.250/32' }] },
          notAfter: null,
          createdAt: new Date('2026-12-26T00:00:00.000Z'),
        },
        {
          id: 'p-node',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Node canary',
          targetKey: 'anchor1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'c-node', dstPrefix: '10.20.0.251/32' }] },
          notAfter: null,
          createdAt: new Date('2026-12-26T01:00:00.000Z'),
        },
      ],
      [{ id: 'n-1', realmId: 'r-office', name: 'gateway-1' }],
      [
        {
          id: 100,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.8',
          destination: '10.20.0.251:445',
          ruleId: 'c-node',
          count: 5,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-realm')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-node')?.catches24h).toBe(5);
    expect(out.totalCatches24h).toBe(5);
  });

  it('prevents cross-mechanism, cross-node canary, and host_defense ruleId collisions', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-tp-new',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'New tarpit',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { id: 'edge-1' },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-mir-old',
          realmId: 'r-office',
          kind: 'mirage',
          name: 'Old mirage',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { id: 'edge-1' },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
        {
          id: 'p-can-n1',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Canary n1',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-can-n2',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Canary n2',
          targetKey: 'a2',
          targetNodeId: 'n-2',
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 201,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: 'a1',
          stage: 'policy',
          reason: 'mirage',
          sourceAddress: '10.20.0.8',
          destination: '10.20.0.99:80',
          ruleId: 'edge-1',
          count: 4,
          startTime: new Date('2026-12-27T11:50:00.000Z'),
        },
        {
          id: 202,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.9',
          destination: '10.20.0.250:445',
          ruleId: 'smb-decoy',
          count: 3,
          startTime: new Date('2026-12-27T11:51:00.000Z'),
        },
        {
          id: 203,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'host_defense',
          reason: 'host-canary',
          sourceAddress: '192.168.1.9',
          destination: '192.168.1.250:445',
          ruleId: 'smb-decoy',
          count: 7,
          startTime: new Date('2026-12-27T11:52:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-tp-new')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-mir-old')?.catches24h).toBe(4);
    expect(out.bindings.find((b) => b.id === 'p-can-n1')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-n2')?.catches24h).toBe(3);
    expect(out.catchesByNode24h['n-1']).toBe(7);
    expect(out.catchesByNode24h['n-2']).toBe(7);
    expect(out.totalCatches24h).toBe(14);
  });

  it('attributes redirect-fallback-tarpit (with or without ruleId) to redirect policy by suspect peer', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-red',
          realmId: 'r-office',
          kind: 'redirect',
          name: 'SSH redirect',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { id: 'red-1', fallback: 'tarpit' },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-tp',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'Colliding tarpit',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { id: 'red-1' },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 301,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: 'a1',
          stage: 'policy',
          reason: 'redirect-fallback-tarpit',
          sourceAddress: '10.20.0.12',
          destination: '10.20.0.1:22',
          ruleId: 'red-1',
          count: 5,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 302,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: 'a1',
          stage: 'policy',
          reason: 'redirect-fallback-tarpit',
          sourceAddress: '10.20.0.13',
          destination: '10.20.0.1:22',
          ruleId: null,
          count: 2,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-red')?.catches24h).toBe(7);
    expect(out.bindings.find((b) => b.id === 'p-tp')?.catches24h).toBe(0);
    expect(out.catches[0]).toMatchObject({
      mechanism: 'tarpit',
      severity: 'high',
    });
    expect(out.totalCatches24h).toBe(7);
  });

  it('scopes non-canary active-defense ruleIds per suspect peer', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-tp-n2',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'Tarpit n2',
          targetKey: 'a2',
          targetNodeId: 'n-2',
          spec: { id: 'edge-1' },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-tp-n1',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'Tarpit n1',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { id: 'edge-1' },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
        { id: 'n-3', realmId: 'r-office', name: 'gw-3' },
      ],
      [
        {
          id: 401,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: 'a1',
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '10.20.0.15',
          destination: '10.20.0.1:22',
          ruleId: 'edge-1',
          count: 4,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 402,
          realmId: 'r-office',
          nodeId: 'n-3',
          peer: 'a3',
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '10.20.0.16',
          destination: '10.20.0.3:22',
          ruleId: 'edge-1',
          count: 2,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-tp-n1')?.catches24h).toBe(4);
    expect(out.bindings.find((b) => b.id === 'p-tp-n2')?.catches24h).toBe(0);
    expect(out.totalCatches24h).toBe(6);
  });

  it('prevents deleted-node canary from shadowing realm-wide canary and covers fallback/override', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-can-dead',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Orphaned node canary',
          targetKey: 'dead-anchor',
          targetNodeId: null,
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T03:00:00.000Z'),
        },
        {
          id: 'p-can-rw',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm-wide canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-can-n1',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Node override canary',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 501,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.19',
          destination: '10.20.0.250:445',
          ruleId: 'smb-decoy',
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 502,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.20',
          destination: '10.20.0.250:445',
          ruleId: 'smb-decoy',
          count: 6,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-can-dead')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-rw')?.catches24h).toBe(3);
    expect(out.bindings.find((b) => b.id === 'p-can-n1')?.catches24h).toBe(6);
  });

  it('does not leak unmatched non-null ruleIds into unrelated fallback buckets', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-can-n2',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Canary n2',
          targetKey: 'a2',
          targetNodeId: 'n-2',
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-can-n1',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Canary n1',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'http-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-can-rw',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'db-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 601,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.25',
          destination: '10.20.0.250:445',
          ruleId: 'smb-decoy',
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 602,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.26',
          destination: '10.20.0.250:3306',
          ruleId: 'unknown-rule',
          count: 2,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-can-n2')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-n1')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-rw')?.catches24h).toBe(0);
    expect(out.totalCatches24h).toBe(5);
  });

  it('routes null-ruleId canary policy refusals to node binding first and realm-wide only when no node binding exists, skipping deleted-node rows', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-can-dead',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Deleted node canary',
          targetKey: 'dead-anchor',
          targetNodeId: null,
          spec: { rules: [{ id: 'smb-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T03:00:00.000Z'),
        },
        {
          id: 'p-can-rw',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'db-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T02:00:00.000Z'),
        },
        {
          id: 'p-can-n1',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Node canary',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'http-decoy' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 650,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.30',
          destination: '10.20.0.250:445',
          ruleId: null,
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 651,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.31',
          destination: '10.20.0.251:445',
          ruleId: null,
          count: 2,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-can-dead')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-n1')?.catches24h).toBe(3);
    expect(out.bindings.find((b) => b.id === 'p-can-rw')?.catches24h).toBe(2);
    expect(out.totalCatches24h).toBe(5);
  });

  it('aggregates SQL count rows in DefenceService.overview', async () => {
    const policyRows = [
      {
        id: 'p-red',
        realmId: 'r-office',
        kind: 'redirect',
        name: 'SSH redirect',
        targetKey: 'a1',
        targetNodeId: 'n-1',
        spec: { id: 'red-1', fallback: 'tarpit' },
        notAfter: null,
        createdAt: new Date('2026-12-27T02:00:00.000Z'),
      },
      {
        id: 'p-tp-n2',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'Tarpit n2',
        targetKey: 'a2',
        targetNodeId: 'n-2',
        spec: { id: 'edge-1' },
        notAfter: null,
        createdAt: new Date('2026-12-27T02:00:00.000Z'),
      },
      {
        id: 'p-tp-n1',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'Tarpit n1',
        targetKey: 'a1',
        targetNodeId: 'n-1',
        spec: { id: 'edge-1' },
        notAfter: null,
        createdAt: new Date('2026-12-27T01:00:00.000Z'),
      },
      {
        id: 'p-can-rw',
        realmId: 'r-office',
        kind: 'canary',
        name: 'Realm canary',
        targetKey: '',
        targetNodeId: null,
        spec: { rules: [{ id: 'smb-decoy' }] },
        notAfter: null,
        createdAt: new Date('2026-12-27T01:00:00.000Z'),
      },
    ];
    const nodeRows = [
      { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
      { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
    ];
    const refusalRows = [
      {
        id: 701,
        realmId: 'r-office',
        nodeId: 'n-2',
        peer: 'a1',
        stage: 'policy',
        reason: 'redirect-fallback-tarpit',
        sourceAddress: '10.20.0.10',
        destination: '10.20.0.1:22',
        ruleId: 'red-1',
        count: 4,
        startTime: new Date('2026-12-27T11:50:00.000Z'),
      },
    ];
    const countRows = [
      {
        realmId: 'r-office',
        nodeId: 'n-2',
        peer: 'a1',
        stage: 'policy',
        reason: 'redirect-fallback-tarpit',
        ruleId: 'red-1',
        count: '4',
      },
      {
        realmId: 'r-office',
        nodeId: 'n-2',
        peer: 'a1',
        stage: 'policy',
        reason: 'tarpit',
        ruleId: 'edge-1',
        count: '3',
      },
      {
        realmId: 'r-office',
        nodeId: 'n-2',
        peer: null,
        stage: 'policy',
        reason: 'canary',
        ruleId: 'smb-decoy',
        count: '2',
      },
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: null,
        stage: 'host_defense',
        reason: 'host-canary',
        ruleId: 'smb-decoy',
        count: '5',
      },
    ];

    const db = makeQueuedDb([policyRows, nodeRows, refusalRows, countRows, []]);
    const service = new DefenceService(db as never);
    const out = await service.overview(['r-office']);

    expect(out.bindings.find((b) => b.id === 'p-red')?.catches24h).toBe(4);
    expect(out.bindings.find((b) => b.id === 'p-tp-n1')?.catches24h).toBe(3);
    expect(out.bindings.find((b) => b.id === 'p-tp-n2')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-rw')?.catches24h).toBe(2);
    expect(out.catchesByNode24h).toEqual({ 'n-1': 5, 'n-2': 9 });
    expect(out.totalCatches24h).toBe(14);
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
        { id: 'n-a', realmId: 'r-a', name: 'a' },
        { id: 'n-b', realmId: 'r-b', name: 'b' },
      ],
      [
        {
          id: 1,
          realmId: 'r-a',
          nodeId: 'n-a',
          peer: null,
          stage: 'policy',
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
          peer: null,
          stage: 'policy',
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
    await expect(
      controller.protections(
        { subject: 'u-1', roles: [GuardianRole.User] },
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('discovers CLI host-defense bindings from refusal_records and derives mechanism from reason without double counting', () => {
    const out = buildDefenceOverview(
      [
        {
          id: 'p-can-n1',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Guardian canary',
          targetKey: 'a1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'shared-id' }] },
          notAfter: null,
          createdAt: new Date('2026-12-27T01:00:00.000Z'),
        },
      ],
      [
        { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
        { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
      ],
      [
        {
          id: 1,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'host_defense',
          reason: 'host-canary',
          sourceAddress: '192.168.1.10',
          destination: '192.168.1.250:445',
          ruleId: 'shared-id',
          count: 4,
          startTime: new Date('2026-12-27T11:00:00.000Z'),
        },
        {
          id: 2,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'host_defense',
          reason: 'host-tarpit',
          sourceAddress: '192.168.1.11',
          destination: '192.168.1.5:22',
          ruleId: 'cli-ssh-tarpit',
          count: 3,
          startTime: new Date('2026-12-27T11:10:00.000Z'),
        },
        {
          id: 3,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'host_defense',
          reason: 'host-mirage',
          sourceAddress: '192.168.1.12',
          destination: '192.168.1.200:80',
          ruleId: 'cli-mirage-1',
          count: 2,
          startTime: new Date('2026-12-27T11:20:00.000Z'),
        },
        {
          id: 4,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'host_defense',
          reason: 'host-redirect',
          sourceAddress: '192.168.1.13',
          destination: '192.168.1.50:22',
          ruleId: 'cli-redir-1',
          count: 1,
          startTime: new Date('2026-12-27T11:30:00.000Z'),
        },
        {
          id: 5,
          realmId: 'r-office',
          nodeId: 'n-2',
          peer: null,
          stage: 'host_defense',
          reason: 'something-else',
          sourceAddress: '192.168.1.14',
          destination: '192.168.1.60:9000',
          ruleId: 'cli-other',
          count: 5,
          startTime: new Date('2026-12-27T11:40:00.000Z'),
        },
      ],
      now,
    );

    const guardian = out.bindings.find((b) => b.id === 'p-can-n1')!;
    expect(guardian.source).toBe('guardian');
    expect(guardian.managed).toBe(true);
    expect(guardian.catches24h).toBe(0);

    const cli = out.bindings.filter((b) => b.source === 'cli');
    expect(cli).toHaveLength(5);
    expect(cli.find((b) => b.bindingId === 'shared-id')).toMatchObject({
      kind: 'canary',
      managed: false,
      target: '192.168.1.250:445',
      catches24h: 4,
      lastSeenAt: '2026-12-27T11:00:00.000Z',
    });
    expect(cli.find((b) => b.bindingId === 'cli-ssh-tarpit')?.kind).toBe(
      'tarpit',
    );
    expect(cli.find((b) => b.bindingId === 'cli-mirage-1')?.kind).toBe(
      'mirage',
    );
    expect(cli.find((b) => b.bindingId === 'cli-redir-1')?.kind).toBe(
      'redirect',
    );
    expect(cli.find((b) => b.bindingId === 'cli-other')?.kind).toBe(
      'host-defense',
    );

    const cliSum = cli.reduce((s, b) => s + b.catches24h, 0);
    expect(cliSum).toBe(15);
    expect(out.totalCatches24h).toBe(15);
    expect(out.catchesByNode24h).toEqual({ 'n-1': 7, 'n-2': 8 });
  });

  it('surfaces live Prometheus host-defense bindings beyond observed refusal records and paginates/filters protections()', async () => {
    const policyRows = [
      {
        id: 'p-1',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'SSH tarpit',
        targetKey: 'a1',
        targetNodeId: 'n-1',
        spec: { id: 'tp-1', dstPrefix: '10.20.0.1/32', portMin: 22 },
        notAfter: null,
        createdAt: new Date('2026-12-27T01:00:00.000Z'),
      },
    ];
    const nodeRows = [
      { id: 'n-1', realmId: 'r-office', name: 'gw-1' },
      { id: 'n-2', realmId: 'r-office', name: 'gw-2' },
    ];
    const countRows = [
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: null,
        stage: 'host_defense',
        reason: 'host-canary',
        ruleId: 'cli-can-1',
        count: '6',
        destination: '192.168.1.250:445',
        lastSeenAt: new Date('2026-12-27T11:50:00.000Z'),
      },
    ];
    const makeDb = () => makeQueuedDb([policyRows, nodeRows, countRows, []]);
    const prometheus = {
      configured: () => true,
      instant: jest.fn().mockResolvedValue([
        {
          labels: {
            __name__: 'anchor_host_defense_bindings',
            guardian_node: 'n-1',
          },
          value: 3,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_active_connections',
            guardian_node: 'n-1',
          },
          value: 4,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_bindings',
            guardian_node: 'n-2',
          },
          value: 2,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_hits_total',
            guardian_node: 'n-2',
          },
          value: 0,
        },
      ]),
    };

    const newService = () =>
      new DefenceService(makeDb() as never, prometheus as never);
    const page1 = await newService().protections(['r-office'], {
      page: 1,
      pageSize: 2,
      sort: 'catches_desc',
    });

    expect(page1.counts).toEqual({ all: 4, guardian: 1, cli: 3 });
    expect(page1.total).toBe(4);
    expect(page1.items).toHaveLength(2);
    expect(page1.items[0]).toMatchObject({
      source: 'cli',
      bindingId: 'cli-can-1',
      catches24h: 6,
    });
    expect(page1.hostDefenseByNode['n-1']).toEqual({
      bindings: 3,
      activeConnections: 4,
      hitsTotal: 0,
    });
    expect(page1.hostDefenseByNode['n-2']).toEqual({
      bindings: 2,
      activeConnections: 0,
      hitsTotal: 0,
    });

    const filteredCli = await newService().protections(['r-office'], {
      source: 'cli',
      node: 'n-2',
    });
    expect(filteredCli.total).toBe(1);
    expect(filteredCli.items[0]).toMatchObject({
      id: 'cli-live:n-2',
      source: 'cli',
      cliBindingCount: 2,
      catches24h: 0,
    });

    const filteredQ = await newService().protections(['r-office'], {
      q: 'additional',
    });
    expect(filteredQ.total).toBe(1);
    expect(filteredQ.items[0]).toMatchObject({
      id: 'cli-live:n-1',
      cliBindingCount: 2,
    });

    // Degrades gracefully when Prometheus throws.
    prometheus.instant.mockRejectedValueOnce(new Error('prometheus down'));
    const degraded = await newService().protections(['r-office'], {});
    expect(degraded.counts).toEqual({ all: 2, guardian: 1, cli: 1 });
    expect(degraded.hostDefenseByNode).toEqual({});
  });

  it('sums multiple Prometheus host-defense series per node', async () => {
    const nodes = [{ id: 'n-1', realmId: 'r-office', name: 'gw-1' }];
    const queuedDb = makeQueuedDb([[], nodes, [], []]);
    const prometheus = {
      configured: () => true,
      instant: jest.fn().mockResolvedValue([
        {
          labels: {
            __name__: 'anchor_host_defense_bindings',
            guardian_node: 'n-1',
          },
          value: 1,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_bindings',
            guardian_node: 'n-1',
          },
          value: 2,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_active_connections',
            guardian_node: 'n-1',
          },
          value: 3,
        },
        {
          labels: {
            __name__: 'anchor_host_defense_active_connections',
            guardian_node: 'n-1',
          },
          value: 4,
        },
      ]),
    };
    const svc = new DefenceService(queuedDb as never, prometheus as never);
    const out = await svc.protections(['r-office'], {});
    expect(out.hostDefenseByNode['n-1']).toEqual({
      bindings: 3,
      activeConnections: 7,
      hitsTotal: 0,
    });
  });

  it('auto-discovers CLI overlay active-defense, canary, and DNS canary policies, deduplicates Guardian rows, attributes catches once, and scopes by realm', async () => {
    const nowMs = Date.now();
    const futureNanos = BigInt(nowMs + 2 * 3_600_000) * 1_000_000n;
    const pastNanos = BigInt(nowMs - 60_000) * 1_000_000n;
    const sinceNanos = BigInt(nowMs - 3_600_000) * 1_000_000n;
    const ANCHOR_GW1 = `anchor${'a'.repeat(51)}a`;
    const ANCHOR_WS2 = `anchor${'b'.repeat(51)}q`;
    const ANCHOR_OFFLINE = `anchor${'c'.repeat(51)}a`;

    const guardianPolicies = [
      {
        id: 'p-guardian-tp',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'Guardian tarpit',
        targetKey: 'anchor-guardian-dup',
        targetNodeId: 'n-1',
        spec: { id: 'g-tp', dstPrefix: '10.20.0.1/32', portMin: 22 },
        notAfter: null,
        createdAt: new Date(nowMs - 3_600_000),
      },
    ];
    const nodeRows = [
      {
        id: 'n-1',
        realmId: 'r-office',
        name: 'gw-1',
        anchorId: ANCHOR_GW1,
      },
      {
        id: 'n-2',
        realmId: 'r-office',
        name: 'ws-ops-02',
        anchorId: ANCHOR_WS2,
      },
    ];
    const countRows = [
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: ANCHOR_WS2,
        stage: 'policy',
        reason: 'tarpit',
        ruleId: 'cli-tp-1',
        count: '3',
        destination: '10.20.0.2:22',
        lastSeenAt: new Date(nowMs - 10_000),
      },
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: ANCHOR_WS2,
        stage: 'policy',
        reason: 'dns-canary',
        ruleId: 'secret.corp.internal',
        count: '2',
        destination: 'secret.corp.internal',
        lastSeenAt: new Date(nowMs - 5_000),
      },
      // Hit on Guardian-owned DNS canary policy — must NOT create a spurious cli-obs row.
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: 'anchor-guardian-dns',
        stage: 'policy',
        reason: 'dns-canary',
        ruleId: 'g.internal',
        count: '5',
        destination: 'g.internal',
        lastSeenAt: new Date(nowMs - 4_000),
      },
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: ANCHOR_OFFLINE,
        stage: 'policy',
        reason: 'freeze-egress',
        ruleId: 'obs-freeze',
        count: '4',
        destination: 'Egress frozen',
        lastSeenAt: new Date(nowMs - 30_000),
      },
    ];
    const dnsPolicyRows = [
      {
        realmId: 'r-office',
        targetKey: 'anchor-guardian-dns',
        spec: { records: [{ name: 'g.internal', canary: true }] },
      },
    ];

    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_GW1,
            issuer: 'cli-issuer-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'cli-can-1',
                  dstPrefix: '10.20.0.9/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                  banner: '',
                  autoQuarantine: true,
                  autoQuarantineTtlSec: 1800,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({
        entries: [
          // Duplicate of Guardian policy — must be skipped.
          {
            suspect: 'anchor-guardian-dup',
            issuer: 'guardian-admin',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: futureNanos,
            policy: {
              id: 'g-tp',
              dstPrefix: '10.20.0.1/32',
              portMin: 22,
              portMax: 22,
              windowSize: 16,
              banner: '',
              trickleIntervalMs: 1000,
              mode: 3,
              jitterPct: 10,
            },
          },
          // CLI-published tarpit — must be discovered.
          {
            suspect: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: futureNanos,
            policy: {
              id: 'cli-tp-1',
              dstPrefix: '10.20.0.2/32',
              portMin: 22,
              portMax: 22,
              windowSize: 16,
              banner: 'SSH-2.0',
              trickleIntervalMs: 2000,
              mode: 3,
              jitterPct: 0,
            },
          },
          // Expired wire entry — must be ignored.
          {
            suspect: 'anchor-expired',
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: pastNanos,
            policy: {
              id: 'exp-1',
              dstPrefix: '10.20.0.3/32',
              portMin: 22,
              portMax: 22,
              windowSize: 16,
              banner: '',
              trickleIntervalMs: 1000,
              mode: 1,
              jitterPct: 0,
            },
          },
        ],
      }),
      listMirages: jest.fn().mockResolvedValue({
        entries: [
          {
            suspect: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: futureNanos,
            policy: {
              id: 'cli-mir-1',
              prefixes: ['10.20.9.0/24'],
              ports: [22, 443],
              banners: [],
              densityPct: 50,
              personaMix: 1,
              respondIcmp: false,
              simulateGateway: false,
              jitterRtt: false,
              dnsZone: '',
            },
          },
        ],
      }),
      listFreezeEgresses: jest.fn().mockResolvedValue({
        entries: [
          {
            suspect: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: futureNanos,
            policy: {
              id: 'cli-frz-1',
              reason: 'incident-99',
              sendIcmp: true,
              allowPrefixes: [],
            },
          },
        ],
      }),
      listRedirects: jest.fn().mockResolvedValue({
        entries: [
          {
            suspect: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: futureNanos,
            policy: {
              id: 'cli-red-1',
              rules: [
                {
                  id: 'r-1',
                  dstPrefix: '10.20.0.0/24',
                  proto: 6,
                  portMin: 80,
                  portMax: 80,
                  honeypotAddr: '10.20.0.99',
                  honeypotPort: 8080,
                  fallback: 1,
                },
              ],
            },
          },
        ],
      }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          // Guardian DNS policy — deduplicated.
          {
            target: 'anchor-guardian-dns',
            issuer: 'guardian-admin',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'g-dns',
              records: [
                {
                  name: 'g.internal',
                  target: ANCHOR_GW1,
                  ttl: 60,
                  canary: true,
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
              splitZones: [],
              sinkholes: [],
            },
          },
          // CLI DNS canary targeting caller ANCHOR_WS2 (answered by n-1) — discovered.
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'dns-c-1',
              records: [
                {
                  name: 'secret.corp.internal',
                  target: ANCHOR_GW1,
                  ttl: 60,
                  canary: true,
                  autoQuarantine: true,
                  autoQuarantineTtlSec: 600,
                },
              ],
              splitZones: [],
              sinkholes: [],
            },
          },
        ],
      }),
    };

    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };

    // Order of DB queries when readableRealms is provided and adminNodes is set:
    // policyRows, nodeRows, countRows, dnsPolicyRows (refusalRows is resolved immediately for includeCatches=false)
    const makeDb = () =>
      makeQueuedDb([guardianPolicies, nodeRows, countRows, dnsPolicyRows]);

    const svc = new DefenceService(
      makeDb() as never,
      undefined,
      adminNodes as never,
    );
    const out = await svc.protections(['r-office'], { pageSize: 50 });

    // RBAC: only queried readable realm.
    expect(adminNodes.adminNodeFor).toHaveBeenCalledTimes(1);
    expect(adminNodes.adminNodeFor).toHaveBeenCalledWith('r-office');

    // 1 Guardian + 6 live CLI wire + 1 unmatched offline observation = 8 total.
    expect(out.counts).toEqual({ all: 8, guardian: 1, cli: 7 });

    const byId = new Map(out.items.map((b) => [b.id, b]));
    // Guardian row kept; duplicate wire tarpit & Guardian DNS skipped; expired skipped.
    expect(byId.has('p-guardian-tp')).toBe(true);
    expect(byId.has('cli-wire:r-office:tarpit:anchor-guardian-dup')).toBe(
      false,
    );
    expect(byId.has('cli-wire:r-office:dns-canary:anchor-guardian-dns')).toBe(
      false,
    );
    expect(byId.has('cli-wire:r-office:tarpit:anchor-expired')).toBe(false);

    // Discovered CLI tarpit resolved nodeId/nodeName, exact CLI commands, finite TTL, and catches.
    expect(byId.get(`cli-wire:r-office:tarpit:${ANCHOR_WS2}`)).toMatchObject({
      source: 'cli',
      managed: false,
      cliScope: 'overlay',
      nodeId: 'n-2',
      nodeName: 'ws-ops-02',
      cliInspectCmd: 'conflux active-defense -kind tarpit',
      cliRemoveCmd: `conflux active-defense -delete -kind tarpit -suspect ${ANCHOR_WS2}`,
      catches24h: 3,
    });
    expect(
      byId.get(`cli-wire:r-office:tarpit:${ANCHOR_WS2}`)?.notAfter,
    ).toBeTruthy();

    // Discovered CLI canary, mirage, freeze-egress, redirect, and DNS canary.
    expect(byId.get(`cli-wire:r-office:canary:${ANCHOR_GW1}`)).toMatchObject({
      cliScope: 'overlay',
      cliInspectCmd: 'conflux canary',
      cliRemoveCmd: `conflux canary -delete -target ${ANCHOR_GW1}`,
      notAfter: null,
    });
    expect(byId.get(`cli-wire:r-office:mirage:${ANCHOR_WS2}`)).toMatchObject({
      cliInspectCmd: 'conflux active-defense -kind mirage',
      cliRemoveCmd: `conflux active-defense -delete -kind mirage -suspect ${ANCHOR_WS2}`,
    });
    expect(
      byId.get(`cli-wire:r-office:freeze-egress:${ANCHOR_WS2}`),
    ).toMatchObject({
      cliInspectCmd: 'conflux active-defense -kind freeze-egress',
      cliRemoveCmd: `conflux active-defense -delete -kind freeze-egress -suspect ${ANCHOR_WS2}`,
    });
    expect(byId.get(`cli-wire:r-office:redirect:${ANCHOR_WS2}`)).toMatchObject({
      cliInspectCmd: 'conflux active-defense -kind redirect',
      cliRemoveCmd: `conflux active-defense -delete -kind redirect -suspect ${ANCHOR_WS2}`,
    });
    expect(
      byId.get(`cli-wire:r-office:dns-canary:${ANCHOR_WS2}`),
    ).toMatchObject({
      kind: 'canary',
      cliScope: 'overlay',
      nodeId: 'n-2',
      nodeName: 'ws-ops-02',
      cliInspectCmd: 'conflux dns',
      cliRemoveCmd: `conflux dns -delete -target ${ANCHOR_WS2}`,
      target: 'secret.corp.internal',
      catches24h: 2,
    });
    // Guardian-owned DNS canary hit must NOT produce a cli-obs row.
    expect(
      out.items.some(
        (b) => b.id.startsWith('cli-obs:') && b.bindingId === 'g.internal',
      ),
    ).toBe(false);

    // Offline/unmatched stage='policy' hit surfaced as CLI fallback binding.
    const obsFreeze = out.items.find(
      (b) => b.bindingId === 'obs-freeze' && b.source === 'cli',
    );
    expect(obsFreeze).toMatchObject({
      cliScope: 'overlay',
      kind: 'freeze-egress',
      catches24h: 4,
      ttlLabel: 'Observed via CLI',
      cliInspectCmd: 'conflux active-defense -kind freeze-egress',
      cliRemoveCmd: `conflux active-defense -delete -kind freeze-egress -suspect ${ANCHOR_OFFLINE}`,
    });

    // Zero double-counting across CLI bindings: 3 (tarpit) + 2 (dns-canary) + 4 (obs-freeze) = 9.
    const totalBindingCatches = out.items.reduce((s, b) => s + b.catches24h, 0);
    expect(totalBindingCatches).toBe(9);
  });

  it('orders specific wire targets ahead of realm-wide entries and omits delete cmd on observed-only canary rows', async () => {
    const nowMs = Date.now();
    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          // Realm-wide comes first from anchord store ordering.
          {
            target: '',
            issuer: 'cli-op-1',
            sinceUnixNanos: BigInt(nowMs - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'smb-decoy',
                  dstPrefix: '10.20.0.1/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                  banner: '',
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
            },
          },
          // Node-specific entry must win n-1's hit over realm-wide.
          {
            target: 'anchor-gw-1',
            issuer: 'cli-op-1',
            sinceUnixNanos: BigInt(nowMs - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'smb-decoy',
                  dstPrefix: '10.20.0.1/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                  banner: '',
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const adminNodes = { adminNodeFor: jest.fn(() => client) };
    const nodeRows = [
      { id: 'n-1', realmId: 'r-office', name: 'gw-1', anchorId: 'anchor-gw-1' },
    ];
    const countRows = [
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: 'anchor-attacker',
        stage: 'policy',
        reason: 'canary',
        ruleId: 'smb-decoy',
        count: '2',
        destination: '10.20.0.1:445',
        lastSeenAt: new Date(nowMs - 10_000),
      },
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: 'anchor-caller-1',
        stage: 'policy',
        reason: 'dns-canary',
        ruleId: 'unmatched-dns',
        count: '3',
        destination: 'trap.internal',
        lastSeenAt: new Date(nowMs - 5_000),
      },
    ];
    const makeDb = () => makeQueuedDb([[], nodeRows, countRows, []]);
    const svc = new DefenceService(
      makeDb() as never,
      undefined,
      adminNodes as never,
    );
    const out = await svc.protections(['r-office'], {});
    const byId = new Map(out.items.map((b) => [b.id, b]));
    expect(byId.get('cli-wire:r-office:canary:anchor-gw-1')?.catches24h).toBe(
      2,
    );
    expect(byId.get('cli-wire:r-office:canary:realm')?.catches24h).toBe(0);
    const obsDns = out.items.find((b) => b.bindingId === 'unmatched-dns');
    expect(obsDns?.cliInspectCmd).toBe('conflux dns');
    expect(obsDns?.cliRemoveCmd).toBeUndefined();
  });

  it('fails closed on wire dns-canary entries when Guardian DNS ownership query fails', async () => {
    const nowMs = Date.now();
    const client = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: 'anchor-gw-1',
            issuer: 'guardian-admin',
            sinceUnixNanos: BigInt(nowMs - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'g-dns',
              records: [
                {
                  name: 'g.internal',
                  target: 'anchor-gw-1',
                  ttl: 60,
                  canary: true,
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
              splitZones: [],
              sinkholes: [],
            },
          },
        ],
      }),
    };
    const adminNodes = { adminNodeFor: jest.fn(() => client) };
    const makeDb = () =>
      makeQueuedDb([[], [], [], new Error('dns query failed')]);
    const svc = new DefenceService(
      makeDb() as never,
      undefined,
      adminNodes as never,
    );
    const out = await svc.protections(['r-office'], {});
    expect(out.items).toEqual([]);
  });

  it('degrades gracefully when admin node wire RPCs reject', async () => {
    const failingClient = {
      listCanaries: jest.fn().mockRejectedValue(new Error('rpc down')),
      listTarpits: jest.fn().mockRejectedValue(new Error('rpc down')),
      listMirages: jest.fn().mockRejectedValue(new Error('rpc down')),
      listFreezeEgresses: jest.fn().mockRejectedValue(new Error('rpc down')),
      listRedirects: jest.fn().mockRejectedValue(new Error('rpc down')),
      listDnsPolicies: jest.fn().mockRejectedValue(new Error('rpc down')),
    };
    const adminNodes = {
      adminNodeFor: jest.fn(() => failingClient),
    };
    const makeDb = () => makeQueuedDb([[], [], [], []]);

    const svc = new DefenceService(
      makeDb() as never,
      undefined,
      adminNodes as never,
    );
    const out = await svc.protections(['r-office'], {});
    expect(out.items).toEqual([]);
    expect(out.total).toBe(0);
  });

  it('omits cliRemoveCmd when untrusted ruleId or targetKey fails validation', () => {
    const out = buildDefenceOverview(
      [],
      [{ id: 'n-1', realmId: 'r-office', name: 'gw-1' }],
      [
        {
          id: 1,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'host_defense',
          reason: 'host-canary',
          sourceAddress: '10.0.0.1',
          destination: '10.0.0.2:22',
          ruleId: 'bad; id',
          count: 1,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 2,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: 'bad$(whoami)',
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '10.0.0.1',
          destination: '10.0.0.2:22',
          ruleId: 'tp-cli',
          count: 1,
          startTime: new Date('2026-12-27T11:56:00.000Z'),
        },
      ],
      new Date('2026-12-27T12:00:00.000Z'),
    );

    const hostBinding = out.bindings.find((b) => b.cliScope === 'host');
    expect(hostBinding?.cliInspectCmd).toBe('conflux host-defense');
    expect(hostBinding?.cliRemoveCmd).toBeUndefined();

    const overlayBinding = out.bindings.find((b) => b.cliScope === 'overlay');
    expect(overlayBinding?.cliInspectCmd).toBe(
      'conflux active-defense -kind tarpit',
    );
    expect(overlayBinding?.cliRemoveCmd).toBeUndefined();

    // canary and dns-canary wire entries with invalid non-empty targetKey never fall back to realm-wide -delete.
    const invalidTargetBindings = buildDefenceBindings(
      [],
      [],
      {
        byPolicyId: new Map(),
        byScopeAndKind: new Map(),
        byNode: new Map(),
        cliBindings: [],
        unmatchedPolicyCatches: [],
        total: 0,
      },
      new Date('2026-12-27T12:00:00.000Z'),
      {},
      [
        {
          realmId: 'r-office',
          kind: 'canary',
          wireKind: 'canary',
          targetKey: 'bad; id',
          issuer: 'cli-op',
          since: new Date('2026-12-27T12:00:00.000Z'),
          notAfter: null,
          spec: { rules: [] },
          ruleIds: ['cn-bad'],
        },
        {
          realmId: 'r-office',
          kind: 'canary',
          wireKind: 'dns-canary',
          targetKey: 'bad; id',
          issuer: 'cli-op',
          since: new Date('2026-12-27T12:00:00.000Z'),
          notAfter: null,
          spec: { id: 'dns-bad' },
          ruleIds: ['trap.internal'],
        },
      ],
    );
    const badCanary = invalidTargetBindings.find(
      (b) => b.id === 'cli-wire:r-office:canary:bad; id',
    );
    expect(badCanary?.cliInspectCmd).toBe('conflux canary');
    expect(badCanary?.cliRemoveCmd).toBeUndefined();
    const badDnsCanary = invalidTargetBindings.find(
      (b) => b.id === 'cli-wire:r-office:dns-canary:bad; id',
    );
    expect(badDnsCanary?.cliInspectCmd).toBe('conflux dns');
    expect(badDnsCanary?.cliRemoveCmd).toBeUndefined();
  });

  it('fixes dns-canary attribution, realm-wide wire stealing, fail-closed cli-obs, non-canary DNS specs, p.id in ruleIds, and inactive canary nodeName', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_CALLER = `anchor${'d'.repeat(51)}a`;
    const ANCHOR_PEER = `anchor${'e'.repeat(51)}q`;

    // 1. dns-canary must NOT attribute to an L3/L4 kind:'canary' policy (with or without ruleId).
    const l3CanaryPolicy = {
      id: 'p-l3-canary',
      realmId: 'r-office',
      kind: 'canary' as const,
      name: 'L3 canary',
      targetKey: '',
      targetNodeId: null,
      spec: { rules: [{ id: 'cn-1', dstPrefix: '10.20.0.250/32' }] },
      notAfter: null,
      createdAt: new Date('2026-12-27T11:00:00.000Z'),
    };
    const dnsVsL3 = buildDefenceOverview(
      [l3CanaryPolicy],
      [
        {
          id: 'n-1',
          realmId: 'r-office',
          name: 'gw-1',
          anchorId: ANCHOR_CALLER,
        },
      ],
      [
        {
          id: 10,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'dns-canary',
          sourceAddress: '10.20.0.9',
          destination: 'secret.corp',
          ruleId: 'cn-1',
          count: 4,
          startTime: now,
        },
        {
          id: 11,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'dns-canary',
          sourceAddress: '10.20.0.9',
          destination: 'secret2.corp',
          ruleId: null,
          count: 2,
          startTime: now,
        },
      ],
      now,
    );
    expect(
      dnsVsL3.bindings.find((b) => b.id === 'p-l3-canary')?.catches24h,
    ).toBe(0);

    // 2. Realm-wide CLI dns-canary wire entry must NOT steal hits from a Guardian-owned DNS policy.
    const stealCheck = buildDefenceBindings(
      [],
      [
        {
          id: 'n-1',
          realmId: 'r-office',
          name: 'gw-1',
          anchorId: ANCHOR_CALLER,
        },
      ],
      {
        byPolicyId: new Map(),
        byScopeAndKind: new Map(),
        byNode: new Map([['n-1', 5]]),
        cliBindings: [],
        unmatchedPolicyCatches: [
          {
            realmId: 'r-office',
            mechanism: 'canary',
            nodeId: 'n-1',
            peer: ANCHOR_PEER,
            ruleId: 'g.internal',
            reason: 'dns-canary',
            destination: 'g.internal',
            lastSeenAtMs: now.getTime(),
            catches24h: 5,
          },
        ],
        total: 5,
      },
      now,
      {},
      [
        {
          realmId: 'r-office',
          kind: 'canary',
          wireKind: 'dns-canary',
          targetKey: '',
          issuer: 'cli-op',
          since: now,
          notAfter: null,
          spec: { id: 'cli-dns' },
          ruleIds: [],
        },
      ],
      new Set([`r-office:dns-canary:${ANCHOR_PEER.toLowerCase()}`]),
    );
    expect(
      stealCheck.find((b) => b.id === 'cli-wire:r-office:dns-canary:realm')
        ?.catches24h,
    ).toBe(0);

    // 3. cli-obs suppresses dns-canary when dnsOwnershipKnown === false.
    const unknownOwnershipDb = makeQueuedDb([
      [],
      [],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'secret.corp',
          count: '3',
          destination: 'secret.corp',
          lastSeenAt: now,
        },
      ],
      new Error('dns ownership query failed'),
    ]);
    const emptyAdminNodes = {
      adminNodeFor: jest.fn(() => ({
        listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
        listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
        listMirages: jest.fn().mockResolvedValue({ entries: [] }),
        listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
        listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
        listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
      })),
    };
    const unknownSvc = new DefenceService(
      unknownOwnershipDb as never,
      undefined,
      emptyAdminNodes as never,
    );
    const unknownOut = await unknownSvc.protections(['r-office'], {});
    expect(unknownOut.items).toEqual([]);

    // 4. Non-canary Guardian DNS policy (no canary records/sinkholes) does NOT suppress CLI dns-canary,
    //    and dnsPolicyRows are queried even when !adminNodes.
    const nonCanaryDnsQueue = [
      [],
      [],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'cli-secret.corp',
          count: '2',
          destination: 'cli-secret.corp',
          lastSeenAt: now,
        },
      ],
      [
        {
          realmId: 'r-office',
          targetKey: ANCHOR_PEER,
          spec: {
            records: [{ name: 'plain.internal', canary: false }],
            sinkholes: [{ id: 'sh-1', domain: 'ads.test', canary: false }],
          },
        },
      ],
    ];
    const nonCanaryDb = makeQueuedDb(nonCanaryDnsQueue);
    const noAdminSvc = new DefenceService(nonCanaryDb as never);
    const noAdminOut = await noAdminSvc.protections(['r-office'], {});
    expect(
      noAdminOut.items.some((b) => b.bindingId === 'cli-secret.corp'),
    ).toBe(true);

    // 5. mapWireEntries dns-canary ruleIds must NOT include p.id (matching a non-canary policy id must not steal its hit).
    const dnsWireClient = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_PEER,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 10_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'shared-policy-id',
              records: [
                {
                  name: 'trap.internal',
                  target: ANCHOR_CALLER,
                  ttl: 60,
                  canary: true,
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
              splitZones: [],
              sinkholes: [],
            },
          },
        ],
      }),
    };
    const dnsRuleQueue = [
      [],
      [],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'shared-policy-id',
          count: '7',
          destination: 'shared-policy-id',
          lastSeenAt: now,
        },
      ],
      [],
    ];
    const dnsRuleDb = makeQueuedDb(dnsRuleQueue);
    const dnsRuleSvc = new DefenceService(dnsRuleDb as never, undefined, {
      adminNodeFor: jest.fn(() => dnsWireClient),
    } as never);
    const dnsRuleOut = await dnsRuleSvc.protections(['r-office'], {});
    expect(
      dnsRuleOut.items.find(
        (b) => b.id === `cli-wire:r-office:dns-canary:${ANCHOR_PEER}`,
      )?.catches24h,
    ).toBe(0);

    // 6. cli-obs non-DNS canary falls back nodeName to u.nodeId.slice(0, 12) when targetNode is inactive/missing.
    const inactiveCanary = buildDefenceOverview(
      [],
      [],
      [
        {
          id: 99,
          realmId: 'r-office',
          nodeId: 'deleted-node-abcdef',
          peer: ANCHOR_PEER,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.5',
          destination: '10.20.0.250:445',
          ruleId: 'cn-dead',
          count: 1,
          startTime: now,
        },
      ],
      now,
    );
    const deadCanaryBinding = inactiveCanary.bindings.find(
      (b) => b.bindingId === 'cn-dead',
    );
    expect(deadCanaryBinding?.nodeName).toBe('deleted-node');
  });

  it('serves lightweight GET /defence/catches with RBAC, realm/node filters, and zero Prometheus or gRPC calls', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const row = {
      id: 77,
      realmId: '00000000-0000-4000-8000-0000000000aa',
      nodeId: '00000000-0000-4000-8000-000000000001',
      nodeName: 'gw-1',
      peer: null,
      stage: 'policy',
      reason: 'tarpit',
      sourceAddress: '198.51.100.5',
      destination: '10.20.0.1:22',
      ruleId: 'tp-1',
      count: 3,
      startTime: now,
    };
    const leftJoin = jest.fn().mockReturnThis();
    const where = jest.fn().mockReturnThis();
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockResolvedValue([row]);
    const from = jest.fn().mockReturnValue({ leftJoin, where, orderBy, limit });
    const select = jest.fn().mockReturnValue({ from });
    const prometheus = {
      configured: jest.fn(() => true),
      instant: jest.fn(),
    };
    const adminNodes = {
      adminNodeFor: jest.fn(),
    };
    const svc = new DefenceService(
      { select } as never,
      prometheus as never,
      adminNodes as never,
    );

    const beforeMs = Date.now();
    const out = await svc.catches(['00000000-0000-4000-8000-0000000000aa'], {
      realm: '00000000-0000-4000-8000-0000000000aa',
      node: '00000000-0000-4000-8000-000000000001',
      limit: 25,
    });
    const afterMs = Date.now();
    expect(out.catches).toHaveLength(1);
    expect(out.catches[0]).toMatchObject({
      id: 'cat-77',
      nodeName: 'gw-1',
      mechanism: 'tarpit',
      severity: 'high',
      sourceAddr: '198.51.100.5',
      dst: '10.20.0.1:22',
    });
    expect(leftJoin).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledWith(25);
    expect(prometheus.instant).not.toHaveBeenCalled();
    expect(adminNodes.adminNodeFor).not.toHaveBeenCalled();

    const dialect = new PgDialect();
    const whereQuery = dialect.sqlToQuery(
      (where.mock.calls as unknown[][])[0]?.[0] as SQL,
    );
    const reasonPlaceholders = ACTIVE_DEFENSE_POLICY_REASONS.map(
      (_, i) => `$${i + 4}`,
    ).join(', ');
    const realmParamIdx = ACTIVE_DEFENSE_POLICY_REASONS.length + 4;
    const nodeParamIdx = realmParamIdx + 1;
    expect(whereQuery.sql).toBe(
      `("refusal_records"."start_time" >= $1 and ("refusal_records"."stage" = $2 or ("refusal_records"."stage" = $3 and "refusal_records"."reason" in (${reasonPlaceholders}))) and "refusal_records"."realm_id" in ($${realmParamIdx}) and "refusal_records"."node_id" = $${nodeParamIdx})`,
    );
    const sinceMs = Date.parse(whereQuery.params[0] as string);
    expect(sinceMs).toBeGreaterThanOrEqual(beforeMs - 86_400_000);
    expect(sinceMs).toBeLessThanOrEqual(afterMs - 86_400_000);
    expect(whereQuery.params).toEqual([
      whereQuery.params[0],
      'host_defense',
      'policy',
      ...ACTIVE_DEFENSE_POLICY_REASONS,
      '00000000-0000-4000-8000-0000000000aa',
      '00000000-0000-4000-8000-000000000001',
    ]);

    // Empty readableRealms short-circuits with zero DB queries.
    select.mockClear();
    expect(await svc.catches([], {})).toEqual({ catches: [] });
    expect(select).not.toHaveBeenCalled();

    // Unreadable realm filter short-circuits with empty catches and zero DB queries.
    select.mockClear();
    const emptyOut = await svc.catches(
      ['00000000-0000-4000-8000-0000000000aa'],
      { realm: '00000000-0000-4000-8000-0000000000bb' },
    );
    expect(emptyOut).toEqual({ catches: [] });
    expect(select).not.toHaveBeenCalled();

    // Controller refuses guardian-user with 403.
    const realmAccess = {
      isUserOnly: jest.fn(() => true),
      readableRealmIds: jest.fn(),
    } as unknown as RealmAccessService;
    const ctrl = new DefenceController(svc, realmAccess);
    await expect(
      ctrl.catches(
        {
          subject: 'u-1',
          username: 'alice',
          roles: [GuardianRole.User],
          clientId: 'guardian-console',
          scopes: [],
          realmScope: 'specific',
        },
        {},
      ),
    ).rejects.toThrow(ForbiddenException);

    // Positive control: Manager and Auditor forward readableRealmIds to svc.catches().
    const catchesSpy = jest
      .spyOn(svc, 'catches')
      .mockResolvedValue({ catches: [] });
    const managerAccess = {
      isUserOnly: jest.fn(() => false),
      readableRealmIds: jest
        .fn()
        .mockResolvedValue(['00000000-0000-4000-8000-0000000000aa']),
    } as unknown as RealmAccessService;
    const mgrCtrl = new DefenceController(svc, managerAccess);
    await mgrCtrl.catches(
      {
        subject: 'u-mgr',
        username: 'mgr',
        roles: [GuardianRole.Manager],
        clientId: 'guardian-console',
        scopes: [],
        realmScope: 'specific',
      },
      { limit: 15 },
    );
    expect(catchesSpy).toHaveBeenLastCalledWith(
      ['00000000-0000-4000-8000-0000000000aa'],
      { limit: 15 },
    );
    await mgrCtrl.catches(
      {
        subject: 'u-aud',
        username: 'aud',
        roles: [GuardianRole.Auditor],
        clientId: 'guardian-console',
        scopes: [],
        realmScope: 'all',
      },
      { limit: 20 },
    );
    expect(catchesSpy).toHaveBeenLastCalledWith(
      ['00000000-0000-4000-8000-0000000000aa'],
      { limit: 20 },
    );
    catchesSpy.mockRestore();
  });

  it('forwards WIRE_LIST_TIMEOUT_MS to admin list* RPCs, sorts ties deterministically by id, validates DTOs, and scopes unreadable realm on protections()', async () => {
    const client = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const tiedPolicies = [
      {
        id: 'p-b',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'Same title',
        targetKey: `anchor${'b'.repeat(51)}q`,
        targetNodeId: 'n-1',
        spec: { id: 'tp-b' },
        notAfter: null,
        createdAt: new Date('2026-12-27T11:00:00.000Z'),
      },
      {
        id: 'p-a',
        realmId: 'r-office',
        kind: 'tarpit',
        name: 'Same title',
        targetKey: `anchor${'a'.repeat(51)}a`,
        targetNodeId: 'n-1',
        spec: { id: 'tp-a' },
        notAfter: null,
        createdAt: new Date('2026-12-27T11:00:00.000Z'),
      },
    ];
    const db = makeQueuedDb([tiedPolicies, [], [], []]);
    const svc = new DefenceService(db as never, undefined, {
      adminNodeFor: jest.fn(() => client),
    } as never);

    const out = await svc.protections(['r-office'], { sort: 'catches_desc' });
    expect(out.items.map((i) => i.id)).toEqual(['p-a', 'p-b']);
    for (const fn of Object.values(client)) {
      expect(fn).toHaveBeenCalledWith(3_000);
    }

    // Scoped manager asking for an unreadable realm receives empty page.
    const unreadable = await svc.protections(['r-office'], {
      realm: 'r-other',
    });
    expect(unreadable.items).toEqual([]);
    expect(unreadable.total).toBe(0);

    // DTO validation via requestPipe().
    const pipe = requestPipe();
    await expect(
      pipe.transform(
        { realm: 'all', page: '1', pageSize: '20', sort: 'catches_desc' },
        { type: 'query', metatype: ListDefenceProtectionsQueryDto },
      ),
    ).resolves.toMatchObject({ realm: 'all', page: 1, pageSize: 20 });
    await expect(
      pipe.transform(
        { pageSize: '500' },
        { type: 'query', metatype: ListDefenceProtectionsQueryDto },
      ),
    ).rejects.toThrow();
    await expect(
      pipe.transform(
        { limit: '50', realm: 'all' },
        { type: 'query', metatype: ListDefenceCatchesQueryDto },
      ),
    ).resolves.toMatchObject({ limit: 50, realm: 'all' });
    await expect(
      pipe.transform(
        { limit: '0' },
        { type: 'query', metatype: ListDefenceCatchesQueryDto },
      ),
    ).rejects.toThrow();
  });

  it('separates active and host defence layers with layerCounts computed before filters and counts scoped to the requested layer', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const policies = [
      {
        id: 'p-tp',
        realmId: 'r-office',
        kind: 'tarpit' as const,
        name: 'Guardian tarpit',
        targetKey: `anchor${'a'.repeat(51)}a`,
        targetNodeId: 'n-1',
        spec: { id: 'tp-g', dstPrefix: '10.20.0.1/32', portMin: 22 },
        notAfter: null,
        createdAt: new Date('2026-12-27T11:00:00.000Z'),
      },
    ];
    const nodeRows = [
      {
        id: 'n-1',
        realmId: 'r-office',
        name: 'gw-1',
        anchorId: `anchor${'a'.repeat(51)}a`,
      },
    ];
    const countRows = [
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: `anchor${'b'.repeat(51)}q`,
        stage: 'policy',
        reason: 'freeze-egress',
        ruleId: 'cli-frz',
        count: '2',
        destination: 'Egress frozen',
        lastSeenAt: now,
      },
      {
        realmId: 'r-office',
        nodeId: 'n-1',
        peer: null,
        stage: 'host_defense',
        reason: 'host-canary',
        ruleId: 'hd-1',
        count: '5',
        destination: '192.168.1.250:445',
        lastSeenAt: now,
      },
    ];
    const prometheus = {
      configured: () => true,
      instant: jest.fn().mockResolvedValue([
        {
          labels: {
            __name__: 'anchor_host_defense_bindings',
            guardian_node: 'n-1',
          },
          value: 2,
        },
      ]),
    };

    const makeSvc = () =>
      new DefenceService(
        makeQueuedDb([policies, nodeRows, countRows, []]) as never,
        prometheus as never,
      );

    // Filter to host layer + narrow search query; layerCounts stays across all realm bindings.
    const hostPage = await makeSvc().protections(['r-office'], {
      layer: 'host',
      q: 'hd-1',
    });
    expect(hostPage.layerCounts).toEqual({ active: 2, host: 2 });
    expect(hostPage.counts).toEqual({ all: 1, guardian: 0, cli: 1 });
    expect(hostPage.items.map((i) => i.id)).toEqual(['cli:n-1:hd-1']);
    expect(hostPage.items[0]?.layer).toBe('host');

    // Filter to active layer; counts reflect active layer only (1 guardian + 1 cli overlay).
    const activePage = await makeSvc().protections(['r-office'], {
      layer: 'active',
    });
    expect(activePage.layerCounts).toEqual({ active: 2, host: 2 });
    expect(activePage.counts).toEqual({ all: 2, guardian: 1, cli: 1 });
    expect(activePage.items.every((i) => i.layer === 'active')).toBe(true);

    // Empty scoped realms returns zeroed layerCounts.
    const emptyPage = await makeSvc().protections(['r-office'], {
      realm: 'r-other',
    });
    expect(emptyPage.layerCounts).toEqual({ active: 0, host: 0 });

    // DTO rejects invalid layer value.
    const pipe = requestPipe();
    await expect(
      pipe.transform(
        { layer: 'active' },
        { type: 'query', metatype: ListDefenceProtectionsQueryDto },
      ),
    ).resolves.toMatchObject({ layer: 'active' });
    await expect(
      pipe.transform(
        { layer: 'invalid-layer' },
        { type: 'query', metatype: ListDefenceProtectionsQueryDto },
      ),
    ).rejects.toThrow();
  });

  it('keeps CLI per-peer DNS canary catches with disjoint ruleIds when a Guardian realm-wide DNS canary coexists', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_CALLER = `anchor${'d'.repeat(51)}a`;
    const ANCHOR_WS2 = `anchor${'f'.repeat(51)}q`;

    const dnsWireClient = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 10_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'cli-dns-ws2',
              records: [
                {
                  name: 'cli-trap.internal',
                  target: ANCHOR_CALLER,
                  ttl: 60,
                  canary: true,
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
              splitZones: [],
              sinkholes: [],
            },
          },
        ],
      }),
    };

    const db = makeQueuedDb([
      [],
      [
        {
          id: 'n-ws2',
          realmId: 'r-office',
          name: 'ws-2',
          anchorId: ANCHOR_WS2,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_WS2,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'cli-trap.internal',
          count: '5',
          destination: 'cli-trap.internal',
          lastSeenAt: now,
        },
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_WS2,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'g-trap.internal',
          count: '3',
          destination: 'g-trap.internal',
          lastSeenAt: now,
        },
      ],
      [
        {
          realmId: 'r-office',
          targetKey: '',
          spec: {
            records: [{ name: 'g-trap.internal', canary: true }],
            sinkholes: [],
          },
        },
      ],
    ]);

    const svc = new DefenceService(db as never, undefined, {
      adminNodeFor: jest.fn(() => dnsWireClient),
    } as never);
    const out = await svc.protections(['r-office'], {});

    const cliWire = out.items.find(
      (b) => b.id === `cli-wire:r-office:dns-canary:${ANCHOR_WS2}`,
    );
    expect(cliWire?.catches24h).toBe(5);
    expect(
      out.items.some(
        (b) => b.id.startsWith('cli-obs:') && b.bindingId === 'g-trap.internal',
      ),
    ).toBe(false);
  });

  it('trims DNS sinkhole IDs in canaryDnsRuleIds and mapWireEntries so padded IDs match recordUnmatched', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_WS2 = `anchor${'f'.repeat(51)}q`;

    const dnsWireClient = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 10_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'cli-dns-ws2',
              records: [],
              splitZones: [],
              sinkholes: [
                {
                  id: 'trap-1',
                  domain: 'cli.internal',
                  action: 'nxdomain',
                  canary: true,
                },
              ],
            },
          },
        ],
      }),
    };

    const db = makeQueuedDb([
      [],
      [
        {
          id: 'n-ws2',
          realmId: 'r-office',
          name: 'ws-2',
          anchorId: ANCHOR_WS2,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_WS2,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: ' trap-1 ',
          count: '4',
          destination: 'g.internal',
          lastSeenAt: now,
        },
      ],
      [
        {
          realmId: 'r-office',
          targetKey: '',
          spec: {
            records: [],
            sinkholes: [
              {
                id: ' trap-1 ',
                domain: 'g.internal',
                action: 'nxdomain',
                canary: true,
              },
            ],
          },
        },
      ],
    ]);

    const svc = new DefenceService(db as never, undefined, {
      adminNodeFor: jest.fn(() => dnsWireClient),
    } as never);
    const out = await svc.protections(['r-office'], {});

    const cliWire = out.items.find(
      (b) => b.id === `cli-wire:r-office:dns-canary:${ANCHOR_WS2}`,
    );
    expect(cliWire?.catches24h).toBe(0);

    // Also verify mapWireEntries trims padded sinkhole IDs and drops whitespace-only IDs.
    const paddedWireClient = {
      ...dnsWireClient,
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 10_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'cli-dns-padded',
              records: [],
              splitZones: [],
              sinkholes: [
                {
                  id: '   ',
                  domain: 'blank.internal',
                  action: 'nxdomain',
                  canary: true,
                },
                {
                  id: ' cli-sh ',
                  domain: 'cli-padded.internal',
                  action: 'nxdomain',
                  canary: true,
                },
              ],
            },
          },
        ],
      }),
    };
    const dbPadded = makeQueuedDb([
      [],
      [
        {
          id: 'n-ws2',
          realmId: 'r-office',
          name: 'ws-2',
          anchorId: ANCHOR_WS2,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_WS2,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'cli-sh',
          count: '2',
          destination: 'cli-padded.internal',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const svcPadded = new DefenceService(dbPadded as never, undefined, {
      adminNodeFor: jest.fn(() => paddedWireClient),
    } as never);
    const outPadded = await svcPadded.protections(['r-office'], {});
    const paddedWire = outPadded.items.find(
      (b) => b.id === `cli-wire:r-office:dns-canary:${ANCHOR_WS2}`,
    );
    expect(paddedWire?.bindingId).toBe('cli-sh');
    expect(paddedWire?.catches24h).toBe(2);
  });

  it('adds id tie-breaker to catches(), short-circuits host_defense in mechanismOfRefusal(), and distinguishes realm vs unresolved node scope', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');

    // 1. catches() orderBy includes desc(refusalRecords.id) after desc(refusalRecords.startTime).
    const leftJoin = jest.fn().mockReturnThis();
    const where = jest.fn().mockReturnThis();
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockResolvedValue([]);
    const from = jest.fn().mockReturnValue({ leftJoin, where, orderBy, limit });
    const select = jest.fn().mockReturnValue({ from });
    const svc = new DefenceService({ select } as never);
    await svc.catches(null, { limit: 10 });
    expect(orderBy).toHaveBeenCalledTimes(1);
    const orderArgs = (orderBy.mock.calls as unknown[][])[0] ?? [];
    expect(orderArgs).toHaveLength(2);
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(orderArgs[0] as SQL).sql).toBe(
      '"refusal_records"."start_time" desc',
    );
    expect(dialect.sqlToQuery(orderArgs[1] as SQL).sql).toBe(
      '"refusal_records"."id" desc',
    );

    // 2. stage: 'host_defense' with reason: null and ruleId colliding with overlay tarpit stays 'host-defense'.
    const out = buildDefenceOverview(
      [
        {
          id: 'p-tp',
          realmId: 'r-office',
          kind: 'tarpit',
          name: 'Overlay tarpit',
          targetKey: 'dead-anchor-1234',
          targetNodeId: null,
          spec: { id: 'shared-id' },
          notAfter: null,
          createdAt: now,
        },
        {
          id: 'p-rw',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'cn-rw' }] },
          notAfter: null,
          createdAt: now,
        },
      ],
      [],
      [
        {
          id: 1,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'host_defense',
          reason: null,
          sourceAddress: '10.0.0.1',
          destination: '10.0.0.2:22',
          ruleId: 'shared-id',
          count: 1,
          startTime: now,
        },
      ],
      now,
      undefined,
      undefined,
      {},
      [
        {
          realmId: 'r-office',
          kind: 'tarpit',
          wireKind: 'tarpit',
          targetKey: 'missing-wire-anchor',
          issuer: 'cli-op',
          since: now,
          notAfter: null,
          spec: { id: 'tp-cli' },
          ruleIds: ['tp-cli'],
        },
      ],
    );

    expect(out.catches[0]?.mechanism).toBe('host-defense');

    // 3. scope distinguishes genuinely realm-wide vs per-node (even when target node is deleted/unresolved).
    const unresolvedGuardian = out.bindings.find((b) => b.id === 'p-tp');
    expect(unresolvedGuardian?.nodeId).toBe('');
    expect(unresolvedGuardian?.scope).toBe('node');

    const realmCanary = out.bindings.find((b) => b.id === 'p-rw');
    expect(realmCanary?.nodeId).toBe('');
    expect(realmCanary?.scope).toBe('realm');

    const unresolvedWire = out.bindings.find(
      (b) => b.id === 'cli-wire:r-office:tarpit:missing-wire-anchor',
    );
    expect(unresolvedWire?.nodeId).toBe('');
    expect(unresolvedWire?.scope).toBe('node');

    const hostBinding = out.bindings.find((b) => b.cliScope === 'host');
    expect(hostBinding?.scope).toBe('node');
  });

  it('adds id tie-breakers to loadState refusal queries and marks non-canary peerless cli-obs rows as node scope', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const dialect = new PgDialect();

    const selectCalls: unknown[] = [];
    const orderByCalls: unknown[][] = [];
    const select = jest.fn((projection?: unknown) => {
      selectCalls.push(projection);
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: (...args: unknown[]) => {
          orderByCalls.push(args);
          return chain;
        },
        limit: () => chain,
        groupBy: () => chain,
        then: (resolve: (v: unknown) => unknown) => resolve([]),
      };
      return chain;
    });

    const svc = new DefenceService({ select } as never);
    await svc.overview(['r-office']);

    // Query index 2 is refusalResult (.orderBy(startTime desc, id desc)).
    const refusalOrderArgs = orderByCalls[2] ?? [];
    expect(refusalOrderArgs).toHaveLength(2);
    expect(dialect.sqlToQuery(refusalOrderArgs[0] as SQL).sql).toBe(
      '"refusal_records"."start_time" desc',
    );
    expect(dialect.sqlToQuery(refusalOrderArgs[1] as SQL).sql).toBe(
      '"refusal_records"."id" desc',
    );

    // Query index 3 is countResult (array_agg destination ordered by start_time desc, id desc).
    const countProjection = selectCalls[3] as Record<string, SQL>;
    const destinationSql = dialect.sqlToQuery(countProjection.destination).sql;
    expect(destinationSql).toContain(
      'order by "refusal_records"."start_time" desc, "refusal_records"."id" desc',
    );

    // Non-canary cli-obs row with peer: null reports scope: 'node'.
    const db = makeQueuedDb([
      [],
      [{ id: 'n-1', realmId: 'r-office', name: 'gw-1', anchorId: 'anchor-1' }],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'tarpit',
          ruleId: 'tp-cli',
          count: '2',
          destination: '10.0.0.2:22',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const protSvc = new DefenceService(db as never);
    const out = await protSvc.protections(['r-office'], {});
    const cliObs = out.items.find((b) => b.id.startsWith('cli-obs:'));
    expect(cliObs?.scope).toBe('node');
  });

  it('prevents an empty dns-canary ruleIdSet from stealing non-null ruleId catches from another CLI entry', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_WS2 = `anchor${'b'.repeat(51)}q`;
    const sinceNanos = BigInt(now.getTime() - 3_600_000) * 1_000_000n;
    const client = {
      listCanaries: jest.fn().mockResolvedValue({ entries: [] }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'dns-per-peer',
              records: [],
              splitZones: [],
              sinkholes: [
                {
                  id: '   ',
                  domain: 'blank.internal',
                  action: 'nxdomain',
                  canary: true,
                },
              ],
            },
          },
          {
            target: '',
            issuer: 'cli-op-2',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              id: 'dns-realm',
              records: [],
              splitZones: [],
              sinkholes: [
                {
                  id: 'realm-sink',
                  domain: 'realm.internal',
                  action: 'nxdomain',
                  canary: true,
                },
              ],
            },
          },
        ],
      }),
    };
    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };
    const db = makeQueuedDb([
      [],
      [
        {
          id: 'n-ws2',
          realmId: 'r-office',
          name: 'ws-2',
          anchorId: ANCHOR_WS2,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_WS2,
          stage: 'policy',
          reason: 'dns-canary',
          ruleId: 'realm-sink',
          count: '5',
          destination: 'realm.internal',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const svc = new DefenceService(db as never, undefined, adminNodes as never);
    const out = await svc.protections(['r-office'], {});
    const perPeer = out.items.find(
      (b) => b.id === `cli-wire:r-office:dns-canary:${ANCHOR_WS2}`,
    );
    const realmWide = out.items.find(
      (b) => b.id === 'cli-wire:r-office:dns-canary:realm',
    );
    expect(perPeer?.catches24h).toBe(0);
    expect(realmWide?.catches24h).toBe(5);
  });

  it('requires matching ruleId for non-dns CLI wire entries when refusal carries a ruleId', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_WS2 = `anchor${'b'.repeat(51)}q`;
    const ANCHOR_SUSPECT = `anchor${'c'.repeat(51)}q`;
    const sinceNanos = BigInt(now.getTime() - 3_600_000) * 1_000_000n;
    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_WS2,
            issuer: 'cli-op-1',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: '',
                  dstPrefix: '10.0.0.2/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                  banner: '',
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
            },
          },
          {
            target: '',
            issuer: 'cli-op-2',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'realm-canary',
                  dstPrefix: '10.0.0.2/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                  banner: '',
                  autoQuarantine: false,
                  autoQuarantineTtlSec: 0,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({
        entries: [
          {
            suspect: ANCHOR_SUSPECT,
            issuer: 'cli-op-3',
            sinceUnixNanos: sinceNanos,
            notAfterUnixNanos: 0n,
            policy: {
              id: '',
              dstPrefix: '10.0.0.3/32',
              portMin: 22,
              portMax: 22,
              windowSize: 16,
              banner: '',
              trickleIntervalMs: 1000,
              mode: 3,
              jitterPct: 0,
            },
          },
        ],
      }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };
    const db = makeQueuedDb([
      [],
      [
        {
          id: 'n-ws2',
          realmId: 'r-office',
          name: 'ws-2',
          anchorId: ANCHOR_WS2,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_SUSPECT,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'realm-canary',
          count: '5',
          destination: '10.0.0.2:445',
          lastSeenAt: now,
        },
        {
          realmId: 'r-office',
          nodeId: 'n-ws2',
          peer: ANCHOR_SUSPECT,
          stage: 'policy',
          reason: 'tarpit',
          ruleId: 'old-tp',
          count: '4',
          destination: '10.0.0.3:22',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const svc = new DefenceService(db as never, undefined, adminNodes as never);
    const out = await svc.protections(['r-office'], {});
    const perPeer = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_WS2}`,
    );
    const realmWide = out.items.find(
      (b) => b.id === 'cli-wire:r-office:canary:realm',
    );
    const tarpit = out.items.find(
      (b) => b.id === `cli-wire:r-office:tarpit:${ANCHOR_SUSPECT}`,
    );
    expect(perPeer?.catches24h).toBe(0);
    expect(realmWide?.catches24h).toBe(5);
    expect(tarpit?.catches24h).toBe(0);
  });

  it('does not double-count ruleId:null canary refusals into both node-specific and realm-wide bindings', () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const out = buildDefenceOverview(
      [
        {
          id: 'p-node',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Node canary',
          targetKey: 'anchor-n1',
          targetNodeId: 'n-1',
          spec: { rules: [{ id: 'cn-node', dstPrefix: '10.20.0.250/32' }] },
          notAfter: null,
          createdAt: new Date('2026-12-26T00:00:00.000Z'),
        },
        {
          id: 'p-realm',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Realm canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ id: 'cn-realm', dstPrefix: '10.20.0.251/32' }] },
          notAfter: null,
          createdAt: new Date('2026-12-26T00:00:00.000Z'),
        },
      ],
      [
        {
          id: 'n-1',
          realmId: 'r-office',
          name: 'gateway-1',
          anchorId: 'anchor-n1',
        },
      ],
      [
        {
          id: 101,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          sourceAddress: '10.20.0.9',
          destination: '10.20.0.250:445',
          ruleId: null,
          count: 4,
          startTime: new Date('2026-12-27T11:58:00.000Z'),
        },
      ],
      now,
    );

    const nodeBinding = out.bindings.find((b) => b.id === 'p-node');
    const realmBinding = out.bindings.find((b) => b.id === 'p-realm');
    expect(nodeBinding?.catches24h).toBe(4);
    expect(realmBinding?.catches24h).toBe(0);
  });

  it('consumes unmatched cli-obs canary refusals for a live cli-wire canary targeting a revoked node', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_REVOKED = `anchor${'r'.repeat(51)}q`;
    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          {
            target: ANCHOR_REVOKED,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'cli-revoked-canary',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };
    const db = makeQueuedDb([
      [],
      // Active nodes list does NOT contain the revoked node.
      [],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-revoked',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'cli-revoked-canary',
          count: '7',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const svc = new DefenceService(db as never, undefined, adminNodes as never);
    const out = await svc.protections(['r-office'], {});
    const wire = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_REVOKED}`,
    );
    const dupObs = out.items.filter((b) => b.id.startsWith('cli-obs:'));
    expect(wire?.catches24h).toBe(7);
    expect(dupObs).toHaveLength(0);
  });

  it('never lets a revoked-node cli-wire canary steal catches from an active node sharing the same ruleId', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_REVOKED = `anchor${'r'.repeat(51)}q`;
    const ANCHOR_ACTIVE = `anchor${'a'.repeat(51)}q`;
    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          // Revoked node appears first in wire order, sharing ruleId 'shared-decoy'.
          {
            target: ANCHOR_REVOKED,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'shared-decoy',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
          {
            target: ANCHOR_ACTIVE,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'shared-decoy',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };
    const db = makeQueuedDb([
      [],
      // Active nodes list contains n-active (ANCHOR_ACTIVE) and n-other-active, NOT n-revoked.
      [
        {
          id: 'n-active',
          realmId: 'r-office',
          name: 'gw-active',
          anchorId: ANCHOR_ACTIVE,
        },
        {
          id: 'n-other-active',
          realmId: 'r-office',
          name: 'gw-other',
          anchorId: `anchor${'b'.repeat(51)}q`,
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-active',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'shared-decoy',
          count: '5',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
        {
          realmId: 'r-office',
          nodeId: 'n-other-active',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'shared-decoy',
          count: '3',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
        {
          realmId: 'r-office',
          nodeId: 'n-revoked',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'shared-decoy',
          count: '2',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const svc = new DefenceService(db as never, undefined, adminNodes as never);
    const out = await svc.protections(['r-office'], {});
    const activeWire = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_ACTIVE}`,
    );
    const revokedWire = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_REVOKED}`,
    );
    const otherActiveObs = out.items.find(
      (b) =>
        b.id ===
        `cli-obs:r-office:canary:anchor${'b'.repeat(51)}q:shared-decoy`,
    );
    expect(activeWire?.catches24h).toBe(5);
    expect(revokedWire?.catches24h).toBe(2);
    expect(otherActiveObs).toMatchObject({
      nodeId: 'n-other-active',
      catches24h: 3,
    });
  });

  it('isolates catches between revoked nodes sharing a ruleId and prevents realm-wide-before-revoked stealing', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_R1 = `anchor${'1'.repeat(51)}q`;
    const ANCHOR_R2 = `anchor${'2'.repeat(51)}q`;
    const client = {
      listCanaries: jest.fn().mockResolvedValue({
        entries: [
          // Realm-wide canary appears BEFORE revoked nodes sharing 'shared-decoy'.
          {
            target: '',
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'shared-decoy',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
          // Revoked node 1 appears before revoked node 2, has 0 hits.
          {
            target: ANCHOR_R1,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'shared-decoy',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
          {
            target: ANCHOR_R2,
            issuer: 'cli-op',
            sinceUnixNanos: BigInt(now.getTime() - 3_600_000) * 1_000_000n,
            notAfterUnixNanos: 0n,
            policy: {
              rules: [
                {
                  id: 'shared-decoy',
                  dstPrefix: '10.20.0.250/32',
                  proto: 6,
                  portMin: 445,
                  portMax: 445,
                  action: 1,
                },
              ],
            },
          },
        ],
      }),
      listTarpits: jest.fn().mockResolvedValue({ entries: [] }),
      listMirages: jest.fn().mockResolvedValue({ entries: [] }),
      listFreezeEgresses: jest.fn().mockResolvedValue({ entries: [] }),
      listRedirects: jest.fn().mockResolvedValue({ entries: [] }),
      listDnsPolicies: jest.fn().mockResolvedValue({ entries: [] }),
    };
    const adminNodes = {
      adminNodeFor: jest.fn((realmId: string) =>
        realmId === 'r-office' ? client : null,
      ),
    };
    const db = makeQueuedDb([
      [],
      [
        {
          id: 'n-revoked-1',
          realmId: 'r-office',
          name: 'gw-r1',
          anchorId: ANCHOR_R1,
          status: 'revoked',
        },
        {
          id: 'n-revoked-2',
          realmId: 'r-office',
          name: 'gw-r2',
          anchorId: ANCHOR_R2,
          status: 'revoked',
        },
        {
          id: 'n-active-other',
          realmId: 'r-office',
          name: 'gw-active-other',
          anchorId: `anchor${'3'.repeat(51)}q`,
          status: 'active',
        },
      ],
      [
        {
          realmId: 'r-office',
          nodeId: 'n-revoked-2',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'shared-decoy',
          count: '4',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
        {
          realmId: 'r-office',
          nodeId: 'n-active-other',
          peer: null,
          stage: 'policy',
          reason: 'canary',
          ruleId: 'shared-decoy',
          count: '3',
          destination: '10.20.0.250:445',
          lastSeenAt: now,
        },
      ],
      [],
    ]);
    const prometheus = {
      configured: () => true,
      instant: jest.fn().mockResolvedValue([]),
    };
    const svc = new DefenceService(
      db as never,
      prometheus as never,
      adminNodes as never,
    );
    const out = await svc.protections(['r-office'], {});
    const r1Wire = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_R1}`,
    );
    const r2Wire = out.items.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_R2}`,
    );
    const realmWire = out.items.find(
      (b) => b.id === 'cli-wire:r-office:canary:realm',
    );
    expect(r1Wire?.catches24h).toBe(0);
    expect(r2Wire?.catches24h).toBe(4);
    expect(realmWire?.catches24h).toBe(3);
    // Revoked nodes must NOT be passed to Prometheus host-defense metric queries.
    const promCalls = prometheus.instant.mock.calls as [string][];
    const promQuery = promCalls[0]?.[0];
    expect(promQuery).toContain('n-active-other');
    expect(promQuery).not.toContain('n-revoked-1');
    expect(promQuery).not.toContain('n-revoked-2');
  });

  it('exposes deduplicated ruleIds on Guardian policies and multi-rule cli-wire bindings, omitting when empty', () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_SUSPECT = `anchor${'f'.repeat(51)}q`;
    const ANCHOR_OTHER = `anchor${'g'.repeat(51)}q`;
    const bindings = buildDefenceBindings(
      [
        {
          id: 'p-redirect',
          realmId: 'r-office',
          kind: 'redirect',
          name: 'Redirect set',
          targetKey: ANCHOR_SUSPECT,
          targetNodeId: 'n-ws-ops-02',
          spec: {
            id: 'pol-red',
            rules: [
              { id: 'red-1', dstPrefix: '10.20.0.10/32', honeypotPort: 2222 },
              { id: 'red-1', dstPrefix: '10.20.0.11/32', honeypotPort: 2222 },
              { id: 'red-2', dstPrefix: '10.20.0.12/32', honeypotPort: 2222 },
              { id: '', dstPrefix: '10.20.0.13/32', honeypotPort: 2222 },
            ],
          },
          notAfter: null,
          createdAt: now,
        },
        {
          id: 'p-empty',
          realmId: 'r-office',
          kind: 'canary',
          name: 'Untagged canary',
          targetKey: '',
          targetNodeId: null,
          spec: { rules: [{ dstPrefix: '10.20.0.250/32' }] },
          notAfter: null,
          createdAt: now,
        },
      ],
      [
        {
          id: 'n-ws-ops-02',
          realmId: 'r-office',
          name: 'ws-ops-02',
          anchorId: ANCHOR_SUSPECT,
        },
      ],
      {
        byPolicyId: new Map(),
        byScopeAndKind: new Map(),
        byNode: new Map(),
        cliBindings: [],
        unmatchedPolicyCatches: [],
        total: 0,
      },
      now,
      {},
      [
        {
          realmId: 'r-office',
          kind: 'canary',
          wireKind: 'canary',
          targetKey: ANCHOR_OTHER,
          issuer: 'cli-op',
          since: now,
          notAfter: null,
          spec: { rules: [] },
          ruleIds: ['cn-a', 'cn-b', 'cn-a'],
        },
        {
          realmId: 'r-office',
          kind: 'canary',
          wireKind: 'dns-canary',
          targetKey: ANCHOR_SUSPECT,
          issuer: 'cli-op',
          since: now,
          notAfter: null,
          spec: { id: 'dns-empty' },
          ruleIds: [],
        },
      ],
      new Set(),
      true,
      new Set(),
    );

    const byId = new Map(bindings.map((b) => [b.id, b]));
    expect(byId.get('p-redirect')?.ruleIds).toEqual([
      'pol-red',
      'red-1',
      'red-2',
    ]);
    expect(byId.get('p-empty')?.ruleIds).toBeUndefined();
    expect('ruleIds' in byId.get('p-empty')!).toBe(false);
    expect(
      byId.get(`cli-wire:r-office:canary:${ANCHOR_OTHER}`)?.ruleIds,
    ).toEqual(['cn-a', 'cn-b']);
    expect(
      byId.get(`cli-wire:r-office:dns-canary:${ANCHOR_SUSPECT}`)?.ruleIds,
    ).toBeUndefined();
    expect(
      'ruleIds' in byId.get(`cli-wire:r-office:dns-canary:${ANCHOR_SUSPECT}`)!,
    ).toBe(false);
  });

  it('returns retained refusals for deleted nodes cleanly with short nodeId fallback in overview and catches', async () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const deletedNodeId = 'deadbeef-1234-4000-8000-000000000001';
    const realmId = '00000000-0000-4000-8000-0000000000aa';

    const overview = buildDefenceOverview(
      [],
      [],
      [
        {
          id: 901,
          realmId,
          nodeId: deletedNodeId,
          peer: null,
          stage: 'policy',
          reason: 'tarpit',
          sourceAddress: '198.51.100.9',
          destination: '10.20.0.1:22',
          ruleId: 'tp-deleted',
          count: 4,
          startTime: now,
        },
      ],
      now,
    );
    expect(overview.catches).toHaveLength(1);
    expect(overview.catches[0]).toMatchObject({
      id: 'cat-901',
      nodeId: deletedNodeId,
      nodeName: deletedNodeId.slice(0, 8),
      detail: 'Observed on node targeting 10.20.0.1:22 (rule tp-deleted).',
    });
    expect(overview.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `cli-obs:${realmId}:tarpit:${deletedNodeId}:tp-deleted`,
          nodeId: '',
          nodeName: deletedNodeId.slice(0, 8),
        }),
      ]),
    );

    const leftJoin = jest.fn().mockReturnThis();
    const where = jest.fn().mockReturnThis();
    const orderBy = jest.fn().mockReturnThis();
    const limit = jest.fn().mockResolvedValue([
      {
        id: 902,
        realmId,
        nodeId: deletedNodeId,
        nodeName: null,
        peer: null,
        stage: 'host_defense',
        reason: 'drop',
        sourceAddress: '203.0.113.5',
        destination: null,
        ruleId: 'hd-1',
        count: 2,
        startTime: now,
      },
    ]);
    const from = jest.fn().mockReturnValue({ leftJoin, where, orderBy, limit });
    const select = jest.fn().mockReturnValue({ from });
    const svc = new DefenceService({ select } as never);
    const catchesRes = await svc.catches([realmId], {
      realm: realmId,
      node: deletedNodeId,
    });
    expect(leftJoin).toHaveBeenCalledTimes(1);
    expect(catchesRes.catches).toHaveLength(1);
    expect(catchesRes.catches[0]).toMatchObject({
      id: 'cat-902',
      nodeId: deletedNodeId,
      nodeName: deletedNodeId.slice(0, 8),
      dst: '—',
      detail: 'Observed on node targeting — (rule hd-1).',
    });
  });

  it('prevents an unresolved cli-wire canary from stealing catches reported by a revoked node sharing ruleId', () => {
    const now = new Date('2026-12-27T12:00:00.000Z');
    const ANCHOR_DELETED = `anchor${'d'.repeat(51)}q`;
    const ANCHOR_REVOKED = `anchor${'r'.repeat(51)}q`;
    const catches = [
      {
        id: 950,
        realmId: 'r-office',
        nodeId: 'n-revoked',
        peer: null,
        stage: 'policy',
        reason: 'canary',
        sourceAddress: '10.20.0.5',
        destination: '10.20.0.250:445',
        ruleId: 'cn-shared',
        count: 3,
        startTime: now,
      },
    ];
    const cliWire: Parameters<typeof buildDefenceOverview>[7] = [
      {
        realmId: 'r-office',
        kind: 'canary',
        wireKind: 'canary',
        targetKey: ANCHOR_DELETED,
        issuer: 'cli',
        since: now,
        notAfter: null,
        spec: { rules: [{ id: 'cn-shared' }] },
        ruleIds: ['cn-shared'],
      },
    ];
    const overview = buildDefenceOverview(
      [],
      [],
      catches,
      now,
      undefined,
      undefined,
      {},
      cliWire,
      new Set(),
      true,
      new Set(),
      [{ id: 'n-revoked', anchorId: ANCHOR_REVOKED }],
    );
    const unresolved = overview.bindings.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_DELETED}`,
    );
    expect(unresolved?.catches24h).toBe(0);

    // Live positive control: without revokedNodes, the catch is attributed to the unresolved binding.
    const overviewWithoutRevoked = buildDefenceOverview(
      [],
      [],
      catches,
      now,
      undefined,
      undefined,
      {},
      cliWire,
      new Set(),
      true,
      new Set(),
      [],
    );
    const unresolvedWithoutRevoked = overviewWithoutRevoked.bindings.find(
      (b) => b.id === `cli-wire:r-office:canary:${ANCHOR_DELETED}`,
    );
    expect(unresolvedWithoutRevoked?.catches24h).toBe(3);
  });
});
