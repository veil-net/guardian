import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  connect,
  credsAuthenticator,
  type Msg,
  type NatsConnection,
  type Subscription,
} from '@nats-io/transport-node';
import {
  decode,
  encodeAuthorizationResponse,
  encodeUser,
  fromSeed,
  type AuthorizationRequest,
  type KeyPair,
} from '@nats-io/jwt';
import { fromCurveSeed, type KeyPair as CurveKeyPair } from '@nats-io/nkeys';
import { randomInt } from 'node:crypto';
import type { ConfigType } from '@nestjs/config';
import guardianConfig from '../config/guardian.config';
import {
  ConfluxNodeService,
  type ResolvedConfluxNode,
} from '../conflux-node/conflux-node.service';
import { nodeTags } from '../conflux-node/conflux-node.subjects';

/**
 * `transmat` -- the authorization callout that admits this guardian's conflux
 * clients.
 *
 * A conflux client presents an entry credential that names no client and grants
 * nothing on its own, plus a token in its connect options. This service
 * resolves that token against the local database and answers with a NATS user
 * JWT for the life of one connection. **Nothing durable is issued**, so there is
 * no client credential to revoke -- see `ConfluxNodeService`.
 *
 * It answers on **two** connections, because a client can arrive by two routes:
 *
 * ```
 * conflux ──▶ this guardian's own nats-server ──▶ transmat (local)
 * conflux ──▶ the traveller ────────────────────▶ transmat (traveller)
 * ```
 *
 * Both land in the same NATS account, so the two are one fabric and one token
 * works on either. The *answers*, however, are not interchangeable, and this is
 * the subtlety worth carrying:
 *
 * | | local node | traveller |
 * | --- | --- | --- |
 * | server mode | config | operator |
 * | request | plaintext | encrypted to the account's xkey |
 * | user JWT signed by | the entry signing key | the guardian's **scoped client key** |
 * | user JWT names | the account *name*, `CONFLUX` | `issuer_account`, a public key |
 * | permissions | carried on the user | refused on the user; the template rules |
 *
 * Signing the traveller's answer with the wrong key produces a response the
 * traveller silently drops, which from the client's side is indistinguishable
 * from this service never having started.
 *
 * **It refuses by staying silent**, never with an error reply. That costs the
 * connecting client the server's callout timeout, and it is the same protocol
 * the traveller's own service uses -- one behaviour is easier to reason about
 * than two. Refusal is rare; admission is the hot path.
 */

/**
 * The account admitted conflux clients land in on the local node.
 *
 * In config mode a user JWT names its account by *name* rather than by public
 * key, so this string has to match the account in the credential's rendered config.
 * Checked at boot rather than trusted -- see `assertLocalAccountExists`.
 */
const LOCAL_CLIENT_ACCOUNT = 'CONFLUX';

/** The subject every NATS server publishes authorization requests on. */
const AUTH_SUBJECT = '$SYS.REQ.USER.AUTH';

