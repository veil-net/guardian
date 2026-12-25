/**
 * Pulls a newer contract in from the anchor repository, then rewrites the lock.
 *
 * This is the only thing that may write to `proto/`. Editing a `.proto` here is
 * always a mistake: the daemon on the other side of the socket was built from
 * anchor's copy, and a change made on this side describes a server that does
 * not exist.
 *
 *   pnpm proto:sync              from ../../anchor
 *   ANCHOR_REPO=/path pnpm proto:sync
 *
 * Regenerating is left to `pnpm proto`, the next step: seeing the two diffs
 * separately is what makes a contract change reviewable.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ANCHOR_REPO, LOCK_FILE, PROTO_DIR, generatorVersion, protoClosure, sha256 } from './proto-lock.mjs';

const source = join(ANCHOR_REPO, 'proto');

if (!existsSync(source)) {
  console.error(`No anchor-public-releases, anchor-releases, or anchor checkout at ${ANCHOR_REPO}.`);
  console.error('Set ANCHOR_REPO to a local veil-net/anchor-public-releases, veil-net/anchor-releases, or veil-net/anchor checkout.');
  process.exit(1);
}

/** The commit is what makes "which anchor is this client for?" answerable. */
function commitOf(repo) {
  // veil-net/anchor-public-releases (and anchor-releases) carry release.json naming the upstream anchor commit.
  const releaseJson = join(repo, 'release.json');
  if (existsSync(releaseJson)) {
    try {
      const meta = JSON.parse(readFileSync(releaseJson, 'utf8'));
      if (typeof meta.anchor === 'string' && /^[0-9a-f]{40}$/.test(meta.anchor)) {
        const dirty = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', 'proto', 'release.json'], {
          encoding: 'utf8',
        }).trim();

        return dirty ? `${meta.anchor}-dirty` : meta.anchor;
      }
    } catch {
      // Fall through to git rev-parse below.
    }
  }
  try {
    const rev = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    // A dirty checkout would produce a lock naming a commit the files are not
    // at, which is worse than naming nothing.
    const dirty = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--', 'proto'], {
      encoding: 'utf8',
    }).trim();

    return dirty ? `${rev}-dirty` : rev;
  } catch {
    return 'unknown';
  }
}

// Replace rather than merge: a file dropped upstream, or no longer imported,
// has to disappear here too.
rmSync(join(PROTO_DIR, 'anchor'), { recursive: true, force: true });

const files = protoClosure(source);
for (const file of files) {
  const target = join(PROTO_DIR, file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(source, file), target);
}

const lock = {
  repo: 'https://github.com/veil-net/anchor.git',
  commit: commitOf(ANCHOR_REPO),
  generatedBy: generatorVersion(),
  files: Object.fromEntries(files.map((file) => [file, sha256(join(PROTO_DIR, file))])),
};

writeFileSync(LOCK_FILE, `${JSON.stringify(lock, null, 2)}\n`);

console.log(`Synced ${files.length} files from ${ANCHOR_REPO} at ${lock.commit}.`);
console.log('Now run `pnpm proto` to regenerate the client.');
