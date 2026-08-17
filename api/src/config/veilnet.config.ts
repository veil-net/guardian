import { registerAs } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { toSealKey, type SealKey } from '../crypto/seal';

/**
 * The guardian bundle, and the runtime settings around it.
 *
 * A guardian reaches VeilNet by running one leaf node, and the bundle is the
 * single artifact that makes that possible: it is minted by the traveller when a
 * node is enrolled, carries the rendered `nats-server.conf`, the leaf
 * credential, and everything this API needs to admit conflux clients on the
 * owner's own hardware.
 *
 * **`setup.sh` ingests it; this file only reads it.** The bundle arrives as a
 * mounted secret, already decoded and validated once at deploy time. Validating
 * again here is not redundant — the file is the boundary between a deployment
 * step and a running process, and a half-written or hand-edited bundle must
 * fail at boot rather than at the first callout, which would look exactly like
 * VeilNet being down.
 *
 * **Absence is not an error.** A Guardian deployment that does not join VeilNet
 * is a complete, supported deployment: no bundle means no leaf node, no conflux
 * credentials, and the rest of the control plane unaffected. That is why this
 * returns null rather than throwing, and why every consumer has to handle it.
 */

/**
 * Exactly the bundle version this API knows how to read.
 *
 * **2 added `server.ca` / `server.caPath`**, and that was a break rather than
 * an addition: the traveller's leaf listener is now TLS, so a deployment that
 * ignored those fields would write no CA file and render a node that cannot
 * verify the endpoint it dials. It would enrol successfully and never attach.
 * Refusing the bundle is the better failure, and the version is what buys it.
 */
const SUPPORTED_FORMAT_VERSION = 2;

export type VeilnetTier = 'free' | 'relay';

export interface VeilnetBundle {
  formatVersion: number;

  guardian: {
    /** Also the NATS account name at the traveller. */
    id: string;
    name: string;
    accountPublicKey: string;
    /**
     * What the bundled config was rendered at, not what the guardian is
     * entitled to now. A `free` bundle carries no `leafnodes` block at all, so
     * a node enrolled on `free` has no bridge into VeilNet however the account
     * is later re-signed -- enrol it again to pick one up.
     */
    tier: VeilnetTier;
  };

  node: {
    credentialId: string;
    name: string;
    /** `<guardian>.<credential>.<secret>` -- this node's whole identity. */
    token: string;
    /** The `.creds` file for the traveller's global entry account. */
    creds: string;
  };

  server: {
    /** Empty on a tier that does not relay. `tls://` -- there is no plaintext. */
    leafUrl: string;
    /** Where the rendered config expects the leaf credential to be. */
    credsPath: string;
    /**
     * The traveller's TLS CA certificate, PEM.
     *
     * Its leaf listener is served with a certificate signed by a CA private to
     * that deployment, so it is in no root store and every verifier has to be
     * handed it. Public material -- a trust anchor, not a secret.
     *
     * Two things read it: the rendered config's `leafnodes` remote, via
     * `caPath`, and this API's own connection to the traveller when answering
     * conflux callouts. A node that does not write the file starts a server
     * that cannot verify the endpoint and never attaches, which presents as a
     * connection failure rather than as a missing file.
     */
    ca: string;
    /** Where the rendered config expects `ca` to be written. */
    caPath: string;
    config: string;
  };

  /**
   * Everything this API needs to answer authorization callouts for conflux
   * clients -- on the local node, and at the traveller.
   *
   * The traveller mints this material and never uses it. Nothing here is a
   * credential a conflux client holds: `clientEntryCreds` grants nothing on its
   * own, and the user JWT a client actually connects with is signed per
   * connection by `TransmatService`.
   */
  conflux: {
    entryAccountPublicKey: string;
    /** This service's own connection to the traveller. Exempt from the callout. */
    serviceCreds: string;
    /** Signs the authorization response envelope. */
    responseSigningSeed: string;
    /** Decrypts callout requests, which carry a client's token. */
    xkeySeed: string;
    /** This service's connection to the *local* node, which is config mode. */
    localPassword: string;
    /** Handed to every conflux client. Carries no identity. */
    clientEntryCreds: string;
  };

