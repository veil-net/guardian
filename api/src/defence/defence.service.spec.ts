import { ForbiddenException } from '@nestjs/common';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { DefenceController } from './defence.controller';
import { buildDefenceOverview, DefenceService } from './defence.service';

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
          count: 3,
          startTime: new Date('2026-12-27T11:55:00.000Z'),
        },
        {
          id: 43,
          realmId: 'r-office',
          nodeId: 'n-1',
          peer: null,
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
    });
    expect(out.catches[1]).toMatchObject({
      mechanism: 'canary',
      severity: 'critical',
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

  it('routes null-ruleId canary policy refusals to realm-wide and node bindings, skipping deleted-node rows', () => {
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
      [{ id: 'n-1', realmId: 'r-office', name: 'gw-1' }],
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
      ],
      now,
    );
    expect(out.bindings.find((b) => b.id === 'p-can-dead')?.catches24h).toBe(0);
    expect(out.bindings.find((b) => b.id === 'p-can-rw')?.catches24h).toBe(3);
    expect(out.bindings.find((b) => b.id === 'p-can-n1')?.catches24h).toBe(3);
    expect(out.totalCatches24h).toBe(3);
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

    const queue = [policyRows, nodeRows, refusalRows, countRows];
    const chain = () => {
      const obj = {
        from: () => obj,
        where: () => obj,
        orderBy: () => obj,
        limit: () => obj,
        groupBy: () => obj,
        then: (resolve: (v: unknown) => unknown) => resolve(queue.shift()),
      };
      return obj;
    };
    const db = { select: () => chain() };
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
          peer: null,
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
    const makeDb = () => {
      const queue = [policyRows, nodeRows, countRows];
      const chain = () => {
        const obj = {
          from: () => obj,
          where: () => obj,
          orderBy: () => obj,
          limit: () => obj,
          groupBy: () => obj,
          then: (resolve: (v: unknown) => unknown) => resolve(queue.shift()),
        };
        return obj;
      };
      return { select: () => chain() };
    };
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
    let call = 0;
    const queuedDb = {
      select: () => {
        const idx = call++;
        const rows = idx === 1 ? nodes : [];
        const obj = {
          from: () => obj,
          where: () => obj,
          orderBy: () => obj,
          limit: () => obj,
          groupBy: () => obj,
          then: (resolve: (v: unknown[]) => void) => resolve(rows),
        };
        return obj;
      },
    };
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
});