@Injectable()
export class TransmatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TransmatService.name);

  private readonly connections: NatsConnection[] = [];
  private readonly subscriptions: Subscription[] = [];

  /**
   * Signs the response envelope on both paths, and the user JWT on the local
   * one. This is the conflux entry account's signing key.
   */
  private responseSigningKey?: KeyPair;

  /**
   * Signs the user JWT on the traveller path only. Scoped: its permission
   * template lives in the guardian's account JWT, so a user it signs must carry
   * no permissions or limits of its own or the server refuses it outright.
   */
  private clientSigningKey?: KeyPair;

  /** Decrypts callout requests from the traveller, which carry a client token. */
  private xkey?: CurveKeyPair;

  constructor(
    @Inject(guardianConfig.KEY)
    private readonly config: ConfigType<typeof guardianConfig>,
    private readonly nodes: ConfluxNodeService,
  ) {}

  /**
   * Starts whichever paths this deployment actually has.
   *
   * **A missing credential is not an error** -- it is a Guardian that does not join
   * VeilNet. Say so at boot either way, because a service that silently did not
   * start looks exactly like one that is answering.
   */
  async onModuleInit(): Promise<void> {
    const credential = this.config.credential;
    if (!credential) {
      this.logger.log(
        'No guardian credential; conflux authorization is not running',
      );
      return;
    }

    this.responseSigningKey = fromSeed(
      new TextEncoder().encode(credential.conflux.responseSigningSeed),
    );
    this.clientSigningKey = fromSeed(
      new TextEncoder().encode(credential.clientSigningKey.seed),
    );
    this.xkey = fromCurveSeed(
      new TextEncoder().encode(credential.conflux.xkeySeed),
    );

    this.assertLocalAccountExists(credential.server.config);

    await this.startLocal();
    await this.startTraveller();
  }

  async onModuleDestroy(): Promise<void> {
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    await Promise.all(this.connections.map((nc) => nc.close()));
  }

  /**
   * The local node runs in config mode, which authenticates with a user and a
   * password rather than a JWT. The password reaches an account carrying no
   * traffic -- it exists to hold this service -- so it admits nobody to
   * anything, and it never leaves the owner's hardware.
   */
  private async startLocal(): Promise<void> {
    const credential = this.config.credential!;

    try {
      const nc = await connect({
        servers: this.config.localUrl,
        user: 'transmat',
        pass: credential.conflux.localPassword,
        name: 'transmat',
        timeout: 5_000,
        // Keep retrying rather than giving up: the node and this API start
        // together, and whichever wins the race must not decide the other is
        // permanently absent.
        maxReconnectAttempts: -1,
      });

      this.serve(nc, 'local');
      this.logger.log(
        `Conflux authorization listening on ${this.config.localUrl}`,
      );
    } catch (err) {
      // Not fatal. The API's other duties do not depend on the node being up,
      // and refusing to boot here would mean a node outage took the whole
      // control plane with it.
      this.logger.error(
        `Could not reach the local node at ${this.config.localUrl}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * The traveller path exists only on a relayed tier: on `free` the guardian's
   * account is not in the traveller's resolver, so no request could ever be
   * routed here.
   */
  private async startTraveller(): Promise<void> {
    const credential = this.config.credential!;

    if (credential.guardian.tier !== 'relay') {
      this.logger.log(
        `Tier is ${credential.guardian.tier}; conflux clients can reach this guardian's own node only`,
      );
      return;
    }
    if (!this.config.travellerUrl) {
      this.logger.warn(
        'Tier is relay but no traveller URL is configured; set VEILNET_TRAVELLER_URL',
      );
      return;
    }

    try {
      const nc = await connect({
        servers: this.config.travellerUrl,
        authenticator: credsAuthenticator(
          new TextEncoder().encode(credential.conflux.serviceCreds),
        ),
        // The traveller's client listener is TLS, served with a certificate
        // signed by a CA private to that deployment -- so it is in no root store
        // here and has to be named. It comes from the credential rather than a file
        // because the credential is the one thing this deployment was given out of
        // band, and an anchor fetched over an unverified channel is not an
        // anchor. Inline PEM, so nothing has to be written to disk in a
        // read-only container.
        tls: { ca: credential.server.ca },
        name: 'transmat',
        timeout: 5_000,
        maxReconnectAttempts: -1,
      });

      this.serve(nc, 'traveller');
      this.logger.log(
        `Conflux authorization listening on ${this.config.travellerUrl}`,
      );
    } catch (err) {
      this.logger.error(
        `Could not reach the traveller at ${this.config.travellerUrl}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Subscribed plainly rather than as a queue group, matching the traveller's
   * own service: every instance would answer identically, so a duplicate reply
   * costs a database read and the server takes the first. A queue group would
   * route each request to exactly one instance, and a single wedged instance
   * would then time out requests any other could have answered.
   */
  private serve(nc: NatsConnection, path: 'local' | 'traveller'): void {
    const subscription = nc.subscribe(AUTH_SUBJECT);

    this.connections.push(nc);
    this.subscriptions.push(subscription);

    void (async () => {
      for await (const message of subscription) {
        try {
          await this.handle(message, path);
        } catch (err) {
          // Never let one malformed request end the loop: this subscription is
          // the whole of this instance's participation in admitting clients.
          this.logger.error(`Callout request failed on ${path} path`, err);
        }
      }
    })();
  }

  private async handle(
    message: Msg,
    path: 'local' | 'traveller',
  ): Promise<void> {
    const serverXkey = message.headers?.get('Nats-Server-Xkey');

    // The local node's callout declares no xkey, so its requests arrive in the
    // clear; the traveller's account declares one and its requests do not.
    // Reading the header rather than the path is what makes this correct if the
    // rendered config later gains an xkey.
    let payload: Uint8Array | null = message.data;
    if (serverXkey) {
      payload = this.xkey!.open(message.data, serverXkey);
      if (!payload) {
        this.logger.warn(`Could not decrypt a callout request on ${path} path`);
        return;
      }
    }

    const request = decode<AuthorizationRequest>(
      new TextDecoder().decode(payload),
    ).nats as AuthorizationRequest;

    // The token rides in `auth_token`. A client presenting none is refused the
    // same way one presenting a wrong one is: in silence.
    //
    // What comes back is a *node* — one machine — carrying the realm its
    // conflux belongs to, which is what its permissions are built from. A
    // revoked node, a revoked conflux and an archived realm all resolve to
    // null, so an address returned to a realm really does stop its machines.
    const node = await this.nodes.resolveToken(request.connect_opts.auth_token);
    if (!node) return;

    // **On the traveller path the credential is a second factor, and this is
    // where it counts.**
    //
    // A client reaching the traveller presented a `.creds` file for the entry
    // account, and the server verified two things before routing this request:
    // that the user JWT was signed by that account, and that the client holds
    // the matching seed — a connection whose nonce signature does not match its
    // JWT never reaches a callout at all. So the subject of that JWT is not
    // something the client asserts; it is what the server proved.
    //
    // Requiring it to be the key minted for *this node* means a stolen token
    // alone admits nobody, and a stolen credential alone admits nobody either —
    // and it is per machine, so one compromised box cannot impersonate its
    // siblings at the same address.
    //
    // **It is `connect_opts.jwt`, not `user_nkey`.** The latter is the key the
    // *server* is asking us to sign a user for, which on this path is an
    // ephemeral one it generated — comparing against it refuses every
    // legitimate connection. Measured, not assumed: see
    // scripts/e2e-traveller-test.sh, which is where that mistake surfaced.
    if (path === 'traveller') {
      const presented = this.presentedUserKey(request);

      if (presented !== node.natsUserPublicKey) {
        this.logger.warn(
          `Conflux node ${node.id} presented a valid token with a credential that is not its own`,
        );
        return;
      }
    }

    // **The expiry is what makes revocation real.** Everything above is a read
    // at connect time, so a connection that never drops is never re-read: an
    // unbounded grant would leave a revoked client holding the account for as
    // long as it stays up. The server disconnects on expiry and the client
    // comes back through here, which turns revoking into a bounded wait rather
    // than a hope.
    //
    // Jittered *downwards*, so the configured TTL stays a ceiling on that wait
    // rather than an average, and a fleet admitted in one window does not all
    // come back in one.
    const ttl = this.config.confluxAuthTtlSeconds;
    const exp =
      Math.floor(Date.now() / 1000) + ttl - randomInt(Math.floor(ttl / 5) + 1);

    const jwt =
      path === 'local'
        ? await this.encodeLocalUser(node, request.user_nkey, exp)
        : await this.encodeTravellerUser(node, request.user_nkey, exp);

    // The envelope is the entry account's to sign on both paths: it is what the
    // server checks this callout's own authority against.
    const response = await encodeAuthorizationResponse(
      request.user_nkey,
      request.server_id.id,
      this.responseSigningKey!,
      path === 'local'
        ? { jwt }
        : {
            jwt,
            issuer_account:
              this.config.credential!.conflux.entryAccountPublicKey,
          },
      {},
    );

    const encoded = new TextEncoder().encode(response);
    message.respond(
      serverXkey ? this.xkey!.seal(encoded, serverXkey) : encoded,
    );

    this.nodes.markAdmitted(node.id);
  }

  /**
   * The local node has no account JWTs, so the user names its account by name
   * and carries its own permissions.
   *
   * `>` on both, deliberately. **Isolation is per guardian, and the account is
   * what provides it** — everything admitted here lands in the one account this
   * deployment owns, bridged to the guardian's account at the traveller, and
   * nothing crosses to another customer. Narrowing further would isolate realms
   * from each other, which is not what a realm is for: the subject scheme in
   * `conflux-node.subjects` is addressing, not a boundary.
   */
  private encodeLocalUser(
    node: ResolvedConfluxNode,
    userNkey: string,
    exp: number,
  ): Promise<string> {
    return encodeUser(
      // Named from the record rather than from anything the client asserts, so
      // a connection listing says which client is attached and the server has
      // verified it.
      node.name,
      userNkey,
      this.responseSigningKey!,
      {
        pub: { allow: ['>'] },
        sub: { allow: ['>'] },
        bearer_token: false,
      },
      { aud: LOCAL_CLIENT_ACCOUNT, exp },
    );
  }

  /**
   * At the traveller the user is bound into the guardian's account by public
   * key and signed by the **scoped** client key.
   *
   * It carries no permissions, and that is not an omission: a scoped key's
   * template overrides whatever a user JWT asks for. Verified against
   * nats-server 2.14.5 — a user JWT signed by a scoped key that carries any
   * permissions of its own is refused outright, not clamped. Only the
   * traveller's operator can change that template, and it currently grants `>`,
   * which matches what the local path grants.
   *
   * **What it carries instead is tags**, naming the realm and this node. Nothing
   * reads them today; they exist so the traveller *could* enforce the subject
   * scheme without learning anything about this deployment's database — see
   * `nodeTags`. Inert until then, and two strings on a JWT minted anyway.
   */
  private encodeTravellerUser(
    node: ResolvedConfluxNode,
    userNkey: string,
    exp: number,
  ): Promise<string> {
    return encodeUser(
      node.name,
      userNkey,
      this.clientSigningKey!,
      {
        issuer_account: this.config.credential!.guardian.accountPublicKey,
        tags: nodeTags(node.realmId, node.id),
      },
      { scopedUser: true, exp },
    );
  }

  /**
   * The public key of the credential a client actually presented, or null.
   *
   * Read from the user JWT in `connect_opts` rather than from `user_nkey`: the
   * two are different keys, and only this one belongs to the client. Decoding
   * verifies the JWT against its own issuer, and the server has already checked
   * both that issuer and the client's possession of the seed by the time this
   * runs — so `sub` here is a proven identity rather than a claimed one.
   */
  private presentedUserKey(request: AuthorizationRequest): string | null {
    const jwt = request.connect_opts.jwt;
    if (!jwt) return null;

    try {
      return decode<unknown>(jwt).sub;
    } catch {
      // A JWT the server accepted but this cannot parse is not something to
      // guess about.
      return null;
    }
  }

  /**
   * Fails the boot if the rendered config does not declare the account the
   * local answers name.
   *
   * A user JWT naming an account the server has never heard of is refused at
   * connect with nothing in this service's log to explain it. Cheap to check
   * once here; expensive to diagnose later.
   */
  private assertLocalAccountExists(config: string): void {
    if (!new RegExp(`^\\s*${LOCAL_CLIENT_ACCOUNT}\\s*\\{`, 'm').test(config)) {
      throw new Error(
        `The guardian credential's config declares no '${LOCAL_CLIENT_ACCOUNT}' account. ` +
          'This Guardian cannot admit conflux clients to a node it cannot name.',
      );
    }
  }
}
