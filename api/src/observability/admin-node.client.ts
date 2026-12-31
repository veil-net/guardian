import { ChannelCredentials, type Channel } from '@grpc/grpc-js';
import type { Subscription } from 'rxjs';

import {
  openChannel,
  stubOptions,
  unary,
  waitForReady,
} from '../anchor/anchor.channel';
import type { AnchorConfig } from '../anchor/anchor.config';
import type { AnchorDaemon } from '../anchor/anchor.daemon';
import {
  LifecycleClient,
  type Config,
  type StartResponse,
  type StopResponse,
} from '../anchor/gen/anchor/v1/lifecycle';
import type {
  CryptoGatePolicySpec,
  DNSPolicySpec,
  RateLimitPolicySpec,
  ResidencyPolicySpec,
} from '../anchor/gen/anchor/v1/common';
import {
  NodeClient,
  type BlockPeerResponse,
  type CanaryPolicySpec,
  type CollectSnapshotResponse,
  type CollectTelemetryResponse,
  type ConnectResponse,
  type DataACLPolicySpec,
  type DataFreezePolicySpec,
  type DeleteCanaryResponse,
  type DeleteCryptoGateResponse,
  type DeleteDataACLResponse,
  type DeleteDataFreezeResponse,
  type DeleteDNSResponse,
  type DeleteFreezeEgressResponse,
  type DeleteMirageResponse,
  type DeletePolicyRulesResponse,
  type DeleteRateLimitResponse,
  type DeleteRedirectResponse,
  type DeleteResidencyResponse,
  type DeleteTarpitResponse,
  type FreezeEgressPolicySpec,
  type GrantJITRequest,
  type GrantJITResponse,
  type KillFlowsResponse,
  type ListBlocksResponse,
  type ListCanariesResponse,
  type ListCryptoGatesResponse,
  type ListDataACLsResponse,
  type ListDataFreezesResponse,
  type ListDNSPoliciesResponse,
  type ListFreezeEgressesResponse,
  type ListJITGrantsResponse,
  type ListMiragesResponse,
  type ListPeersResponse,
  type ListPolicyRulesResponse,
  type ListQuarantinesResponse,
  type ListRateLimitsResponse,
  type ListRedirectsResponse,
  type ListResidenciesResponse,
  type ListTarpitsResponse,
  type MiragePolicySpec,
  type PolicyRuleSet,
  type PublishCanaryResponse,
  type PublishCryptoGateResponse,
  type PublishDataACLResponse,
  type PublishDataFreezeResponse,
  type PublishDNSResponse,
  type PublishFreezeEgressResponse,
  type PublishMirageResponse,
  type PublishPolicyRulesResponse,
  type PublishRateLimitResponse,
  type PublishRedirectResponse,
  type PublishResidencyResponse,
  type PublishTarpitResponse,
  type QuarantinePeerResponse,
  type ReadPeerSubnetsResponse,
  type ReadPeerTaintsResponse,
  type RedirectPolicySpec,
  type RekeyPeerResponse,
  type RevokeJITResponse,
  type SetPeerSubnetsResponse,
  type SetPeerTaintsResponse,
  type SetRealmCredResponse,
  type StartForwardResponse,
  type StopForwardResponse,
  type TarpitPolicySpec,
  type UnblockPeerResponse,
  type UnquarantinePeerResponse,
} from '../anchor/gen/anchor/v1/node';

/**
 * The gRPC connection to one admin node's `anchord`: Lifecycle and Node, and
 * nothing else.
 *
 * The mirror image of `AnchorClient`. The signer has Credentials and hosts no
 * anchor; an admin node hosts one and is started with
 * `-allow-credentials=false`, so it signs nothing and a stub for Credentials
 * here would be a stub for a call that answers `UNIMPLEMENTED`. Of Node, the
 * calls an admin node makes: ordering telemetry, opening a path to a member
 * that has none, installing a credential, and the orders and knowledge that
 * act on members — blocks, quarantines, taints, subnets, policy rules, rate
 * limits, residency, canaries, active defense (tarpit, mirage, freeze-egress,
 * redirect), crypto gates, DNS, and JIT grants.
 *
 * Calls reject with the raw `ServiceError`. The poller records why an order
 * failed (`anchorReason`) rather than turning it into an HTTP error: a member
 * that is down is a fact about the fleet, not a fault in a request. Routes
 * that act on a member translate with `controlError`.
 */
