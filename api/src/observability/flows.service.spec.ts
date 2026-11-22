import { joinRealmFlows, MAX_REALM_FLOWS, realmFlows } from './flows.service';
import type { PrometheusClient, Sample } from './prometheus.client';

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
    expect(instant.mock.calls[0][0]).toBe(
      'topk(20, sum by (guardian_node, anchor_peer, network_transport, source_address, ' +
        'destination_address, destination_port, anchor_flow_source_ipv4, anchor_flow_destination_ipv4) ' +
        '(last_over_time({__name__=~"anchor_flow_(out|in)_bytes_total", ' +
        `guardian_node=~"${members[0].id}|${members[1].id}"}[1h])))`,
    );
    expect(instant.mock.calls[0][0]).not.toContain('guardian_realm');
  });

  it('asks for no more than the most a realm’s answer carries', async () => {
    const { prometheus, instant } = store();

    await realmFlows(prometheus, members, '24h', 10_000);

    expect(instant.mock.calls[0][0]).toMatch(
      new RegExp(`^topk\\(${MAX_REALM_FLOWS * 2}, .*\\[24h\\]\\)\\)\\)$`),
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
