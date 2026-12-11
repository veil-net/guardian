import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import {
  FlowsService,
  joinRealmFlows,
  MAX_REALM_FLOWS,
  realmFlows,
} from './flows.service';
import type { PrometheusClient, Sample } from './prometheus.client';

describe("a node's flows", () => {
  const setup = (samples: Record<string, Sample[]>) => {
    const instant = jest.fn((query: string) =>
      Promise.resolve(
        Object.entries(samples).find(([metric]) =>
          query.includes(`${metric}{`),
        )?.[1] ?? [],
      ),
    );
    const namesByAnchorId = jest.fn((ids: string[]) =>
      Promise.resolve(
        new Map(
          ids.filter((id) => id === 'anchor1bbb').map((id) => [id, 'db-1']),
        ),
      ),
    );
    const service = new FlowsService(
      { instant } as unknown as PrometheusClient,
      { namesByAnchorId } as unknown as ConfluxNodeService,
    );
    return { service, namesByAnchorId };
  };
  const flow = (peer: string, value: number): Sample => ({
    labels: { anchor_peer: peer, network_transport: 'tcp' },
    value,
  });

  it('names only the peers and hops Prometheus answered with, and asks nothing for none', async () => {
    const { service, namesByAnchorId } = setup({
      anchor_flow_out_bytes_total: [flow('anchor1bbb', 10)],
      anchor_flow_in_bytes_total: [flow('anchor1zzz', 5)],
      anchor_circuit_bytes_total: [
        {
          labels: {
            anchor_circuit_from: 'anchor1bbb',
            anchor_circuit_next: 'anchor1ccc',
          },
          value: 3,
        },
      ],
    });

    const answer = await service.flows('n-a', '1h');

    expect(namesByAnchorId).toHaveBeenCalledTimes(1);
    expect([...namesByAnchorId.mock.calls[0][0]].sort()).toEqual([
      'anchor1bbb',
      'anchor1ccc',
      'anchor1zzz',
    ]);
    expect(answer.flows).toEqual([
      expect.objectContaining({ peer: 'anchor1bbb', peerName: 'db-1' }),
      expect.objectContaining({ peer: 'anchor1zzz', peerName: null }),
    ]);
    expect(answer.circuits).toEqual([
      expect.objectContaining({ fromName: 'db-1', nextName: null }),
    ]);

    const quiet = setup({});
    await quiet.service.flows('n-a', '1h');
    expect(quiet.namesByAnchorId).not.toHaveBeenCalled();
  });
  it("never splits a node's read by role (a control)", async () => {
    const queries: string[] = [];
    const service = new FlowsService(
      {
        instant: (query: string) => {
          queries.push(query);
          return Promise.resolve([]);
        },
      } as unknown as PrometheusClient,
      {
        namesByAnchorId: () => Promise.resolve(new Map()),
      } as unknown as ConfluxNodeService,
    );

    await service.flows('n-a', '1h');

    expect(queries.length).toBe(5);
    for (const q of queries) expect(q).not.toContain('anchor_flow_role');
  });
});

describe("a realm's flows", () => {
  const members = [
    { id: 'n-a', anchorId: 'anchor1aaa', name: 'gateway-1' },
    { id: 'n-b', anchorId: 'anchor1bbb', name: 'db-1' },
  ];
  const sample = (
    node: string,
    peer: string,
    bytes: number,
    port = '5432',
  ): Sample => ({
    labels: {
      guardian_node: node,
      anchor_peer: peer,
      network_transport: 'tcp',
      source_address: '10.0.0.1',
      destination_address: '10.0.0.2',
      destination_port: port,
    },
    value: bytes,
  });

  it('counts a flow between two members once, and one with an outsider as it is', () => {
    const rows = joinRealmFlows(
      [
        sample('n-a', 'anchor1bbb', 900),
        sample('n-b', 'anchor1aaa', 905),
        sample('n-a', 'anchor1zzz', 50, '443'),
      ],
      members,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        node: 'n-a',
        nodeName: 'gateway-1',
        peerName: 'db-1',
        bytes: 905,
      }),
      expect.objectContaining({
        node: 'n-a',
        peer: 'anchor1zzz',
        peerName: null,
        bytes: 50,
      }),
    ]);
  });

  it('says which end opened a flow: the member that was its client, or the peer where the member served it', () => {
    const opened = (
      role: string | undefined,
      node = 'n-a',
      peer = 'anchor1bbb',
    ) => {
      const s = sample(node, peer, 100);
      if (role) s.labels.anchor_flow_role = role;
      return s;
    };
    const client = (samples: Sample[]) =>
      joinRealmFlows(samples, members).map((r) => r.client);

    expect(client([opened('client')])).toEqual(['anchor1aaa']);
    expect(client([opened('server')])).toEqual(['anchor1bbb']);
    // Its other end's report says the same, whichever of the two is kept.
    expect(client([opened('server', 'n-b', 'anchor1aaa')])).toEqual([
      'anchor1aaa',
    ]);
    expect(
      client([opened(undefined), opened('server', 'n-b', 'anchor1aaa')]),
    ).toEqual(['anchor1aaa']);
    expect(
      client([opened('client', 'n-b', 'anchor1aaa'), opened(undefined)]),
    ).toEqual(['anchor1bbb']);
    // An outsider that opened a flow to a member.
    expect(client([opened('server', 'n-a', 'anchor1zzz')])).toEqual([
      'anchor1zzz',
    ]);
    // Neither end of it: a flow the member routed, a role not read, or a
    // counter from before the role was kept.
    expect(client([opened('forwarded')])).toEqual([null]);
    expect(client([opened('unknown')])).toEqual([null]);
    expect(client([opened(undefined)])).toEqual([null]);
  });

  it("is one row for a member's series of one flow under two roles, their bytes summed", () => {
    const before = sample('n-a', 'anchor1bbb', 700);
    const after = sample('n-a', 'anchor1bbb', 200);
    after.labels.anchor_flow_role = 'client';

    expect(joinRealmFlows([before, after], members)).toEqual([
      expect.objectContaining({
        node: 'n-a',
        bytes: 900,
        client: 'anchor1aaa',
      }),
    ]);
  });

  it("takes no series from a node that is not the realm's", () => {
    expect(joinRealmFlows([sample('n-x', 'anchor1aaa', 1)], members)).toEqual(
      [],
    );
  });
});

