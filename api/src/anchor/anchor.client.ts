import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  Channel,
  ChannelCredentials,
  InterceptingCall,
  Metadata,
  connectivityState,
  type CallOptions,
  type ChannelOptions,
  type ClientUnaryCall,
  type Interceptor,
  type ServiceError,
} from '@grpc/grpc-js';

import { ANCHOR_CONFIG, grpcTarget, type AnchorConfig } from './anchor.config';
import { AnchorDaemon } from './anchor.daemon';
import { mapGrpcError } from './anchor.errors';
import {
  CredentialsClient,
  type DeriveAnchorIdRequest,
  type DeriveAnchorIdResponse,
  type GenerateIdentityResponse,
  type GenerateRealmRootResponse,
  type InspectCredentialRequest,
  type InspectCredentialResponse,
  type IssueAnchorCredRequest,
  type IssueAnchorCredResponse,
  type IssueRealmCredRequest,
  type IssueRealmCredResponse,
  type RenewRealmLinkRequest,
  type RenewRealmLinkResponse,
} from './gen/anchor/v1/credentials';

/**
 * The gRPC connection to the daemon: one channel, one stub, and a deadline on
 * everything.
 *
 * **One service, and that is the whole surface guardian has.** Lifecycle, Node,
 * Messaging and Observability are deliberately absent rather than merely
 * unused: guardian's `anchord` is started with `-allow-observability=false` and
 * is never asked to host an anchor, so a stub for any of them would be a stub
 * for something that would answer `FAILED_PRECONDITION` or `UNIMPLEMENTED`, and
 * a method that exists is a method somebody eventually calls. See
 * `anchor.config.ts` for why the daemon is a signer.
 *
 * This class knows nothing about processes. `AnchorDaemon` owns the child and
 * says when a fresh one is listening; the channel is rebuilt when it does,
 * because a restarted daemon is a new server behind a recreated socket and a
 * subchannel that keeps reconnecting through it mostly works — which is the
 * worst of the available behaviours.
 */