  /**
   * The guardian account's scoped signing key. Signs the user JWT a conflux
   * client connecting **at the traveller** is admitted with.
   *
   * Scoped means the permission template lives in the account JWT, which only
   * the traveller's operator can re-sign -- so holding this seed never grants
   * more than that template allows. The server rejects outright any user JWT
   * signed by it that carries permissions or limits of its own.
   */
  clientSigningKey: { publicKey: string; seed: string };

  issuedAt: string;
}

export interface VeilnetConfig {
  /** Null when this deployment does not join VeilNet. */
  bundle: VeilnetBundle | null;

  /** The local leaf node, as this API reaches it over the internal network. */
  localUrl: string;

  /**
   * The local leaf node as a **conflux** reaches it — the address this
   * deployment publishes.
   *
   * Configured rather than derived, because `nats://nats:4222` is a compose
   * service name that resolves inside the stack and nowhere else. This is the
   * one value in conflux node credentials that nobody but the operator can
   * know, and credentials for the local path cannot be built without it.
   */
  nodePublicUrl: string;

  /**
   * The traveller's **client** endpoint, which is not the leaf endpoint in the
   * bundle: this service connects as an ordinary client to answer callouts,
   * while the node dials `server.leafUrl` to bridge. Derived from the leaf URL
   * when unset, because the two are conventionally the same host.
   */
  travellerUrl: string;

  /**
   * Seals what this deployment holds at rest — today, a realm's secret.
   *
   * Null when no key is mounted, which makes creating a realm and issuing
   * credentials fail with a stated reason rather than silently storing
   * something readable. `setup.sh` always generates one, so absence means the
   * deployment was assembled by hand.
   */
  sealKey: SealKey | null;

  /**
   * The STUN servers a conflux node is told to use, by credential kind.
   *
   * Two lists because the two kinds describe two deployments: a node connecting
   * to this guardian's own leaf node is inside the deployment and uses its
   * coturn, while one connecting through the traveller is out on the internet
   * and uses a public resolver.
   */
  stun: {
    /** From this deployment's own coturn. Empty when TURN_PUBLIC_HOST is unset. */
    guardian: string[];
    /** Public, and reachable from anywhere. Configurable, including to nothing. */
    traveller: string[];
  };

  /**
   * How long the user JWT issued to a conflux client stays valid, in seconds.
   *
   * **This is the worst case for how long a revocation takes to bite.**
   * Authorization is a read at connect time, so a connection that never drops
   * is never re-read; the expiry is what forces the client back through the
   * callout, and so back through the database.
   */
  confluxAuthTtlSeconds: number;

  turn: {
    /** Null when no TURN secret is mounted -- STUN still works without it. */
    authSecret: string | null;
    realm: string;
    /** How the outside world reaches coturn. Empty when not configured. */
    publicHost: string;
    port: number;
    tlsPort: number;
    /** Lifetime of a minted ephemeral TURN credential, in seconds. */
    credentialTtlSeconds: number;
  };
}

function requireString(
  value: unknown,
  path: string,
  problems: string[],
): string {
  if (typeof value !== 'string' || value.length === 0) {
    problems.push(`${path} is missing or not a non-empty string`);
    return '';
  }
  return value;
}

/**
 * Parses and validates the bundle.
 *
 * Every field is checked before any is used, and the failure names all of them
 * at once: a bundle is hand-carried between two systems, and finding out about
 * one missing field per restart is a bad way to spend a deployment window.
 *
 * `server.leafUrl` is deliberately *not* required to be non-empty. The traveller
 * blanks it on a tier that does not relay, so an empty string is a valid
 * bundle describing a node with no bridge.
 */
