import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import { overlayIpv6FromGenesisHex } from '../common/overlay-ipv6';
import { Reachability } from '../anchor/gen/anchor/v1/common';
import {
  CollectTelemetryResponse,
  RouteState,
  type Sample,
} from '../anchor/gen/anchor/v1/node';
import {
  DENY_USER_ONLY_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../auth/decorators';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { RealmService } from '../realm/realm.service';
import { AdminNodeClient } from './admin-node.client';
import type { AdminNodeService } from './admin-node.service';
import { joinFlows, type FlowsService } from './flows.service';
import { answerOf, type InBandTelemetry } from './in-band.telemetry';
import { CATALOGUE, GROUPS, stepFor } from './node-metrics.catalogue';
import { breakdownOf, type NodeMetricsService } from './node-metrics.service';
import { NodeTelemetryController } from './node-telemetry.controller';
import { nodeSelector } from './promql';
import { TelemetryController } from './telemetry.controller';
import type { TelemetryService } from './telemetry.service';

const NODE = '6a2812b3-576d-4a81-bf56-5e00089317f4';

describe('the history catalogue', () => {
  const selector = nodeSelector(NODE);

  it('scopes every query to the one node, and nothing else reaches one', () => {
    for (const chart of CATALOGUE) {
      const queries = [
        ...chart.series.map((s) => s.expr(selector, '300s')),
        ...(chart.by ? [chart.by.expr(selector, '300s')] : []),
      ];
      for (const query of queries) {
        // Every metric reference is filtered by this node's label, so no chart
        // can read another node's series or the fleet's.
        const refs = query.match(/anchor_[a-z0-9_]+\{[^}]*\}/g) ?? [];
        expect(refs.length).toBeGreaterThan(0);
        for (const ref of refs)
          expect(ref).toContain(`guardian_node="${NODE}"`);
      }
    }
  });

  it('escapes the node id it is given', () => {
    expect(nodeSelector('x"} or vector(1) #')).toBe(
      '{guardian_node="x\\"} or vector(1) #"}',
    );
  });

  it('keeps ids unique and every chart in a known group', () => {
    const ids = CATALOGUE.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const chart of CATALOGUE) {
      expect(GROUPS).toContain(chart.group);
      expect(chart.series.length).toBeGreaterThanOrEqual(1);
      expect(chart.series.length).toBeLessThanOrEqual(2);
    }
  });

  it('steps no finer than a scrape and windows no shorter than a step', () => {
    expect(stepFor('1h')).toEqual({ step: 30, window: '300s' });
    expect(stepFor('7d')).toEqual({ step: 5040, window: '5040s' });
  });

  it('charts every anchor_policy_*, anchor_data_*, and anchor_host_defense_* metric and drops anchor_knowledge_*', () => {
    const selector = nodeSelector(NODE);
    const allQueries = CATALOGUE.flatMap((c) => [
      ...c.series.map((s) => s.expr(selector, '300s')),
      ...(c.by ? [c.by.expr(selector, '300s')] : []),
    ]).join('\n');
    for (const metric of [
      'anchor_knowledge_held',
      'anchor_knowledge_published_total',
      'anchor_knowledge_learned_total',
      'anchor_knowledge_refused_total',
    ]) {
      expect(allQueries).not.toContain(metric);
    }
    for (const metric of [
      'anchor_policy_published_total',
      'anchor_policy_learned_total',
      'anchor_policy_refused_total',
      'anchor_policy_held',
      'anchor_data_ops_total',
      'anchor_data_read_bytes_total',
      'anchor_data_written_bytes_total',
      'anchor_data_refused_total',
      'anchor_data_repairs_total',
      'anchor_data_bitrot_total',
      'anchor_data_canary_hits_total',
      'anchor_data_buckets',
      'anchor_data_objects',
      'anchor_data_shards',
      'anchor_data_max_bytes',
      'anchor_data_stored_bytes',
      'anchor_data_available_bytes',
      'anchor_data_disk_free_bytes',
      'anchor_data_disk_total_bytes',
      'anchor_data_active_streams',
      'anchor_host_defense_hits_total',
      'anchor_host_defense_rate_limited_total',
      'anchor_host_defense_sent_bytes_total',
      'anchor_host_defense_active_connections',
      'anchor_host_defense_bindings',
    ]) {
      expect(allQueries).toContain(metric);
    }
    const queriedNames = new Set<string>(
      (allQueries.match(/anchor_[a-z0-9_]+(?=\{)/g) ?? []).map((n: string) =>
        n.replace(/_(sum|count)$/, ''),
      ),
    );
    const dataNames = [...queriedNames].filter((n) =>
      n.startsWith('anchor_data_'),
    );
    expect(dataNames).toHaveLength(16);
    expect(queriedNames.size).toBe(114);
    expect(GROUPS).toContain('Orders');
    expect(GROUPS).not.toContain('Orders & knowledge');
    expect(GROUPS).toContain('Policy');
    expect(GROUPS).toContain('Data');
    expect(GROUPS).toContain('Host defense');
  });
});

