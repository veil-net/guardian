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
  type CollectTelemetryResponse,
  type ConnectResponse,
  type SetRealmCredResponse,
} from '../anchor/gen/anchor/v1/node';

/**
 * The gRPC connection to one observer's `anchord`: Lifecycle and Node, and
 * nothing else.
 *
 * The mirror image of `AnchorClient`. The signer has Credentials and hosts no
 * anchor; an observer hosts one and is started with `-allow-credentials=false`,
 * so it signs nothing and a stub for Credentials here would be a stub for a call
 * that answers `UNIMPLEMENTED`. Of Node, only the four calls an observer needs:
 * ordering telemetry, opening a path to a member that has none, installing a
 * renewed credential, and reading its own status.
 *
 * Calls reject with the raw `ServiceError`. The poller records why an order
 * failed (`anchorReason`) rather than turning it into an HTTP error: a member
 * that is down is a fact about the fleet, not a fault in a request.
 */
export class ObserverClient {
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
   * daemon comes back hosting no anchor and the observer has to be started again.
   */
  async connect(onRestart: () => void): Promise<void> {
    await this.daemon.ensureStarted();
    this.open();
    await waitForReady(
      this.channel!,
      this.config.startTimeoutMs,
      this.config.socketPath,
    );

    this.restarts = this.daemon.started$.subscribe(() => {
      this.channel?.close();
      this.open();
      onRestart();
    });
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

  /** Builds and starts the observer's anchor. */
  start(config: Config): Promise<StartResponse> {
    return unary<StartResponse>(this.config.callTimeoutMs, (md, opts, cb) =>
      this.lifecycle.start({ config }, md, opts, cb),
    );
  }

  /**
   * Closes the anchor; the daemon stays up. An anchor is single-use, so the
   * next `start` builds a fresh one — which is how an observer takes a changed
   * bootstrap list: anchor reads it at start and nowhere else.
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
   * Installs a renewed credential into the running anchor, without a restart:
   * a restart would cost every connection the observer holds.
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
   * the observer holds or along a relayed route — so a member it has no route
   * to answers `REASON_ORDER_UNREACHABLE` until something connects.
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
}
