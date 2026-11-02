import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  parseGuardianCredential,
  type GuardianCredential,
} from '../guardian/guardian.credential';

/**
 * What every test that needs a real `anchord` runs on: the production-pinned
 * pair, and the realm credential the user gives.
 *
 * **Pinned, as production is.** A pinned `anchord` issues only beneath its own
 * genesis, so no test mints a tree: each issues beneath the guardian realm of
 * `guardian.credentials` — a dedicated, offline credential under the
 * production genesis, put at the repository root and gitignored — exactly as a
 * deployment issues beneath the one it was handed. Missing, a suite fails
 * rather than skips: a suite that silently covers nothing where the file is
 * absent covers nothing in CI the day a secret goes.
 *
 * Its chain is production's, so whatever runs it stays on this host: test
 * anchors bootstrap from each other on loopback, with LAN discovery, port
 * mapping and hole punching off.
 */
export const ROOT = join(__dirname, '..', '..', '..');

/**
 * The pinned pair the specs run, built by CI from anchor's source at the lock and
 * pinned to the CI tree (`ci/tree/`). Not what a deployment runs: its API image
 * takes the pair out of conflux (`src/conflux/`).
 */
export const PINNED_BIN = join(ROOT, 'bin');
export const PINNED_ANCHORD = join(PINNED_BIN, 'anchord-linux-amd64');

/** `guardian.credentials` at the repository root, or wherever this names it. */
export const CREDENTIAL_PATH =
  process.env.GUARDIAN_TEST_CREDENTIAL ?? join(ROOT, 'guardian.credentials');

export interface GivenCredential {
  /** The artifact as handed over, for a test that ingests it whole. */
  text: string;
  credential: GuardianCredential;
  /** The production genesis's public key: the root every chain here verifies to. */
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
      `No pinned anchord at ${PINNED_ANCHORD}. Every test runs the production-` +
        'pinned pair, built from the pin as reference.md (Binaries) says.',
    );
  }
  if (!existsSync(CREDENTIAL_PATH)) {
    throw new Error(
      `No realm credential at ${CREDENTIAL_PATH}. A pinned anchord issues only ` +
        'beneath its genesis, so these tests run on the dedicated offline ' +
        'credential the user gives as guardian.credentials at the repository ' +
        'root (or GUARDIAN_TEST_CREDENTIAL).',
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
