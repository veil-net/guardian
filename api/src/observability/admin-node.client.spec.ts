import { status as grpcStatus, type ServiceError } from '@grpc/grpc-js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AnchorClient } from '../anchor/anchor.client';
import { type AnchorConfig, loadAnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { anchorReason } from '../anchor/anchor.errors';
import {
  CryptoGateMode,
  CryptoUnknownAction,
  DNSSinkholeAction,
  Reason,
  Tristate,
} from '../anchor/gen/anchor/v1/common';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import { Config } from '../anchor/gen/anchor/v1/lifecycle';
import {
  CanaryAction,
  PolicyDstMatchKind,
  PolicyPeerMatchKind,
  PolicyRuleAction,
} from '../anchor/gen/anchor/v1/node';
import { givenCredential, PINNED_ANCHORD } from '../testing/credential';
import { startSigner } from '../testing/signer';
import { AdminNodeClient } from './admin-node.client';

/**
 * In-band telemetry and control, against real daemons: a member, and an admin
 * node that orders telemetry from it and acts on it.
 *
 * This is the mechanism the admin nodes rest on, proved with nothing of
 * guardian around it:
 *
 *  - an order from an anchor whose chain grants `CAPABILITY_TELEMETRY` is
 *    answered across compartments, and refused when the realm was delegated
 *    without the power;
 *  - a power that acts on members is held only while a credential carrying it
 *    is installed: an admin node on its standing credential is refused, the
 *    same node acts once a credential carrying the power is swapped in, and
 *    what it did — a block, a taint move — stands after the standing one is
 *    put back;
 *  - a member moved to other compartments still takes a renewal that grants
 *    the ones it was issued, and refuses one that grants the moved set — which
 *    is why guardian never writes a move into `nodes.taints`.
 *
 * The pinned pair, each realm a sub-realm of the given credential's
 * (`src/testing/credential.ts`). Its chain is production's, so every anchor
 * here stays on this host: loopback bootstrap only, and no LAN discovery, port
 * mapping or hole punching.
 */
jest.setTimeout(120_000);

const given = givenCredential();
const inline = (value: Uint8Array) => ({
  source: { $case: 'inline' as const, inline: Buffer.from(value) },
});
const nanos = (ms: number) => BigInt(ms) * 1_000_000n;

const EVERY_POWER = [
  Capability.CAPABILITY_TELEMETRY,
  Capability.CAPABILITY_BLOCK,
  Capability.CAPABILITY_TAINT,
  Capability.CAPABILITY_SUBNETS,
  Capability.CAPABILITY_POLICY,
  Capability.CAPABILITY_DATA,
  Capability.CAPABILITY_DEFENSE,
];

describe('AdminNodeClient against real anchord', () => {
  const dirs: string[] = [];
  const daemons: AnchorDaemon[] = [];
  const clients: AdminNodeClient[] = [];
  let signer: AnchorClient;
  let stopSigner: () => Promise<void>;

  /** A daemon hosting no Credentials service: an admin node's, or a member's. */
  const daemonConfig = (): AnchorConfig => {
    const runtimeDir = mkdtempSync(join(tmpdir(), 'guardian-adm-'));
    dirs.push(runtimeDir);

    return {
      ...loadAnchorConfig({}),
      binary: PINNED_ANCHORD,
      runtimeDir,
      credentialsDir: join(runtimeDir, 'creds'),
      socketPath: join(runtimeDir, 'd.sock'),
      tokenFile: join(runtimeDir, 'token'),
      pidFile: join(runtimeDir, 'anchord.pid'),
      allowCredentials: false,
    };
  };

  /** Such a daemon, and a Lifecycle/Node client to it. */
  const hostDaemon = async () => {
    const config = daemonConfig();
    const daemon = new AnchorDaemon(config);
    const client = new AdminNodeClient(daemon, config);
    daemons.push(daemon);
    clients.push(client);
    await client.connect(() => undefined);

    return client;
  };

  beforeAll(async () => {
    ({ client: signer, stop: stopSigner } = await startSigner('adm'));
  });

  afterAll(async () => {
    for (const client of clients) client.close();
    for (const daemon of daemons) await daemon.onApplicationShutdown();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    await stopSigner?.();
  });

  /**
   * A sub-realm of the given realm delegated `caps`, a member, and an admin
   * node in a compartment of its own holding only telemetry — both started,
   * the admin node bootstrapping from the member. The member keeps a
   * directory, as conflux's anchors do, so it can be moved and re-routed.
   */
  const realmWith = async (
    caps: Capability[],
    options: { adminBootstrap?: 'member' | 'none' } = {},
  ) => {
    const sub = await signer.generateRealmRoot();
    const now = Date.now();

    const { chain: delegation } = await signer.issueRealmCred({
      root: inline(given.key),
      rootPassphrase: undefined,
      parentChain: given.chain,
      subjectPublicKey: sub.publicKey,
      pathLen: 0,
      notBeforeUnixNanos: nanos(now),
      notAfterUnixNanos: nanos(now + 86_400_000),
      caps,
      maxRealms: 0,
      maxNodes: 0,
    });

    /** A credential under the realm for an identity, as `issueAdminCred` signs. */
    const credFor = async (
      id: string,
      memberCaps: Capability[],
      taints: string[],
      lifetimeMs = 86_400_000,
    ) => {
      const { chain } = await signer.issueAnchorCred({
        root: inline(sub.seed),
        rootPassphrase: undefined,
        parentChain: Buffer.from(delegation),
        member: id,
        notBeforeUnixNanos: nanos(Date.now()),
        notAfterUnixNanos: nanos(Date.now() + lifetimeMs),
        caps: memberCaps,
        taints,
      });

      return Buffer.from(chain);
    };

    const admit = async (memberCaps: Capability[], taints: string[]) => {
      const identity = await signer.generateIdentity();
      const chain = await credFor(identity.id, memberCaps, taints);

      return { identity, chain, taints };
    };

    const configOf = (
      who: Awaited<ReturnType<typeof admit>>,
      bootstrap: string[],
    ) =>
      Config.fromPartial({
        identity: inline(who.identity.identity),
        realmRoot: inline(given.genesis),
        realmCred: inline(who.chain),
        listenPort: 0,
        bootstrap,
        taints: who.taints,
        // Inside the daemon's credentials directory, as guardian's admin nodes
        // and conflux's anchors keep theirs: a member without one refuses to
        // be moved or re-routed.
        dir: 'state',
        // Two anchors on one host would otherwise find each other by LAN
        // discovery, bootstrap list or not. And nothing that would put this
        // production chain in front of anything beyond loopback: no port
        // mapped on the host's gateway, no hole punched.
        lanDiscovery: Tristate.TRISTATE_NO,
        portMapping: Tristate.TRISTATE_NO,
        holePunch: Tristate.TRISTATE_NO,
      });

    const start = async (
      who: Awaited<ReturnType<typeof admit>>,
      bootstrap: string[],
    ) => {
      const client = await hostDaemon();
      const started = await client.start(configOf(who, bootstrap));

      return { client, started };
    };

    const asMember = await admit([], []);
    const member = await start(asMember, []);
    const port = member.started.listenAddrs[0].split(':').at(-1);
    const memberAddr = `127.0.0.1:${port}`;
    const asAdmin = await admit(
      [Capability.CAPABILITY_TELEMETRY],
      [`guardian-admin-${Date.now().toString(16)}`],
    );
    const admin = await start(
      asAdmin,
      options.adminBootstrap === 'none' ? [] : [memberAddr],
    );

    /** A fresh anchor in the admin node's daemon, as `AdminNodeService` does. */
    const restartAdmin = async (bootstrap: string[]) => {
      await admin.client.stop();
      await admin.client.start(configOf(asAdmin, bootstrap));
    };

    /**
     * Swaps a credential carrying `power` into the admin node, as
     * `AdminNodeService.withPower` does — the standing powers and the one
     * asked for, in the node's own compartment, ten minutes long — and the
     * standing one back.
     */
    const holding = (power: Capability) =>
      credFor(
        admin.started.id,
        [Capability.CAPABILITY_TELEMETRY, power],
        asAdmin.taints,
        10 * 60_000,
      ).then((chain) => admin.client.setRealmCred(chain));
    const standing = () => admin.client.setRealmCred(asAdmin.chain);

    /** A renewal for the member, granting `taints`. */
    const renewMember = async (taints: string[]) =>
      member.client.setRealmCred(await credFor(member.started.id, [], taints));

    return {
      member,
      admin,
      memberAddr,
      restartAdmin,
      holding,
      standing,
      renewMember,
    };
  };

  /** Orders telemetry until the admin node has a path, or the budget runs out. */
  const order = async (admin: AdminNodeClient, peer: string) => {
    let last: unknown;
    for (let i = 0; i < 40; i += 1) {
      try {
        return await admin.collectTelemetry(peer, 5_000);
      } catch (error) {
        last = error;
        if (
          anchorReason(error as ServiceError) !==
          Reason.REASON_ORDER_UNREACHABLE
        ) {
          throw error;
        }
        await admin.connectPeer(peer, 5_000).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    throw last;
  };

  const refusal = <T>(call: Promise<T>) =>
    call.then(
      () => null,
      (error: ServiceError) => error,
    );

  it('is answered by a member of its realm, across compartments', async () => {
    const { member, admin } = await realmWith([
      Capability.CAPABILITY_TELEMETRY,
    ]);

    const answer = await order(admin.client, member.started.id);

    // The member's own report: its id, a live uptime, the admin node's
    // connection among its own. Different compartments, and the answer still
    // comes back -- taints gate data, not orders.
    expect(answer.peer).toBe(member.started.id);
    expect(answer.uptimeNanos).toBeGreaterThan(0n);
    expect(answer.connections).toBeGreaterThanOrEqual(1);
    expect(answer.mtu).toBeGreaterThan(0);

    const listed = await admin.client.listPeers();
    expect(listed.peers.some((p) => p.id === member.started.id)).toBe(true);
  });

  /**
   * anchor reads its bootstrap list at start and nowhere else, so an admin
   * node started before the first genesis node existed finds nobody until its
   * anchor is started again — which is what `AdminNodeService` does when the
   * genesis tier changes, in the same daemon, with no restart of the process.
   */
  it('takes a new bootstrap list by starting a fresh anchor', async () => {
    const { member, admin, memberAddr, restartAdmin } = await realmWith(
      [Capability.CAPABILITY_TELEMETRY],
      { adminBootstrap: 'none' },
    );

    const lonely = await refusal(
      admin.client.collectTelemetry(member.started.id, 2_000),
    );
    expect(anchorReason(lonely!)).toBe(Reason.REASON_ORDER_UNREACHABLE);

    await restartAdmin([memberAddr]);
    const answer = await order(admin.client, member.started.id);

    expect(answer.peer).toBe(member.started.id);
  });

  it('is refused when the realm was delegated without the power', async () => {
    const { member, admin } = await realmWith([]);

    // The power is intersected down the chain, so a credential carrying it
    // under a delegation that withheld it holds nothing -- and the asker
    // refuses itself before anything is signed.
    const refused = await refusal(order(admin.client, member.started.id));

    expect(refused?.code).toBe(grpcStatus.PERMISSION_DENIED);
    expect(anchorReason(refused!)).toBe(Reason.REASON_ORDER_REFUSED);
  });

  it('blocks a member only while it holds block, and the block stands', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    // The admin node has met the member: telemetry proved which realm it is
    // in, which is what a block is checked against before it is signed.
    await order(admin.client, peer);

    const unpowered = await refusal(
      admin.client.blockPeer(
        peer,
        { reason: 'test', notAfterUnixNanos: 0n },
        10_000,
      ),
    );
    expect(anchorReason(unpowered!)).toBe(Reason.REASON_BLOCK_REFUSED);

    await holding(Capability.CAPABILITY_BLOCK);
    await admin.client.blockPeer(
      peer,
      { reason: 'lost in transit', notAfterUnixNanos: 0n },
      30_000,
    );
    await standing();

    // Signed while the power was held, so it stands with the standing
    // credential back in place: members check it as of when it was signed.
    const { blocks } = await admin.client.listBlocks();
    expect(blocks).toEqual([
      expect.objectContaining({
        peer,
        issuer: admin.started.id,
        reason: 'lost in transit',
        notAfterUnixNanos: 0n,
      }),
    ]);

    // Lifting it is a power too.
    const unliftable = await refusal(admin.client.unblockPeer(peer, 10_000));
    expect(anchorReason(unliftable!)).toBe(Reason.REASON_BLOCK_REFUSED);

    await holding(Capability.CAPABILITY_BLOCK);
    await admin.client.unblockPeer(peer, 30_000);
    await standing();

    expect((await admin.client.listBlocks()).blocks).toEqual([]);
  });

  it('moves a member, which still renews into the compartments it was issued', async () => {
    const { member, admin, holding, standing, renewMember } =
      await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);

    const unpowered = await refusal(
      admin.client.setPeerTaints(peer, ['moved'], 10_000),
    );
    expect(anchorReason(unpowered!)).toBe(Reason.REASON_ORDER_REFUSED);

    await holding(Capability.CAPABILITY_TAINT);
    const { gen } = await admin.client.setPeerTaints(peer, ['moved'], 30_000);
    const read = await admin.client.readPeerTaints(peer, 10_000);
    await standing();

    expect(gen).toBe(1n);
    expect(read.gen).toBe(1n);
    expect(read.tags).toHaveLength(1);

    // A renewal is held to the set the member's credential granted, not to
    // the one it was moved to: the commissioned set renews, the moved one is
    // refused.
    await expect(renewMember([])).resolves.toBeDefined();
    const moved = await refusal(renewMember(['moved']));
    expect(anchorReason(moved!)).toBe(Reason.REASON_CRED_TAINTS);
  });

  it('overwrites what a member serves only while it holds subnets', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);

    const unpowered = await refusal(
      admin.client.setPeerSubnets(peer, [], 10_000),
    );
    expect(anchorReason(unpowered!)).toBe(Reason.REASON_ORDER_REFUSED);

    await holding(Capability.CAPABILITY_SUBNETS);
    await admin.client.setPeerSubnets(peer, [], 30_000);
    const { subnets } = await admin.client.readPeerSubnets(peer, 10_000);
    await standing();

    // Empty serves nothing, and the list is the order's now: it names the
    // admin node as the member that wrote it.
    expect(subnets?.entries).toEqual([]);
    expect(subnets?.offered).toEqual([]);
    expect(subnets?.by).toBe(admin.started.id);
    expect(subnets?.atUnixNanos).toBeGreaterThan(0n);
  });

  it('quarantines and unquarantines a member only while holding policy, and keeps the entry on standing creds', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);

    expect((await admin.client.listQuarantines()).quarantines).toEqual([]);

    const unpowered = await refusal(
      admin.client.quarantinePeer(
        peer,
        {
          reason: 'suspected beacon',
          allowTaints: ['remediation'],
          notAfterUnixNanos: 0n,
        },
        10_000,
      ),
    );
    expect(anchorReason(unpowered!)).toBe(Reason.REASON_POLICY_REFUSED);

    const notAfter = nanos(Date.now() + 3_600_000);
    await holding(Capability.CAPABILITY_POLICY);
    const quarantined = await admin.client.quarantinePeer(
      peer,
      {
        reason: 'suspected beacon',
        allowPrefixes: ['10.99.0.0/24'],
        allowTaints: ['remediation'],
        notAfterUnixNanos: notAfter,
      },
      30_000,
    );
    await standing();

    expect(quarantined.reached).toBeGreaterThanOrEqual(1);
    const { quarantines } = await admin.client.listQuarantines();
    expect(quarantines).toHaveLength(1);
    expect(quarantines[0].target).toBe(peer);
    expect(quarantines[0].issuer).toBe(admin.started.id);
    expect(quarantines[0].notAfterUnixNanos).toBe(notAfter);
    expect(quarantines[0].quarantine).toEqual({
      reason: 'suspected beacon',
      allowPeers: [],
      allowPrefixes: ['10.99.0.0/24'],
      allowTaints: ['remediation'],
    });

    const unliftable = await refusal(
      admin.client.unquarantinePeer(peer, 10_000),
    );
    expect(anchorReason(unliftable!)).toBe(Reason.REASON_POLICY_REFUSED);

    await holding(Capability.CAPABILITY_POLICY);
    await admin.client.unquarantinePeer(peer, 30_000);
    await standing();

    expect((await admin.client.listQuarantines()).quarantines).toEqual([]);
  });

  it('collects a snapshot on standing telemetry, and runs killFlows and rekeyPeer only while holding policy', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);

    // Standing telemetry suffices for OrderSnapshot.
    const snapshot = await admin.client.collectSnapshot(
      peer,
      { includeCbom: false, maxEntries: 10 },
      30_000,
    );
    expect(snapshot.target).toBe(peer);
    expect(snapshot.observerRunning).toBe(false);
    expect(snapshot.activeSessions).toBeGreaterThanOrEqual(1);

    // KillFlows and RekeyPeer require CAPABILITY_POLICY.
    const killRefused = await refusal(
      admin.client.killFlows(peer, { proto: 6, dstPort: 443 }, 10_000),
    );
    expect(anchorReason(killRefused!)).toBe(Reason.REASON_ORDER_REFUSED);

    const rekeyRefused = await refusal(
      admin.client.rekeyPeer(peer, undefined, 10_000),
    );
    expect(anchorReason(rekeyRefused!)).toBe(Reason.REASON_ORDER_REFUSED);

    await holding(Capability.CAPABILITY_POLICY);
    const killed = await admin.client.killFlows(
      peer,
      { proto: 6, dstPort: 443 },
      30_000,
    );
    const rekeyed = await admin.client.rekeyPeer(peer, undefined, 30_000);
    await standing();

    expect(killed.target).toBe(peer);
    expect(killed.flowsKilled).toBeGreaterThanOrEqual(0);
    expect(killed.rstsSent).toBeGreaterThanOrEqual(0);
    expect(rekeyed.target).toBe(peer);
    expect(rekeyed.sessionsRotated).toBeGreaterThanOrEqual(0);
    expect(typeof rekeyed.certRotated).toBe('boolean');
  });

  it('publishes, lists on standing creds, and deletes replicated policies and JIT grants', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);
    const now = Date.now();
    const notAfter = nanos(now + 3_600_000);

    // Standing list calls succeed without CAPABILITY_POLICY.
    expect((await admin.client.listPolicyRules()).entries).toEqual([]);
    expect((await admin.client.listJitGrants()).grants).toEqual([]);
    expect((await admin.client.listRateLimits()).entries).toEqual([]);
    expect((await admin.client.listResidencies()).entries).toEqual([]);
    expect((await admin.client.listCanaries()).entries).toEqual([]);
    expect((await admin.client.listCryptoGates()).entries).toEqual([]);
    expect((await admin.client.listDnsPolicies()).entries).toEqual([]);

    // Mutations are refused without CAPABILITY_POLICY.
    const unpowered = await refusal(
      admin.client.publishPolicyRules(
        peer,
        {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'allow-https',
              action: PolicyRuleAction.POLICY_RULE_ACTION_ALLOW,
              peerKind: PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ANY,
              peerId: '',
              realmId: '',
              taint: '',
              dstKind: PolicyDstMatchKind.POLICY_DST_MATCH_KIND_SELF,
              dstPrefix: '',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
          ],
        },
        notAfter,
        10_000,
      ),
    );
    expect(anchorReason(unpowered!)).toBe(Reason.REASON_POLICY_REFUSED);

    await holding(Capability.CAPABILITY_POLICY);

    await admin.client.publishPolicyRules(
      peer,
      {
        defaultDeny: true,
        outboundOnly: false,
        rules: [
          {
            id: 'allow-https',
            action: PolicyRuleAction.POLICY_RULE_ACTION_ALLOW,
            peerKind: PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ANY,
            peerId: '',
            realmId: '',
            taint: '',
            dstKind: PolicyDstMatchKind.POLICY_DST_MATCH_KIND_SELF,
            dstPrefix: '',
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 100,
          },
        ],
      },
      notAfter,
      30_000,
    );

    await admin.client.grantJit(
      {
        grantId: 'jit-test-1',
        target: peer,
        peer: admin.started.id,
        dstPrefix: '10.10.0.0/24',
        proto: 6,
        portMin: 22,
        portMax: 22,
        notBeforeUnixNanos: 0n,
        notAfterUnixNanos: notAfter,
      },
      30_000,
    );

    await admin.client.publishRateLimit(
      peer,
      {
        packetsPerSec: 1000,
        packetsBurst: 2000,
        newFlowsPerSec: 50,
        newFlowsBurst: 100,
        synsPerSec: 25,
        synsBurst: 50,
      },
      notAfter,
      30_000,
    );

    await admin.client.publishResidency(
      peer,
      {
        rules: [
          {
            id: 'sovereign-relay',
            matchTaints: [],
            matchRealms: [],
            requireRelayTaints: ['au-relay'],
            requireRelayRealms: [],
            denyRelayTaints: [],
            denyRelayRealms: [],
            requireExitTaints: [],
            requireExitRealms: [],
            denyExitTaints: [],
            denyExitRealms: [],
          },
        ],
      },
      notAfter,
      30_000,
    );

    await holding(Capability.CAPABILITY_DEFENSE);
    await admin.client.publishCanary(
      peer,
      {
        rules: [
          {
            id: 'decoy-smb',
            dstPrefix: '10.99.99.0/24',
            proto: 6,
            portMin: 445,
            portMax: 445,
            action: CanaryAction.CANARY_ACTION_BLACKHOLE,
            banner: '',
            autoQuarantine: false,
            autoQuarantineTtlSec: 0,
          },
        ],
      },
      notAfter,
      30_000,
    );
    await holding(Capability.CAPABILITY_POLICY);

    await admin.client.publishCryptoGate(
      peer,
      {
        id: 'cg-tls13',
        mode: CryptoGateMode.CRYPTO_GATE_MODE_AUDIT,
        denyPlaintext: true,
        minTlsVersion: 0x0304,
        requirePqc: true,
        unknownAction: CryptoUnknownAction.CRYPTO_UNKNOWN_ACTION_ALLOW,
        exemptDns: true,
        allowPorts: [53],
        matchTaints: [],
      },
      notAfter,
      30_000,
    );

    await admin.client.publishDns(
      peer,
      {
        id: 'dns-corp',
        records: [
          {
            name: 'api.internal',
            target: peer,
            ttl: 60,
            canary: false,
            autoQuarantine: false,
            autoQuarantineTtlSec: 0,
          },
        ],
        splitZones: [],
        sinkholes: [
          {
            id: 'sink-c2',
            domain: 'c2.example',
            action: DNSSinkholeAction.DNS_SINKHOLE_ACTION_NXDOMAIN,
            redirectIp: '',
            canary: false,
          },
        ],
      },
      notAfter,
      30_000,
    );

    await standing();

    expect((await admin.client.listPolicyRules()).entries).toHaveLength(1);
    const listedJit = (await admin.client.listJitGrants()).grants;
    expect(listedJit).toHaveLength(1);
    expect(listedJit[0].grantId).toBe('jit-test-1');
    expect(listedJit[0].dstPrefix).toBe('10.10.0.0/24');
    expect((await admin.client.listRateLimits()).entries).toHaveLength(1);
    expect((await admin.client.listResidencies()).entries).toHaveLength(1);
    expect((await admin.client.listCanaries()).entries).toHaveLength(1);
    const listedCrypto = (await admin.client.listCryptoGates()).entries;
    expect(listedCrypto).toHaveLength(1);
    expect(listedCrypto[0].policy?.minTlsVersion).toBe(0x0304);
    expect(listedCrypto[0].policy?.exemptDns).toBe(true);
    expect(listedCrypto[0].policy?.allowPorts).toEqual([53]);
    expect((await admin.client.listDnsPolicies()).entries).toHaveLength(1);

    await holding(Capability.CAPABILITY_POLICY);
    await admin.client.deletePolicyRules(peer, 30_000);
    await admin.client.revokeJit(peer, 'jit-test-1', 30_000);
    await admin.client.deleteRateLimit(peer, 30_000);
    await admin.client.deleteResidency(peer, 30_000);
    await admin.client.deleteCryptoGate(peer, 30_000);
    await admin.client.deleteDns(peer, 30_000);
    await holding(Capability.CAPABILITY_DEFENSE);
    await admin.client.deleteCanary(peer, 30_000);
    await standing();

    expect((await admin.client.listPolicyRules()).entries).toEqual([]);
    expect((await admin.client.listJitGrants()).grants).toEqual([]);
    expect((await admin.client.listRateLimits()).entries).toEqual([]);
    expect((await admin.client.listResidencies()).entries).toEqual([]);
    expect((await admin.client.listCanaries()).entries).toEqual([]);
    expect((await admin.client.listCryptoGates()).entries).toEqual([]);
    expect((await admin.client.listDnsPolicies()).entries).toEqual([]);
  });

  it('publishes, lists on standing creds, and deletes active-defense policies', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);
    const notAfter = nanos(Date.now() + 1_800_000);

    expect((await admin.client.listTarpits()).entries).toEqual([]);
    expect((await admin.client.listMirages()).entries).toEqual([]);
    expect((await admin.client.listFreezeEgresses()).entries).toEqual([]);
    expect((await admin.client.listRedirects()).entries).toEqual([]);

    // Standing credential lacks CAPABILITY_DEFENSE and must be refused.
    await expect(
      admin.client.publishTarpit(
        peer,
        {
          id: 'tp-standing',
          dstPrefix: '10.20.0.0/24',
          portMin: 22,
          portMax: 22,
          windowSize: 0,
          banner: '',
          trickleIntervalMs: 0,
          mode: 0,
          jitterPct: 0,
        },
        notAfter,
        30_000,
      ),
    ).rejects.toThrow();

    await holding(Capability.CAPABILITY_DEFENSE);

    await admin.client.publishTarpit(
      peer,
      {
        id: 'tp-1',
        dstPrefix: '10.20.0.0/24',
        portMin: 22,
        portMax: 22,
        windowSize: 0,
        banner: '',
        trickleIntervalMs: 0,
        mode: 0,
        jitterPct: 0,
      },
      notAfter,
      30_000,
    );

    await admin.client.publishMirage(
      peer,
      {
        id: 'mg-1',
        prefixes: ['10.30.0.0/24'],
        ports: [22, 443],
        banners: ['SSH-2.0-OpenSSH_9.0'],
        densityPct: 0,
        personaMix: 0,
        respondIcmp: false,
        simulateGateway: false,
        jitterRtt: false,
        dnsZone: '',
      },
      notAfter,
      30_000,
    );

    await admin.client.publishFreezeEgress(
      peer,
      {
        id: 'fe-1',
        reason: 'suspected exfil',
        sendIcmp: true,
        allowPrefixes: ['10.99.0.0/24'],
      },
      notAfter,
      30_000,
    );

    await admin.client.publishRedirect(
      peer,
      {
        id: 'rd-1',
        rules: [
          {
            id: 'rd-1',
            dstPrefix: '10.40.0.0/24',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotAddr: '10.40.0.99',
            honeypotPort: 8443,
            fallback: 0,
          },
        ],
      },
      notAfter,
      30_000,
    );

    await standing();

    const tarpits = (await admin.client.listTarpits()).entries;
    expect(tarpits).toHaveLength(1);
    expect(tarpits[0].policy?.id).toBe('tp-1');
    expect(tarpits[0].policy?.trickleIntervalMs).toBe(0);
    const mirages = (await admin.client.listMirages()).entries;
    expect(mirages).toHaveLength(1);
    expect(mirages[0].policy?.ports).toEqual([22, 443]);
    const freezes = (await admin.client.listFreezeEgresses()).entries;
    expect(freezes).toHaveLength(1);
    expect(freezes[0].policy?.reason).toBe('suspected exfil');
    expect(freezes[0].policy?.sendIcmp).toBe(true);
    const redirects = (await admin.client.listRedirects()).entries;
    expect(redirects).toHaveLength(1);
    expect(redirects[0].policy?.rules[0]?.honeypotPort).toBe(8443);

    await holding(Capability.CAPABILITY_DEFENSE);
    await admin.client.deleteTarpit(peer, 30_000);
    await admin.client.deleteMirage(peer, 30_000);
    await admin.client.deleteFreezeEgress(peer, 30_000);
    await admin.client.deleteRedirect(peer, 30_000);
    await standing();

    expect((await admin.client.listTarpits()).entries).toEqual([]);
    expect((await admin.client.listMirages()).entries).toEqual([]);
    expect((await admin.client.listFreezeEgresses()).entries).toEqual([]);
    expect((await admin.client.listRedirects()).entries).toEqual([]);
  });

  it('publishes, lists on standing creds, refuses without CAPABILITY_DATA, and deletes PolicyDataACL and PolicyDataFreeze', async () => {
    const { member, admin, holding, standing } = await realmWith(EVERY_POWER);
    const peer = member.started.id;
    await order(admin.client, peer);
    const notAfter = nanos(Date.now() + 1_800_000);

    expect((await admin.client.listDataAcls()).entries).toEqual([]);
    expect((await admin.client.listDataFreezes()).entries).toEqual([]);

    // Standing credential lacks CAPABILITY_DATA and must be refused.
    await expect(
      admin.client.publishDataAcl(
        {
          id: 'acl-standing',
          bucket: 'backups',
          defaultDeny: true,
          rules: [],
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
        notAfter,
        30_000,
      ),
    ).rejects.toThrow();

    await holding(Capability.CAPABILITY_DATA);

    await admin.client.publishDataAcl(
      {
        id: 'acl-backups',
        bucket: 'backups',
        defaultDeny: true,
        rules: [
          {
            id: 'allow-read',
            action: PolicyRuleAction.POLICY_RULE_ACTION_ALLOW,
            peerKind: PolicyPeerMatchKind.POLICY_PEER_MATCH_KIND_ID,
            peerId: peer,
            realmId: '',
            taint: '',
            keyPrefix: 'daily/',
            ops: 'get,list',
            priority: 100,
          },
        ],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: ['canary/'],
        requireJitDekWrap: false,
        opsPerSec: 500,
        maxConcurrentStreams: 32,
      },
      notAfter,
      30_000,
    );

    await admin.client.publishDataFreeze(
      {
        id: 'frz-worm',
        bucket: 'backups',
        suspect: '',
        reason: 'quarterly hold',
        decoyBucket: '',
      },
      0n,
      30_000,
    );

    await admin.client.publishDataFreeze(
      {
        id: 'frz-decoy',
        bucket: 'backups',
        suspect: peer,
        reason: 'suspected exfil',
        decoyBucket: 'decoy-backups',
      },
      notAfter,
      30_000,
    );

    await standing();

    const acls = (await admin.client.listDataAcls()).entries;
    expect(acls).toHaveLength(1);
    expect(acls[0].policy?.id).toBe('acl-backups');
    expect(acls[0].policy?.rules).toHaveLength(1);
    expect(acls[0].policy?.opsPerSec).toBe(500);
    expect(acls[0].policy?.canaryPrefixes).toEqual(['canary/']);

    const freezes = (await admin.client.listDataFreezes()).entries;
    expect(freezes).toHaveLength(2);
    expect(freezes.map((f) => f.policy?.id).sort()).toEqual([
      'frz-decoy',
      'frz-worm',
    ]);

    await holding(Capability.CAPABILITY_DATA);
    await admin.client.deleteDataAcl('backups', 30_000);
    await admin.client.deleteDataFreeze('backups', '', 30_000);
    await admin.client.deleteDataFreeze('backups', peer, 30_000);
    await standing();

    expect((await admin.client.listDataAcls()).entries).toEqual([]);
    expect((await admin.client.listDataFreezes()).entries).toEqual([]);
  });
});

