import { Injectable, Logger } from '@nestjs/common';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Subject } from 'rxjs';

import type { ConfluxRefusal, ConfluxStatus } from '../conflux/conflux.dto';
import {
  ANCHORD_FILE,
  fetchReleaseDocument,
  hashRelease,
  readRelease,
  verifyRelease,
  writeWhole,
  type ConfluxRelease,
  type ReleaseDocument,
} from '../conflux/conflux.release';
import type { AnchorConfig } from './anchor.config';

/** A conflux release on disk that the daemon runs and `GET /conflux` serves. */
export type LiveRelease = {
  dir: string;
  release: ConfluxRelease;
  /**
   * `image`: the channel's release the image was built with. `local`: the conflux
   * the image was given. `update`: one `ConfluxUpdater` fetched since.
   */
  source: 'image' | 'local' | 'update';
};

/** Where an `anchord` comes from, read at every spawn. */
export interface AnchordSource {
  path(): string;
}

/** How long a boot waits on GitHub to vouch for a kept release before running the image's. */
const VOUCH_TIMEOUT_MS = 10_000;

/** Refused release ids kept across restarts; dev-latest is a new id per dev build. */
const REFUSED_KEPT = 32;

const CURRENT = 'current';
const REFUSED = 'refused.json';

type Refusals = {
  ids: number[];
  last: ConfluxRefusal | null;
};

/**
 * Which `anchord` the daemons run, and the conflux release it came out of.
 *
 * **Without a channel**, `ANCHORD_BIN`: the CI-pinned pair `start:dev` and the specs
 * run, and nothing is served. **With one**, the live conflux release's own
 * `anchord`, read at every spawn, so a release reaches a daemon at its next start
 * (`AnchorDaemon.recycle`). A release on trial (`ConfluxUpdater` trying a new
 * `anchord` on the signer) changes what the signer runs and nothing else: what is
 * served, the admin nodes' daemons (`live`) and what a restart boots move only when
 * it is taken (`use`).
 *
 * **What a boot runs.** The image's release, which is root-owned and read-only, or a
 * newer one the updater kept in `CONFLUX_STATE_DIR`. That directory is writable by
 * this process, so a kept release runs only once GitHub's answer for the channel
 * lists the very digests it holds and its linux build names the pair beside it
 * (`verifyRelease`), and never once it was refused. Anything else, including
 * GitHub not answering, boots the image's, sweeps what was kept, and the updater
 * fetches the newest afresh. So nothing this process wrote outlives a restart on its
 * own word, which is what an image-owned `anchord` used to guarantee by being
 * unwritable. With updates off, or a local conflux, nothing is asked of GitHub and
 * the image's runs.
 */
@Injectable()
export class AnchorBinary implements AnchordSource {
  private readonly logger = new Logger(AnchorBinary.name);

  /** Fires after every switch, with the release now live. */
  readonly changed$ = new Subject<LiveRelease>();

  readonly status: ConfluxStatus;

  /** A release whose `anchord` the signer is trying before it goes live. */
  private trial: LiveRelease | null = null;

  /** False while the live release is one `use` took and `current` does not name yet. */
  private kept = true;

  /** Last check error, separate from the unkept warning so checks cannot clear it. */
  private progressLastError: string | null = null;

  /** The live release's `anchord`, for a daemon that never runs one on trial. */
  readonly liveAnchord: AnchordSource = { path: () => this.livePath() };

  private constructor(
    private readonly config: AnchorConfig,
    private liveValue: LiveRelease | null,
    private refusals: Refusals = { ids: [], last: null },
    /**
     * The ETag of the release document that vouched for the kept release this
     * boot runs, for the updater's first check to send: a 304 while the channel
     * still holds it. Null when nothing was asked, or it was not vouched for.
     */
    readonly etag: string | null = null,
  ) {
    const release = liveValue?.release;
    this.status = {
      channel: release?.channel ?? null,
      source: liveValue?.source ?? null,
      tag: release?.tag ?? null,
      commit: release?.commit ?? null,
      publishedAt: release?.publishedAt ?? null,
      updates: updatesOn(config),
      checkedAt: null,
      updatedAt: null,
      refused: refusals.last,
      lastError: null,
    };
    Object.defineProperty(this.status, 'lastError', {
      enumerable: true,
      configurable: true,
      get: () => {
        const unkept =
          !this.kept && this.liveValue
            ? `conflux ${this.liveValue.release.tag} is live but could not be kept for the next boot; it will be retried at the next check`
            : null;
        return (
          [this.progressLastError, unkept].filter(Boolean).join('. ') || null
        );
      },
      set: (value: string | null) => {
        this.progressLastError = value;
      },
    });
  }

