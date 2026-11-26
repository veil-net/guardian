import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Subject } from 'rxjs';

import type { ConfluxStatus } from '../conflux/conflux.dto';
import {
  ANCHORD_FILE,
  fetchReleaseDocument,
  hashRelease,
  readRelease,
  verifyRelease,
  writeWhole,
  type ConfluxRelease,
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
 * (`verifyRelease`). Anything else, including GitHub not answering, boots the
 * image's, and the updater fetches the newest afresh. So nothing this process wrote
 * outlives a restart on its own word, which is what an image-owned `anchord` used to
 * guarantee by being unwritable. With updates off, or a local conflux, nothing is
 * asked of GitHub and the image's runs.
 */
@Injectable()
export class AnchorBinary implements AnchordSource {
  private readonly logger = new Logger(AnchorBinary.name);

  /** Fires after every switch, with the release now live. */
  readonly changed$ = new Subject<LiveRelease>();

  readonly status: ConfluxStatus;

  /** A release whose `anchord` the signer is trying before it goes live. */
  private trial: LiveRelease | null = null;

  /** The live release's `anchord`, for a daemon that never runs one on trial. */
  readonly liveAnchord: AnchordSource = { path: () => this.livePath() };

  private constructor(
    private readonly config: AnchorConfig,
    private liveValue: LiveRelease | null,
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
      refused: null,
      lastError: null,
    };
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
    // Throws, failing the boot, only for an anchoradmin build in the kept release.
    const kept = keptRelease(config);
    if (
      !kept ||
      kept.release.channel !== channel ||
      !(kept.release.publishedAt > seeded.publishedAt)
    ) {
      return new AnchorBinary(config, image);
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
        return new AnchorBinary(config, kept, fetched.etag);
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

    return new AnchorBinary(config, image);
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
   * Makes `next`, a release the updater fetched, the live release, and what a
   * restart boots (once GitHub vouches for it again): it is served at once, and
   * the daemons run its `anchord` from their next spawn. Ends any trial.
   */
  use(next: LiveRelease): void {
    writeWhole(join(this.config.confluxDir, 'current'), `${next.dir}\n`);
    this.liveValue = next;
    this.trial = null;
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
    dir = readFileSync(join(config.confluxDir, 'current'), 'utf8').trim();
  } catch {
    return null;
  }
  // Only a directory of its own: `current` is as writable as the rest.
  if (join(config.confluxDir, basename(dir)) !== dir) return null;
  const release = readRelease(dir);

  return release ? { dir, release, source: 'update' } : null;
}