describe('AdminNodeClient forwarding RPC wrappers', () => {
  it('forwards { listenAddr, target }, { listenAddr }, and timeoutMs deadline to NodeClient', async () => {
    const startForward = jest.fn(
      (
        _req: unknown,
        _md: unknown,
        opts: { deadline?: number },
        cb: (err: null, res: { forward: { listenAddr: string } }) => void,
      ) => {
        expect(typeof opts.deadline).toBe('number');
        cb(null, { forward: { listenAddr: '127.0.0.1:41234' } });
      },
    );
    const stopForward = jest.fn(
      (
        _req: unknown,
        _md: unknown,
        opts: { deadline?: number },
        cb: (err: null, res: Record<string, never>) => void,
      ) => {
        expect(typeof opts.deadline).toBe('number');
        cb(null, {});
      },
    );

    const client = Object.create(AdminNodeClient.prototype) as AdminNodeClient;
    Object.assign(client, {
      config: { callTimeoutMs: 5_000 },
      node: { startForward, stopForward },
    });

    const before = Date.now();
    await expect(
      client.startForward('127.0.0.1:0', '10.0.0.5:9000', 12_345),
    ).resolves.toEqual({ forward: { listenAddr: '127.0.0.1:41234' } });
    expect(startForward).toHaveBeenCalledTimes(1);
    expect(startForward.mock.calls[0][0]).toEqual({
      listenAddr: '127.0.0.1:0',
      target: '10.0.0.5:9000',
    });
    const startDeadline = (
      startForward.mock.calls[0][2] as { deadline: number }
    ).deadline;
    expect(startDeadline - before).toBeGreaterThanOrEqual(12_000);
    expect(startDeadline - before).toBeLessThanOrEqual(15_000);

    await expect(client.stopForward('127.0.0.1:41234', 7_000)).resolves.toEqual(
      {},
    );
    expect(stopForward).toHaveBeenCalledTimes(1);
    expect(stopForward.mock.calls[0][0]).toEqual({
      listenAddr: '127.0.0.1:41234',
    });
    const stopDeadline = (stopForward.mock.calls[0][2] as { deadline: number })
      .deadline;
    expect(stopDeadline - before).toBeGreaterThanOrEqual(6_500);
    expect(stopDeadline - before).toBeLessThanOrEqual(10_000);
  });
});

describe('breakdownOf', () => {
  const series = (label: string, values: number[]) => ({
    labels: { reason: label },
    points: values.map((v, i) => [i, v] as [number, number]),
  });

  it('keeps the five largest and folds the rest into other', () => {
    const out = breakdownOf(
      [
        series('a', [1]),
        series('b', [6]),
        series('c', [5]),
        series('d', [4]),
        series('e', [3]),
        series('f', [2]),
        series('g', [0.5]),
        series('silent', [0]),
      ],
      'reason',
    );

    expect(out.map((x) => x.label)).toEqual(['b', 'c', 'd', 'e', 'f', 'other']);
    expect(out.at(-1)!.mean).toBeCloseTo(1.5);
  });
});

describe('joinFlows', () => {
  const labels = {
    anchor_peer: 'anchorpeer',
    network_transport: 'icmp',
    source_address: 'fd00::1',
    destination_address: 'fd00::2',
    destination_port: '128.0',
  };

  it('joins a flow’s four counters into one row, named when it is ours', () => {
    const rows = joinFlows(
      {
        outBytes: [{ labels, value: 840 }],
        inBytes: [{ labels, value: 840 }],
        outPackets: [{ labels, value: 10 }],
        inPackets: [{ labels, value: 10 }],
      },
      new Map([['anchorpeer', 'gateway-2']]),
    );

    expect(rows).toEqual([
      expect.objectContaining({
        peer: 'anchorpeer',
        peerName: 'gateway-2',
        transport: 'icmp',
        port: '128.0',
        outBytes: 840,
        inPackets: 10,
      }),
    ]);
  });
});