export class AdminNodeClient {
  private channel?: Channel;
  private lifecycle!: LifecycleClient;
  private node!: NodeClient;
  private restarts?: Subscription;

  constructor(
    private readonly daemon: AnchorDaemon,
    private readonly config: AnchorConfig,
  ) {}

  /**
   * Waits for the daemon and its socket, and rebuilds the channel whenever the
   * daemon restarts. `onRestart` runs after each rebuild, because a restarted
   * daemon comes back hosting no anchor and the node has to be started again.
   */
  async connect(onRestart: () => void): Promise<void> {
    await this.daemon.ensureStarted();
    this.open();
    // Before the wait, so a restart while it waits rebuilds the channel and
    // starts the node again too.
    this.restarts?.unsubscribe();
    this.restarts = this.daemon.started$.subscribe(() => {
      this.channel?.close();
      this.open();
      onRestart();
    });
    await waitForReady(
      () => this.channel!,
      this.config.startTimeoutMs,
      this.config.socketPath,
    );
  }

  close(): void {
    this.restarts?.unsubscribe();
    this.channel?.close();
  }

  private open(): void {
    this.channel = openChannel(this.config.socketPath);
    const token = this.daemon.token();
    this.lifecycle = new LifecycleClient(
      '',
      ChannelCredentials.createInsecure(),
      stubOptions(this.channel, token),
    );
    this.node = new NodeClient(
      '',
      ChannelCredentials.createInsecure(),
      stubOptions(this.channel, token),
    );
  }

  /** Builds and starts the admin node's anchor. */
  start(config: Config): Promise<StartResponse> {
    return unary<StartResponse>(this.config.startTimeoutMs, (md, opts, cb) =>
      this.lifecycle.start({ config }, md, opts, cb),
    );
  }

  /**
   * Closes the anchor; the daemon stays up. An anchor is single-use, so the
   * next `start` builds a fresh one — which is how an admin node takes a
   * changed bootstrap list: anchor reads it at start and nowhere else.
   */
  stop(): Promise<StopResponse> {
    return unary<StopResponse>(this.config.startTimeoutMs, (md, opts, cb) =>
      this.lifecycle.stop({}, md, opts, cb),
    );
  }

