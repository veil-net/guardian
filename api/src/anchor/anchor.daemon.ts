import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import type { Readable } from 'node:stream';
import { Subject } from 'rxjs';

import { backoff } from '../common/backoff';
import { writeWhole } from '../conflux/conflux.release';
import type { AnchordSource } from './anchor.binary';
import { ANCHOR_CONFIG, type AnchorConfig } from './anchor.config';

/** What `stdio: ['ignore', 'pipe', 'pipe']` yields: no stdin, two readable pipes. */
type Anchord = ChildProcessByStdio<null, Readable, Readable>;

/**
 * Runs `anchord` as a child of this process and keeps it running.
 *
 * The daemon outlives the anchor it hosts, so this class deliberately knows
 * nothing about anchors: it owns a binary, a token, a socket and a pid.
 *
 * **The signer never hosts one.** `Lifecycle.Start` is never called on it, so
 * there is no anchor to re-create after a crash — a restarted signer comes back
 * able to sign, which is the whole of what guardian asks of it. An admin node's
 * daemon is another instance of this class, and does host one: its client
 * subscribes to `started$` and starts the anchor again after every restart
 * (see `AdminNodeClient.connect`). See `anchor.config.ts` for why the signer is
 * not a member of the realm it issues into.
 *
 * **What it runs is read at every spawn** (`AnchordSource`): the live conflux
 * release's `anchord`, or one the signer is trying (`ConfluxUpdater`), so a
 * release reaches a daemon at its next start (`recycle`).
 */
@Injectable()
export class AnchorDaemon implements OnModuleInit, OnApplicationShutdown {
  private readonly logger: Logger;

  /**
   * Fires after every spawn that reached a socket we could connect to, with that
   * spawn's generation: see `recycle`.
   */
  readonly started$ = new Subject<number>();

  private child?: Anchord;
  /** The binary `child` runs, which a switch of release may since have changed. */
  private childBinary = '';
  private generationValue = 0;
  /** Whether any spawn has reached its socket yet. */
  private listened = false;
  private currentToken = '';
  private stopping = false;
  private failures = 0;
  /** Forgets the failures once a daemon has stayed up `STABLE_MS`. */
  private stable?: NodeJS.Timeout;
  /** Pending crash-backoff respawn timer, cancelled on shutdown. */
  private respawn?: NodeJS.Timeout;
  private degradedReason: string | null = null;

  /** Each child asked to stop, and when it has: see `stop`. */
  private readonly stops = new WeakMap<Anchord, Promise<void>>();

  /**
   * Memoised, so that hook ordering cannot decide whether the daemon is up.
   * Nest happens to initialise providers in dependency order today; that is not
   * a contract worth betting a boot sequence on, so every consumer awaits this
   * rather than assuming `onModuleInit` already ran.
   */
  private booted?: Promise<void>;

  /**
   * Recent daemon output, kept only so a start-up failure can be explained.
   * When a spawn never reaches its socket, the logs are the sole evidence of
   * why, and they are gone the moment we give up on the process.
   */
  private readonly recentLogs: string[] = [];

  /**
   * `binary` is where the `anchord` comes from, read at every spawn: the signer's
   * is `AnchorBinary`, an admin node's the live release alone. Without one, the
   * configured `binary`.
   */
  constructor(
    @Inject(ANCHOR_CONFIG) private readonly config: AnchorConfig,
    private readonly binary: AnchordSource = { path: () => config.binary },
  ) {
    this.logger = new Logger(config.name ?? 'anchord');
  }

  async onModuleInit(): Promise<void> {
    await this.ensureStarted();
  }

  /** Idempotent, and the only supported way to wait for the daemon. */
  ensureStarted(): Promise<void> {
    return (this.booted ??= this.bootstrap());
  }

  /**
   * The bearer token of the daemon spawned last.
   *
   * A spawn draws a fresh one, so it is read when a channel is opened, which
   * happens in the tick a daemon starts listening (`started$`), and never held
   * longer than that channel.
   */
  token(): string {
    return this.currentToken;
  }

