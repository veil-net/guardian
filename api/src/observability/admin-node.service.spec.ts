import {
  ConflictException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Subject } from 'rxjs';

import { Tristate } from '../anchor/gen/anchor/v1/common';
import type { AnchorBinary } from '../anchor/anchor.binary';
import type { AnchorConfig } from '../anchor/anchor.config';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import type { GuardianService } from '../guardian/guardian.service';
import type { Grants } from '../realm/realm.chain';
import type { RealmService } from '../realm/realm.service';
import { AdminNodeService } from './admin-node.service';

/**
 * `withPower`: the one way a power that acts on members reaches an admin node.
 * The mechanism underneath — that anchor honours the credential installed at
 * the moment it signs — is proved against real daemons in
 * admin-node.client.spec.ts; this is the bracket around it.
 */
describe('AdminNodeService.withPower', () => {
  const STANDING = Buffer.from('standing').toString('base64');
  const EVERY: Grants = {
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense: true,
    discovery: true,
    protect: true,
    dataNode: true,
  };

  const setup = (
    options: {
      grants?: Grants;
      consoleControl?: boolean;
      state?: 'running' | 'starting' | 'failed';
    } = {},
  ) => {
    const installed: string[] = [];
    const realms = {
      grants: jest.fn(() => Promise.resolve(options.grants ?? EVERY)),
      issueAdminCred: jest.fn(
        (_realm: unknown, credential: { powers: string[] }) =>
          Promise.resolve({
            chain: Buffer.from(`cred:${credential.powers.join(',')}`).toString(
              'base64',
            ),
            notAfter: new Date(Date.now() + 600_000),
          }),
      ),
    };
    const client = {
      setRealmCred: jest.fn((chain: Buffer) => {
        installed.push(chain.toString());
        return Promise.resolve({});
      }),
    };

    const service = new AdminNodeService(
      {} as Database,
      {} as AnchorConfig,
      realms as unknown as RealmService,
      {} as ConfluxNodeService,
      {} as GuardianService,
      {} as SealService,
      new ConfigService({
        guardian: {
          inBandIntervalSeconds: 30,
          consoleControl: options.consoleControl ?? true,
        },
      }),
      { changed$: new Subject() } as unknown as AnchorBinary,
    );
    (service as unknown as { running: Map<string, unknown> }).running.set(
      'realm-1',
      {
        realm: { id: 'realm-1', name: 'office' },
        row: {
          anchorId: 'anchoradmin',
          taint: 'guardian-admin-x',
          chain: STANDING,
        },
        client,
        state: options.state ?? 'running',
        reason:
          options.state === 'failed'
            ? "the admin node's anchor did not start"
            : null,
        bootstrap: [],
        fallbackPeers: [],
      },
    );

    return { service, realms, client, installed };
  };

  it('holds the power for the action and no longer', async () => {
    const { service, realms, client, installed } = setup();

    const answer = await service.withPower('realm-1', 'block', (admin) => {
      expect(admin).toBe(client);
      // Inside the action, the power is what is installed.
      expect(installed).toEqual(['cred:telemetry,block']);
      return Promise.resolve(14);
    });

    expect(answer).toBe(14);
    expect(installed).toEqual(['cred:telemetry,block', 'standing']);
    // In the node's own compartment, ten minutes long.
    expect(realms.issueAdminCred).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'realm-1' }),
      {
        anchorId: 'anchoradmin',
        taint: 'guardian-admin-x',
        powers: ['telemetry', 'block'],
        days: 10 / (24 * 60),
      },
    );
  });

  it('puts the standing credential back when the action fails', async () => {
    const { service, installed } = setup();

    await expect(
      service.withPower('realm-1', 'taint', () =>
        Promise.reject(new Error('the member was started without a directory')),
      ),
    ).rejects.toThrow('started without a directory');

    expect(installed).toEqual(['cred:telemetry,taint', 'standing']);
  });

  it('carries the action power alone when telemetry is withheld', async () => {
    const { service, installed } = setup({
      grants: { ...EVERY, telemetry: false },
    });

    await service.withPower('realm-1', 'subnets', () => Promise.resolve());

    expect(installed).toEqual(['cred:subnets', 'standing']);
  });

  it('queues one action behind another on the same realm', async () => {
    const { service, installed } = setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));

    const first = service.withPower('realm-1', 'block', () => held);
    const second = service.withPower('realm-1', 'taint', () =>
      Promise.resolve(),
    );
    await new Promise((resolve) => setImmediate(resolve));
    // The second has not installed anything while the first holds its power.
    expect(installed).toEqual(['cred:telemetry,block']);

    release();
    await Promise.all([first, second]);

    expect(installed).toEqual([
      'cred:telemetry,block',
      'standing',
      'cred:telemetry,taint',
      'standing',
    ]);
  });

  it('refuses when console control is off, before anything is signed', async () => {
    const { service, realms, installed } = setup({ consoleControl: false });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(ConflictException);
    expect(realms.issueAdminCred).not.toHaveBeenCalled();
    expect(installed).toEqual([]);
  });

  it('refuses a power the delegation withholds', async () => {
    const { service, realms } = setup({ grants: { ...EVERY, block: false } });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/does not grant block/);
    expect(realms.issueAdminCred).not.toHaveBeenCalled();
  });

  it('refuses when the realm has no admin node running, and says why', async () => {
    const { service } = setup({ state: 'failed' });

    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      service.withPower('realm-1', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/the admin node's anchor did not start/);
    await expect(
      service.withPower('nowhere', 'block', () => Promise.resolve()),
    ).rejects.toThrow(/not running/);
  });

  it('grants policy and data for a single action and restores standing', async () => {
    const { service, realms, installed } = setup();

    await service.withPower('realm-1', 'policy', () => Promise.resolve());
    await service.withPower('realm-1', 'data', () => Promise.resolve());

    expect(installed).toEqual([
      'cred:telemetry,policy',
      'standing',
      'cred:telemetry,data',
      'standing',
    ]);
    expect(realms.issueAdminCred).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'realm-1' }),
      expect.objectContaining({
        powers: ['telemetry', 'policy'],
        days: 10 / (24 * 60),
      }),
    );
    expect(realms.issueAdminCred).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'realm-1' }),
      expect.objectContaining({
        powers: ['telemetry', 'data'],
        days: 10 / (24 * 60),
      }),
    );
  });

  it('refuses policy and data when the delegation withholds them', async () => {
    const { service, realms } = setup({
      grants: { ...EVERY, policy: false, data: false },
    });

    await expect(
      service.withPower('realm-1', 'policy', () => Promise.resolve()),
    ).rejects.toThrow(/does not grant policy/);
    await expect(
      service.withPower('realm-1', 'data', () => Promise.resolve()),
    ).rejects.toThrow(/does not grant data/);
    expect(realms.issueAdminCred).not.toHaveBeenCalled();
  });
});