  /**
   * Installs a credential into the running anchor, without a restart: a
   * restart would cost every connection the node holds. Its standing
   * credential when renewed, and one carrying a control power for an action.
   */
  setRealmCred(chain: Buffer): Promise<SetRealmCredResponse> {
    return unary<SetRealmCredResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) =>
        this.node.setRealmCred(
          { cred: { source: { $case: 'inline', inline: chain } } },
          md,
          opts,
          cb,
        ),
    );
  }

  /**
   * Every peer this node knows about. Needs no power.
   */
  listPeers(timeoutMs = this.config.callTimeoutMs): Promise<ListPeersResponse> {
    return unary<ListPeersResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listPeers({ connectedOnly: false }, md, opts, cb),
    );
  }

  /**
   * Opens a path to a member. An order dials nothing — it goes on a connection
   * the node holds or along a relayed route — so a member it has no route to
   * answers `REASON_ORDER_UNREACHABLE` until something connects.
   */
  connectPeer(peer: string, timeoutMs: number): Promise<ConnectResponse> {
    return unary<ConnectResponse>(timeoutMs, (md, opts, cb) =>
      this.node.connect({ dst: peer }, md, opts, cb),
    );
  }

  /**
   * One telemetry order. **The deadline is the order's lifetime**: the member
   * will not carry it out after it, and the call answers
   * `REASON_ORDER_TIMEOUT` when it passes with no answer.
   */
  collectTelemetry(
    peer: string,
    timeoutMs: number,
  ): Promise<CollectTelemetryResponse> {
    return unary<CollectTelemetryResponse>(timeoutMs, (md, opts, cb) =>
      this.node.collectTelemetry({ peer }, md, opts, cb),
    );
  }

  /**
   * Blocks a member: an entry of the realm's knowledge, signed by this node
   * and spread to every member, which then treats it as an outsider. It needs
   * no connection to the member, and answers how many members it reached.
   * `notAfter` zero is until a member unblocks it.
   */
  blockPeer(
    peer: string,
    options: { reason: string; notAfterUnixNanos: bigint },
    timeoutMs: number,
  ): Promise<BlockPeerResponse> {
    return unary<BlockPeerResponse>(timeoutMs, (md, opts, cb) =>
      this.node.blockPeer(
        {
          peer,
          reason: options.reason,
          notAfterUnixNanos: options.notAfterUnixNanos,
        },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Lifts a block, whoever issued it, and answers how many members it reached. */
  unblockPeer(peer: string, timeoutMs: number): Promise<UnblockPeerResponse> {
    return unary<UnblockPeerResponse>(timeoutMs, (md, opts, cb) =>
      this.node.unblockPeer({ peer }, md, opts, cb),
    );
  }

  /** Every block in force on this node. Needs no power. */
  listBlocks(): Promise<ListBlocksResponse> {
    return unary<ListBlocksResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listBlocks({}, md, opts, cb),
    );
  }

  /** A member's compartments as it claims them: a Taints order. */
  readPeerTaints(
    peer: string,
    timeoutMs: number,
  ): Promise<ReadPeerTaintsResponse> {
    return unary<ReadPeerTaintsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.readPeerTaints({ peer }, md, opts, cb),
    );
  }

  /**
   * Moves a member to the compartments named: a Taints order, which the member
   * writes down and publishes to the realm. Empty is the default compartment.
   */
  setPeerTaints(
    peer: string,
    taints: string[],
    timeoutMs: number,
  ): Promise<SetPeerTaintsResponse> {
    return unary<SetPeerTaintsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.setPeerTaints({ peer, taints }, md, opts, cb),
    );
  }

  /** What a member offers to forward for the realm, and whose list it is. */
  readPeerSubnets(
    peer: string,
    timeoutMs: number,
  ): Promise<ReadPeerSubnetsResponse> {
    return unary<ReadPeerSubnetsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.readPeerSubnets({ peer }, md, opts, cb),
    );
  }

  /**
   * Overwrites what a member offers to forward, whole: a Subnets order, which
   * the member keeps across restarts. Empty offers nothing.
   */
  setPeerSubnets(
    peer: string,
    subnets: string[],
    timeoutMs: number,
  ): Promise<SetPeerSubnetsResponse> {
    return unary<SetPeerSubnetsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.setPeerSubnets({ peer, subnets }, md, opts, cb),
    );
  }

  /**
   * Soft-quarantines a member: overlay data traffic is blocked in both
   * directions except allowlisted remediation peers, prefixes, and taints,
   * while `anchor/policy/1` and `anchor/order/1` stay alive. Requires
   * `CAPABILITY_POLICY`.
   */
  quarantinePeer(
    peer: string,
    options: {
      reason: string;
      allowPeers?: string[];
      allowPrefixes?: string[];
      allowTaints?: string[];
      notAfterUnixNanos: bigint;
    },
    timeoutMs: number,
  ): Promise<QuarantinePeerResponse> {
    return unary<QuarantinePeerResponse>(timeoutMs, (md, opts, cb) =>
      this.node.quarantinePeer(
        {
          peer,
          quarantine: {
            reason: options.reason,
            allowPeers: options.allowPeers ?? [],
            allowPrefixes: options.allowPrefixes ?? [],
            allowTaints: options.allowTaints ?? [],
          },
          notAfterUnixNanos: options.notAfterUnixNanos,
        },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Lifts a soft quarantine on a member. Requires `CAPABILITY_POLICY`. */
  unquarantinePeer(
    peer: string,
    timeoutMs: number,
  ): Promise<UnquarantinePeerResponse> {
    return unary<UnquarantinePeerResponse>(timeoutMs, (md, opts, cb) =>
      this.node.unquarantinePeer({ peer }, md, opts, cb),
    );
  }

  /** Every soft quarantine in force on this node. Needs no power. */
  listQuarantines(): Promise<ListQuarantinesResponse> {
    return unary<ListQuarantinesResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listQuarantines({}, md, opts, cb),
    );
  }

  /**
   * Sends a one-time `OrderKillFlows` incident-response order to `target`.
   * Requires `CAPABILITY_POLICY`.
   */
  killFlows(
    target: string,
    options: {
      peer?: string;
      proto?: number;
      dstPort?: number;
      grantId?: string;
    },
    timeoutMs: number,
  ): Promise<KillFlowsResponse> {
    return unary<KillFlowsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.killFlows(
        {
          target,
          peer: options.peer ?? '',
          proto: options.proto ?? 0,
          dstPort: options.dstPort ?? 0,
          grantId: options.grantId ?? '',
        },
        md,
        opts,
        cb,
      ),
    );
  }

  /**
   * Sends a one-time `OrderRekey` incident-response order to `target`.
   * Empty/undefined `peer` rotates all active sessions and the local KEM epoch.
   * Requires `CAPABILITY_POLICY`.
   */
  rekeyPeer(
    target: string,
    peer: string | undefined,
    timeoutMs: number,
  ): Promise<RekeyPeerResponse> {
    return unary<RekeyPeerResponse>(timeoutMs, (md, opts, cb) =>
      this.node.rekeyPeer({ target, peer: peer ?? '' }, md, opts, cb),
    );
  }

  /**
   * Sends a one-time `OrderSnapshot` incident-response order to `target`.
   * Uses standing `CAPABILITY_TELEMETRY`.
   */
  collectSnapshot(
    target: string,
    options: { includeCbom?: boolean; maxEntries?: number },
    timeoutMs: number,
  ): Promise<CollectSnapshotResponse> {
    return unary<CollectSnapshotResponse>(timeoutMs, (md, opts, cb) =>
      this.node.collectSnapshot(
        {
          target,
          includeCbom: options.includeCbom ?? false,
          maxEntries: options.maxEntries ?? 0,
        },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Publishes an L3/L4 policy rule set. Empty `target` is realm-wide. Requires `CAPABILITY_POLICY`. */
  publishPolicyRules(
    target: string,
    ruleSet: PolicyRuleSet,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishPolicyRulesResponse> {
    return unary<PublishPolicyRulesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishPolicyRules(
        { target, ruleSet, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes an L3/L4 policy rule set. Requires `CAPABILITY_POLICY`. */
  deletePolicyRules(
    target: string,
    timeoutMs: number,
  ): Promise<DeletePolicyRulesResponse> {
    return unary<DeletePolicyRulesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deletePolicyRules({ target }, md, opts, cb),
    );
  }

  /** Every replicated L3/L4 policy rule set on this node. Needs no power. */
  listPolicyRules(): Promise<ListPolicyRulesResponse> {
    return unary<ListPolicyRulesResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listPolicyRules({}, md, opts, cb),
    );
  }

  /** Grants a time-bounded network L4 JIT exception. Requires `CAPABILITY_POLICY`. */
  grantJit(
    request: GrantJITRequest,
    timeoutMs: number,
  ): Promise<GrantJITResponse> {
    return unary<GrantJITResponse>(timeoutMs, (md, opts, cb) =>
      this.node.grantJit(request, md, opts, cb),
    );
  }

  /** Revokes a network L4 JIT exception. Requires `CAPABILITY_POLICY`. */
  revokeJit(
    target: string,
    grantId: string,
    timeoutMs: number,
  ): Promise<RevokeJITResponse> {
    return unary<RevokeJITResponse>(timeoutMs, (md, opts, cb) =>
      this.node.revokeJit({ target, grantId }, md, opts, cb),
    );
  }

  /** Every replicated JIT grant on this node. Needs no power. */
  listJitGrants(): Promise<ListJITGrantsResponse> {
    return unary<ListJITGrantsResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listJitGrants({}, md, opts, cb),
    );
  }

  /** Publishes a rate-limit policy. Empty `target` is realm-wide. Requires `CAPABILITY_POLICY`. */
  publishRateLimit(
    target: string,
    policy: RateLimitPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishRateLimitResponse> {
    return unary<PublishRateLimitResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishRateLimit(
        { target, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a rate-limit policy. Requires `CAPABILITY_POLICY`. */
  deleteRateLimit(
    target: string,
    timeoutMs: number,
  ): Promise<DeleteRateLimitResponse> {
    return unary<DeleteRateLimitResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteRateLimit({ target }, md, opts, cb),
    );
  }

  /** Every replicated rate-limit policy on this node. Needs no power. */
  listRateLimits(): Promise<ListRateLimitsResponse> {
    return unary<ListRateLimitsResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listRateLimits({}, md, opts, cb),
    );
  }

  /** Publishes a path-residency policy. Empty `target` is realm-wide. Requires `CAPABILITY_POLICY`. */
  publishResidency(
    target: string,
    policy: ResidencyPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishResidencyResponse> {
    return unary<PublishResidencyResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishResidency(
        { target, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a path-residency policy. Requires `CAPABILITY_POLICY`. */
  deleteResidency(
    target: string,
    timeoutMs: number,
  ): Promise<DeleteResidencyResponse> {
    return unary<DeleteResidencyResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteResidency({ target }, md, opts, cb),
    );
  }

  /** Every replicated path-residency policy on this node. Needs no power. */
  listResidencies(): Promise<ListResidenciesResponse> {
    return unary<ListResidenciesResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listResidencies({}, md, opts, cb),
    );
  }

  /** Publishes an L3/L4 canary policy. Empty `target` is realm-wide. Requires `CAPABILITY_DEFENSE`. */
  publishCanary(
    target: string,
    policy: CanaryPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishCanaryResponse> {
    return unary<PublishCanaryResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishCanary(
        { target, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes an L3/L4 canary policy. Requires `CAPABILITY_DEFENSE`. */
  deleteCanary(
    target: string,
    timeoutMs: number,
  ): Promise<DeleteCanaryResponse> {
    return unary<DeleteCanaryResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteCanary({ target }, md, opts, cb),
    );
  }

  /** Every replicated canary policy on this node. Needs no power. */
  listCanaries(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListCanariesResponse> {
    return unary<ListCanariesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listCanaries({}, md, opts, cb),
    );
  }

  /** Publishes a TTL-bounded tarpit policy against `suspect`. Requires `CAPABILITY_DEFENSE`. */
  publishTarpit(
    suspect: string,
    policy: TarpitPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishTarpitResponse> {
    return unary<PublishTarpitResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishTarpit(
        { suspect, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a tarpit policy for `suspect`. Requires `CAPABILITY_DEFENSE`. */
  deleteTarpit(
    suspect: string,
    timeoutMs: number,
  ): Promise<DeleteTarpitResponse> {
    return unary<DeleteTarpitResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteTarpit({ suspect }, md, opts, cb),
    );
  }

  /** Every replicated tarpit policy on this node. Needs no power. */
  listTarpits(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListTarpitsResponse> {
    return unary<ListTarpitsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listTarpits({}, md, opts, cb),
    );
  }

  /** Publishes a TTL-bounded mirage policy against `suspect`. Requires `CAPABILITY_DEFENSE`. */
  publishMirage(
    suspect: string,
    policy: MiragePolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishMirageResponse> {
    return unary<PublishMirageResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishMirage(
        { suspect, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a mirage policy for `suspect`. Requires `CAPABILITY_DEFENSE`. */
  deleteMirage(
    suspect: string,
    timeoutMs: number,
  ): Promise<DeleteMirageResponse> {
    return unary<DeleteMirageResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteMirage({ suspect }, md, opts, cb),
    );
  }

  /** Every replicated mirage policy on this node. Needs no power. */
  listMirages(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListMiragesResponse> {
    return unary<ListMiragesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listMirages({}, md, opts, cb),
    );
  }

  /** Publishes a TTL-bounded egress-freeze policy against `suspect`. Requires `CAPABILITY_DEFENSE`. */
  publishFreezeEgress(
    suspect: string,
    policy: FreezeEgressPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishFreezeEgressResponse> {
    return unary<PublishFreezeEgressResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishFreezeEgress(
        { suspect, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes an egress-freeze policy for `suspect`. Requires `CAPABILITY_DEFENSE`. */
  deleteFreezeEgress(
    suspect: string,
    timeoutMs: number,
  ): Promise<DeleteFreezeEgressResponse> {
    return unary<DeleteFreezeEgressResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteFreezeEgress({ suspect }, md, opts, cb),
    );
  }

  /** Every replicated egress-freeze policy on this node. Needs no power. */
  listFreezeEgresses(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListFreezeEgressesResponse> {
    return unary<ListFreezeEgressesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listFreezeEgresses({}, md, opts, cb),
    );
  }

  /** Publishes a TTL-bounded honeypot redirect policy against `suspect`. Requires `CAPABILITY_DEFENSE`. */
  publishRedirect(
    suspect: string,
    policy: RedirectPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishRedirectResponse> {
    return unary<PublishRedirectResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishRedirect(
        { suspect, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a honeypot redirect policy for `suspect`. Requires `CAPABILITY_DEFENSE`. */
  deleteRedirect(
    suspect: string,
    timeoutMs: number,
  ): Promise<DeleteRedirectResponse> {
    return unary<DeleteRedirectResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteRedirect({ suspect }, md, opts, cb),
    );
  }

  /** Every replicated honeypot redirect policy on this node. Needs no power. */
  listRedirects(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListRedirectsResponse> {
    return unary<ListRedirectsResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listRedirects({}, md, opts, cb),
    );
  }

  /** Publishes an inline crypto-gate policy. Empty `target` is realm-wide. Requires `CAPABILITY_POLICY`. */
  publishCryptoGate(
    target: string,
    policy: CryptoGatePolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishCryptoGateResponse> {
    return unary<PublishCryptoGateResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishCryptoGate(
        { target, policy, notAfterUnixNanos },
        md,
        opts,
        cb,
      ),
    );
  }

  /** Deletes a crypto-gate policy. Requires `CAPABILITY_POLICY`. */
  deleteCryptoGate(
    target: string,
    timeoutMs: number,
  ): Promise<DeleteCryptoGateResponse> {
    return unary<DeleteCryptoGateResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteCryptoGate({ target }, md, opts, cb),
    );
  }

  /** Every replicated crypto-gate policy on this node. Needs no power. */
  listCryptoGates(): Promise<ListCryptoGatesResponse> {
    return unary<ListCryptoGatesResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listCryptoGates({}, md, opts, cb),
    );
  }

  /** Publishes a split-DNS / naming / sinkhole policy. Empty `target` is realm-wide. Requires `CAPABILITY_POLICY`, plus `CAPABILITY_DEFENSE` for canary entries. */
  publishDns(
    target: string,
    policy: DNSPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishDNSResponse> {
    return unary<PublishDNSResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishDns({ target, policy, notAfterUnixNanos }, md, opts, cb),
    );
  }

  /** Deletes a DNS policy. Requires `CAPABILITY_POLICY`, plus `CAPABILITY_DEFENSE` if live canary entries exist. */
  deleteDns(target: string, timeoutMs: number): Promise<DeleteDNSResponse> {
    return unary<DeleteDNSResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteDns({ target }, md, opts, cb),
    );
  }

  /** Every replicated DNS policy on this node. Needs no power. */
  listDnsPolicies(
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<ListDNSPoliciesResponse> {
    return unary<ListDNSPoliciesResponse>(timeoutMs, (md, opts, cb) =>
      this.node.listDnsPolicies({}, md, opts, cb),
    );
  }

  /** Publishes a `PolicyDataACL` entry (empty bucket = realm default). Requires `CAPABILITY_DATA`. */
  publishDataAcl(
    policy: DataACLPolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishDataACLResponse> {
    return unary<PublishDataACLResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishDataAcl({ policy, notAfterUnixNanos }, md, opts, cb),
    );
  }

  /** Deletes a `PolicyDataACL` entry for `bucket`. Requires `CAPABILITY_DATA`. */
  deleteDataAcl(
    bucket: string,
    timeoutMs: number,
  ): Promise<DeleteDataACLResponse> {
    return unary<DeleteDataACLResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteDataAcl({ bucket }, md, opts, cb),
    );
  }

  /** Every replicated `PolicyDataACL` entry on this node. Needs no power. */
  listDataAcls(): Promise<ListDataACLsResponse> {
    return unary<ListDataACLsResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listDataAcLs({}, md, opts, cb),
    );
  }

  /** Publishes a `PolicyDataFreeze` entry (WORM lock and/or suspect decoy redirect). Requires `CAPABILITY_DATA`. */
  publishDataFreeze(
    policy: DataFreezePolicySpec,
    notAfterUnixNanos: bigint,
    timeoutMs: number,
  ): Promise<PublishDataFreezeResponse> {
    return unary<PublishDataFreezeResponse>(timeoutMs, (md, opts, cb) =>
      this.node.publishDataFreeze({ policy, notAfterUnixNanos }, md, opts, cb),
    );
  }

  /** Deletes a `PolicyDataFreeze` entry for `(bucket, suspect)`. Requires `CAPABILITY_DATA`. */
  deleteDataFreeze(
    bucket: string,
    suspect: string,
    timeoutMs: number,
  ): Promise<DeleteDataFreezeResponse> {
    return unary<DeleteDataFreezeResponse>(timeoutMs, (md, opts, cb) =>
      this.node.deleteDataFreeze({ bucket, suspect }, md, opts, cb),
    );
  }

  /** Every replicated `PolicyDataFreeze` entry on this node. Needs no power. */
  listDataFreezes(): Promise<ListDataFreezesResponse> {
    return unary<ListDataFreezesResponse>(
      this.config.callTimeoutMs,
      (md, opts, cb) => this.node.listDataFreezes({}, md, opts, cb),
    );
  }

  /**
   * Binds a local loopback TCP port and forwards connections out to an overlay
   * `target` (`ip:port`) over the anchor's userspace stack. Refused with
   * `REASON_FORWARD_NEEDS_USERSPACE` in TUN mode and `FAILED_PRECONDITION` in
   * gateway mode.
   */
  startForward(
    listenAddr: string,
    target: string,
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<StartForwardResponse> {
    return unary<StartForwardResponse>(timeoutMs, (md, opts, cb) =>
      this.node.startForward({ listenAddr, target }, md, opts, cb),
    );
  }

  /** Closes the local loopback TCP forwarder on `listenAddr`. */
  stopForward(
    listenAddr: string,
    timeoutMs = this.config.callTimeoutMs,
  ): Promise<StopForwardResponse> {
    return unary<StopForwardResponse>(timeoutMs, (md, opts, cb) =>
      this.node.stopForward({ listenAddr }, md, opts, cb),
    );
  }
}
