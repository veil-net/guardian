import { join } from 'node:path';

import {
  CONFLUX_API,
  CONFLUX_DOWNLOADS,
  isChannel,
  RETRY,
  type Channel,
  type RetryPolicy,
} from '../conflux/conflux.release';

/**
 * How guardian runs `anchord`, and why it runs one at all.
 *
 * **Guardian's daemon is a signer and not a member of any realm.** It is
 * spawned with the Credentials service on, the Observability service off, and
 * `Lifecycle.Start` is never called — so it binds no UDP port, holds no anchor,
 * appears in no realm and has no peers. What it does is hold ML-DSA keys for
 * long enough to sign with them and hand the result back over a `0600` Unix
 * socket.
 *
 * That is a narrower daemon than traveller runs, and the difference is
 * deliberate rather than incidental. Traveller *is* the top of the tree: its
 * anchor has to be dialable, so its container publishes `4700/udp` and its
 * daemon joins. Guardian is reached over HTTPS by nodes that renew, and
 * telemetry arrives from those nodes over OTLP on the IP network — neither
 * path touches the overlay, so joining it would add a listener, a bootstrap
 * dependency and a presence in the operator's own realm for nothing.
 *
 * **The admin nodes are the exception, and they are other daemons.** In-band
 * telemetry and control need an anchor in each realm that can be given a power,
 * so guardian runs one more `anchord` per realm from a config derived from this
 * one (`adminNodeDaemonConfig`): Credentials off, an anchor started in it, and
 * outbound UDP to this guardian's genesis nodes. The signer stays a signer.
 * See `observability/admin-node.service.ts` and docs/observability.md.
 *
 * **Why a daemon at all, rather than shelling out to `anchorctl`.** There is no
 * argv-only mode to prefer: every `anchorctl` credential subcommand takes
 * `-socket` or `ANCHOR_SOCKET`, because `anchorctl` is itself a client of this
 * interface. anchor says so in `cmd/anchorctl/main.go` — "anything anchorctl
 * cannot express is a gap in the gRPC interface rather than a missing flag".
 * Driving the socket directly removes a process spawn per signature, a shell
 * quoting surface, and an output format that was never meant to be parsed.
 */
export interface AnchorConfig {
  /**
   * The `anchord` executable where no conflux release runs: `start:dev` and the
   * specs, which run the CI-pinned pair in `bin/`. With `confluxChannel` set the
   * daemon runs the live conflux release's own `anchord` instead (`AnchorBinary`),
   * and naming one here as well is refused rather than one of the two ignored.
   */
  binary: string;

  /**
   * Where this deployment's `anchord`, and the conflux its machines are handed,
   * come from: `CONFLUX_CHANNEL`, which the image is built with and carries.
   *
   *  - `latest` or `dev-latest`: the newest conflux release of that channel, as
   *    the image was built with it and, updates on, kept current since. A
   *    deployment runs `latest`, the production release, unless `setup.sh` was
   *    told `dev-latest`.
   *  - `local`: the conflux the image was given (`setup.sh --conflux`), which
   *    nothing replaces but another image.
   *  - null: no conflux here, and the daemon runs `binary`.
   */
  confluxChannel: Channel | 'local' | null;

  /**
   * `GUARDIAN_CONFLUX_UPDATES`, on unless turned off: whether this API asks
   * GitHub for a newer release of its channel, at boot, hourly and when an admin
   * asks. Off, it never reaches out, and runs the image's release.
   */
  confluxUpdates: boolean;

  /**
   * The release the image was built with: root-owned and read-only, so it is
   * what every boot can fall back on whatever `confluxDir` holds.
   */
  confluxSeedDir: string;

  /**
   * The releases `ConfluxUpdater` fetched since, one directory each, `current`
   * naming the live one and `refused.json` what it will not take again: a volume
   * of its own, writable by this process, so nothing in it runs again after a
   * restart until GitHub vouches for its bytes (`AnchorBinary`).
   */
  confluxDir: string;

  /** GitHub's API and download bases for conflux; a stand-in in the specs. */
  confluxApi: string;
  confluxDownloads: string;
  /** How a fetch from GitHub is tried again (`RetryPolicy`); quicker in the specs. */
  confluxRetry: RetryPolicy;

  /**
   * What its log lines are prefixed with. `anchord` for the signer; an
   * admin node names its realm, so one of several daemons can be told apart.
   */
  name?: string;

  /**
   * Where the socket, the token and the pid file live.
   *
   * Also the daemon's working directory, so nothing about it depends on
   * whatever this process inherited. A path a caller names resolves inside
   * `credentialsDir`, not here.
   */
  runtimeDir: string;

  /**
   * `-credentials-dir`: the one directory a control-socket caller may name.
   *
   * Guardian passes every key inline. The one path it names is an admin node's
   * state `dir`, relative, which `anchord` resolves inside this directory; every
   * path is confined to it, so a mistake here cannot ask the daemon to read or
   * write anywhere else.
   */
  credentialsDir: string;

  socketPath: string;
  tokenFile: string;
  pidFile: string;