export function parseBundle(raw: string, source: string): VeilnetBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`${source} is not valid JSON`, { cause });
  }

  const bundle = parsed as VeilnetBundle;
  const problems: string[] = [];

  if (bundle?.formatVersion !== SUPPORTED_FORMAT_VERSION) {
    // Refuse rather than read what we can. A bundle whose fields changed
    // meaning would start a node half-configured, which is worse than one that
    // does not start at all.
    throw new Error(
      `${source} has formatVersion ${String(bundle?.formatVersion)}; this Guardian reads ${SUPPORTED_FORMAT_VERSION}`,
    );
  }

  requireString(bundle.guardian?.id, 'guardian.id', problems);
  requireString(bundle.guardian?.name, 'guardian.name', problems);
  requireString(
    bundle.guardian?.accountPublicKey,
    'guardian.accountPublicKey',
    problems,
  );
  if (bundle.guardian?.tier !== 'free' && bundle.guardian?.tier !== 'relay') {
    problems.push("guardian.tier must be 'free' or 'relay'");
  }

  requireString(bundle.node?.credentialId, 'node.credentialId', problems);
  requireString(bundle.node?.name, 'node.name', problems);
  requireString(bundle.node?.token, 'node.token', problems);
  requireString(bundle.node?.creds, 'node.creds', problems);

  requireString(bundle.server?.config, 'server.config', problems);
  requireString(bundle.server?.credsPath, 'server.credsPath', problems);
  // Required regardless of tier. Both traveller listeners are TLS, so there is
  // no bundle that legitimately carries no anchor -- and a missing one is
  // invisible until the first connection attempt fails.
  requireString(bundle.server?.ca, 'server.ca', problems);
  requireString(bundle.server?.caPath, 'server.caPath', problems);
  if (typeof bundle.server?.leafUrl !== 'string') {
    problems.push('server.leafUrl is missing');
  }

  requireString(
    bundle.conflux?.entryAccountPublicKey,
    'conflux.entryAccountPublicKey',
    problems,
  );
  requireString(bundle.conflux?.serviceCreds, 'conflux.serviceCreds', problems);
  requireString(
    bundle.conflux?.responseSigningSeed,
    'conflux.responseSigningSeed',
    problems,
  );
  requireString(bundle.conflux?.xkeySeed, 'conflux.xkeySeed', problems);
  requireString(
    bundle.conflux?.localPassword,
    'conflux.localPassword',
    problems,
  );
  requireString(
    bundle.conflux?.clientEntryCreds,
    'conflux.clientEntryCreds',
    problems,
  );

  requireString(
    bundle.clientSigningKey?.publicKey,
    'clientSigningKey.publicKey',
    problems,
  );
  requireString(
    bundle.clientSigningKey?.seed,
    'clientSigningKey.seed',
    problems,
  );

  // Seed prefixes are checked because getting one of these the wrong way round
  // produces a callout that answers with a response the server silently drops --
  // indistinguishable, from the connecting client's side, from this service
  // never having started.
  if (bundle.conflux?.responseSigningSeed?.startsWith('SA') === false) {
    problems.push('conflux.responseSigningSeed is not an account seed (SA...)');
  }
  if (bundle.conflux?.xkeySeed?.startsWith('SX') === false) {
    problems.push('conflux.xkeySeed is not a curve seed (SX...)');
  }
  if (bundle.clientSigningKey?.seed?.startsWith('SA') === false) {
    problems.push('clientSigningKey.seed is not an account seed (SA...)');
  }

  if (problems.length > 0) {
    throw new Error(
      `${source} is not a usable guardian bundle:\n  - ${problems.join('\n  - ')}`,
    );
  }

  return bundle;
}

/**
 * Rewrites the leaf endpoint into a client endpoint.
 *
 * `tls://host:7422` describes where a *node* bridges. This API is an ordinary
 * client of the same cluster, so it needs `tls://host:4222`. Only a default:
 * `VEILNET_TRAVELLER_URL` overrides it wholesale for a deployment where the two
 * do not share a host.
 *
 * The scheme is carried over rather than assumed: both traveller listeners are
 * TLS, and a client URL that quietly downgraded to `nats://` would fail against
 * a listener that no longer speaks it. `nats-leaf://` is still recognised so a
 * bundle from an older traveller is readable, but it is normalised to `tls://`
 * because the endpoint it points at is not plaintext either.
 */
function clientUrlFromLeafUrl(leafUrl: string): string {
  if (!leafUrl) return '';

  try {
    const parsed = new URL(leafUrl.replace(/^(nats-leaf|nats):/, 'tls:'));
    // Strip any userinfo: the token in a leaf URL authenticates that node, and
    // presenting it on a client connection would be both wrong and a leak.
    return `tls://${parsed.hostname}:4222`;
  } catch {
    return '';
  }
}

