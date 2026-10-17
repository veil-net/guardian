/**
 * Builds the unpinned test pair — `anchord` and the lockdown `anchorctl` — from
 * the anchor checkout beside this repository, into `api/bin/`.
 *
 *   pnpm anchor:build
 *   ANCHOR_REPO=/path pnpm anchor:build
 *
 * Built rather than downloaded: the `shelf` release and `make release` carry
 * only the pinned pair, and a pinned `anchord` refuses to issue under the
 * throwaway genesis every test run mints (`pinIssuing`). Traveller's
 * `api/scripts/anchor-build.mjs` does the same for its suites.
 *
 *   node scripts/anchor-build.mjs --pin <realm id> <out>
 *
 * builds only an `anchord` pinned to that realm, at <out>: the e2e suite pins
 * its API's daemon to the throwaway genesis it mints, because production runs a
 * pinned `anchord` and the pin refuses what an unpinned one signs. Only the
 * link differs from the unpinned build, so on a warm build cache it takes a
 * second or two.
 *
 * Named as the release pair is (`<prog>-linux-amd64`), so `api/bin/` is an
 * `anchorbin` build context as it stands: the e2e suite builds its API image
 * from it under its own tag. `api/bin/` is gitignored, and the deployment's
 * image never reads it — that takes the pinned pair from `bin/` at the root.
 *
 * Refused unless the checkout is at the commit `proto/anchor.lock.json` names,
 * with no tracked change: a daemon built from anything else would test a
 * contract this API was not generated from.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { API_DIR, ANCHOR_REPO, readLock } from './proto-lock.mjs';

const OUT = join(API_DIR, 'bin');

const git = (...args) => spawnSync('git', ['-C', ANCHOR_REPO, ...args], { encoding: 'utf8' }).stdout?.trim() ?? '';

const lock = readLock()?.commit;
const head = git('rev-parse', 'HEAD');
if (!lock || head !== lock) {
  throw new Error(
    `the anchor checkout at ${ANCHOR_REPO} is at ${head || 'no commit'}, but ` +
      `proto/anchor.lock.json names ${lock ?? 'none'}: check out the lock's commit there, or set ANCHOR_REPO`,
  );
}
const changed = git('status', '--porcelain', '--untracked-files=no');
if (changed) {
  throw new Error(`the anchor checkout at ${ANCHOR_REPO} has tracked changes:\n${changed}`);
}

const pinAt = process.argv.indexOf('--pin');
if (pinAt !== -1) {
  const [pin, out] = process.argv.slice(pinAt + 1);
  if (!/^realm[0-9a-z]+$/.test(pin ?? '') || !out) {
    throw new Error('usage: anchor-build.mjs [--pin <realm id> <out>]');
  }
  // anchord is a module of its own in anchor's workspace, built from inside its
  // directory with the workspace off and static, as `make dist` builds it; the
  // pin is the variable `make release` sets, without the garbling. For
  // linux/amd64 whatever the host, as the name it is copied under says and the
  // API image needs.
  execFileSync(
    'go',
    ['-C', 'cmd/anchord', 'build', '-trimpath', '-ldflags', `-X github.com/veil-net/anchor.pinnedGenesis=${pin}`, '-o', resolve(out), '.'],
    {
      cwd: ANCHOR_REPO,
      env: { ...process.env, CGO_ENABLED: '0', GOWORK: 'off', GOOS: 'linux', GOARCH: 'amd64' },
      stdio: 'inherit',
    },
  );
  console.log(`Built anchord pinned to ${pin} at anchor ${head} into ${resolve(out)}.`);
  process.exit(0);
}

/**
 * anchor's own `make dist`, unpinned and with the lockdown `anchorctl`, for
 * linux/amd64: exactly the pair the API image takes, less the pin. Written under
 * anchor's gitignored `.bin/`, so its tree shows no tracked change, then copied
 * here. CI runs the same target in a Go container (`.github/actions/anchor-bins`).
 */
const DIST = '.bin/guardian-test';

execFileSync('make', ['-C', ANCHOR_REPO, 'dist', `DIST=${DIST}`, 'DIST_TARGETS=linux/amd64'], {
  stdio: 'inherit',
});

mkdirSync(OUT, { recursive: true });
for (const name of ['anchord-linux-amd64', 'anchorctl-linux-amd64']) {
  copyFileSync(join(ANCHOR_REPO, DIST, name), join(OUT, name));
  chmodSync(join(OUT, name), 0o755);
}

// A build that produced something unrunnable fails here rather than at the
// first spawn, where it presents as a supervisor that cannot start its daemon.
const usage = spawnSync(join(OUT, 'anchord-linux-amd64'), ['-h'], { encoding: 'utf8' });
if (!`${usage.stdout}${usage.stderr}`.includes('-socket')) {
  throw new Error('anchord built, but does not look like anchord');
}
const ctl = spawnSync(join(OUT, 'anchorctl-linux-amd64'), ['-h'], { encoding: 'utf8' });
if (/^ *root /m.test(`${ctl.stdout}${ctl.stderr}`)) {
  throw new Error('anchorctl built with a root command: that is not the lockdown build');
}

console.log(`Built the unpinned test pair at anchor ${head} into ${OUT}.`);
