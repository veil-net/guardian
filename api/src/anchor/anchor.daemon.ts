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
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { Readable } from 'node:stream';
import { Subject } from 'rxjs';

import { ANCHOR_CONFIG, type AnchorConfig } from './anchor.config';

/** What `stdio: ['ignore', 'pipe', 'pipe']` yields: no stdin, two readable pipes. */
type Anchord = ChildProcessByStdio<null, Readable, Readable>;

/**
 * Runs `anchord` as a child of this process and keeps it running.
 *
 * The daemon outlives the anchor it hosts, so this class deliberately knows
 * nothing about anchors: it owns a binary, a token, a socket and a pid.
 *
 * **Guardian's daemon never hosts one.** `Lifecycle.Start` is never called, so
 * there is no anchor to re-create after a crash and nothing here subscribes to
 * `started$` for that purpose — a restarted daemon comes back able to sign,
 * which is the whole of what guardian asks of it. See `anchor.config.ts` for
 * why it is a signer rather than a member of the realm it issues into.
 */
@Injectable()
export class AnchorDaemon implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('anchord');

  /** Fires after every spawn that reached a socket we could connect to. */
  readonly started$ = new Subject<void>();

  /** Fires whenever the child exits, deliberately or otherwise. */
  readonly exited$ = new Subject<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>();

  private child?: Anchord;
  private currentToken = '';
  private stopping = false;
  private failures = 0;
  private upSince = 0;
  private degradedReason: string | null = null;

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

  constructor(@Inject(ANCHOR_CONFIG) private readonly config: AnchorConfig) {}

  async onModuleInit(): Promise<void> {
    await this.ensureStarted();
  }

  /** Idempotent, and the only supported way to wait for the daemon. */
  ensureStarted(): Promise<void> {
    return (this.booted ??= this.bootstrap());
  }

  /**
   * The bearer token, as a value read at call time rather than captured.
   *
   * A restart mints a fresh one, so anything holding the string would go on
   * authenticating against the corpse. The gRPC interceptor takes this method,
   * not its result.
   */
  token(): string {
    return this.currentToken;
  }

  /**
   * Set when the daemon has failed enough times that we have stopped trying.
   * The health route reports it; nothing else acts on it.
   */
  get degraded(): string | null {
    return this.degradedReason;
  }

  // --- starting ------------------------------------------------------------

  private async bootstrap(): Promise<void> {
    await this.reclaimOrphan();

    mkdirSync(this.config.runtimeDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.config.credentialsDir, { recursive: true, mode: 0o700 });

    if (!existsSync(this.config.binary) && this.config.binary.includes('/')) {
      throw new Error(`No anchord binary at ${this.config.binary}`);
    }

    // The first spawn throws. Every later one does not: a deployment that
    // cannot host an anchor should fail to boot rather than come up green and
    // fail at the first guardian, but a crash three days in must not take down
    // an API that also terminates Stripe webhooks and serves every session.
    await this.spawn();
  }

  private async spawn(): Promise<void> {
    this.currentToken = randomBytes(32).toString('hex');
    this.writeTokenFile(this.currentToken);

    const child = spawn(
      this.config.binary,
      [
        '-socket',
        this.config.socketPath,
        '-token-file',
        this.config.tokenFile,
        // Credentials on, observability off, and both stated rather than
        // defaulted. This daemon exists to sign; Observability is the one
        // interface that tells a daemon to dial an arbitrary network address
        // and ship it this realm's operational detail, and nothing here needs
        // it — guardian's telemetry arrives from nodes over OTLP rather than
        // being produced by this process.
        `-allow-credentials=${this.config.allowCredentials}`,
        '-allow-observability=false',
        // Confines every path a control-socket caller can name -- a
        // Credentials `save_path`, and every Secret path -- to one directory.
        // Guardian passes key material inline and never names a path, so this
        // is defence in depth rather than a working constraint: it means a
        // mistake in this API cannot ask the daemon to read or write anywhere
        // else on the filesystem.
        '-credentials-dir',
        this.config.credentialsDir,
        ...(this.config.verbose ? ['-v'] : []),
      ],
      {
        // anchord resolves a `Secret{path}` against its *own* working
        // directory. Pinning it here is what makes "the daemon's filesystem" a
        // knowable thing rather than whatever this process happened to inherit.
        cwd: this.config.runtimeDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Not our whole environment. The daemon needs none of it, and
        // ANCHORD_TOKEN in particular would be a second, stale source for the
        // one thing it authenticates with.
        env: { PATH: process.env.PATH ?? '' },
      },
    );

    this.child = child;
    this.pipeLogs(child);

    child.once('error', (error) => {
      this.logger.error(`anchord failed to spawn: ${error.message}`);
    });
    child.once('exit', (code, signal) => this.onExit(code, signal));

    if (child.pid) {
      writeFile(this.config.pidFile, String(child.pid));
    }

    try {
      await this.waitForSocket();
    } catch (error) {
      // Take the logs with us. Once the child is killed they are unrecoverable,
      // and they are the only thing that explains a daemon which started and
      // then never listened.
      child.kill('SIGKILL');
      const tail = this.recentLogs.slice(-20).join('\n  ');
      throw new Error(
        `${(error as Error).message}\n\nThe last of anchord's output:\n  ${tail}`,
      );
    }

    this.upSince = Date.now();
    this.logger.log(`anchord listening on ${this.config.socketPath}`);
    this.started$.next();
  }

  /**
   * Waits for a socket that actually answers.
   *
   * `existsSync` is not enough, twice over: it is true for the moment between
   * `net.Listen` and the `chmod 0600` that follows it inside the daemon, and it
   * is true for a stale socket left by a corpse. Only a connection that
   * completes proves there is something on the other end.
   */
  private async waitForSocket(): Promise<void> {
    const deadline = Date.now() + this.config.startTimeoutMs;

    while (Date.now() < deadline) {
      if (this.child?.exitCode !== null && this.child?.exitCode !== undefined) {
        throw new Error(
          `anchord exited with code ${this.child.exitCode} before it listened`,
        );
      }

      if (await connects(this.config.socketPath)) return;
      await sleep(100);
    }

    throw new Error(
      `anchord did not answer on ${this.config.socketPath} within ` +
        `${this.config.startTimeoutMs}ms`,
    );
  }

  /**
   * Writes the token where the daemon will read it.
   *
   * Unlinked first, because `mode` is honoured only when a file is created —
   * writing over an existing one silently keeps whatever mode it already had,
   * which for a token is the difference between 0600 and whatever a previous
   * umask allowed.
   *
   * A file rather than the environment, following the daemon's own preference:
   * an environment variable is readable by anything running as the same user,
   * and there is no flag to pass a token literally because a token on a command
   * line is in every `ps` listing.
   */
  private writeTokenFile(token: string): void {
    rmSync(this.config.tokenFile, { force: true });
    writeFileSync(this.config.tokenFile, token, { mode: 0o600, flag: 'wx' });
  }

  /**
   * anchord logs slog text to stderr and is normally silent on stdout. Both are
   * line-split before they reach the logger: a chunk boundary falls wherever
   * the pipe buffer happened to fill, and un-split output turns one log line
   * into two entries that each look like a different event.
   */
  private pipeLogs(child: Anchord): void {
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line) continue;
          this.recentLogs.push(line);
          if (this.recentLogs.length > 50) this.recentLogs.shift();
          this.logger.log(line);
        }
      });
    }
  }

  // --- crashing ------------------------------------------------------------

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.exited$.next({ code, signal });
    this.child = undefined;

    if (this.stopping) return;

    // Reset the failure count only after the daemon has been up long enough to
    // count as healthy. Resetting on every successful spawn turns a process
    // that crashes a second after starting into an infinitely fast restart
    // loop, because each attempt "succeeded" before it failed.
    if (this.upSince && Date.now() - this.upSince > STABLE_MS) {
      this.failures = 0;
    }

    this.failures += 1;
    this.upSince = 0;

    if (this.failures > MAX_FAILURES) {
      this.degradedReason = `anchord has failed ${this.failures} times; no longer restarting it`;
      this.logger.error(
        `${this.degradedReason}. Nothing can be minted or renewed until it ` +
          'comes back, but the API stays up: an operator still has to be able ' +
          'to sign in and read what state their fleet is in, and a control ' +
          'plane that exits because it cannot sign is one that takes the ' +
          'diagnosis away with it.',
      );
      return;
    }

    const delay = backoff(this.failures);
    this.logger.warn(
      `anchord exited (${signal ?? `code ${code}`}); restarting in ${delay}ms`,
    );

    setTimeout(() => {
      if (this.stopping) return;
      void this.spawn().catch((error: Error) => {
        // Deliberately swallowed: `onExit` fires again and carries the backoff.
        this.logger.error(`anchord restart failed: ${error.message}`);
      });
    }, delay).unref();
  }

  // --- stopping ------------------------------------------------------------

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;

    const child = this.child;
    if (!child || child.exitCode !== null) return;

    // SIGTERM, not `Lifecycle.Stop`. The daemon's own signal handler stops the
    // anchor gracefully — it says goodbye to the realm, so peers learn of the
    // departure instead of waiting a record out by timeout — and then removes
    // the socket. Asking over gRPC first buys nothing and adds a call that can
    // hang at exactly the moment we are trying to leave.
    const exited = new Promise<void>((resolve) =>
      child.once('exit', () => resolve()),
    );
    child.kill('SIGTERM');

    const kill = setTimeout(() => {
      this.logger.error(
        `anchord did not exit within ${this.config.shutdownGraceMs}ms; killing it. ` +
          'The anchor did not say goodbye, so peers will time its record out ' +
          'rather than learning it left.',
      );
      child.kill('SIGKILL');
    }, this.config.shutdownGraceMs);

    try {
      await exited;
    } finally {
      clearTimeout(kill);
      rmSync(this.config.pidFile, { force: true });
      rmSync(this.config.tokenFile, { force: true });
    }
  }

  /**
   * Clears an anchord left behind by an API process that was killed hard.
   *
   * Inside a container this cannot happen — if the node process dies the
   * runtime tears the namespace down with it. Outside one it happens routinely:
   * a `pnpm start:dev` reload, a SIGKILLed test run. The orphan keeps holding
   * the socket, and `control.Listen` **refuses to displace a daemon that
   * answers** — it only clears a socket nothing is listening on. That refusal
   * is correct and loud, and it would otherwise mean a fresh spawn failing
   * every time until somebody went looking.
   *
   * Reclaimed rather than adopted: we hold none of its stdio, and the anchor it
   * hosts was configured from a `Start` call we can no longer see.
   */
  private async reclaimOrphan(): Promise<void> {
    const pid = Number(readFileIfExists(this.config.pidFile));
    if (!pid || !isAlive(pid)) return;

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
      } catch {
        // Already gone between the check and the signal, which is the outcome
        // we wanted anyway.
      }
    }
  }
}

/** How long a daemon must stay up before its predecessors stop counting. */
const STABLE_MS = 60_000;

/** After this many consecutive failures, stop and report degraded. */
const MAX_FAILURES = 8;

/** Exponential with jitter, so a restarting fleet does not synchronise. */
function backoff(attempt: number): number {
  const base = Math.min(30_000, 250 * 2 ** (attempt - 1));

  return Math.round(base * (0.8 + Math.random() * 0.4));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether something is listening on a Unix socket right now. */
function connects(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path)
      .once('connect', () => {
        socket.destroy();
        resolve(true);
      })
      .once('error', () => {
        socket.destroy();
        resolve(false);
      });
  });
}

function writeFile(path: string, contents: string): void {
  rmSync(path, { force: true });
  writeFileSync(path, contents, { mode: 0o600, flag: 'wx' });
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

  return cmdline.includes('anchord') && cmdline.includes(socketPath);
}

async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await sleep(50);
  }

  throw new Error(`pid ${pid} did not exit within ${timeoutMs}ms`);
}
