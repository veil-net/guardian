/**
 * Resolves the pinned protoc, fetching it once into `.bin/` if it is not there.
 *
 * Anchor generates its Go with protoc, so this side does too: one compiler, one
 * set of semantics, and a contract compiled the same way on both sides of the
 * socket. Traveller's `scripts/protoc.mjs` is the same file.
 *
 * **Pinned rather than taken from $PATH**, and that is load-bearing rather than
 * tidiness. protoc-gen-ts_proto stamps the compiler version into the header of
 * every file it writes (`protoc v7.36.2` for PROTOC_VERSION 36.2), so an
 * unpinned protoc makes `pnpm proto:check` fail on any machine whose protoc
 * differs from the last person's, and the diff is a version line rather than
 * anything about the contract.
 *
 * **Verified by a hand-recorded checksum.** protobuf publishes no checksum file,
 * so the URL would otherwise be the whole of the trust for a binary this then
 * executes. To bump PROTOC_VERSION: fetch the four assets, sha256sum them, and
 * add a block keyed on the new version. A version bumped without its checksums
 * fails on the lookup rather than downloading unverified, which is the intended
 * failure.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolved here rather than imported from proto-lock.mjs, which imports this
// module for the version stamp: a module that fetches and executes a binary is
// worth keeping free of a cycle.
const API_DIR = resolve(fileURLToPath(import.meta.url), '../..');

/** Matches anchor's PROTOC_VERSION. The two generate from the same files. */
export const PROTOC_VERSION = '36.2';

const CHECKSUMS = {
  '36.2': {
    'linux-x86_64': '121f6c7afe1d4d0e3ea6aab9432038599250134cbf4474cb1167d2c7decd4278',
    'linux-aarch_64': '8b8f18bd2b30346efbc698dd5a73dd7c805f3ef8380f6dfc95c768f3f1852f6a',
    'osx-x86_64': '228cc7add4616cc14ca5e80dee83209d44449a7aee95a914ae748fa374efb078',
    'osx-aarch_64': '9cd98a532c5c5e0c4161314de0225de27e4c8a323917b6ea7b1b714d3ae23466',
  },
};

/** uname, mapped onto the names the release assets use. */
function platform() {
  const os = process.platform === 'darwin' ? 'osx' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch_64' : 'x86_64';
  return `${os}-${arch}`;
}

const BIN_DIR = join(API_DIR, '.bin');
const PROTOC_DIR = join(BIN_DIR, `protoc-${PROTOC_VERSION}`);
const PROTOC = join(PROTOC_DIR, 'bin', 'protoc');

/**
 * The compiler, downloading it if this is the first run.
 *
 * `$PROTOC` wins, for a machine that already has a pinned copy or no network.
 * It is on that caller to supply the right version; the header stamp is what
 * says if they did not.
 *
 * The directory is version-stamped rather than plain `.bin/protoc`, so bumping
 * the version cannot leave an older compiler where the new one was expected.
 */
export function protocPath() {
  if (process.env.PROTOC) return process.env.PROTOC;
  if (existsSync(PROTOC)) return PROTOC;

  const target = platform();
  const want = CHECKSUMS[PROTOC_VERSION]?.[target];
  if (!want) {
    throw new Error(
      `No recorded sha256 for protoc ${PROTOC_VERSION} on ${target}. ` +
        'Fetch the asset, sha256sum it, and add it to CHECKSUMS in scripts/protoc.mjs.',
    );
  }

  const zip = `protoc-${PROTOC_VERSION}-${target}.zip`;
  const url = `https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VERSION}/${zip}`;

  console.log(`Fetching protoc ${PROTOC_VERSION} for ${target}...`);

  // Into a scratch directory and moved into place only once it has verified, so
  // an interrupted or tampered download never leaves something at PROTOC_DIR
  // that the next run would accept as already fetched.
  const scratch = mkdtempSync(join(tmpdir(), 'guardian-protoc-'));
  try {
    const archive = join(scratch, zip);
    execFileSync('curl', ['-sSL', '--fail', '-o', archive, url], { stdio: 'inherit' });

    const got = createHash('sha256').update(readFileSync(archive)).digest('hex');
    if (got !== want) {
      throw new Error(
        `protoc ${PROTOC_VERSION} for ${target} does not match its recorded sha256.\n` +
          `  expected ${want}\n  got      ${got}`,
      );
    }

    const staged = join(scratch, 'unpacked');
    execFileSync('unzip', ['-q', archive, '-d', staged], { stdio: 'inherit' });
    chmodSync(join(staged, 'bin', 'protoc'), 0o755);

    mkdirSync(BIN_DIR, { recursive: true });

    // Cleared first, because `mv a b` moves *into* b when b is an existing
    // directory. A half-populated PROTOC_DIR would otherwise end up holding
    // `unpacked/bin/protoc`, with PROTOC itself missing.
    rmSync(PROTOC_DIR, { recursive: true, force: true });
    execFileSync('mv', [staged, PROTOC_DIR]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  return PROTOC;
}

/** What the compiler reports, for the lock. `protoc --version` is "libprotoc 36.2". */
export function protocVersion() {
  const out = execFileSync(protocPath(), ['--version'], { encoding: 'utf8' }).trim();
  return out.replace(/^libprotoc\s+/, '');
}
