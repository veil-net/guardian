import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import {
  filter,
  firstValueFrom,
  fromEvent,
  map,
  race,
  take,
  timeout,
} from 'rxjs';

import {
  AnchorBinary,
  updatesOn,
  type LiveRelease,
} from '../anchor/anchor.binary';
import { Turns } from '../common/turns';
import { ANCHOR_CONFIG, type AnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { anchorReason, isServiceError } from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';
import { GuardianService } from '../guardian/guardian.service';
import type { ConfluxCheck } from './conflux.dto';
import { ConfluxPin, PinRefused, type Tree } from './conflux.pin';
import {
  ANCHORD_FILE,
  fetchReleaseDocument,
  NotARelease,
  ReleaseRefused,
  stageRelease,
  writeWhole,
  type Channel,
  type ReleaseDocument,
} from './conflux.release';

/**
 * How often the channel is asked about between updates.
 *
 * A timer, because nothing tells this API a release was published short of an
 * inbound webhook, and a self-hosted guardian takes none. It is the anti-entropy
 * behind the admin route, which is the event: an hourly conditional request costs
 * one 304 while nothing has moved.
 */
const CHECK_EVERY_MS = 60 * 60 * 1000;

/** How long the signer has to come up on a new anchord before it is put back. */
const START_WITHIN_MS = 120_000;

/** How long GitHub has to answer for the channel, its tries again included (`RetryPolicy`). */
const ASK_WITHIN_MS = 30_000;

/** How long a release has to download and pass its checks: seven builds and a sum. */
const STAGE_WITHIN_MS = 10 * 60_000;

/** How long `end` waits for the shutdown to let go: the api's `stop_grace_period`. */
const END_WITHIN_MS = 30_000;

/** Refused release ids kept across restarts; dev-latest is a new id per merge. */
const REFUSED_KEPT = 32;

/**
 * Why a trial did not take: public, and for the log. `verdict` when it is the
 * release's fault for certain (its anchord is pinned elsewhere); otherwise it
 * may be the moment's (a call that timed out under load, a signer slow to
 * listen), and the release is tried again.
 */
type TrialFailure = {
  reason: string;
  detail: string;
  verdict: boolean;
  /** True when the failure is guardian's own expired delegation, never the release's fault. */
  deferred?: boolean;
};

/** Trials of one release that may fail with no verdict before it is refused. */
const TRIALS_BEFORE_REFUSAL = 3;

/**
 * Keeps this deployment on the newest conflux release of its channel: what the
 * machines it commissions are handed, and the `anchord` this API signs with.
 *
 * **At boot, the release running is proven** pinned to this guardian's tree
 * (`ConfluxPin`), and one pinned elsewhere fails the boot, naming both realm ids: a
 * guardian that cannot sign beneath its own realm has nothing to serve. Without a
 * realm credential there is nothing to prove against, and the pin stays unproven
 * until one is ingested. A mounted credential the signer has not answered for
 * yet is read again until it does (`GuardianService`), and the pin is proven
 * then, in turn with the checks; one pinned elsewhere by then stops the API, so
 * its next start fails as the boot would have.
 *
 * **One release, both halves, or neither.** A release is fetched into
 * `CONFLUX_STATE_DIR` and checked (`stageRelease`). When its `anchord` is the one
 * already running, only what is served moves. Otherwise the signer tries it
 * (`AnchorBinary.try`, which moves the signer and nothing else), and the release
 * goes live only once the signer has come up on it and proved its pin: a pin that is
 * not this guardian's genesis, a daemon that will not listen, anything, ends the
 * trial and the signer goes back to the live `anchord`. So what machines are handed
 * has always signed here first, beneath this guardian's realm. The admin nodes
 * follow once it is taken.
 *
 * **Refused means it failed a check**, and is not tried again until the channel
 * moves on: its files are not what the release lists, it is not what this
 * deployment may run (`ReleaseRefused`), its `anchord` is pinned elsewhere
 * (`PinRefused`), or the signer would not start or sign on it in
 * `TRIALS_BEFORE_REFUSAL` trials. One such failure is no verdict -- a call that
 * timed out under load says nothing about the release -- so it is reported
 * (`lastError`) and tried again at the next check. GitHub or a download not
 * answering, GitHub answering no release this reads, or a release still being
 * uploaded, refuses nothing either: the next check asks again from scratch.
 *
 * Checked at boot, hourly, and when an admin asks (`POST /conflux/check`), one check
 * at a time, while updates are on (`GUARDIAN_CONFLUX_UPDATES`). Off, or with a local
 * conflux, nothing is ever asked of GitHub. A check that fails changes nothing; the
 * API goes on serving whatever is live.
 */
@Injectable()
export class ConfluxUpdater implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ConfluxUpdater.name);

  /** The release document's last ETag: at first, the one that vouched at boot. */
  private etag: string | null;
  private readonly refused: number[];
  /** Trials that failed with no verdict, by release id, since this process began. */
  private readonly trials = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  /** Every check, one at a time. */
  private readonly checks = new Turns();
  private readonly stop = new AbortController();

  constructor(
    @Inject(ANCHOR_CONFIG) private readonly config: AnchorConfig,
    private readonly binary: AnchorBinary,
    private readonly daemon: AnchorDaemon,
    private readonly pin: ConfluxPin,
    private readonly guardian: GuardianService,
  ) {
    this.etag = binary.etag;
    this.refused = this.readRefused();
  }

  async onApplicationBootstrap(): Promise<void> {
    const live = this.binary.live;
    if (!live) return;

    await this.proveLive(live);
    if (updatesOn(this.config)) this.arm(0);
  }

  onModuleDestroy(): void {
    this.stop.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Checks the channel now, after any check already running, and takes a newer
   * release if there is one.
   */
  update(): Promise<ConfluxCheck> {
    if (!updatesOn(this.config)) {
      throw new ConflictException(
        this.config.confluxChannel === 'local'
          ? 'This deployment runs the conflux release built into its image; ' +
              'only a new image can replace it.'
          : this.config.confluxChannel
            ? 'GUARDIAN_CONFLUX_UPDATES is off: this deployment does not check ' +
              'GitHub for newer conflux releases and runs the release built ' +
              'into its image.'
            : 'This deployment runs no conflux release (CONFLUX_CHANNEL is ' +
              'unset), so there is nothing to update.',
      );
    }
    return this.checks.run(() => this.check());
  }

  // --- at boot -------------------------------------------------------------

  /**
   * Proves the release the boot runs is pinned to this guardian's tree, once the
   * mounted credential has been ingested or refused. Pinned elsewhere fails the
   * boot; anything else is logged, and the pin stays unproven.
   *
   * A credential still being read when the boot is done -- the signer slow or
   * restarting -- is proven at its verdict instead, in turn with the checks, as
   * the boot cannot wait on a signer that may be down for long. Pinned
   * elsewhere then stops the API as a stop would (`end`), so the container's
   * next start refuses the release in the boot's own words: no release pinned
   * elsewhere is served for longer than it takes to find out.
   */
  private async proveLive(live: LiveRelease): Promise<void> {
    await this.guardian.ready();
    if (!this.guardian.checking) return this.prove(live);

    this.logger.warn(
      `The mounted realm credential is still being read, so the pin of ` +
        `${describeLive(live)} is proven once the signer has answered for it.`,
    );
    void this.guardian.settled().then(() =>
      this.checks.run(async () => {
        const now = this.binary.live!;
        // Stopping, or proven since by a check that took a release.
        if (this.stop.signal.aborted) return;
        if (this.pin.pinOf(now.release.anchordSha256)) return;
        try {
          await this.prove(now);
        } catch (error) {
          this.logger.error((error as Error).message);
          if ((error as Error).cause instanceof PinRefused) this.end();
        }
      }),
    );
  }

  /**
   * Stops the API as `docker compose stop` would, Nest's shutdown hooks and
   * all; compose starts it again (`restart: unless-stopped`). The API is the
   * container's PID 1, for which the kernel drops the SIGTERM Nest raises
   * again once its hooks have run: the process ends when nothing holds it
   * open, and otherwise at `END_WITHIN_MS`, where compose's stop would kill it.
   */
  private end(): void {
    setTimeout(() => process.exit(1), END_WITHIN_MS).unref();
    process.kill(process.pid, 'SIGTERM');
  }

  /** `proveLive`'s proof, once the credential has its verdict. */
  private async prove(live: LiveRelease): Promise<void> {
    const what = describeLive(live);
    const tree = await this.pin.tree();
    if (!tree) {
      this.logger.warn(
        `No realm credential, so the pin of ${what} is not proven: until one is ` +
          'ingested, GET /conflux names none.',
      );
      return;
    }

    try {
      const pin = await this.pin.prove(tree, live.release.anchordSha256);
      this.logger.log(`${what} is pinned to ${pin}, this guardian's genesis`);
    } catch (error) {
      if (error instanceof PinRefused) {
        throw new Error(
          `${what} cannot run this guardian: ${error.message}. Name the ` +
            "conflux channel that is pinned to this guardian's genesis " +
            '(./setup.sh --channel latest, the production release, or ' +
            '--channel dev-latest), or give setup.sh --conflux one that is.',
          { cause: error },
        );
      }
      this.logger.error(
        `Could not prove the pin of ${what}: ${(error as Error).message}`,
      );
    }
  }

  // --- the check -----------------------------------------------------------

  private arm(delayMs: number): void {
    if (this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      void this.update()
        .catch((error: Error) =>
          this.logger.error(`conflux update failed: ${error.message}`),
        )
        .finally(() => this.arm(CHECK_EVERY_MS));
    }, delayMs);
    this.timer.unref();
  }

  private async check(): Promise<ConfluxCheck> {
    const status = this.binary.status;
    const live = this.binary.live!;
    const channel = this.config.confluxChannel as Channel;
    const outcome = (
      changed: boolean,
      anchordRestarted: boolean,
    ): ConfluxCheck => ({ changed, anchordRestarted, status: { ...status } });
    // Asked again in full next time: a 304 would skip the release this one missed.
    // `lastError` is shown to operators, so it names what failed and the log says
    // the rest.
    const failed = (what: string, error: Error): ConfluxCheck => {
      this.etag = null;
      status.lastError = `${what}; it will be retried at the next check`;
      this.logger.warn(`${status.lastError}: ${error.message}`);

      return outcome(false, false);
    };

    status.checkedAt = new Date().toISOString();
    let doc: ReleaseDocument;
    try {
      const fetched = await fetchReleaseDocument({
        channel,
        api: this.config.confluxApi,
        etag: this.etag,
        retry: this.config.confluxRetry,
        signal: AbortSignal.any([
          this.stop.signal,
          AbortSignal.timeout(ASK_WITHIN_MS),
        ]),
      });
      status.lastError = null;
      if (fetched.status === 'unchanged') return outcome(false, false);
      this.etag = fetched.etag;
      doc = fetched.doc;
    } catch (error) {
      return failed(
        error instanceof NotARelease
          ? `GitHub answered no release this reads for conflux ${channel}`
          : `GitHub did not respond for conflux ${channel}`,
        error as Error,
      );
    }

    if (doc.id === live.release.id || this.refused.includes(doc.id)) {
      return outcome(false, false);
    }

    const dir = join(this.config.confluxDir, `${doc.tag_name}-${doc.id}`);
    let next: LiveRelease;
    try {
      mkdirSync(this.config.confluxDir, { recursive: true, mode: 0o700 });
      // A directory a crash left half-staged is never resumed.
      rmSync(dir, { recursive: true, force: true });
      const release = await stageRelease({
        doc,
        channel,
        dir,
        downloads: this.config.confluxDownloads,
        retry: this.config.confluxRetry,
        signal: AbortSignal.any([
          this.stop.signal,
          AbortSignal.timeout(STAGE_WITHIN_MS),
        ]),
      });
      next = { dir, release, source: 'update' };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      if (this.stop.signal.aborted) return outcome(false, false);
      if (!(error instanceof ReleaseRefused)) {
        return failed(
          `conflux ${doc.tag_name} could not be fetched and checked`,
          error as Error,
        );
      }
      this.refuse(
        doc,
        `it failed verification: ${error.message}`,
        error.detail,
      );

      return outcome(false, false);
    }

    // A new anchord is taken only once it has signed beneath this guardian's
    // realm, and with no realm there is nothing to sign beneath.
    const same = next.release.anchordSha256 === live.release.anchordSha256;
    const tree = same ? null : await this.pin.tree().catch(() => null);
    // Stopped while it was staged (running its build heeds no signal) or the
    // tree was read: nothing moves and nothing restarts under a shutdown, which
    // is no verdict on the release. The next boot asks again.
    if (this.stop.signal.aborted) {
      rmSync(dir, { recursive: true, force: true });

      return outcome(false, false);
    }

    if (same) {
      this.take(next);

      return outcome(true, false);
    }
    if (!tree) {
      rmSync(dir, { recursive: true, force: true });

      return failed(
        `conflux ${doc.tag_name} includes a new anchord, and its pin cannot ` +
          'be verified until a realm credential is installed',
        new Error('no realm credential'),
      );
    }
    if (tree.notAfter && tree.notAfter.getTime() <= Date.now()) {
      rmSync(dir, { recursive: true, force: true });

      return failed(
        `conflux ${doc.tag_name} includes a new anchord, and its pin cannot ` +
          "be verified while this guardian's realm delegation is expired",
        new Error('realm delegation expired'),
      );
    }

    const tried = await this.tryOn(next, tree);
    if (tried && this.stop.signal.aborted) {
      // Shutting down is no verdict on the release: the next boot asks again.
      rmSync(dir, { recursive: true, force: true });

      return outcome(false, true);
    }
    if (tried) {
      rmSync(dir, { recursive: true, force: true });
      if (tried.deferred) {
        this.etag = null;
        status.lastError =
          `conflux ${doc.tag_name} deferred (${tried.reason}); ` +
          'it will be retried once a fresh realm delegation is adopted';
        this.logger.warn(
          `${status.lastError}${tried.detail ? `: ${tried.detail}` : ''}`,
        );
        return outcome(false, true);
      }
      const failures = (this.trials.get(doc.id) ?? 0) + 1;
      if (tried.verdict || failures >= TRIALS_BEFORE_REFUSAL) {
        this.trials.delete(doc.id);
        this.refuse(doc, tried.reason, tried.detail);
      } else {
        // No verdict: refused for good on one slow call, a good release would
        // keep the deployment back until conflux published the next. Asked
        // again in full at the next check, as any failed one is.
        this.trials.set(doc.id, failures);
        this.etag = null;
        status.lastError =
          `conflux ${doc.tag_name} could not be adopted (${tried.reason}), ` +
          `attempt ${failures} of ${TRIALS_BEFORE_REFUSAL}; it will be retried at the next check`;
        this.logger.warn(
          `${status.lastError}${tried.detail ? `: ${tried.detail}` : ''}`,
        );
      }

      return outcome(false, true);
    }
    this.trials.delete(doc.id);
    this.take(next);

    return outcome(true, true);
  }

  /**
   * Restarts the signer onto `next`'s `anchord` without making it live, proves its
   * pin there, and puts the signer back onto the live one if either fails. Null
   * when it took; else why not.
   */
  private async tryOn(
    next: LiveRelease,
    tree: Tree,
  ): Promise<TrialFailure | null> {
    const live = this.binary.live!;
    const tried = join(next.dir, ANCHORD_FILE);
    const from = this.daemon.generation;
    const started = this.firstStartAfter(from, tried);
    this.logger.log(
      `Restarting the signer onto the anchord of ${describeLive(next)}`,
    );
    this.binary.try(next);
    this.daemon.recycle(from);

    let failure: TrialFailure;
    const error = await started;
    if (error) {
      failure = {
        reason: "this guardian's signer did not start with its anchord",
        detail: error.message,
        verdict: false,
      };
    } else {
      try {
        await this.pin.prove(tree, next.release.anchordSha256);

        return null;
      } catch (proof) {
        const expired = isExpiredDelegationError(proof);
        failure =
          proof instanceof PinRefused
            ? { reason: proof.message, detail: '', verdict: true }
            : expired
              ? {
                  reason: "this guardian's realm delegation is expired",
                  detail: (proof as Error).message,
                  verdict: false,
                  deferred: true,
                }
              : {
                  reason:
                    "this guardian's signer could not sign with its anchord",
                  detail: (proof as Error).message,
                  verdict: false,
                };
      }
    }

    this.binary.endTrial();
    // No going back once the API is stopping. The updater stops in
    // `onModuleDestroy`, which Nest runs before the daemon's
    // `onApplicationShutdown`: a restart now would end the signer under
    // requests still being served, and its supervisor could spawn it again
    // before the shutdown stops it. The shutdown stops the daemon itself.
    if (this.stop.signal.aborted) return failure;
    this.logger.error(
      `The signer would not take the anchord of ${describeLive(next)}: ` +
        `${failure.reason}${failure.detail ? ` (${failure.detail})` : ''}. ` +
        `Going back to ${describeLive(live)}.`,
    );
    const back = this.firstStartAfter(
      this.daemon.generation,
      join(live.dir, ANCHORD_FILE),
    );
    // A daemon still running the new anchord is restarted; one between spawns,
    // because the new one would not listen, runs the live one at its next spawn.
    if (this.daemon.runs(tried)) {
      this.daemon.recycle(this.daemon.generation);
    }
    const again = await back;
    // The API stopping while it comes back is no failure of the live anchord.
    if (again && !this.stop.signal.aborted) {
      this.logger.error(
        `The signer did not come back on ${describeLive(live)} either: ${again.message}. ` +
          `The supervisor goes on restarting it.`,
      );
    }

    return failure;
  }

  /**
   * The first spawn of the signer newer than `generation` and running `anchord`
   * to reach its socket: null, or why none did in time. A spawn running another
   * (one begun before the switch, which came up after it) is no answer about
   * this one. Settles at once when the API is stopping.
   */
  private firstStartAfter(
    generation: number,
    anchord: string,
  ): Promise<Error | null> {
    if (this.stop.signal.aborted) {
      return Promise.resolve(new Error('the API is stopping'));
    }
    const stopped = fromEvent(this.stop.signal, 'abort').pipe(
      map(() => new Error('the API is stopping')),
    );

    return firstValueFrom(
      race(
        this.daemon.started$.pipe(
          filter(
            (started) => started > generation && this.daemon.runs(anchord),
          ),
          map(() => null),
        ),
        stopped,
      ).pipe(
        take(1),
        timeout({
          first: START_WITHIN_MS,
          with: () => {
            throw new Error(
              `no anchord answered within ${START_WITHIN_MS / 1000}s`,
            );
          },
        }),
      ),
    ).catch((error: Error) => error);
  }

  // --- bookkeeping ---------------------------------------------------------

  /** Makes `next` live and kept, and sweeps the releases nothing runs. */
  private take(next: LiveRelease): void {
    this.binary.use(next);
    this.binary.status.updatedAt = new Date().toISOString();
    const keep = new Set(['current', 'refused.json', basename(next.dir)]);
    for (const name of existsSync(this.config.confluxDir)
      ? readdirSync(this.config.confluxDir)
      : []) {
      if (keep.has(name)) continue;
      rmSync(join(this.config.confluxDir, name), {
        recursive: true,
        force: true,
      });
    }
  }

  /**
   * Refuses `doc` until the channel moves. `reason` is shown to operators, so it
   * never names a local path; `detail` goes to the log alone.
   */
  private refuse(doc: ReleaseDocument, reason: string, detail = ''): void {
    this.refused.push(doc.id);
    this.refused.splice(0, Math.max(0, this.refused.length - REFUSED_KEPT));
    this.binary.status.refused = {
      tag: doc.tag_name,
      commit: doc.target_commitish,
      reason,
      at: new Date().toISOString(),
    };
    this.logger.error(
      `Refused conflux ${doc.tag_name} (${doc.target_commitish.slice(0, 12)}, release ` +
        `${doc.id}): ${reason}${detail ? ` (${detail.trim()})` : ''}. Not tried ` +
        `again until the channel moves.`,
    );
    try {
      mkdirSync(this.config.confluxDir, { recursive: true, mode: 0o700 });
      writeWhole(
        join(this.config.confluxDir, 'refused.json'),
        `${JSON.stringify(this.refused)}\n`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not keep the refusal: ${(error as Error).message}`,
      );
    }
  }

  private readRefused(): number[] {
    const file = join(this.config.confluxDir, 'refused.json');
    try {
      const ids: unknown = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : [];

      return Array.isArray(ids)
        ? ids.filter((id): id is number => Number.isInteger(id))
        : [];
    } catch {
      return [];
    }
  }
}

/** A live release as the log names it: `conflux dev-latest (1a2b3c4d5e6f, update)`. */
function describeLive(live: LiveRelease): string {
  return `conflux ${live.release.tag} (${live.release.commit.slice(0, 12)}, ${live.source})`;
}

/** Whether a pin-proof failure was caused by guardian's own lapsed delegation. */
function isExpiredDelegationError(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  if (
    isServiceError(cause) &&
    anchorReason(cause) === Reason.REASON_CRED_REFUSED &&
    /expired/i.test(cause.details)
  ) {
    return true;
  }
  return (
    (error instanceof BadRequestException ||
      error instanceof ConflictException) &&
    /expired|issued after a delegation|after parent link/i.test(error.message)
  );
}