describe('answerOf', () => {
  it('turns an answer into charts’ inputs, labels as a map', () => {
    const samples: Sample[] = [
      {
        name: 'anchor_frames_dropped_total',
        labels: ['reason', 'full'],
        value: { $case: 'counter', counter: 7n },
      },
      {
        name: 'anchor_rtt_seconds',
        labels: [],
        value: {
          $case: 'observations',
          observations: { count: 4n, sum: 0.2, min: 0.01, max: 0.1 },
        },
      },
    ];
    const answer = answerOf(
      {
        ...CollectTelemetryResponse.fromPartial({
          uptimeNanos: 90_000_000_000n,
          connections: 3,
          reachability: Reachability.REACHABILITY_PUBLIC,
          mtu: 1380,
          routes: [
            { prefix: '10.9.0.0/24', state: RouteState.ROUTE_STATE_SERVED },
          ],
        }),
        samples,
      },
      new Date(0),
    );

    expect(answer.uptimeSeconds).toBe(90);
    expect(answer.samples[0]).toEqual({
      name: 'anchor_frames_dropped_total',
      labels: { reason: 'full' },
      kind: 'counter',
      value: 7,
      observations: null,
    });
    expect(answer.samples[1].observations).toEqual({
      count: 4,
      sum: 0.2,
      min: 0.01,
      max: 0.1,
    });
    expect(answer.routes[0].state).toBe('served');
  });
});

describe('who may read what', () => {
  const permsOf = (method: keyof NodeTelemetryController) =>
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      Object.getOwnPropertyDescriptor(
        NodeTelemetryController.prototype,
        method,
      )!.value as object,
    ) as string[];
  const denyUserOnlyOf = (method: keyof NodeTelemetryController) =>
    Reflect.getMetadata(
      DENY_USER_ONLY_KEY,
      Object.getOwnPropertyDescriptor(
        NodeTelemetryController.prototype,
        method,
      )!.value as object,
    ) as boolean | undefined;

  it('gives flows to auditors and managers, and node telemetry to users and auditors', () => {
    expect(permsOf('flows')).toEqual(['telemetry:read']);
    expect(denyUserOnlyOf('flows')).toBe(true);
    expect(permsOf('answer')).toEqual(['telemetry:read']);
    expect(denyUserOnlyOf('answer')).toBeUndefined();
    expect(permsOf('history')).toEqual(['telemetry:read']);
    expect(denyUserOnlyOf('history')).toBeUndefined();
    expect(permsOf('series')).toEqual(['telemetry:read']);
    expect(denyUserOnlyOf('series')).toBeUndefined();
  });
});

/**
 * A realm's lines, one read for every node in it: the realm's 404 before the
 * store is asked, its nodes as the database has them, and the store's state
 * beside what it said, as every telemetry answer has it.
 */
