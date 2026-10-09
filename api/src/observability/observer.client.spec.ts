import { status as grpcStatus, type ServiceError } from '@grpc/grpc-js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AnchorClient } from '../anchor/anchor.client';
import { type AnchorConfig, loadAnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { anchorReason } from '../anchor/anchor.errors';
import { Reason, Tristate } from '../anchor/gen/anchor/v1/common';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import { Config } from '../anchor/gen/anchor/v1/lifecycle';
import { ObserverClient } from './observer.client';

/**
 * In-band telemetry, against real daemons: a member, and an observer that
 * orders telemetry from it.
 *
 * This is the mechanism the observers rest on, proved with nothing of guardian
 * around it: that an order from an anchor whose chain grants
 * `CAPABILITY_TELEMETRY` is answered across compartments, and that the same
 * order from an anchor whose realm was delegated without the power is refused
 * — which is why sub-realms are now delegated with it. Unpinned test pair, as
 * every suite here (see anchor.client.spec.ts).
 */
jest.setTimeout(120_000);

const BINARY = join(__dirname, '..', '..', 'bin', 'anchord-linux-amd64');
const inline = (value: Uint8Array) => ({
  source: { $case: 'inline' as const, inline: Buffer.from(value) },
});
const nanos = (ms: number) => BigInt(ms) * 1_000_000n;

describe('ObserverClient against real anchord', () => {
  const dirs: string[] = [];
  const daemons: AnchorDaemon[] = [];
  const clients: ObserverClient[] = [];
  let signer: AnchorClient;

  const daemonConfig = (allowCredentials: boolean): AnchorConfig => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'guardian-obs-'));
    dirs.push(runtimeDir);

    return {
      ...loadAnchorConfig({}),
      binary: BINARY,
      runtimeDir,
      credentialsDir: join(runtimeDir, 'creds'),
      socketPath: join(runtimeDir, 'd.sock'),
      tokenFile: join(runtimeDir, 'token'),
      pidFile: join(runtimeDir, 'anchord.pid'),
      allowCredentials,
    };
  };

  /** A daemon hosting no Credentials service, and a Lifecycle/Node client. */
  const hostDaemon = async () => {
    const config = daemonConfig(false);
    const daemon = new AnchorDaemon(config);
    const client = new ObserverClient(daemon, config);
    daemons.push(daemon);
    clients.push(client);
    await client.connect(() => undefined);

    return client;
  };

  beforeAll(async () => {
    const config = daemonConfig(true);
    const daemon = new AnchorDaemon(config);
    daemons.push(daemon);
    signer = new AnchorClient(daemon, config);
    await signer.ready();
  });

  afterAll(async () => {
    for (const client of clients) client.close();
    for (const daemon of daemons) await daemon.onApplicationShutdown();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A genesis, a realm delegated from it with `caps`, a member, and an
   * observer in a compartment of its own — both started, the observer
   * bootstrapping from the member.
   */
  const realmWith = async (
    caps: Capability[],
    options: { observerBootstrap?: 'member' | 'none' } = {},
  ) => {
    const genesis = await signer.generateRealmRoot();
    const sub = await signer.generateRealmRoot();
    const now = Date.now();

    const { chain: delegation } = await signer.issueRealmCred({
      root: inline(genesis.seed),
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      subjectPublicKey: sub.publicKey,
      pathLen: 0,
      notBeforeUnixNanos: nanos(now),
      notAfterUnixNanos: nanos(now + 86_400_000),
      caps,
    });

    const admit = async (memberCaps: Capability[], taints: string[]) => {
      const identity = await signer.generateIdentity();
      const { chain } = await signer.issueAnchorCred({
        root: inline(sub.seed),
        rootPassphrase: undefined,
        parentChain: Buffer.from(delegation),
        member: identity.id,
        notBeforeUnixNanos: nanos(now),
        notAfterUnixNanos: nanos(now + 86_400_000),
        caps: memberCaps,
        taints,
      });

      return { identity, chain: Buffer.from(chain), taints };
    };

    const configOf = (
      who: Awaited<ReturnType<typeof admit>>,
      bootstrap: string[],
    ) =>
      Config.fromPartial({
        identity: inline(who.identity.identity),
        realmRoot: inline(genesis.publicKey),
        realmCred: inline(who.chain),
        listenPort: 0,
        bootstrap,
        taints: who.taints,
        // Two anchors on one host would otherwise find each other by LAN
        // discovery, bootstrap list or not.
        lanDiscovery: Tristate.TRISTATE_NO,
      });

    const start = async (
      who: Awaited<ReturnType<typeof admit>>,
      bootstrap: string[],
    ) => {
      const client = await hostDaemon();
      const started = await client.start(configOf(who, bootstrap));

      return { client, started };
    };

    const member = await start(await admit([], []), []);
    const port = member.started.listenAddrs[0].split(':').at(-1);
    const memberAddr = `127.0.0.1:${port}`;
    const asObserver = await admit(
      [Capability.CAPABILITY_TELEMETRY],
      [`guardian-observer-${Date.now().toString(16)}`],
    );
    const observer = await start(
      asObserver,
      options.observerBootstrap === 'none' ? [] : [memberAddr],
    );

    /** A fresh anchor in the observer's daemon, as `ObserverService` does. */
    const restartObserver = async (bootstrap: string[]) => {
      await observer.client.stop();
      await observer.client.start(configOf(asObserver, bootstrap));
    };

    return { member, observer, memberAddr, restartObserver };
  };

  /** Orders telemetry until the observer has a path, or the budget runs out. */
  const order = async (observer: ObserverClient, peer: string) => {
    let last: unknown;
    for (let i = 0; i < 40; i += 1) {
      try {
        return await observer.collectTelemetry(peer, 5_000);
      } catch (error) {
        last = error;
        if (
          anchorReason(error as ServiceError) !==
          Reason.REASON_ORDER_UNREACHABLE
        ) {
          throw error;
        }
        await observer.connectPeer(peer, 5_000).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    throw last;
  };

  it('is answered by a member of its realm, across compartments', async () => {
    const { member, observer } = await realmWith([
      Capability.CAPABILITY_TELEMETRY,
    ]);

    const answer = await order(observer.client, member.started.id);

    // The member's own report: its id, a live uptime, the observer's
    // connection among its own. Different compartments, and the answer still
    // comes back -- taints gate data, not orders.
    expect(answer.peer).toBe(member.started.id);
    expect(answer.uptimeNanos).toBeGreaterThan(0n);
    expect(answer.connections).toBeGreaterThanOrEqual(1);
    expect(answer.mtu).toBeGreaterThan(0);
  });

  /**
   * anchor reads its bootstrap list at start and nowhere else, so an observer
   * started before the first genesis node existed finds nobody until its anchor
   * is started again — which is what `ObserverService` does when the genesis
   * tier changes, in the same daemon, with no restart of the process.
   */
  it('takes a new bootstrap list by starting a fresh anchor', async () => {
    const { member, observer, memberAddr, restartObserver } = await realmWith(
      [Capability.CAPABILITY_TELEMETRY],
      { observerBootstrap: 'none' },
    );

    const lonely = await observer.client
      .collectTelemetry(member.started.id, 2_000)
      .then(
        () => null,
        (error: ServiceError) => error,
      );
    expect(anchorReason(lonely!)).toBe(Reason.REASON_ORDER_UNREACHABLE);

    await restartObserver([memberAddr]);
    const answer = await order(observer.client, member.started.id);

    expect(answer.peer).toBe(member.started.id);
  });

  it('is refused when the realm was delegated without the power', async () => {
    const { member, observer } = await realmWith([]);

    // The power is intersected down the chain, so a credential carrying it
    // under a delegation that withheld it holds nothing -- and the asker
    // refuses itself before anything is signed.
    const refused = await order(observer.client, member.started.id).then(
      () => null,
      (error: ServiceError) => error,
    );

    expect(refused?.code).toBe(grpcStatus.PERMISSION_DENIED);
    expect(anchorReason(refused!)).toBe(Reason.REASON_ORDER_REFUSED);
  });
});