function readOptionalFile(path: string | undefined): string | null {
  if (!path) return null;
  try {
    const value = readFileSync(path, 'utf8').trim();
    return value.length > 0 ? value : null;
  } catch (cause) {
    throw new Error(`${path} is configured but unreadable`, { cause });
  }
}

/**
 * Resolves the VeilNet configuration from the environment.
 *
 * Throws on a bundle that exists but cannot be read, and returns
 * `bundle: null` on one that is simply not there. The distinction matters: the
 * first is a broken deployment and the second is a deliberate one.
 */
export function loadVeilnetConfig(
  env: NodeJS.ProcessEnv = process.env,
): VeilnetConfig {
  const bundlePath = env.GUARDIAN_BUNDLE_FILE;
  const raw = readOptionalFile(bundlePath);
  const bundle = raw ? parseBundle(raw, bundlePath!) : null;

  const ttl = Number.parseInt(
    env.VEILNET_CONFLUX_AUTH_TTL_SECONDS ?? '300',
    10,
  );
  const sealKeyRaw = readOptionalFile(env.SEAL_KEY_FILE);
  const turnPublicHost = env.TURN_PUBLIC_HOST ?? '';

  return {
    bundle,
    sealKey: sealKeyRaw
      ? toSealKey(sealKeyRaw, Number.parseInt(env.SEAL_KEY_VERSION ?? '1', 10))
      : null,
    stun: {
      // STUN only, and no TURN: a TURN credential expires within the hour while
      // credentials are issued once, so one baked in would be dead before most
      // clients first used it. A binding request needs no credential at all,
      // which is why this one can travel in the artifact.
      guardian: turnPublicHost
        ? [`stun:${turnPublicHost}:${env.TURN_PORT ?? '3478'}`]
        : [],
      // Cloudflare by default; `stun:stun.l.google.com:19302` is the usual
      // alternative. Set VEILNET_TRAVELLER_STUN empty to offer none, which is
      // the right answer where reaching a third party at all is unacceptable.
      traveller: (env.VEILNET_TRAVELLER_STUN ?? 'stun:stun.cloudflare.com:3478')
        .split(',')
        .map((url) => url.trim())
        .filter(Boolean),
    },
    localUrl: env.VEILNET_LOCAL_URL ?? 'nats://nats:4222',
    nodePublicUrl: env.VEILNET_NODE_PUBLIC_URL ?? '',
    travellerUrl:
      env.VEILNET_TRAVELLER_URL ??
      clientUrlFromLeafUrl(bundle?.server.leafUrl ?? ''),
    // Floored at a minute: every expiry costs a reconnect and a database read
    // per client, and below that the fleet spends more time re-attaching than
    // connected.
    confluxAuthTtlSeconds: Number.isFinite(ttl) ? Math.max(60, ttl) : 300,
    turn: {
      authSecret: readOptionalFile(env.TURN_AUTH_SECRET_FILE),
      realm: env.TURN_REALM ?? 'veilnet.local',
      publicHost: turnPublicHost,
      port: Number.parseInt(env.TURN_PORT ?? '3478', 10),
      tlsPort: Number.parseInt(env.TURN_TLS_PORT ?? '5349', 10),
      credentialTtlSeconds: Number.parseInt(
        env.TURN_CREDENTIAL_TTL_SECONDS ?? '3600',
        10,
      ),
    },
  };
}

/**
 * Registered as a namespace rather than provided by a module of its own.
 *
 * There is no "VeilNet" module because there is no VeilNet domain: there are
 * realms, confluxes, an auth callout and a TURN service, each its own module,
 * and all four need the same handful of values that arrive in the guardian
 * bundle. That makes it configuration, and Nest already has a place for
 * configuration.
 *
 * Consumers inject it typed:
 *
 * ```ts
 * constructor(
 *   @Inject(veilnetConfig.KEY)
 *   private readonly config: ConfigType<typeof veilnetConfig>,
 * ) {}
 * ```
 *
 * Resolved once at boot by `ConfigModule.forRoot({ load: [...] })`, so a bundle
 * that exists but cannot be read fails the process rather than the first
 * request that needed it.
 */
export default registerAs('veilnet', () => loadVeilnetConfig());