  /** The provider's factory: decides, before the daemon's first spawn, what it runs. */
  static async resolve(config: AnchorConfig): Promise<AnchorBinary> {
    const channel = config.confluxChannel;
    if (!channel) return new AnchorBinary(config, null);

    const seeded = readRelease(config.confluxSeedDir);
    if (!seeded) {
      throw new Error(
        `CONFLUX_CHANNEL is ${channel} but ${config.confluxSeedDir} holds no conflux ` +
          `release: the image's conflux stage puts one there.`,
      );
    }
    if (channel === 'local' ? !seeded.local : seeded.channel !== channel) {
      throw new Error(
        `${config.confluxSeedDir} holds conflux ${seeded.tag}, not ${channel}: ` +
          `the image was built for another channel.`,
      );
    }
    const image: LiveRelease = {
      dir: config.confluxSeedDir,
      release: seeded,
      source: channel === 'local' ? 'local' : 'image',
    };
    if (channel === 'local' || !config.confluxUpdates) {
      return new AnchorBinary(config, image);
    }

    const logger = new Logger(AnchorBinary.name);
    const refusals = readRefusals(config.confluxDir);
    // Throws, failing the boot, only for an anchoradmin build in the kept release.
    const kept = keptRelease(config);
    const keptMs = kept ? Date.parse(kept.release.publishedAt) : NaN;
    const seededMs = Date.parse(seeded.publishedAt);
    if (
      !kept ||
      kept.release.channel !== channel ||
      !(keptMs > seededMs) ||
      refusals.ids.includes(kept.release.id)
    ) {
      sweep(config.confluxDir, [REFUSED], logger);
      return new AnchorBinary(config, image, refusals);
    }

    // Read while GitHub is asked; nothing kept is run until it has answered.
    // Stopped once the boot has decided, which it may without the hashes.
    const decided = new AbortController();
    const hashed = hashRelease(kept.dir, kept.release, decided.signal);
    try {
      const fetched = await fetchReleaseDocument({
        channel,
        api: config.confluxApi,
        // No host, or no listener, is a deployment with no way out: the image's
        // runs at once rather than at the timeout.
        retry: { ...config.confluxRetry, unreachable: false },
        signal: AbortSignal.timeout(VOUCH_TIMEOUT_MS),
      });
      if (
        fetched.status === 'found' &&
        (await verifyRelease(kept.dir, kept.release, fetched.doc, hashed))
      ) {
        sweep(
          config.confluxDir,
          [CURRENT, REFUSED, basename(kept.dir)],
          logger,
        );
        return new AnchorBinary(config, kept, refusals, fetched.etag);
      }
      logger.warn(
        `conflux ${kept.release.tag} (${kept.release.commit.slice(0, 12)}) in ` +
          `${kept.dir} is not what GitHub lists for ${channel} now; running the ` +
          `image's ${seeded.tag} (${seeded.commit.slice(0, 12)}) until the next update.`,
      );
    } catch (error) {
      logger.warn(
        `GitHub could not vouch for the conflux release in ${kept.dir} ` +
          `(${(error as Error).message}); running the image's until the next update.`,
      );
    } finally {
      decided.abort();
    }

    sweep(config.confluxDir, [REFUSED], logger);
    return new AnchorBinary(config, image, refusals);
  }

  /** The release the daemons run and `GET /conflux` serves; null without a channel. */
  get live(): LiveRelease | null {
    return this.liveValue;
  }

  /** The `anchord` the signer's next spawn runs: the one on trial, else the live one. */
  path(): string {
    return this.trial ? join(this.trial.dir, ANCHORD_FILE) : this.livePath();
  }

  /** The live release's `anchord`, or `ANCHORD_BIN` without a channel. */
  livePath(): string {
    return this.liveValue
      ? join(this.liveValue.dir, ANCHORD_FILE)
      : this.config.binary;
  }

  /**
   * Runs `next`'s `anchord` from the signer's next spawn, and changes nothing else:
   * what is served, the admin nodes and what a restart boots stay on the live
   * release until `use` takes it, and `endTrial` puts the signer back.
   */
  try(next: LiveRelease): void {
    this.trial = next;
  }

  /** The signer runs the live release's `anchord` again from its next spawn. */
  endTrial(): void {
    this.trial = null;
  }

  /**
   * Makes `next`, a release the updater fetched, the live release: it is served
   * at once, and the daemons run its `anchord` from their next spawn. Ends any
   * trial. Then keeps it for the next boot (`keep`, best-effort) and sweeps
   * every other release directory.
   */
  use(next: LiveRelease): void {
    this.liveValue = next;
    this.trial = null;
    this.kept = false;
    Object.assign(this.status, {
      tag: next.release.tag,
      commit: next.release.commit,
      publishedAt: next.release.publishedAt,
      source: next.source,
    });
    this.logger.log(
      `conflux ${next.release.tag} (${next.release.commit.slice(0, 12)}) is live` +
        ` from ${next.dir}`,
    );
    this.changed$.next(next);

    this.keep();
    sweep(
      this.config.confluxDir,
      [CURRENT, REFUSED, basename(next.dir)],
      this.logger,
    );
  }