  /**
   * Set once the daemon has failed `DEGRADED_AFTER` times in a row, and cleared
   * only when one has stayed up `STABLE_MS`: a daemon that comes up for seconds
   * at a time between failures is still degraded. The supervisor keeps
   * restarting it regardless; the health route reports it.
   */
  get degraded(): string | null {
    return this.degradedReason;
  }

  /**
   * How many spawns have reached their socket, and so which one is listening
   * now. Zero until the boot's first.
   */
  get generation(): number {
    return this.generationValue;
  }

  /**
   * Whether the daemon now running runs `binary`: after a switch of release, the
   * one to restart is the one still on the old file.
   */
  runs(binary: string): boolean {
    return this.child !== undefined && this.childBinary === binary;
  }

  /**
   * Restarts the daemon of one generation through the ordinary crash path, so
   * the backoff, the failure count and `degraded` all apply, and the next spawn
   * runs whatever `binary` names then. It is stopped as a shutdown stops it
   * (`stop`): once, and killed if it does not go.
   *
   * Named by generation, so a caller acting on a daemon that has since been
   * replaced restarts nothing. Nothing once the API is stopping: the shutdown
   * is stopping the daemon itself, and no successor is coming.
   */
  recycle(generation: number): void {
    if (this.stopping || generation !== this.generationValue) return;
    if (this.child) void this.stop(this.child);
  }

  // --- starting ------------------------------------------------------------

  private chmod(path: string, mode: number): void {
    chmodSync(path, mode);
  }

  private async bootstrap(): Promise<void> {
    await this.reclaimOrphan();
    if (this.stopping) return;

    mkdirSync(this.config.runtimeDir, { recursive: true, mode: 0o700 });
    // Enforce 0700 when we own runtimeDir; on a Kubernetes emptyDir mountpoint
    // owned by root:<fsGroup> (runAsUser=1000, capabilities.drop=[ALL]), chmod
    // returns EPERM — leave the mountpoint alone and rely on 0600 files inside.
    try {
      this.chmod(this.config.runtimeDir, 0o700);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        this.logger.warn(
          `Could not chmod 0700 on ${this.config.runtimeDir} (EPERM); relying on 0600 file permissions`,
        );
      } else {
        throw error;
      }
    }
    mkdirSync(this.config.credentialsDir, { recursive: true, mode: 0o700 });

    const binary = this.binary.path();
    if (!existsSync(binary) && binary.includes('/')) {
      throw new Error(`No anchord binary at ${binary}`);
    }

