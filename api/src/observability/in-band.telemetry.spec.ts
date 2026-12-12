import { status } from '@grpc/grpc-js';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Reason } from '../anchor/gen/anchor/v1/common';
import { CollectTelemetryResponse } from '../anchor/gen/anchor/v1/node';
import { refusal } from '../testing/anchord.errors';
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
              ]
            : [{ id: 'n4', anchorId: 'quick', status: 'active' }],
        ),
      ),
    };
    const telemetry = new InBandTelemetry(
      { observing: () => realms } as unknown as AdminNodeService,
      nodes as unknown as ConfluxNodeService,
      {} as GuardianService,
      new ConfigService({ guardian: { inBandIntervalSeconds: 30 } }),
    );

    return { telemetry, asked, nodes, release };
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
});

/**
 * A member the admin node has no route to is asked to connect, so the next
 * round finds a path (#70). When that connect fails, the log says why: once
 * for each new reason, not every round, and again once it has recovered and
 * fails anew.
 */
describe('InBandTelemetry connecting to a member it cannot reach', () => {
  const unreachable = refusal(
    status.UNAVAILABLE,
    'no route to peer',
    Reason.REASON_ORDER_UNREACHABLE,
  );

  const setup = () => {
    let connect: () => Promise<unknown> = () => Promise.resolve({});
    let collect: () => Promise<unknown> = () => Promise.reject(unreachable);
    const client = {
      collectTelemetry: jest.fn(() => collect()),
      connectPeer: jest.fn(() => connect()),
    };
    const telemetry = new InBandTelemetry(
      {
        observing: () => [{ realm: { id: 'home', name: 'home' }, client }],
      } as unknown as AdminNodeService,
      {
        roster: () =>
          Promise.resolve([
            { id: 'n1', name: 'mac', anchorId: 'anchor1mac', status: 'active' },
          ]),
      } as unknown as ConfluxNodeService,
      {} as GuardianService,
      new ConfigService({ guardian: { inBandIntervalSeconds: 30 } }),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    // A round, then the connect it fired off, which nothing awaits.
    const round = async () => {
      await telemetry.tick();
      await new Promise((resolve) => setImmediate(resolve));
    };

    return {
      client,
      warn,
      log,
      round,
      connectFails: (why: string) =>
        (connect = () => Promise.reject(refusal(status.UNAVAILABLE, why))),
      connectWorks: () => (connect = () => Promise.resolve({})),
      answers: () =>
        (collect = () =>
          Promise.resolve(
            CollectTelemetryResponse.fromPartial({
              uptimeNanos: 1_000_000_000n,
              connections: 1,
            }),
          )),
      unreachableAgain: () => (collect = () => Promise.reject(unreachable)),
    };
  };

  afterEach(() => jest.restoreAllMocks());

  it('logs a failed connect once per reason, naming the node and why', async () => {
    const t = setup();
    t.connectFails('relay refused the circuit');

    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledWith(
      'anchor1mac',
      expect.any(Number),
    );
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining('mac (anchor1mac)'),
    );
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining('relay refused the circuit'),
    );

    // The same failure next round says nothing new.
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(2);
    expect(t.warn).toHaveBeenCalledTimes(1);

    // A new reason is a new state.
    t.connectFails('no relay in reach');
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
    expect(t.warn.mock.calls[1][0]).toEqual(
      expect.stringContaining('no relay in reach'),
    );
  });

  it('logs again once the node has recovered and fails anew', async () => {
    const t = setup();
    t.connectFails('relay refused the circuit');
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);

    // It answers: the failure is over, and the log says so once.
    t.answers();
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0][0]).toEqual(
      expect.stringContaining('mac (anchor1mac)'),
    );
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);

    // Lost again, for the same reason as before: logged, being a new failure.
    t.unreachableAgain();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
  });

  it('says nothing while the connect works', async () => {
    const t = setup();
    t.connectWorks();
    await t.round();
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(2);
    expect(t.warn).not.toHaveBeenCalled();
    expect(t.log).not.toHaveBeenCalled();
  });
});
