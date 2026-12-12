import { status } from '@grpc/grpc-js';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Reason } from '../anchor/gen/anchor/v1/common';
import { CollectTelemetryResponse } from '../anchor/gen/anchor/v1/node';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { GuardianService } from '../guardian/guardian.service';
import { refusal } from '../testing/anchord.errors';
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
 * round finds a path (#70). Why that does not work is logged: once for each
 * new state, not every round, and again once it has recovered and is lost
 * anew.
 */
describe('InBandTelemetry connecting to a member it cannot reach', () => {
  const unreachable = refusal(
    status.UNAVAILABLE,
    'no route to peer',
    Reason.REASON_ORDER_UNREACHABLE,
  );

  const setup = () => {
    let connect: () => Promise<unknown> = () =>
      Promise.resolve({ direct: false });
    let collect: () => Promise<unknown> = () => Promise.reject(unreachable);
    const mac = {
      id: 'n1',
      name: 'mac',
      anchorId: 'anchor1mac',
      status: 'active',
    };
    let roster = [mac];
    const client = {
      collectTelemetry: jest.fn(() => collect()),
      connectPeer: jest.fn(() => connect()),
    };
    const telemetry = new InBandTelemetry(
      {
        observing: () => [{ realm: { id: 'home', name: 'home' }, client }],
      } as unknown as AdminNodeService,
      {
        roster: () => Promise.resolve(roster),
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
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const round = async () => {
      await telemetry.tick();
      await settle();
    };

    return {
      telemetry,
      client,
      warn,
      log,
      round,
      settle,
      connectFails: (code: number, why: string) =>
        (connect = () => Promise.reject(refusal(code, why))),
      connectWorks: () => (connect = () => Promise.resolve({ direct: false })),
      connectHangs: () => {
        let fail!: (error: Error) => void;
        connect = () => new Promise((_, reject) => (fail = reject));
        return (why: string) => fail(refusal(status.UNAVAILABLE, why));
      },
      answers: () =>
        (collect = () =>
          Promise.resolve(
            CollectTelemetryResponse.fromPartial({
              uptimeNanos: 1_000_000_000n,
              connections: 1,
            }),
          )),
      unreachableAgain: () => (collect = () => Promise.reject(unreachable)),
      channelGone: () =>
        (collect = () =>
          Promise.reject(
            refusal(status.UNAVAILABLE, 'No connection established'),
          )),
      timesOut: () =>
        (collect = () =>
          Promise.reject(
            refusal(
              status.DEADLINE_EXCEEDED,
              'no answer in time',
              Reason.REASON_ORDER_TIMEOUT,
            ),
          )),
      listNoOne: () => (roster = []),
      listMac: () => (roster = [mac]),
    };
  };

  afterEach(() => jest.restoreAllMocks());

  it('logs a failed connect once per state, naming the node and why', async () => {
    const t = setup();
    t.connectFails(status.UNAVAILABLE, 'relay refused after 10.003s');

    // One failed connect is not news yet; the second in a row is.
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledWith(
      'anchor1mac',
      expect.any(Number),
    );
    expect(t.warn).not.toHaveBeenCalled();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining('mac (anchor1mac)'),
    );
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining('relay refused after 10.003s'),
    );

    // The same failure in other words (a deadline's timings, an address)
    // is the same state, and says nothing new.
    t.connectFails(status.UNAVAILABLE, 'relay refused after 10.007s');
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(3);
    expect(t.warn).toHaveBeenCalledTimes(1);

    // Another kind of failure is a new state.
    t.connectFails(status.DEADLINE_EXCEEDED, 'no relay in reach');
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
    expect(t.warn.mock.calls[1][0]).toEqual(
      expect.stringContaining('no relay in reach'),
    );
  });

  it('logs once that it answers again, and anew when it is lost again', async () => {
    const t = setup();
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);

    t.answers();
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0][0]).toEqual(
      expect.stringContaining('mac (anchor1mac) answers in-band again'),
    );
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);

    // Lost again, for the same reason as before: logged once it holds, being
    // a new failure.
    t.unreachableAgain();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
  });

  it('logs once that it has a route again when the order then fails on it', async () => {
    const t = setup();
    t.connectWorks();
    await t.round();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);

    // Orders reach it now, and time out: the route is back, the report says why.
    t.timesOut();
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0][0]).toEqual(
      expect.stringContaining(
        'mac (anchor1mac) has an in-band route again, but: no response in time',
      ),
    );
    await t.round();
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.telemetry.reportOf('n1')?.failure).toBe('no response in time');
  });

  it('takes a failure that says nothing of the route as no news of it', async () => {
    const t = setup();
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);

    // The admin node's own channel blips: no reason, so no word on the route.
    t.channelGone();
    await t.round();
    expect(t.log).not.toHaveBeenCalled();

    // Unreachable as before: the state it was warned of still holds.
    t.unreachableAgain();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);
  });

  it('logs once when a connect works and orders still find no route', async () => {
    const t = setup();
    t.connectWorks();
    // The first round connects; whether that gave orders a route, the next says.
    await t.round();
    expect(t.warn).not.toHaveBeenCalled();

    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining(
        'mac (anchor1mac): the admin node connected to it (through a relay), yet orders to it still find no route',
      ),
    );
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(3);
    expect(t.warn).toHaveBeenCalledTimes(1);
  });

  it('says nothing when a connect gives orders their route', async () => {
    const t = setup();
    t.connectWorks();
    await t.round();
    t.answers();
    await t.round();
    expect(t.warn).not.toHaveBeenCalled();
    expect(t.log).not.toHaveBeenCalled();
  });

  it('starts no second connect while one is out', async () => {
    const t = setup();
    const fail = t.connectHangs();
    await t.round();
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(1);

    fail('relay refused the circuit');
    await t.settle();
    expect(t.warn).not.toHaveBeenCalled();
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(2);

    // The second connect, out alone and failing, is the second in a row.
    fail('relay refused the circuit');
    await t.settle();
    expect(t.warn).toHaveBeenCalledTimes(1);
  });

  it('says nothing of a connect that fails after the member answered', async () => {
    const t = setup();
    // One failure already, so the hung connect's would be the second in a row.
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    const fail = t.connectHangs();
    await t.round();
    t.answers();
    await t.round();

    fail('deadline exceeded after 10.002s');
    await t.settle();
    expect(t.warn).not.toHaveBeenCalled();
  });

  it('forgets where it stood with a member no realm lists any more', async () => {
    const t = setup();
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);

    // Deleted within a round, never seen as revoked: nothing is asked of it.
    t.listNoOne();
    await t.round();
    expect(t.client.connectPeer).toHaveBeenCalledTimes(2);

    // Listed again, the same failure is news again once it holds: nothing
    // was kept.
    t.listMac();
    await t.round();
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
  });

  it('says nothing of a single failed connect the next round settles', async () => {
    const t = setup();
    // An admin node just started, that has not learned the member yet.
    t.connectFails(status.UNAVAILABLE, 'connecting: anchor: unknown peer: mac');
    await t.round();
    t.answers();
    await t.round();
    expect(t.warn).not.toHaveBeenCalled();
    expect(t.log).not.toHaveBeenCalled();
  });

  it('counts failures in a row afresh after a connect that worked', async () => {
    const t = setup();
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    t.connectWorks();
    await t.round();
    // That connect gave orders no route: said once, as its own state.
    t.connectFails(status.UNAVAILABLE, 'relay refused the circuit');
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls[0][0]).toEqual(
      expect.stringContaining('yet orders to it still find no route'),
    );
    // The failure after it is the first in a row, not the second.
    await t.settle();
    expect(t.warn).toHaveBeenCalledTimes(1);
    await t.round();
    expect(t.warn).toHaveBeenCalledTimes(2);
    expect(t.warn.mock.calls[1][0]).toEqual(
      expect.stringContaining('relay refused the circuit'),
    );
  });
});
