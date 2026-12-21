import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import {
  ChannelCredentials,
  Metadata,
  type CallOptions,
  type Channel,
  type ClientUnaryCall,
  type ServiceError,
} from '@grpc/grpc-js';
import type { Subscription } from 'rxjs';

import {
  openChannel,
  stubOptions,
  unary,
  waitForReady,
} from './anchor.channel';
import { ANCHOR_CONFIG, type AnchorConfig } from './anchor.config';
import { AnchorDaemon } from './anchor.daemon';
import { mapGrpcError } from './anchor.errors';
import type { Reason } from './gen/anchor/v1/common';
import {
  CredentialsClient,
  type GenerateIdentityResponse,
  type GenerateRealmRootResponse,
  type InspectCredentialRequest,
  type InspectCredentialResponse,
  type IssueAnchorCredRequest,
  type IssueAnchorCredResponse,
  type IssueRealmCredRequest,
  type IssueRealmCredResponse,
} from './gen/anchor/v1/credentials';

/**
 * The gRPC connection to the signer: one channel, one stub, and a deadline on
 * everything.
 *
 * **One service, five of its calls, and that is the whole surface the signer
 * has.** Lifecycle, Node, Messaging and Observability are deliberately absent
 * here rather than merely unused: the signer is started with
 * `-allow-observability=false` and is never asked to host an anchor, so a stub
 * for any of them would be a stub for something that would answer
 * `FAILED_PRECONDITION` or `UNIMPLEMENTED`, and a method that exists is a method
 * somebody eventually calls. The admin nodes, which do host anchors, have a client
 * of their own (`observability/admin-node.client.ts`) with Lifecycle and Node and
 * no Credentials. `RenewRealmLink` and `DeriveAnchorId` are left out for the
 * same reason: a sub-realm's delegation is renewed by re-issuing it
 * whole (see `RealmService.renewDelegations`), and nothing here derives an
 * address. See `anchor.config.ts` for why the daemon is a signer.
 *
 * This class knows nothing about processes. `AnchorDaemon` owns the child and
 * says when a fresh one is listening; the channel is rebuilt when it does,
 * because a restarted daemon is a new server behind a recreated socket and a
 * subchannel that keeps reconnecting through it mostly works — which is the
 * worst of the available behaviours.
 */
@Injectable()
export class AnchorClient implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AnchorClient.name);

  private channel?: Channel;
  private credentials!: CredentialsClient;
  private restarts?: Subscription;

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

  /**
   * After the HTTP server has stopped (Nest runs shutdown hooks after `dispose`),
   * so no request in flight meets a closed channel, which grpc-js answers with a
   * synchronous throw no error mapping sees.
   */
  onApplicationShutdown(): void {
    this.restarts?.unsubscribe();
    this.channel?.close();
  }

  private async establish(): Promise<void> {
    await this.daemon.ensureStarted();
    this.openChannel();
    // Before the wait, so a restart while it waits rebuilds the channel too.
    this.restarts = this.daemon.started$.subscribe(() => {
      this.logger.log('anchord restarted; rebuilding the channel');
      this.channel?.close();
      this.openChannel();
    });
    try {
      await this.waitForReady();
    } catch (error) {
      this.restarts.unsubscribe();
      this.restarts = undefined;
      this.channel?.close();
      this.channel = undefined;
      throw error;
    }
  }

  private openChannel(): void {
    this.channel = openChannel(this.config.socketPath);
    this.credentials = new CredentialsClient(
      '',
      ChannelCredentials.createInsecure(),
      stubOptions(this.channel, this.daemon.token()),
    );
  }

  private waitForReady(): Promise<void> {
    return waitForReady(
      () => this.channel!,
      this.config.startTimeoutMs,
      this.config.socketPath,
    );
  }

  /**
   * One call with the deadline, its failure mapped to an HTTP error: `expected`
   * as `mapGrpcError` takes it.
   */
  private unary<Res>(
    invoke: (
      metadata: Metadata,
      options: Partial<CallOptions>,
      callback: (error: ServiceError | null, response: Res) => void,
    ) => ClientUnaryCall,
    expected?: Reason,
  ): Promise<Res> {
    return unary(this.config.callTimeoutMs, invoke).catch((error: unknown) => {
      throw mapGrpcError(error as ServiceError, expected);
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

  /** Delegates a sub-realm to another root key. Spends one `pathLen` level. */
  issueRealmCred(
    request: IssueRealmCredRequest,
  ): Promise<IssueRealmCredResponse> {
    return this.unary<IssueRealmCredResponse>((md, opts, cb) =>
      this.credentials.issueRealmCred(request, md, opts, cb),
    );
  }

  /**
   * Admits one anchor to the issuer's realm. `expected` names a refusal the
   * caller is asking for (`ConfluxPin` asks a pinned daemon to refuse a
   * stranger's root): thrown as any other, and not logged as a fault.
   */
  issueAnchorCred(
    request: IssueAnchorCredRequest,
    expected?: Reason,
  ): Promise<IssueAnchorCredResponse> {
    return this.unary<IssueAnchorCredResponse>(
      (md, opts, cb) => this.credentials.issueAnchorCred(request, md, opts, cb),
      expected,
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