  /**
   * On for the signer, off for an admin node's daemon, which signs nothing.
   * Named rather than assumed, so the flag is greppable.
   */
  allowCredentials: boolean;

  /**
   * How long a spawn has to reach a socket that answers, and an admin node's
   * anchor has to start or close: those do real work, and a call does not.
   */
  startTimeoutMs: number;

  /** How long SIGTERM has before SIGKILL. */
  shutdownGraceMs: number;

  /**
   * Deadline on every other unary call that names none of its own. Signing is
   * local and takes milliseconds; a daemon that has not answered in seconds is
   * wedged, and the caller is told so then rather than half a minute later.
   */
  callTimeoutMs: number;

  verbose: boolean;
}

export const ANCHOR_CONFIG = 'ANCHOR_CONFIG';

/**
 * Reads the configuration, with defaults that work in the shipped image.
 *
 * `/var/lib/anchor` and `/var/lib/conflux` are the writable paths in the API
 * container that are the daemon's and the updater's — created in the Dockerfile
 * and owned by `node`, because Docker only inherits ownership onto a fresh named
 * volume from a directory that already exists in the image, and a container
 * running `read_only: true` that cannot write its socket does not boot at all.
 */
export function loadAnchorConfig(
  env: NodeJS.ProcessEnv = process.env,
): AnchorConfig {
  const runtimeDir = env.ANCHOR_RUNTIME_DIR ?? '/var/lib/anchor';

  const confluxChannel = env.CONFLUX_CHANNEL?.trim() || null;
  if (
    confluxChannel !== null &&
    confluxChannel !== 'local' &&
    !isChannel(confluxChannel)
  ) {
    throw new Error(
      `CONFLUX_CHANNEL is ${confluxChannel}, and wants latest, dev-latest or ` +
        'local: the image is built for one, and carries it.',
    );
  }
  if (confluxChannel && env.ANCHORD_BIN) {
    throw new Error(
      `ANCHORD_BIN is set beside CONFLUX_CHANNEL=${confluxChannel}: with a ` +
        "channel the daemon runs the conflux release's own anchord. Remove " +
        'ANCHORD_BIN.',
    );
  }
  const updates = env.GUARDIAN_CONFLUX_UPDATES?.trim() || 'on';
  if (updates !== 'on' && updates !== 'off') {
    throw new Error(
      `GUARDIAN_CONFLUX_UPDATES is ${updates}, and wants on or off`,
    );
  }

  const config: AnchorConfig = {
    binary: env.ANCHORD_BIN ?? '/usr/local/bin/anchord',
    confluxChannel,
    confluxUpdates: updates === 'on',
    confluxSeedDir: env.CONFLUX_SEED_DIR ?? '/opt/conflux',
    confluxDir: env.CONFLUX_STATE_DIR ?? '/var/lib/conflux',
    confluxApi: env.CONFLUX_API ?? CONFLUX_API,
    confluxDownloads: env.CONFLUX_DOWNLOADS ?? CONFLUX_DOWNLOADS,
    confluxRetry: RETRY,
    runtimeDir,
    credentialsDir: env.ANCHOR_CREDENTIALS_DIR ?? join(runtimeDir, 'creds'),
    socketPath: env.ANCHOR_SOCKET ?? join(runtimeDir, 'anchord.sock'),
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
    allowCredentials: true,
    startTimeoutMs: positiveInt(env.ANCHOR_START_TIMEOUT_MS) ?? 15_000,
    shutdownGraceMs: positiveInt(env.ANCHOR_SHUTDOWN_GRACE_MS) ?? 5_000,
    callTimeoutMs: positiveInt(env.ANCHOR_CALL_TIMEOUT_MS) ?? 5_000,
    verbose: env.ANCHOR_VERBOSE === 'true',
  };

  // Checked at boot rather than at the first signature.
  assertSocketPath(config.socketPath, 'ANCHOR_SOCKET');

  return config;
}

/**
 * Refuses a socket path `bind(2)` would: one over `sun_path` less its NUL,
 * counted in bytes. Over the limit it fails inside bind with a message about
 * the address family, which is one of the less helpful ways to learn that a
 * directory name was too long.
 */
export function assertSocketPath(socketPath: string, what: string): void {
  const bytes = Buffer.byteLength(socketPath);

  if (bytes > MAX_SOCKET_PATH) {
    throw new Error(
      `${what} is ${bytes} bytes and the platform limit is ` +
        `${MAX_SOCKET_PATH}: ${socketPath}`,
    );
  }
}

/** `sun_path` less its NUL: 107 bytes on Linux, 103 on macOS; this is the smaller. */
const MAX_SOCKET_PATH = 103;

/**
 * gRPC's spelling of a Unix socket.
 *
 * `unix://` with an absolute path needs the third slash — `unix:///var/lib/...`
 * — and getting it wrong resolves the path as a hostname, which fails as a DNS
 * error and sends the reader looking for a network problem.
 */
export function grpcTarget(socketPath: string): string {
  return `unix://${socketPath}`;
}

function positiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;

  const n = Number(value);

  return Number.isInteger(n) && n > 0 ? n : undefined;
}
