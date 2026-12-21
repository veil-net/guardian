/**
 * Generates the TypeScript client for `anchord`'s Credentials, Lifecycle and
 * Node services.
 *
 * The .proto files under ./proto are a verbatim copy of anchor's own. They are
 * not ours to edit: `pnpm proto:check` re-hashes them against
 * proto/anchor.lock.json and fails on a hand-edit, and compares them against the
 * anchor checkout when there is one.
 *
 *   pnpm proto        regenerate src/anchor/gen from ./proto
 *   pnpm proto:sync   pull a newer contract from the anchor repository
 *   pnpm proto:check  fail if any of the three has drifted
 *
 * The generated output is committed, so nothing reads a .proto at run time and
 * `proto/` never reaches the image.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { argv } from 'node:process';
import { pathToFileURL } from 'node:url';

import { API_DIR, GEN_DIR, PROTO_DIR, protoFiles } from './proto-lock.mjs';
import { protocPath } from './protoc.mjs';

/** The ts-proto options, and why each one is here. Traveller uses the same set. */
const TS_PROTO_OPTS = [
  // grpc-js, because a Unix socket is what it dials.
  'outputServices=grpc-js',
  'esModuleInterop=true',

  // `bytes` as Buffer rather than Uint8Array. Every bytes field on this
  // contract is key material or a credential chain, handled as Buffer
  // everywhere else.
  'env=node',

  // Not a style choice. Every credential window is int64 *nanoseconds*: a
  // current wall clock is ~1.76e18 against a MAX_SAFE_INTEGER of 9.0e15, so the
  // default (forceLong=number) truncates them silently.
  'forceLong=bigint',

  // Secret{ oneof { inline, path } } becomes a discriminated union.
  'oneof=unions',

  // The daemon speaks proto3 with no optional fields. An unset scalar arriving
  // as its zero value is the wire's own semantics.
  'useOptionals=messages',
];

/**
 * Regenerates the client into `out`, which defaults to the committed tree.
 *
 * Takes the directory so `proto:check` can generate into a scratch one and
 * compare, rather than regenerating in place and asking git what changed.
 */
export function generate(out = GEN_DIR) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const files = protoFiles(PROTO_DIR);
  if (files.length === 0) {
    throw new Error(`No .proto files under ${PROTO_DIR}.`);
  }

  execFileSync(
    protocPath(),
    [
      // Rooted at proto/, so the generated tree is anchor/v1/... and the import
      // paths inside it match the package the daemon serves.
      `--proto_path=${PROTO_DIR}`,
      '--plugin=protoc-gen-ts_proto=./node_modules/.bin/protoc-gen-ts_proto',
      `--ts_proto_out=${out}`,
      `--ts_proto_opt=${TS_PROTO_OPTS.join(',')}`,
      ...files,
    ],
    { cwd: API_DIR, stdio: 'inherit' },
  );

  return files.length;
}

// Only when run as a script; `proto:check` imports `generate` instead.
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  const count = generate();
  console.log(`Generated the client from ${count} .proto files into src/anchor/gen.`);
}