/**
 * `sync` after a fresh root chain: the guardian realm's admin node is signed
 * again at once, so the fresh link to the realm above reaches the overlay;
 * every other waits for its own renewal unless what the chain grants changed.
 */
describe('AdminNodeService.sync, on a fresh root chain', () => {
  const EVERY: Grants = {
    telemetry: true,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense: true,
    discovery: true,
    protect: true,
    dataNode: true,
  };
  const WEEK = 7 * 86_400_000;

  const setup = (options: { officeEnds?: Date } = {}) => {
    let chain = 'root-1';
    const signed: { realm: string; under: string }[] = [];
    const realms = {
      root: jest.fn(() => Promise.resolve({ chain })),
      grants: jest.fn(() => Promise.resolve(EVERY)),
      // The rows as they stand now: the guardian realm's chain is the root's.
      findAll: jest.fn(() =>
        Promise.resolve([
          {
            id: 'guardian',
            name: 'guardian',
            parentRealmId: null,
            chain,
            notAfter: new Date(Date.now() + 365 * 86_400_000),
          },
          {
            id: 'office',
            name: 'office',
            parentRealmId: 'guardian',
            chain: 'office-1',
            notAfter:
              options.officeEnds ?? new Date(Date.now() + 90 * 86_400_000),
          },
        ]),
      ),
      issueAdminCred: jest.fn((realm: { name: string; chain: string }) => {
        signed.push({ realm: realm.name, under: realm.chain });
        return Promise.resolve({
          chain: Buffer.from(`standing:${realm.name}`).toString('base64'),
          notAfter: new Date(Date.now() + WEEK),
        });
      }),
    };
    const deleted: unknown[] = [];
    const db = {
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({ returning: () => Promise.resolve([values]) }),
        }),
      }),
      delete: () => ({
        where: (cond: unknown) => {
          deleted.push(cond);
          return Promise.resolve();
        },
      }),
    };
    let fallbackPeers: string[] = [];
    // No genesis node of this guardian's own; the fleet's list adds the
    // issuer's addresses from the guardian's credential after them.
    let issuer: string[] = [];
    const nodesMock = {
      genesisPeers: jest.fn(() =>
        Promise.resolve({ bootstrap: [], fallbackPeers }),
      ),
      fleetPeers: jest.fn(() =>
        Promise.resolve({ bootstrap: [...issuer], fallbackPeers }),
      ),
    };
    const service = new AdminNodeService(
      db as unknown as Database,
      {} as AnchorConfig,
      realms as unknown as RealmService,
      nodesMock as unknown as ConfluxNodeService,
      {
        ready: () => Promise.resolve(),
        row: () => Promise.resolve({ genesis: 'ab'.repeat(32) }),
      } as unknown as GuardianService,
      {
        open: () => Buffer.alloc(64, 1),
      } as unknown as SealService,
      new ConfigService({
        guardian: { inBandIntervalSeconds: 30, consoleControl: true },
      }),
      { changed$: new Subject() } as unknown as AnchorBinary,
    );
    const running = (service as unknown as { running: Map<string, unknown> })
      .running;
    for (const [id, parentRealmId] of [
      ['guardian', null],
      ['office', 'guardian'],
    ] as const) {
      running.set(id, {
        // Stale on purpose: what the last round read.
        realm: { id, name: id, parentRealmId, chain: `${id}-stale` },
        row: {
          id: `row-${id}`,
          anchorId: `anchor${id}`,
          taint: `guardian-admin-${id}`,
          chain: 'c3RhbmRpbmc=',
          notAfter: new Date(Date.now() + WEEK),
        },
        client: {
          setRealmCred: jest.fn(() => Promise.resolve({})),
          start: jest.fn(() => Promise.resolve({ id: `anchor${id}` })),
          stop: jest.fn(() => Promise.resolve({})),
          close: jest.fn(),
        },
        daemon: { onApplicationShutdown: jest.fn(() => Promise.resolve()) },
        runtimeDir: `/tmp/guardian-test-nonexistent-${id}`,
        state: 'running',
        reason: null,
        bootstrap: [],
        fallbackPeers: [],
        connected: true,
      });
    }

    return {
      service,
      realms,
      deleted,
      signed,
      running,
      renew: (next: string) => {
        chain = next;
      },
      setFallbackPeers: (next: string[]) => {
        fallbackPeers = next;
      },
      setIssuer: (next: string[]) => {
        issuer = next;
      },
    };
  };

  it('signs the guardian realm’s admin node again at once, under the chain just adopted', async () => {
    const { service, signed, renew } = setup();

    await service.sync();
    expect(signed).toEqual([]);

    renew('root-2');
    await service.sync();
    expect(signed).toEqual([{ realm: 'guardian', under: 'root-2' }]);

    // Nothing new: nothing signed.
    await service.sync();
    expect(signed).toHaveLength(1);
  });

  it('puts the standing credential back at the next round when putting it back failed', async () => {
    const { service, running } = setup();
    const office = running.get('office') as {
      row: { chain: string };
      client: { setRealmCred: jest.Mock<Promise<unknown>, [Buffer]> };
    };
    const install = office.client.setRealmCred;
    install
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('anchord is restarting'))
      .mockRejectedValueOnce(new Error('anchord is restarting'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    // The action's credential went on; the standing one did not come back.
    await service.withPower('office', 'block', () => Promise.resolve());
    expect(install).toHaveBeenCalledTimes(2);

    // Tried every round, and still owed after a round where it failed again.
    await service.sync();
    await service.sync();
    expect(install).toHaveBeenCalledTimes(4);
    expect(install.mock.calls[3][0].toString('base64')).toBe(office.row.chain);

    // Back on it: nothing left to put back.
    await service.sync();
    expect(install).toHaveBeenCalledTimes(4);
  });

  it('installs a renewed standing credential that failed to go on, without signing it again', async () => {
    const { service, signed, running, renew } = setup();
    const guardian = running.get('guardian') as {
      client: { setRealmCred: jest.Mock<Promise<unknown>, [Buffer]> };
    };
    const install = guardian.client.setRealmCred;
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await service.sync();
    renew('root-2');
    install.mockRejectedValueOnce(new Error('anchord is restarting'));
    await service.sync();

    // Signed and stored once; the install that failed is owed, and paid.
    expect(signed).toEqual([{ realm: 'guardian', under: 'root-2' }]);
    expect(install).toHaveBeenCalledTimes(2);
    expect(install.mock.calls[1][0].toString()).toBe('standing:guardian');

    await service.sync();
    expect(install).toHaveBeenCalledTimes(2);
  });

  it('settles its first round once the admin nodes have been brought in line', async () => {
    const { service, realms } = setup();

    service.onApplicationBootstrap();
    await service.firstRound;
    expect(realms.findAll).toHaveBeenCalledTimes(1);

    await service.onApplicationShutdown();
  });

  it('leaves a standing credential alone once it already reaches its sub-realm’s end', async () => {
    // The office delegation ends within the renewal window, and the standing
    // credential already ends with it: there is nothing longer to sign.
    const ends = new Date(
      Math.floor(Date.now() / 1000) * 1000 + 2 * 86_400_000,
    );
    const { service, signed, running } = setup({ officeEnds: ends });
    const office = running.get('office') as { row: { notAfter: Date } };
    office.row.notAfter = ends;

    await service.sync();
    await service.sync();

    expect(signed.filter((s) => s.realm === 'office')).toEqual([]);
  });

  it('restarts running admin nodes with the new fallbackPeers when genesisFallbackPeers changes', async () => {
    const peer = `anchor${'a'.repeat(51)}q@tls://gen1.example.gov:443`;
    const { service, running, setFallbackPeers } = setup();
    const office = running.get('office') as {
      client: {
        start: jest.Mock<Promise<unknown>, [unknown]>;
        stop: jest.Mock;
      };
      fallbackPeers: string[];
    };

    await service.sync();
    expect(office.client.start).not.toHaveBeenCalled();

    setFallbackPeers([peer]);
    await service.sync();

    expect(office.client.stop).toHaveBeenCalledTimes(1);
    expect(office.client.start).toHaveBeenCalledTimes(1);
    expect(office.client.start.mock.calls[0][0]).toMatchObject({
      fallbackPeers: [peer],
    });
    expect(office.fallbackPeers).toEqual([peer]);

    // Unchanged on the next round: no second restart.
    await service.sync();
    expect(office.client.start).toHaveBeenCalledTimes(1);
  });

  it('bootstraps from the issuer’s genesis nodes when this guardian has none of its own', async () => {
    const issuerPeer = 'genesis.issuer.example:4747';
    const { service, running, setIssuer } = setup();
    const office = running.get('office') as {
      client: { start: jest.Mock<Promise<unknown>, [unknown]> };
      bootstrap: string[];
      reason: string | null;
    };

    // No genesis node commissioned here; the issuer's credential lists one.
    setIssuer([issuerPeer]);
    await service.sync();

    expect(office.client.start).toHaveBeenCalledTimes(1);
    expect(office.client.start.mock.calls[0][0]).toMatchObject({
      bootstrap: [issuerPeer],
    });
    expect(office.bootstrap).toEqual([issuerPeer]);
    expect(office.reason).toBeNull();

    // Unchanged on the next round: no second restart.
    await service.sync();
    expect(office.client.start).toHaveBeenCalledTimes(1);
  });

  it('starts admin nodes with outboundOnly and all passive flags disabled', async () => {
    const issuerPeer = 'genesis.issuer.example:4747';
    const { service, running, setIssuer } = setup();
    const office = running.get('office') as {
      client: { start: jest.Mock<Promise<unknown>, [unknown]> };
    };

    setIssuer([issuerPeer]);
    await service.sync();

    expect(office.client.start).toHaveBeenCalledTimes(1);
    expect(office.client.start.mock.calls[0][0]).toMatchObject({
      outboundOnly: true,
      enableTun: false,
      relay: Tristate.TRISTATE_NO,
      portMapping: Tristate.TRISTATE_NO,
      holePunch: Tristate.TRISTATE_NO,
      lanDiscovery: Tristate.TRISTATE_NO,
      learnRoutes: Tristate.TRISTATE_NO,
    });
  });

  it('retires an archived realm without deadlocking and allows subsequent rounds and shutdown', async () => {
    const { service, realms, running, deleted } = setup();
    const office = running.get('office') as {
      client: { close: jest.Mock };
      daemon: { onApplicationShutdown: jest.Mock };
    };

    // Archive `office`: only `guardian` remains active.
    realms.findAll.mockResolvedValue([
      {
        id: 'guardian',
        name: 'guardian',
        parentRealmId: null,
        chain: 'guardian-1',
        notAfter: new Date(Date.now() + 365 * 86_400_000),
      },
    ]);

    await service.sync();

    expect(service.isTracked('office')).toBe(false);
    expect(service.isTracked('guardian')).toBe(true);
    expect(office.client.close).toHaveBeenCalledTimes(1);
    expect(office.daemon.onApplicationShutdown).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveLength(1);

    // Subsequent sync rounds and graceful shutdown must settle without hanging.
    await service.sync();
    await service.onApplicationShutdown();
  });

  it('allows observing() on expired-root cold start when grants is null and avoids N redundant grants() calls in bringUp()', async () => {
    const { service, realms, running } = setup();

    // Simulate cold start with lapsed root delegation: grants() fails once.
    realms.grants.mockRejectedValue(new Error('root delegation expired'));
    await service.sync();

    // Running admin nodes loaded before/during lapsed cold start must still be observable.
    expect(service.observing().map((o) => o.realm.id)).toEqual(
      expect.arrayContaining(['guardian', 'office']),
    );

    // Clear running map so bringUp() runs for multiple realms on lapsed cold start;
    // bringUp() must NOT repeat realms.grants() per realm (total = 1 per round, not N+1).
    realms.grants.mockClear();
    running.clear();
    // Stub bringUp's DB query so bringUp enters its refreshStanding step.
    const db = (service as unknown as { db: Record<string, unknown> }).db;
    db.select = () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([]),
        }),
      }),
    });
    // Spy on refreshStanding to verify bringUp skips it when roundGrantsFailed is true.
    const refreshSpy = jest.spyOn(
      service as unknown as { refreshStanding: () => Promise<void> },
      'refreshStanding',
    );
    // Provide admin_nodes rows but fail connect fast so bringUp executes up to refreshStanding.
    db.select = () => ({
      from: () => ({
        where: () => ({
          limit: () =>
            Promise.resolve([
              {
                id: 'an-1',
                realmId: 'office',
                anchorId: 'anchoradmin',
                taint: 'guardian-admin-x',
                chain: Buffer.from('standing').toString('base64'),
                notAfter: new Date(Date.now() + 7 * 86_400_000),
              },
            ]),
        }),
      }),
    });
    await service.sync();
    expect(realms.grants).toHaveBeenCalledTimes(1);
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('re-checks standingPending inside the per-realm lock and clears it when withPower restores standing', async () => {
    const { service, running } = setup();
    const office = running.get('office') as {
      state: string;
      standingPending?: boolean;
      client: { setRealmCred: jest.Mock };
    };
    office.standingPending = true;

    // Run a sync after withPower restores standing while holding the lock:
    // withPower's finally clears standingPending, so reconcileOne's queued lock turn
    // must NOT redundantly call setRealmCred again.
    let releaseAction!: () => void;
    const actionGate = new Promise<void>((r) => (releaseAction = r));
    const powerCall = service.withPower('office', 'block', () => actionGate);
    await new Promise((r) => setImmediate(r));

    const syncCall = service.sync();
    await new Promise((r) => setImmediate(r));

    releaseAction();
    await Promise.all([powerCall, syncCall]);

    expect(office.standingPending).toBe(false);
    // 1 call for elevated power cred + 1 call for standing restore in finally;
    // reconcileOne must NOT issue a 3rd setRealmCred after withPower already restored it!
    expect(office.client.setRealmCred).toHaveBeenCalledTimes(2);
  });

  it('skips refreshStanding when grants() fails after a root chain rotation even if stale grants are cached', async () => {
    const { service, realms, signed, running, renew } = setup();
    const guardian = running.get('guardian') as {
      row: { notAfter: Date };
      standingPending?: boolean;
    };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    // Warm sync populates this.grants for root-1.
    await service.sync();
    expect(signed).toEqual([]);

    // Root rotates to root-2, guardian's standing cred is due for renewal,
    // and grants() fails on this round.
    renew('root-2');
    guardian.row.notAfter = new Date(Date.now() + 60_000);
    realms.grants.mockRejectedValueOnce(new Error('root chain unreadable'));
    await service.sync();

    expect(realms.issueAdminCred).not.toHaveBeenCalled();
    expect(guardian.standingPending).toBeFalsy();
  });
});
