/**
 * Shared vocabulary for the three proto scripts.
 *
 * The contract guardian speaks to `anchord` lives in the anchor repository. A
 * copy of it is a fact about a moment, and nothing about a directory of
 * `.proto` files records which moment. `anchor.lock.json` is that record: the
 * commit the copy came from, the hash of every file in it, and the generator
 * that turned it into TypeScript.
 *
 * With it, three kinds of drift are answerable, two of them on a machine that
 * has never checked anchor out:
 *
 *   the contract moved      our copy is behind the anchor repository
 *   the contract was edited someone changed a .proto on this side
 *   the codegen is stale    src/anchor/gen no longer matches ./proto
 *
 * Mirrors traveller's `api/scripts/proto-lock.mjs`, with one difference:
 * guardian copies only what it speaks. The signer uses the Credentials service
 * (`anchor.client.ts`) and the admin nodes Lifecycle and Node
 * (`observability/admin-node.client.ts`), so the copy is those three files and
 * whatever they import, worked out from the files rather than listed by hand,
 * so a new import upstream is picked up by the next sync.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { protocVersion } from './protoc.mjs';

export const API_DIR = resolve(fileURLToPath(import.meta.url), '../..');
export const PROTO_DIR = join(API_DIR, 'proto');
export const GEN_DIR = join(API_DIR, 'src/anchor/gen');
export const LOCK_FILE = join(PROTO_DIR, 'anchor.lock.json');

/**
 * Where the anchor proto checkout is, when there is one: `ANCHOR_REPO` if set,
 * otherwise a sibling `anchor-public-releases` checkout, then `anchor-releases`,
 * falling back to a sibling `anchor` checkout.
 */
export const ANCHOR_REPO =
  process.env.ANCHOR_REPO ??
  (existsSync(resolve(API_DIR, '../../anchor-public-releases/proto'))
    ? resolve(API_DIR, '../../anchor-public-releases')
    : existsSync(resolve(API_DIR, '../../anchor-releases/proto'))
      ? resolve(API_DIR, '../../anchor-releases')
      : resolve(API_DIR, '../../anchor'));

/** The services guardian calls, by file. Everything else follows from imports. */
export const ROOTS = [
  'anchor/v1/credentials.proto',
  'anchor/v1/lifecycle.proto',
  'anchor/v1/node.proto',
];

/**
 * `ROOTS` and everything they import, transitively, as read from `dir`. Sorted,
 * so two runs compare the same list in the same order.
 */
export function protoClosure(dir) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(join(dir, file), 'utf8');
    for (const [, imported] of source.matchAll(/^\s*import\s+(?:public\s+|weak\s+)?"([^"]+)"\s*;/gm)) {
      // Well-known types ship with protoc and are not part of anchor's copy.
      if (!imported.startsWith('google/protobuf/')) visit(imported);
    }
  };
  for (const root of ROOTS) visit(root);
  return [...seen].sort();
}

/** Every file with an extension under a directory, relative and sorted. */
export function filesUnder(dir, extension) {
  const walk = (at) =>
    readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
      const path = join(at, entry.name);
      if (entry.isDirectory()) return walk(path);
      return entry.name.endsWith(extension) ? [path] : [];
    });

  return walk(dir)
    .map((path) => relative(dir, path))
    .sort();
}

export const protoFiles = (dir) => filesUnder(dir, '.proto');

export function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function readLock() {
  try {
    return JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The toolchain, so a regeneration by a different one is visible. Both halves,
 * because protoc-gen-ts_proto stamps each into the header of every file it
 * writes.
 */
export function generatorVersion() {
  const pkg = JSON.parse(readFileSync(join(API_DIR, 'node_modules/ts-proto/package.json'), 'utf8'));

  return `ts-proto@${pkg.version} protoc@${protocVersion()}`;
}
