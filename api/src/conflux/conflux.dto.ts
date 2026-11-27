import type { Channel, ConfluxAsset } from './conflux.release';

/** The last release not taken, and why. */
export interface ConfluxRefusal {
  tag: string;
  commit: string;
  /**
   * It failed a check, or this guardian's signer would not start or sign on its
   * `anchord` and went back to the one before. Names what failed, never a path.
   */
  reason: string;
  at: string;
}

/** Where this deployment's conflux stands: `GET /conflux` and `POST /conflux/check`. */
export interface ConfluxStatus {
  /** `latest` on a deployment of guardian's `main`, `dev-latest` on one of `dev`; null for a local conflux, or none. */
  channel: Channel | null;
  /**
   * `image`: the channel's release the image was built with. `local`: the conflux
   * the image was given (`setup.sh --conflux`). `update`: one fetched since.
   */
  source: 'image' | 'local' | 'update' | null;
  tag: string | null;
  commit: string | null;
  publishedAt: string | null;
  /**
   * Whether this deployment asks GitHub for a newer release: a channel, and
   * `GUARDIAN_CONFLUX_UPDATES` on. Never for a local conflux.
   */
  updates: boolean;
  /** The last time GitHub was asked for a newer release, answered or not. */
  checkedAt: string | null;
  /** The last time a newer release went live. */
  updatedAt: string | null;
  /** Not tried again until the channel moves. */
  refused: ConfluxRefusal | null;
  /** Why the last check failed, when it did; cleared by the next that answers. */
  lastError: string | null;
}

/**
 * What this guardian hands out: every platform's build of the live conflux release,
 * which the machines it commissions install.
 *
 * Verify a build's `sha256` before installing it, or fetch `SHA256SUMS` beside it
 * and run `sha256sum -c`. The digests are the ones the release lists, which each
 * file was held to when it was staged.
 */
export interface ConfluxView {
  channel: Channel | null;
  tag: string | null;
  /** The conflux commit the release was built from. */
  commit: string | null;
  publishedAt: string | null;

  /**
   * The genesis realm id every `anchord` these builds carry is compiled to accept:
   * the one this guardian's realm descends from.
   *
   * Proven, not stated: this API's own signer runs the very `anchord` the linux
   * build carries, refuses a root of no tree, and signs beneath this guardian's
   * realm. Null until that has been shown — no realm credential yet, or the
   * signer not yet answering for it — and a release that fails it is never
   * served past the proof: the API stops. A public identifier, not a secret.
   */
  pin: string | null;

  /**
   * `GET /conflux/<name>` downloads each, and `GET /conflux/SHA256SUMS` the sums.
   * Empty where no conflux runs: a fact to act on, not an error.
   */
  binaries: ConfluxAsset[];

  status: ConfluxStatus;
}

/** What `POST /conflux/check` did. */
export interface ConfluxCheck {
  /** Whether a newer release went live. */
  changed: boolean;
  /**
   * Whether the signer was restarted onto a new `anchord`. A release whose
   * `anchord` is unchanged goes live with no restart.
   */
  anchordRestarted: boolean;
  status: ConfluxStatus;
}
