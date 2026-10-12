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
  type StatusResponse,
  type StopResponse,
} from '../anchor/gen/anchor/v1/lifecycle';
import {
  NodeClient,
  type BlockPeerResponse,
  type CollectTelemetryResponse,
  type ConnectResponse,
  type ListBlocksResponse,
  type ReadPeerSubnetsResponse,
  type ReadPeerTaintsResponse,
  type SetPeerSubnetsResponse,
  type SetPeerTaintsResponse,
  type SetRealmCredResponse,
  type UnblockPeerResponse,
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
 * act on members — blocks, taints and subnets.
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
    const token = () => this.daemon.token();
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
    return unary<StartResponse>(this.config.callTimeoutMs, (md, opts, cb) =>
      this.lifecycle.start({ config }, md, opts, cb),
    );
  }

  /**
   * Closes the anchor; the daemon stays up. An anchor is single-use, so the
   * next `start` builds a fresh one — which is how an admin node takes a
   * changed bootstrap list: anchor reads it at start and nowhere else.
   */
  stop(): Promise<StopResponse> {
    return unary<StopResponse>(this.config.callTimeoutMs, (md, opts, cb) =>
      this.lifecycle.stop({}, md, opts, cb),
    );
  }

  status(): Promise<StatusResponse> {
    return unary<StatusResponse>(this.config.callTimeoutMs, (md, opts, cb) =>
      this.lifecycle.status({}, md, opts, cb),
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
}
