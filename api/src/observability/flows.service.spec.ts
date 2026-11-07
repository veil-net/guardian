import { joinRealmFlows } from './flows.service';
import type { Sample } from './prometheus.client';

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
