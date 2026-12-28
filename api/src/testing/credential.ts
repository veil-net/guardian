import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  parseGuardianCredential,
  type GuardianCredential,
} from '../guardian/guardian.credential';

/**
 * What every test that needs a real `anchord` runs on: the selected channel's
 * anchor pair (`latest` or `dev-latest`) fetched from
 * `veil-net/anchor-public-releases` (`ci/anchor-pair.sh`), and a
 * delegated offline guardian realm credential (`GUARDIAN_TEST_CREDENTIAL` in
 * CI via `GUARDIAN_DEV_TEST_CREDENTIAL`, falling back to the committed
 * `ci/tree/guardian.credentials` fixture for custom-pin local builds).
 *
 * **Pinned, as a deployment is.** A pinned `anchord` issues only beneath its own
 * genesis, so no test mints a tree: each issues beneath the guardian realm of
 * `CREDENTIAL_PATH` exactly as a deployment issues beneath the one it was handed.
 * Missing, a suite fails rather than skips: a suite that silently covers
 * nothing covers nothing.
 *
 * Whatever runs it stays on this host all the same: test anchors bootstrap from
 * each other on loopback, with LAN discovery, port mapping and hole punching
 * off.
 */
export const ROOT = join(__dirname, '..', '..', '..');

/**
 * The pinned pair the specs run, fetched by CI from `veil-net/anchor-public-releases`
 * (for the selected channel, via `ci/anchor-pair.sh`). Not what a deployment runs:
 * its API image takes the pair out of conflux (`src/conflux/`).
 */
export const PINNED_BIN = join(ROOT, 'bin');
export const PINNED_ANCHORD = join(PINNED_BIN, 'anchord-linux-amd64');

/** The delegated test guardian credential (`GUARDIAN_TEST_CREDENTIAL`, or `ci/tree/` fallback). */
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
      `No pinned anchord at ${PINNED_ANCHORD}. Fetch the selected channel's ` +
        'anchor pair from veil-net/anchor-public-releases: ' +
        'ci/anchor-pair.sh --channel <latest|dev-latest> bin (docs/ci.md).',
    );
  }
  if (!existsSync(CREDENTIAL_PATH)) {
    throw new Error(
      `No realm credential at ${CREDENTIAL_PATH}. A pinned anchord issues only ` +
        'beneath its genesis; set GUARDIAN_TEST_CREDENTIAL to a delegated ' +
        'offline credential beneath that genesis.',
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