describe("a realm's largest flows, asked of Prometheus", () => {
  const members = [
    {
      id: '6f1c2a5e-0000-4000-8000-000000000001',
      anchorId: 'anchor1aaa',
      name: 'gateway-1',
    },
    {
      id: '6f1c2a5e-0000-4000-8000-000000000002',
      anchorId: 'anchor1bbb',
      name: 'db-1',
    },
  ];
  const store = (samples: Sample[] = []) => {
    const instant = jest.fn((query: string) => {
      void query;
      return Promise.resolve(samples);
    });
    return {
      prometheus: { instant } as unknown as PrometheusClient,
      instant,
    };
  };

  it('is one topk over every member’s series, twice the rows asked for, by its nodes and never its realm', async () => {
    const { prometheus, instant } = store();

    await realmFlows(prometheus, members, '1h', 10);

    expect(instant).toHaveBeenCalledTimes(1);
    const key =
      'guardian_node, anchor_peer, network_transport, source_address, ' +
      'destination_address, destination_port, anchor_flow_source_ipv4, anchor_flow_destination_ipv4';
    const bytes =
      'last_over_time({__name__=~"anchor_flow_(out|in)_bytes_total", ' +
      `guardian_node=~"${members[0].id}|${members[1].id}"}[1h])`;
    // Ranked whole, then read by role: a flow's series before and after the
    // role was kept are never ranked apart.
    expect(instant.mock.calls[0][0]).toBe(
      `sum by (${key}, anchor_flow_role) (${bytes}) and on (${key}) ` +
        `topk(20, sum by (${key}) (${bytes}))`,
    );
    expect(instant.mock.calls[0][0]).not.toContain('guardian_realm');
  });

  it('asks for no more than the most a realm’s answer carries', async () => {
    const { prometheus, instant } = store();

    await realmFlows(prometheus, members, '24h', 10_000);

    expect(instant.mock.calls[0][0]).toMatch(
      new RegExp(
        `topk\\(${MAX_REALM_FLOWS * 2}, sum by \\([^)]*\\) \\(last_over_time\\(.*\\[24h\\]\\)\\)\\)$`,
      ),
    );
  });

  it('keeps the rows asked for, largest first, and says nothing of the rest', async () => {
    const sample = (peer: string, bytes: number): Sample => ({
      labels: {
        guardian_node: members[0].id,
        anchor_peer: peer,
        network_transport: 'tcp',
        destination_port: '443',
      },
      value: bytes,
    });
    const { prometheus } = store([
      sample('anchor1x', 10),
      sample('anchor1y', 30),
      sample('anchor1z', 20),
    ]);

    const answer = await realmFlows(prometheus, members, '1h', 2);

    expect(answer).toEqual({
      flows: [
        expect.objectContaining({ peer: 'anchor1y', bytes: 30 }),
        expect.objectContaining({ peer: 'anchor1z', bytes: 20 }),
      ],
    });
  });

  it('asks Prometheus nothing for a realm with no active member', async () => {
    const { prometheus, instant } = store();

    expect(await realmFlows(prometheus, [], '1h', 10)).toEqual({ flows: [] });
    expect(instant).not.toHaveBeenCalled();
  });
});
