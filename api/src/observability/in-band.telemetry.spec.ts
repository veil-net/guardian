import { ConfigService } from '@nestjs/config';

import { CollectTelemetryResponse } from '../anchor/gen/anchor/v1/node';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { GuardianService } from '../guardian/guardian.service';
import type { AdminNodeService } from './admin-node.service';
import { InBandTelemetry } from './in-band.telemetry';

/**
 * One round asks every realm and every node at once, so a member that never
 * answers holds up nobody else, and a node no longer active is forgotten.
 */
describe('InBandTelemetry.tick', () => {
  const answer = CollectTelemetryResponse.fromPartial({
    uptimeNanos: 60_000_000_000n,
    peersKnown: 2,
    connections: 1,
    mtu: 1280,
  });

  const setup = () => {
    const asked: string[] = [];
    let release!: () => void;
    const stuck = new Promise<void>((resolve) => (release = resolve));
    const client = (realm: string) => ({
      collectTelemetry: jest.fn(async (anchorId: string) => {
        asked.push(`${realm}:${anchorId}`);
        if (anchorId === 'silent') await stuck;
        return answer;
      }),
    });
    const realms = [
      { realm: { id: 'office', name: 'office' }, client: client('office') },
      { realm: { id: 'lab', name: 'lab' }, client: client('lab') },
    ];
    const nodes = {
      roster: jest.fn((realmId: string) =>
        Promise.resolve(
          realmId === 'office'
            ? [
                { id: 'n1', anchorId: 'silent', status: 'active' },
                { id: 'n2', anchorId: 'quick', status: 'active' },
                { id: 'n3', anchorId: 'gone', status: 'revoked' },
                // An observer runs no anchor: there is nothing to ask (S18).
                {
                  id: 'n5',
                  anchorId: 'observer',
                  status: 'active',
                  observer: true,
                },
              ]
            : [{ id: 'n4', anchorId: 'quick', status: 'active' }],
        ),
      ),
    };
    const tracked = new Set(['office', 'lab']);
    let activeRealms = realms;
    const telemetry = new InBandTelemetry(
      {
        observing: () => activeRealms,
        isTracked: (id: string) => tracked.has(id),
      } as unknown as AdminNodeService,
      nodes as unknown as ConfluxNodeService,
      {} as GuardianService,
      new ConfigService({ guardian: { inBandIntervalSeconds: 30 } }),
    );

    return {
      telemetry,
      asked,
      nodes,
      release,
      tracked,
      setObserving: (next: typeof realms) => {
        activeRealms = next;
      },
    };
  };

  it('asks every node in every realm without one waiting on another', async () => {
    const { telemetry, asked, nodes, release } = setup();
    const round = telemetry.tick();

    await new Promise((resolve) => setImmediate(resolve));
    // The office member that has not answered holds up neither its own realm
    // nor the other: both quick members have answered already.
    expect(asked.sort()).toEqual([
      'lab:quick',
      'office:quick',
      'office:silent',
    ]);
    expect(telemetry.reportOf('n2')?.reading?.connections).toBe(1);
    expect(telemetry.reportOf('n4')?.reading?.connections).toBe(1);
    expect(telemetry.reportOf('n1')).toBeNull();
    // One read of each realm's nodes, active or not.
    expect(nodes.roster).toHaveBeenCalledTimes(2);

    release();
    await round;
    expect(telemetry.reportOf('n1')?.failure).toBeNull();
    // Never asked: it is no longer active.
    expect(asked).not.toContain('office:gone');
  });

  it('keeps fresh reports across transient admin-node restarts and prunes retired realms', async () => {
    const { telemetry, release, tracked, setObserving } = setup();
    release();
    await telemetry.tick();
    expect(telemetry.reportOf('n4')?.reading?.connections).toBe(1);

    // Transient restart of `lab`: absent from `observing()` while still tracked.
    setObserving([]);
    await telemetry.tick();
    expect(telemetry.reportOf('n4')?.reading?.connections).toBe(1);

    // Archived/retired `lab`: no longer tracked -> pruned immediately.
    tracked.delete('lab');
    await telemetry.tick();
    expect(telemetry.reportOf('n4')).toBeNull();
  });
});