  /**
   * Names the live release in `current`, as what a restart boots once GitHub
   * vouches for it again, unless it is named there already. A release `use`
   * could not keep is live all the same, and every check calls this again: until
   * one has kept it, `status.lastError` says so.
   */
  keep(): void {
    if (this.kept) return;
    const live = this.liveValue;
    if (!live) return;
    try {
      mkdirSync(this.config.confluxDir, { recursive: true, mode: 0o700 });
      writeWhole(join(this.config.confluxDir, CURRENT), `${live.dir}\n`);
      this.kept = true;
    } catch (error) {
      this.logger.warn(
        `conflux ${live.release.tag} (${live.release.commit.slice(0, 12)}) is live ` +
          `but could not be kept for the next boot: ${(error as Error).message}`,
      );
    }
  }

  /** Whether the release GitHub numbers `id` was refused (and the channel has not moved). */
  refused(id: number): boolean {
    return this.refusals.ids.includes(id);
  }

  /**
   * Refuses `doc` until the channel moves, across restarts, and reports it on
   * `status`. `reason` is shown to operators, so it never names a local path;
   * `detail` goes to the log alone.
   */
  refuse(doc: ReleaseDocument, reason: string, detail = ''): void {
    const last: ConfluxRefusal = {
      tag: doc.tag_name,
      commit: doc.target_commitish,
      reason,
      at: new Date().toISOString(),
    };
    this.refusals = {
      ids: [...this.refusals.ids, doc.id].slice(-REFUSED_KEPT),
      last,
    };
    this.status.refused = last;
    this.logger.error(
      `Refused conflux ${doc.tag_name} (${doc.target_commitish.slice(0, 12)}, release ` +
        `${doc.id}): ${reason}${detail ? ` (${detail.trim()})` : ''}. Not tried ` +
        `again until the channel moves.`,
    );
    try {
      mkdirSync(this.config.confluxDir, { recursive: true, mode: 0o700 });
      writeWhole(
        join(this.config.confluxDir, REFUSED),
        `${JSON.stringify(this.refusals)}\n`,
      );
    } catch (error) {
      this.logger.warn(
        `Could not keep the refusal: ${(error as Error).message}`,
      );
    }
  }
}

/** Whether this deployment asks GitHub for newer: a channel, and updates on. */
export function updatesOn(config: AnchorConfig): boolean {
  return (
    config.confluxChannel !== null &&
    config.confluxChannel !== 'local' &&
    config.confluxUpdates
  );
}

/**
 * The release `current` names, when it names a complete one. Anything unreadable is
 * no kept release: the image's runs.
 */
function keptRelease(config: AnchorConfig): LiveRelease | null {
  let dir: string;
  try {
    dir = readFileSync(join(config.confluxDir, CURRENT), 'utf8').trim();
  } catch {
    return null;
  }
  // Only a directory of its own: `current` is as writable as the rest.
  if (join(config.confluxDir, basename(dir)) !== dir) return null;
  const release = readRelease(dir);

  return release ? { dir, release, source: 'update' } : null;
}

/** Validates a stored refusal before serving it on `/conflux`. */
function parseRefusal(value: unknown): ConfluxRefusal | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.tag !== 'string' ||
    typeof r.commit !== 'string' ||
    typeof r.reason !== 'string' ||
    typeof r.at !== 'string'
  ) {
    return null;
  }
  return { tag: r.tag, commit: r.commit, reason: r.reason, at: r.at };
}

/**
 * `refused.json`, accepting either `{ ids, last }` or a legacy `number[]`.
 * Anything unreadable is no refusals.
 */
function readRefusals(confluxDir: string): Refusals {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(confluxDir, REFUSED), 'utf8'));
  } catch {
    return { ids: [], last: null };
  }
  if (Array.isArray(parsed)) {
    return {
      ids: parsed.filter((id): id is number => Number.isInteger(id)),
      last: null,
    };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ids: [], last: null };
  }
  const kept = parsed as { ids?: unknown; last?: unknown };
  return {
    ids: Array.isArray(kept.ids)
      ? kept.ids.filter((id): id is number => Number.isInteger(id))
      : [],
    last: parseRefusal(kept.last ?? null),
  };
}

/**
 * Removes from the state directory everything but `keep`. Best-effort: what is
 * left is removed at the next boot or update, and nothing reads a release that
 * `current` does not name.
 */
function sweep(confluxDir: string, keep: string[], logger: Logger): void {
  let names: string[];
  try {
    names = readdirSync(confluxDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (keep.includes(name)) continue;
    try {
      rmSync(join(confluxDir, name), { recursive: true, force: true });
    } catch (error) {
      logger.warn(
        `Could not remove ${join(confluxDir, name)}: ${(error as Error).message}`,
      );
    }
  }
}
