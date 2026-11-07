import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  parseGuardianCredential,
  type GuardianCredential,
} from '../guardian/guardian.credential';

/**
 * What every test that needs a real `anchord` runs on: the pair pinned to the
 * CI tree, and that tree's guardian realm credential.
 *
 * **Pinned, as a deployment is.** A pinned `anchord` issues only beneath its own
 * genesis, so no test mints a tree: each issues beneath the guardian realm of
 * `ci/tree/guardian.credentials` — an offline credential under the CI tree's
 * genesis, committed, since nothing real trusts it (ci/tree/README.md) —
 * exactly as a deployment issues beneath the one it was handed. The pair is
 * built from anchor's source pinned to that genesis (ci/anchor-pair.sh).
 * Missing, a suite fails rather than skips: a suite that silently covers
 * nothing covers nothing.
 *
 * Whatever runs it stays on this host all the same: test anchors bootstrap from
 * each other on loopback, with LAN discovery, port mapping and hole punching
 * off.
 */
export const ROOT = join(__dirname, '..', '..', '..');

/**
 * The pinned pair the specs run, built by CI from anchor's source at the lock and
 * pinned to the CI tree (`ci/tree/`). Not what a deployment runs: its API image
 * takes the pair out of conflux (`src/conflux/`).
 */
export const PINNED_BIN = join(ROOT, 'bin');
export const PINNED_ANCHORD = join(PINNED_BIN, 'anchord-linux-amd64');

/** The CI tree's guardian credential, or wherever this names one. */
export const CREDENTIAL_PATH =
  process.env.GUARDIAN_TEST_CREDENTIAL ??
  join(ROOT, 'ci', 'tree', 'guardian.credentials');

export interface GivenCredential {
  /** The artifact as handed over, for a test that ingests it whole. */
  text: string;
  credential: GuardianCredential;
  /** The genesis public key: the root every chain here verifies to. */
  genesis: Buffer;
  /** The guardian realm's public key and seed. */
  pub: Buffer;
  key: Buffer;
  /** The delegation from the realm above, ending in this realm. */
  chain: Buffer;
}

let given: GivenCredential | undefined;

export function givenCredential(): GivenCredential {
  if (given) return given;

  if (!existsSync(PINNED_ANCHORD)) {
    throw new Error(
      `No pinned anchord at ${PINNED_ANCHORD}. Every test runs the pair ` +
        'pinned to the CI tree: ci/anchor-pair.sh ../anchor bin (docs/ci.md).',
    );
  }
  if (!existsSync(CREDENTIAL_PATH)) {
    throw new Error(
      `No realm credential at ${CREDENTIAL_PATH}. A pinned anchord issues only ` +
        "beneath its genesis, so these tests run on the CI tree's offline " +
        'credential, ci/tree/guardian.credentials (or GUARDIAN_TEST_CREDENTIAL).',
    );
  }

  const text = readFileSync(CREDENTIAL_PATH, 'utf8').trim();
  const credential = parseGuardianCredential(text, CREDENTIAL_PATH);
  if (credential.renewal) {
    throw new Error(
      `${CREDENTIAL_PATH} carries a renewal pair. Tests run only an offline ` +
        'credential: nothing here may reach the issuer that renews it.',
    );
  }

  given = {
    text,
    credential,
    genesis: Buffer.from(credential.genesis, 'hex'),
    pub: Buffer.from(credential.pub, 'hex'),
    key: Buffer.from(credential.key, 'hex'),
    chain: Buffer.from(credential.chain, 'base64'),
  };

  return given;
}

/**
 * The conflux the certificate specs run `conflux cert` from: the one CI builds
 * around the pair (ci/conflux-build.sh, the `conflux` job's `conflux-ci/`), or
 * wherever `GUARDIAN_TEST_CONFLUX` names one. `conflux cert` uses no anchor, so
 * any conflux of 1.1.0 or later in FIPS 140-3 mode would do; this is the one a
 * run already has. Missing, the suite fails rather than skips.
 */
export const PINNED_CONFLUX =
  process.env.GUARDIAN_TEST_CONFLUX ?? join(ROOT, 'conflux-ci', 'conflux');

export function givenConflux(): string {
  if (!existsSync(PINNED_CONFLUX)) {
    throw new Error(
      `No conflux at ${PINNED_CONFLUX}. The certificate specs run conflux cert: ` +
        'ci/conflux-build.sh <conflux> bin conflux-ci/conflux (docs/ci.md), or ' +
        'GUARDIAN_TEST_CONFLUX naming one.',
    );
  }
  return PINNED_CONFLUX;
}
