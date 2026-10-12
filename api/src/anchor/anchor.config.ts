import { join } from 'node:path';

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
  /** The `anchord` executable. Root-owned and not writable by this uid. */
  binary: string;

  /**
   * What its log lines are prefixed with. `anchord` for the signer; an
   * admin node names its realm, so one of several daemons can be told apart.
   */
  name?: string;

  /**
   * Where the socket, the token and the pid file live.
   *
   * Also the daemon's working directory, because `anchord` resolves a
   * `Secret{path}` against its *own* cwd — pinning it makes "the daemon's
   * filesystem" a knowable thing rather than whatever this process inherited.
   */
  runtimeDir: string;

  /**
   * `-credentials-dir`: the one directory a control-socket caller may name.
   *
   * Guardian passes every key inline and names no path, so nothing should ever
   * resolve against this. It is set so that a mistake here cannot ask the
   * daemon to read or write anywhere else.
   */
  credentialsDir: string;

  socketPath: string;
  tokenFile: string;
  pidFile: string;

  /** Always true here. Named rather than assumed, so the flag is greppable. */
  allowCredentials: boolean;

  /** How long a spawn has to reach a socket that answers. */
  startTimeoutMs: number;

  /** How long SIGTERM has before SIGKILL. */
  shutdownGraceMs: number;

  /** Deadline on every unary call. Signing is local and fast; hanging is not. */
  callTimeoutMs: number;

  verbose: boolean;
}

export const ANCHOR_CONFIG = 'ANCHOR_CONFIG';

/**
 * Reads the configuration, with defaults that work in the shipped image.
 *
 * `/var/lib/anchor` is the one writable path in the API container — created in
 * the Dockerfile and owned by `node`, because Docker only inherits ownership
 * onto a fresh named volume from a directory that already exists in the image,
 * and a container running `read_only: true` that cannot write its socket does
 * not boot at all.
 */
export function loadAnchorConfig(
  env: NodeJS.ProcessEnv = process.env,
): AnchorConfig {
  const runtimeDir = env.ANCHOR_RUNTIME_DIR ?? '/var/lib/anchor';

  const config: AnchorConfig = {
    binary: env.ANCHORD_BIN ?? '/usr/local/bin/anchord',
    runtimeDir,
    credentialsDir: env.ANCHOR_CREDENTIALS_DIR ?? join(runtimeDir, 'creds'),
    socketPath: env.ANCHOR_SOCKET ?? join(runtimeDir, 'anchord.sock'),
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
    allowCredentials: true,
    startTimeoutMs: positiveInt(env.ANCHOR_START_TIMEOUT_MS) ?? 15_000,
    shutdownGraceMs: positiveInt(env.ANCHOR_SHUTDOWN_GRACE_MS) ?? 5_000,
    callTimeoutMs: positiveInt(env.ANCHOR_CALL_TIMEOUT_MS) ?? 30_000,
    verbose: env.ANCHOR_VERBOSE === 'true',
  };

  // Checked at boot rather than at the first signature. A path over the limit
  // fails inside bind(2) with a message about the address family, which is one
  // of the less helpful ways to learn that a directory name was too long.
  if (config.socketPath.length > MAX_SOCKET_PATH) {
    throw new Error(
      `ANCHOR_SOCKET is ${config.socketPath.length} bytes and the platform limit ` +
        `is ${MAX_SOCKET_PATH}: ${config.socketPath}`,
    );
  }

  return config;
}

/** Linux's `sun_path`, less the NUL. macOS is 104; this is the smaller. */
const MAX_SOCKET_PATH = 104;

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