    // The first spawn throws. Every later one does not: a deployment that
    // cannot sign should fail to boot rather than come up green and fail at the
    // first commissioning, but a crash three days in must not take down an API
    // an operator still needs to sign in to and read their fleet from.
    await this.spawn();
  }

  private async spawn(): Promise<void> {
    if (this.stopping) return;
    this.currentToken = randomBytes(32).toString('hex');
    // What explains this spawn's failure is this spawn's output alone.
    this.recentLogs.length = 0;
    // Read at every spawn: a release switched to reaches the daemon here.
    const binary = this.binary.path();
    let child: Anchord;
    try {
      // A file rather than the environment, following the daemon's own
      // preference: a token on a command line is in every `ps` listing, and one
      // in the environment is readable by anything running as the same user.
      writeWhole(this.config.tokenFile, this.currentToken, 0o600);
      child = this.start(binary);
    } catch (error) {
      // No child, so no 'exit' is coming to carry the backoff: this is the
      // supervisor's only notice. (At boot it fails the boot instead.)
      this.onExit(null, null);
      throw error;
    }

    this.child = child;
    this.childBinary = binary;
    this.pipeLogs(child);

    // Why this child ended, once it has: the socket wait gives up on it then.
    let ended: string | null = null;
    child.once('error', (error) => {
      this.logger.error(`anchord failed to spawn: ${error.message}`);
      // A child that never started emits no 'exit', so this is the only notice
      // the supervisor gets. Without it a missing binary stalls the restarts.
      if (child.pid === undefined) {
        ended = `failed to spawn (${error.message})`;
        this.onExit(null, null, child);
      }
    });
    child.once('exit', (code, signal) => {
      ended ??= `exited (${signal ?? `code ${code}`})`;
      this.onExit(code, signal, child);
    });

    // Best-effort: it serves only to reclaim an orphan after a crash of this
    // process, and the child is already running.
    if (child.pid) {
      try {
        writeWhole(this.config.pidFile, String(child.pid), 0o600);
      } catch (error) {
        this.logger.warn(
          `Could not record anchord's pid (${(error as Error).message}); a ` +
            `daemon orphaned by a crash of this process would not be reclaimed.`,
        );
      }
    }

    try {
      await this.waitForSocket(() => ended);
    } catch (error) {
      // Take the logs with us. Once the child is killed they are unrecoverable,
      // and they are the only thing that explains a daemon which started and
      // then never listened. A shutdown that already signalled `child` via
      // `this.stop` owns its termination (`this.stops`).
      if (!this.stops.has(child)) child.kill('SIGKILL');
      const tail = this.recentLogs.slice(-20).join('\n  ');
      throw new Error(
        `${(error as Error).message}\n\nThe last of anchord's output:\n  ${tail}`,
        { cause: error },
      );
    }

    if (this.stopping || this.child !== child) {
      // A shutdown that ran while we waited already signalled `this.child` via
      // `this.stop`, recorded in `this.stops`. Any other child here (e.g.
      // superseded before it finished listening) has nobody stopping it.
      if (!this.stops.has(child)) child.kill('SIGKILL');
      if (this.stopping) {
        rmSync(this.config.pidFile, { force: true });
        rmSync(this.config.tokenFile, { force: true });
      }
      return;
    }

    clearTimeout(this.stable);
    this.stable = setTimeout(() => {
      if (this.child !== child) return;
      this.failures = 0;
      this.degradedReason = null;
    }, STABLE_MS);
    this.stable.unref();
    this.listened = true;
    this.generationValue += 1;
    this.logger.log(`anchord listening on ${this.config.socketPath}`);
    this.started$.next(this.generationValue);
  }

  /** The daemon's process, on `binary`, with its flags and a fenced environment. */
  private start(binary: string): Anchord {
    return spawn(
      binary,
      [
        '-socket',
        this.config.socketPath,
        '-token-file',
        this.config.tokenFile,
        // Credentials as configured -- on for the signer, off for an admin node,
        // which signs nothing -- and observability off, both stated rather
        // than defaulted. Observability is the one interface that tells a
        // daemon to dial an arbitrary network address and ship it this realm's
        // operational detail, and nothing here needs it: guardian reads nodes'
        // telemetry rather than producing its own.
        // anchord always serves its Observer, which captures only once started
        // with a credential: guardian never starts it -- it would inventory this
        // container's own traffic, which nothing here reads -- and takes its
        // machines' records from the collector.
        `-allow-credentials=${this.config.allowCredentials}`,
        '-allow-observability=false',
        // Confines every path a control-socket caller can name to one
        // directory: a Credentials `save_path`, every Secret path, an
        // ExportConfig's certificates, a Start config's key files, dir,
        // qlog_dir and uplink device, and SetRealmCred's credential. Guardian
        // passes key material inline; the one path it names is an admin node's
        // state `dir`, which lives here. Beyond that it is defence in depth: a
        // mistake in this API cannot ask the daemon to read or write anywhere
        // else on the filesystem.
        '-credentials-dir',
        this.config.credentialsDir,
        ...(this.config.verbose ? ['-v'] : []),
      ],
      {
        // anchord resolves a relative path against the credentials directory,
        // and anything it opens unfenced against its own working directory.
        // Pinning that here is what makes "the daemon's filesystem" a knowable
        // thing rather than whatever this process happened to inherit.
        cwd: this.config.runtimeDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Not our whole environment. The daemon needs none of it, and
        // ANCHORD_TOKEN in particular would be a second, stale source for the
        // one thing it authenticates with.
        env: { PATH: process.env.PATH ?? '' },
        // A process group of its own, so a Ctrl-C at the terminal reaches this
        // process alone and the one SIGTERM `stop` sends is the only signal the
        // daemon gets.
        detached: true,
      },
    );
  }

  /**
   * Waits for a socket that actually answers.
   *
   * `existsSync` is not enough, twice over: it is true for the moment between
   * `net.Listen` and the `chmod 0600` that follows it inside the daemon, and it
   * is true for a stale socket left by a corpse. Only a connection that
   * completes proves there is something on the other end.
   */
  private async waitForSocket(ended: () => string | null): Promise<void> {
    const deadline = Date.now() + this.config.startTimeoutMs;

    while (Date.now() < deadline) {
      const why = ended();
      if (why) throw new Error(`anchord ${why} before it listened`);

      const remaining = Math.max(1, deadline - Date.now());
      if (await connects(this.config.socketPath, Math.min(500, remaining))) {
        return;
      }
      await sleep(20);
    }

    throw new Error(
      `anchord did not answer on ${this.config.socketPath} within ` +
        `${this.config.startTimeoutMs}ms`,
    );
  }

  /**
   * anchord logs slog text to stderr and is normally silent on stdout. Both are
   * line-split before they reach the logger: a chunk boundary falls wherever
   * the pipe buffer happened to fill, and un-split output turns one log line
   * into two entries that each look like a different event.
   */
  private pipeLogs(child: Anchord): void {
    const log = (line: string) => {
      if (!line) return;
      this.recentLogs.push(line);
      if (this.recentLogs.length > 50) this.recentLogs.shift();
      this.logger.log(line);
    };
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        lines.forEach(log);
      });
      // A crash's last words often have no newline after them.
      stream.on('end', () => {
        log(pending);
        pending = '';
      });
    }
  }

  // --- crashing ------------------------------------------------------------

  private onExit(
    code: number | null,
    signal: NodeJS.Signals | null,
    exitedChild?: Anchord,
  ): void {
    if (exitedChild !== undefined && this.child !== exitedChild) return;

    this.child = undefined;

    // Nothing to supervise yet when the boot's own first spawn fails: that
    // failure fails the boot, and a respawn would outlive it.
    if (this.stopping || !this.listened) return;

    // The count resets only once a daemon has been up `STABLE_MS` (the timer
    // `spawn` arms). Resetting on every successful spawn turns a process that
    // crashes a second after starting into an infinitely fast restart loop,
    // because each attempt "succeeded" before it failed.
    clearTimeout(this.stable);
    this.failures += 1;

    // Reported, never a reason to stop. Nothing can be minted or renewed while
    // the daemon is down, so a supervisor that gave up would keep it that way
    // until somebody restarted the API; one that goes on trying at the backoff
    // ceiling costs a spawn every half minute. The API stays up either way: an
    // operator still has to be able to sign in and read what state their fleet
    // is in.
    if (this.failures >= DEGRADED_AFTER) {
      this.degradedReason = `anchord has failed ${this.failures} times in a row`;
    }

    const delay = backoff(this.failures);
    const how = signal ?? (code === null ? 'never started' : `code ${code}`);
    const message = `anchord exited (${how}); restarting in ${delay}ms`;
    if (this.degradedReason) {
      this.logger.error(`${this.degradedReason}. ${message}`);
    } else {
      this.logger.warn(message);
    }

    clearTimeout(this.respawn);
    this.respawn = setTimeout(() => {
      this.respawn = undefined;
      if (this.stopping) return;
      void this.spawn().catch((error: Error) => {
        // Deliberately swallowed: `onExit` fires again and carries the backoff,
        // from the child's exit, its spawn error, or `spawn` itself when there
        // was no child.
        this.logger.error(`anchord restart failed: ${error.message}`);
      });
    }, delay);
    this.respawn.unref();
  }

  // --- stopping ------------------------------------------------------------

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.stable);
    clearTimeout(this.respawn);

    try {
      if (this.child) await this.stop(this.child);
    } finally {
      rmSync(this.config.pidFile, { force: true });
      rmSync(this.config.tokenFile, { force: true });
    }
  }

  /**
   * Asks one daemon to stop, once, and settles when it has exited.
   *
   * SIGTERM: the daemon's own handler stops serving and removes the socket, and
   * closes the anchor an admin node's daemon hosts on the way, saying goodbye to
   * the realm. A gRPC call first would add nothing but a call that can hang on
   * the way out.
   *
   * **Once per daemon.** anchord catches the first signal only and takes a second
   * as its default action, which ends it on the spot and cuts the goodbye short;
   * so a shutdown arriving during a recycle, or a second recycle of one
   * generation, waits on the stop already under way rather than signalling
   * again. SIGKILL follows if it has not exited within `shutdownGraceMs`, so a
   * daemon whose stop wedges is not left running whoever asked.
   */
  private stop(child: Anchord): Promise<void> {
    // One that never started or has already exited is not running.
    if (
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      return Promise.resolve();
    }

    const asked = this.stops.get(child);
    if (asked) return asked;

    const stopped = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(kill);
        child.off('exit', done);
        child.off('error', done);
        resolve();
      };
      const kill = setTimeout(() => {
        this.logger.error(
          `anchord did not exit within ${this.config.shutdownGraceMs}ms; killing it.`,
        );
        child.kill('SIGKILL');
      }, this.config.shutdownGraceMs);
      child.once('exit', done);
      child.once('error', done);
      child.kill('SIGTERM');
    });
    this.stops.set(child, stopped);

    return stopped;
  }

  /**
   * Clears an anchord left behind by an API process that was killed hard.
   *
   * Inside a container this cannot happen — if the node process dies the
   * runtime tears the namespace down with it. Outside one it happens whenever
   * this process dies without its shutdown hooks, such as a SIGKILLed test run.
   * The orphan keeps the lock on `<socket>.lock`, and `control.Listen`
   * **refuses to displace the daemon holding it**. That refusal is correct and
   * loud, and it would otherwise mean a fresh spawn failing every time until
   * somebody went looking.
   *
   * Reclaimed rather than adopted: we hold none of its stdio, nor the token it
   * was started with.
   */
  private async reclaimOrphan(): Promise<void> {
    const pid = Number(readFileIfExists(this.config.pidFile));
    if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return;

    // Confirm it is ours before signalling anything. A pid file outlives its
    // process, and the number gets reused — killing whatever inherited it would
    // be far worse than failing to start.
    if (!ownsOurSocket(pid, this.config.socketPath)) {
      this.logger.warn(
        `${this.config.pidFile} names pid ${pid}, which is not our anchord. Ignoring it.`,
      );
      return;
    }

    this.logger.warn(`Reclaiming an orphaned anchord (pid ${pid})`);
    try {
      process.kill(pid, 'SIGTERM');
      await waitForExit(pid, this.config.shutdownGraceMs);
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
        // Waited for too: it holds the socket's lock until it is gone, and a
        // spawn that found the lock still held would fail the boot.
        await waitForExit(pid, 2_000).catch(() => undefined);
      } catch {
        // Already gone between the check and the signal, which is the outcome
        // we wanted anyway.
      }
    }
  }
}