describe('AdminNodeClient list* timeout overrides', () => {
  it('forwards explicit timeoutMs over callTimeoutMs on all seven list* methods', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const seen: { method: string; deadline?: unknown }[] = [];
      const makeStub = (method: string) =>
        jest.fn(
          (
            _req: unknown,
            _md: unknown,
            opts: { deadline?: unknown },
            cb: (err: null, res: { entries: [] }) => void,
          ) => {
            seen.push({ method, deadline: opts.deadline });
            cb(null, { entries: [] });
          },
        );
      const client = new AdminNodeClient({} as AnchorDaemon, {
        ...loadAnchorConfig({}),
        callTimeoutMs: 15_000,
      });
      (client as unknown as { node: Record<string, unknown> }).node = {
        listCanaries: makeStub('listCanaries'),
        listTarpits: makeStub('listTarpits'),
        listMirages: makeStub('listMirages'),
        listFreezeEgresses: makeStub('listFreezeEgresses'),
        listRedirects: makeStub('listRedirects'),
        listDnsPolicies: makeStub('listDnsPolicies'),
        listPeers: makeStub('listPeers'),
      };

      const methods = [
        'listCanaries',
        'listTarpits',
        'listMirages',
        'listFreezeEgresses',
        'listRedirects',
        'listDnsPolicies',
        'listPeers',
      ] as const;

      for (const method of methods) {
        await client[method](3_000);
      }
      expect(seen).toEqual(
        methods.map((method) => ({ method, deadline: 1_003_000 })),
      );

      seen.length = 0;
      for (const method of methods) {
        await client[method]();
      }
      expect(seen).toEqual(
        methods.map((method) => ({ method, deadline: 1_015_000 })),
      );
    } finally {
      nowSpy.mockRestore();
    }
  });
});