describe('a realm’s series', () => {
  const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
  const OTHER = '6a2812b3-576d-4a81-bf56-5e00089317f5';

  const setup = ({
    configured = true,
    answer = (): Promise<{ nodes: Record<string, [number, number][]> }> =>
      Promise.resolve({ nodes: { [NODE]: [[1, 2]] } }),
  } = {}) => {
    const realms = { findOne: jest.fn(() => Promise.resolve({ id: REALM })) };
    const nodes = {
      roster: jest.fn(() => Promise.resolve([{ id: NODE }, { id: OTHER }])),
    };
    const metrics = {
      configured: () => configured,
      realmSeries: jest.fn(answer),
    };
    const realmAccess = {
      assertRealmAccess: jest.fn(() => Promise.resolve()),
      ownedNodeFilter: jest.fn(() => null),
    };
    const controller = new NodeTelemetryController(
      realms as unknown as RealmService,
      nodes as unknown as ConfluxNodeService,
      {} as AdminNodeService,
      {} as InBandTelemetry,
      metrics as unknown as NodeMetricsService,
      {} as FlowsService,
      realmAccess as never,
    );
    const caller = { subject: 'u-1', roles: [] as never[] };
    return { controller, realms, nodes, metrics, caller };
  };

  it('asks for the realm’s active nodes over the range, an hour unless asked', async () => {
    const { controller, nodes, metrics, caller } = setup();

    expect(await controller.series(REALM, { range: '24h' }, caller)).toEqual({
      prometheus: 'ok',
      nodes: { [NODE]: [[1, 2]] },
      range: '24h',
    });
    expect(nodes.roster).toHaveBeenCalledWith(REALM, 'active', undefined);
    expect(metrics.realmSeries).toHaveBeenCalledWith([NODE, OTHER], '24h');

    expect((await controller.series(REALM, {}, caller)).range).toBe('1h');
    expect(metrics.realmSeries).toHaveBeenLastCalledWith([NODE, OTHER], '1h');
  });

  it('is the realm’s 404 for a realm that does not exist, and asks the store nothing', async () => {
    const { controller, realms, metrics, caller } = setup();
    realms.findOne.mockRejectedValueOnce(
      new NotFoundException('Realm not found'),
    );

    await expect(controller.series(REALM, {}, caller)).rejects.toThrow(
      NotFoundException,
    );
    expect(metrics.realmSeries).not.toHaveBeenCalled();
  });

  it('says a store that is absent or down, rather than an empty realm', async () => {
    const s1 = setup({ configured: false });
    expect(await s1.controller.series(REALM, {}, s1.caller)).toEqual({
      prometheus: 'none',
      range: '1h',
    });

    const down = setup({
      answer: () =>
        Promise.reject(new ServiceUnavailableException('unreachable')),
    });
    expect(
      await down.controller.series(REALM, { range: '24h' }, down.caller),
    ).toEqual({
      prometheus: 'down',
      range: '24h',
    });
  });
});

describe('TelemetryController overlayIpv6', () => {
  const REALM = '22222222-2222-4222-8222-222222222222';
  const ANCHOR_ID =
    'anchor2rrelghdwwodlgyonjvtwwlgcfl2n6wvieuklz6j77b7mtivyk4q';
  const GENESIS_HEX = 'ab'.repeat(2592);
  const EXPECTED_IPV6 = overlayIpv6FromGenesisHex(GENESIS_HEX, ANCHOR_ID);
  const at = new Date('2026-01-01T00:00:00Z');
  const NODE_ROW = {
    id: NODE,
    realmId: REALM,
    name: 'store-1',
    description: '',
    anchorId: ANCHOR_ID,
    role: 'member',
    publicAddr: null,
    address: '10.9.0.10',
    gateway: false,
    exit: false,
    observer: false,
    dataNode: true,
    defense: false,
    dataZone: null,
    dataS3Endpoint: null,
    dataMaxSize: null,
    dataS3AccessKeyId: null,
    fallback: null,
    notAfter: at,
    exports: false,
    flows: false,
    status: 'active',
    issuedBy: 'u-1',
    issuedAt: at,
    revokedBy: null,
    revokedAt: null,
    lastRenewedAt: null,
    ownerSubject: 'u-1',
    ownerUsername: 'alice',
  };

  it('populates node.overlayIpv6 in realm() and node() when guardian.genesis exists', async () => {
    const controller = new TelemetryController(
      {
        configured: () => false,
        forNodes: jest.fn(),
        forNode: jest.fn(),
      } as unknown as TelemetryService,
      { reportOf: () => null, freshMs: 60_000 } as unknown as InBandTelemetry,
      {
        stateOf: () => ({ state: 'none', reason: null }),
      } as unknown as AdminNodeService,
      {
        findAll: jest.fn().mockResolvedValue([NODE_ROW]),
        findOne: jest.fn().mockResolvedValue(NODE_ROW),
      } as unknown as ConfluxNodeService,
      {
        findOne: jest.fn().mockResolvedValue({ id: REALM }),
        genesisOrNull: jest.fn().mockResolvedValue(GENESIS_HEX),
      } as unknown as RealmService,
      {
        assertRealmAccess: jest.fn().mockResolvedValue(undefined),
        assertNodeAccess: jest.fn().mockResolvedValue(undefined),
        ownedNodeFilter: () => null,
      } as never,
    );
    const caller = { subject: 'u-1', roles: [] as never[] };

    expect(EXPECTED_IPV6).not.toBeNull();
    const realmRes = await controller.realm(REALM, caller);
    expect(realmRes.nodes[0].node.overlayIpv6).toBe(EXPECTED_IPV6);

    const nodeRes = await controller.node(REALM, NODE, caller);
    expect(nodeRes.node.overlayIpv6).toBe(EXPECTED_IPV6);
  });
});