/** How long a daemon must stay up before its predecessors stop counting. */
const STABLE_MS = 60_000;

/** After this many consecutive failures, report the daemon degraded. */
const DEGRADED_AFTER = 8;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether something is listening on a Unix socket right now. */
function connects(path: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const socket = createConnection(path)
      .once('connect', () => finish(true))
      .once('error', () => finish(false));
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref();
  });
}

function readFileIfExists(path: string): string {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}

function isAlive(pid: number): boolean {
  try {
    // Signal 0 checks for existence and permission without delivering anything.
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a pid is an anchord serving our socket, read from its own command
 * line. `/proc` on Linux, which is where this runs; anywhere else the answer is
 * "cannot tell", and not signalling is the safe way to be wrong.
 */
function ownsOurSocket(pid: number, socketPath: string): boolean {
  const cmdline = readFileIfExists(`/proc/${pid}/cmdline`);
  if (!cmdline) return false;
  const args = cmdline.split('\0');
  const sockIdx = args.indexOf('-socket');

  return (
    sockIdx !== -1 &&
    args[sockIdx + 1] === socketPath &&
    args.some((a, i) => i !== sockIdx + 1 && a.includes('anchord'))
  );
}

async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await sleep(50);
  }

  throw new Error(`pid ${pid} did not exit within ${timeoutMs}ms`);
}