@Injectable()
export class AnchorClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnchorClient.name);

  private channel?: Channel;
  private credentials!: CredentialsClient;

  /**
   * Memoised, so hook ordering cannot decide whether the channel exists. Nest
   * initialises providers in dependency order today; that is not a contract
   * worth betting a boot sequence on, and getting it wrong surfaces as a
   * `TypeError` naming a property rather than as anything about ordering.
   */
  private connected?: Promise<void>;

  constructor(
    private readonly daemon: AnchorDaemon,
    @Inject(ANCHOR_CONFIG) private readonly config: AnchorConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ready();
  }

  /** Idempotent, and the only supported way to wait for the channel. */
  ready(): Promise<void> {
    return (this.connected ??= this.establish());
  }

  onModuleDestroy(): void {
    this.channel?.close();
  }

  private async establish(): Promise<void> {
    await this.daemon.ensureStarted();
    this.openChannel();
    await this.waitForReady();

    this.daemon.started$.subscribe(() => {
      this.logger.log('anchord restarted; rebuilding the channel');
      this.channel?.close();
      this.openChannel();
    });
  }

  private openChannel(): void {
    const channelOptions: ChannelOptions = {
      // There is no host here to name. Without this the authority is derived
      // from the target, which for a Unix socket is a path.
      'grpc.default_authority': 'anchord',

      /**
       * At or above the server's own minimum.
       *
       * anchord builds its server with no `KeepaliveEnforcementPolicy`, so
       * gRPC's defaults apply: a client pinging more often than every five
       * minutes, or pinging with no active stream, earns a `GOAWAY` of
       * `too_many_pings` and the channel is torn down. That looks exactly like
       * a daemon crash, and it only fires on a connection idle for minutes —
       * which is the hardest kind of bug to catch in a test.
       */
      'grpc.keepalive_time_ms': 330_000,
      'grpc.keepalive_timeout_ms': 10_000,
      'grpc.keepalive_permit_without_calls': 0,

      // A credential chain is a few kilobytes. This is generous and bounded.
      'grpc.max_receive_message_length': 4 * 1024 * 1024,
    };

    this.channel = new Channel(
      grpcTarget(this.config.socketPath),
      ChannelCredentials.createInsecure(),
      channelOptions,
    );

    /**
     * `interceptors` belongs on the *client*, not the channel: `Channel` never
     * looks at them, so putting them beside the keepalive settings compiles,
     * runs, and authenticates nothing.
     *
     * A fresh options object per stub, even though there is one stub today.
     * `Client`'s constructor reads `options.interceptors` and then **deletes
     * the key from the object it was handed**, so a shared literal would
     * authenticate the first stub built and silently leave any later one
     * without a token.
     */
    this.credentials = new CredentialsClient(
      '',
      ChannelCredentials.createInsecure(),
      {
        channelOverride: this.channel,
        interceptors: [bearer(() => this.daemon.token())],
      },
    );
  }

  private async waitForReady(): Promise<void> {
    const deadline = Date.now() + this.config.startTimeoutMs;

    while (Date.now() < deadline) {
      const state = this.channel!.getConnectivityState(true);
      if (state === connectivityState.READY) return;

      await new Promise<void>((resolve) =>
        this.channel!.watchConnectivityState(state, Date.now() + 500, () =>
          resolve(),
        ),
      ).catch(() => undefined);
    }

    throw new Error(
      `The gRPC channel to ${this.config.socketPath} never became ready`,
    );
  }

  /**
   * Promisifies one unary call and puts a deadline on it.
   *
   * The deadline is not optional. A daemon that is alive but wedged answers
   * nothing and closes nothing, and there is no other timeout anywhere between
   * an HTTP request and this socket — without one, a stuck call holds a request
   * open until the client gives up, which is a failure mode with no log line.
   */
  private unary<Res>(
    invoke: (
      metadata: Metadata,
      options: Partial<CallOptions>,
      callback: (error: ServiceError | null, response: Res) => void,
    ) => ClientUnaryCall,
  ): Promise<Res> {
    return new Promise((resolve, reject) => {
      invoke(
        new Metadata(),
        { deadline: Date.now() + this.config.callTimeoutMs },
        (error, response) => {
          if (error) reject(mapGrpcError(error));
          else resolve(response);
        },
      );
    });
  }

  /**
   * Draws a realm root key.
   *
   * Without `savePath` the seed comes back in the reply and the daemon keeps
   * nothing, which is the only shape guardian uses: the seed is sealed into
   * Postgres and passed back inline on every issuance, so it exists on this
   * host's filesystem at no point.
   */
  generateRealmRoot(): Promise<GenerateRealmRootResponse> {
    return this.unary<GenerateRealmRootResponse>((md, opts, cb) =>
      this.credentials.generateRealmRoot({ savePath: '' }, md, opts, cb),
    );
  }

  /**
   * Draws an anchor identity, the same way and for the same reason.
   *
   * **Never a `savePath`.** With one the daemon writes an `ANCHORK1` container
   * and the reply carries no key material — and the manifest has to carry the
   * raw seed inline, because conflux passes it to `anchorctl start -manifest -`
   * on stdin. A seed written out to a file and named with `-identity` is
   * refused as `identity: file is corrupt`, which is a confusing way to learn
   * that the wrong one of two formats was produced.
   */
  generateIdentity(): Promise<GenerateIdentityResponse> {
    return this.unary<GenerateIdentityResponse>((md, opts, cb) =>
      this.credentials.generateIdentity({ savePath: '' }, md, opts, cb),
    );
  }

  /** What AnchorID an identity derives, and its overlay addresses. */
  deriveAnchorId(
    request: DeriveAnchorIdRequest,
  ): Promise<DeriveAnchorIdResponse> {
    return this.unary<DeriveAnchorIdResponse>((md, opts, cb) =>
      this.credentials.deriveAnchorId(request, md, opts, cb),
    );
  }

  /** Delegates a sub-realm to another root key. Spends one `pathLen` level. */
  issueRealmCred(
    request: IssueRealmCredRequest,
  ): Promise<IssueRealmCredResponse> {
    return this.unary<IssueRealmCredResponse>((md, opts, cb) =>
      this.credentials.issueRealmCred(request, md, opts, cb),
    );
  }

  /**
   * Signs a replacement for one delegation, and nothing else.
   *
   * The renewal artifact, where `issueRealmCred` is the creation one. A new
   * sub-realm's root needs a whole chain; renewing an existing delegation needs
   * only the one link, because every anchor beneath it already holds the rest.
   *
   * **Never narrow `pathLen`.** A replacement carrying a smaller one is refused
   * by any anchor offered it, which keeps the one it has — and that lapses on
   * schedule and cuts the subtree, with nothing connecting the two events.
   */
  renewRealmLink(
    request: RenewRealmLinkRequest,
  ): Promise<RenewRealmLinkResponse> {
    return this.unary<RenewRealmLinkResponse>((md, opts, cb) =>
      this.credentials.renewRealmLink(request, md, opts, cb),
    );
  }

  /** Admits one anchor to the issuer's realm. */
  issueAnchorCred(
    request: IssueAnchorCredRequest,
  ): Promise<IssueAnchorCredResponse> {
    return this.unary<IssueAnchorCredResponse>((md, opts, cb) =>
      this.credentials.issueAnchorCred(request, md, opts, cb),
    );
  }

  /**
   * Reads back what a chain says, and — given a root — whether it is true.
   *
   * **`realmRoot` is what separates "the tree says" from "this file claims".**
   * Without it the daemon parses and nothing more: no signature check, no
   * issuer-to-subject linkage, no path-length budget. A chain with all-zero
   * signatures and an invented root parses cleanly and yields a full realm path
   * and a `pathLen`, every value of it chosen by whoever wrote the file.
   *
   * Guardian reads the signed `pathLen` out of its own delegation with this, so
   * it passes a root and reads `verified` — otherwise it would be enforcing a
   * budget an attacker supplied, which is worse than enforcing none.
   */
  inspectCredential(
    chain: Buffer,
    realmRoot?: InspectCredentialRequest['realmRoot'],
  ): Promise<InspectCredentialResponse> {
    return this.unary<InspectCredentialResponse>((md, opts, cb) =>
      this.credentials.inspectCredential({ chain, realmRoot }, md, opts, cb),
    );
  }
}

/**
 * Puts the bearer token on every call.
 *
 * A function rather than the string, because a restart mints a fresh token and
 * anything holding the old one would go on authenticating against the corpse.
 */
const bearer =
  (token: () => string): Interceptor =>
  (options, nextCall) =>
    new InterceptingCall(nextCall(options), {
      start(metadata, listener, next) {
        metadata.set('authorization', `Bearer ${token()}`);
        next(metadata, listener);
      },
    });
