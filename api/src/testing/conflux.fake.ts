/**
 * conflux, stood in for: a build that answers what guardian asks of one, and a
 * server that answers for GitHub. traveller's `testing/release.fake.ts` stands in
 * for GitHub the same way, for anchor's release.
 *
 * The real builds embed an `anchord` pinned to a genesis these specs do not hold,
 * so `fakeConfluxBuild` writes a script that answers as a conflux build does where
 * staging looks (`version`, and `anchorctl` asked for `root`, the lockdown build
 * or not) and carries its pair as a build does, whole after the code that runs:
 * the ELF stand-ins `fakePair` writes, whose `anchord` answers `-h`. A spec that
 * needs a real build runs the one CI builds (`givenConflux`).
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

export const sha256Of = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

/**
 * Writes a stand-in conflux build to `path`, carrying `anchord` and `anchorctl`
 * (absolute paths, embedded whole). Its `anchorctl`, asked for `root` as staging
 * asks it (`extractPair`), answers as the lockdown build unless `lockdown` is
 * false; asked anything else, it fails.
 */
export function fakeConfluxBuild(
  path: string,
  pair: {
    anchord: string;
    anchorctl: string;
    lockdown?: boolean;
    commit?: string;
  },
): void {
  const set = sha256Of(pair.anchord).slice(0, 16);
  const root =
    pair.lockdown === false
      ? 'echo "anchorctl: no token: pass -token-file, or set ANCHORD_TOKEN" >&2; exit 1'
      : 'echo "anchorctl: unknown command \\"root\\"" >&2; exit 2';
  const script = `#!/usr/bin/env bash
# A stand-in conflux build (api/src/testing/conflux.fake.ts).
set -u
case "\${1:-}" in
  version)
    printf 'conflux 0.0.0-test (%s) linux/amd64\\nanchor set %s\\n  anchord    %s\\n  anchorctl  %s\\n' \\
      '${pair.commit ?? 'test'}' '${set}' '${sha256Of(pair.anchord)}' '${sha256Of(pair.anchorctl)}'
    ;;
  anchorctl)
    for a in "$@"; do [ "$a" = root ] && { ${root}; }; done
    ;;
  *)
    echo "conflux: this stand-in answers version and anchorctl" >&2
    exit 2
    ;;
esac
exit $?
`;
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from(script),
      readFileSync(pair.anchord),
      readFileSync(pair.anchorctl),
    ]),
  );
  chmodSync(path, 0o755);
}

/**
 * A linux/amd64 executable that writes `stderr` to its standard error and exits
 * 0: one ELF header, one loadable segment, the code and the text. As a real
 * pair's files are, it is an image `extractPair` can cut out of a build, and
 * one that runs.
 */
export function fakeElf(path: string, stderr: string): void {
  const text = Buffer.from(stderr);
  // write(2, text, len); exit(0)
  const code = Buffer.from([
    0xb8,
    0x01,
    0,
    0,
    0, // mov eax, 1
    0xbf,
    0x02,
    0,
    0,
    0, // mov edi, 2
    0x48,
    0x8d,
    0x35,
    0,
    0,
    0,
    0, // lea rsi, [rip + text]
    0xba,
    0,
    0,
    0,
    0, // mov edx, len
    0x0f,
    0x05, // syscall
    0xb8,
    0x3c,
    0,
    0,
    0, // mov eax, 60
    0x31,
    0xff, // xor edi, edi
    0x0f,
    0x05, // syscall
  ]);
  code.writeInt32LE(code.length - 17, 13);
  code.writeUInt32LE(text.length, 18);

  const base = 0x400000n;
  const size = BigInt(120 + code.length + text.length);
  const head = Buffer.alloc(120);
  head.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0); // ELF64, little-endian
  head.writeUInt16LE(2, 16); // an executable
  head.writeUInt16LE(0x3e, 18); // x86-64
  head.writeUInt32LE(1, 20);
  head.writeBigUInt64LE(base + 120n, 24); // entry: the code
  head.writeBigUInt64LE(64n, 32); // program headers
  head.writeUInt16LE(64, 52);
  head.writeUInt16LE(56, 54);
  head.writeUInt16LE(1, 56);
  head.writeUInt16LE(64, 58); // no sections
  head.writeUInt32LE(1, 64); // PT_LOAD, read and execute, the whole file
  head.writeUInt32LE(5, 68);
  head.writeBigUInt64LE(base, 80);
  head.writeBigUInt64LE(base, 88);
  head.writeBigUInt64LE(size, 96);
  head.writeBigUInt64LE(size, 104);
  head.writeBigUInt64LE(0x1000n, 112);

  writeFileSync(path, Buffer.concat([head, code, text]));
  chmodSync(path, 0o755);
}

/**
 * Stand-ins for the pair, for specs that run no daemon: an `anchord` whose `-h`
 * names `-socket`, and an `anchorctl`. `mark` makes the pair's bytes its own,
 * and `lockdown` is carried to the build, whose `anchorctl` is the one run.
 */
export function fakePair(
  dir: string,
  options: { lockdown?: boolean; mark?: string } = {},
): { anchord: string; anchorctl: string; lockdown: boolean } {
  const anchord = join(dir, 'fake-anchord');
  fakeElf(
    anchord,
    `Usage of anchord:\n  -socket string\n${options.mark ?? ''}`,
  );
  const anchorctl = join(
    dir,
    options.lockdown === false ? 'fake-anchorctl-open' : 'fake-anchorctl',
  );
  fakeElf(
    anchorctl,
    `anchorctl — drive an anchor daemon\n${options.mark ?? ''}`,
  );

  return { anchord, anchorctl, lockdown: options.lockdown !== false };
}

/** A release as the stand-in publishes it: files by asset name. */
export type FakeRelease = {
  tag: string;
  id: number;
  commit: string;
  publishedAt: string;
  files: Record<string, string>;
};

/** Writes `SHA256SUMS` for `files` into `dir`, and returns the files with it. */
export function withSums(
  dir: string,
  files: Record<string, string>,
): Record<string, string> {
  const sums = join(dir, 'SHA256SUMS');
  writeFileSync(
    sums,
    Object.entries(files)
      .map(([name, path]) => `${sha256Of(path)}  ${name}\n`)
      .join(''),
  );

  return { ...files, SHA256SUMS: sums };
}

/**
 * GitHub, for one repository's releases: the API's release document by tag, with an
 * ETag and its 304, and the downloads by tag and name.
 */
export async function confluxStandIn(): Promise<{
  api: string;
  downloads: string;
  publish: (release: FakeRelease) => void;
  /** The next `count` requests, whatever they ask, answer `status`: GitHub having a bad minute. */
  failNext: (count: number, status?: number) => void;
  /** Every request, as `METHOD path [if-none-match]`. */
  requests: string[];
  /**
   * Every later request is answered once `gate` has resolved: GitHub slow to
   * answer, for as long as a spec needs. One that rejects is a 503; the spec
   * awaits its gate to fail in the gate's words.
   */
  answerAfter: (gate: Promise<unknown>) => void;
  close: () => Promise<void>;
}> {
  const releases = new Map<string, FakeRelease>();
  const requests: string[] = [];
  const failing = { count: 0, status: 504 };
  let gate: Promise<unknown> = Promise.resolve();

  const server: Server = createServer((req, res) => {
    requests.push(
      `${req.method} ${new URL(req.url ?? '/', 'http://stand-in').pathname} ${req.headers['if-none-match'] ?? ''}`.trim(),
    );
    // A gate that fails is GitHub failing, at once, rather than never; the
    // spec that set it awaits it, and fails in its words.
    void gate.then(
      () => answer(req, res),
      () => res.writeHead(503).end(),
    );
  });
  const answer = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://stand-in');
    if (failing.count > 0) {
      failing.count--;
      return void res.writeHead(failing.status).end('Gateway Timeout');
    }

    const tagMatch =
      /^\/repos\/veil-net\/conflux\/releases\/tags\/([^/]+)$/.exec(
        url.pathname,
      );
    if (tagMatch) {
      const release = releases.get(tagMatch[1]);
      if (!release)
        return void res.writeHead(404).end('{"message":"Not Found"}');
      const etag = `"${release.id}"`;
      if (req.headers['if-none-match'] === etag)
        return void res.writeHead(304).end();
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      return void res.end(
        JSON.stringify({
          id: release.id,
          tag_name: release.tag,
          target_commitish: release.commit,
          published_at: release.publishedAt,
          assets: Object.entries(release.files).map(([name, path]) => ({
            name,
            size: statSync(path).size,
            digest: `sha256:${sha256Of(path)}`,
            state: 'uploaded',
          })),
        }),
      );
    }

    const fileMatch = /^\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    const path = fileMatch
      ? releases.get(fileMatch[1])?.files[fileMatch[2]]
      : undefined;
    if (!path) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(readFileSync(path));
  };

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  return {
    api: `${base}/repos/veil-net/conflux`,
    downloads: `${base}/download`,
    publish: (release) => releases.set(release.tag, release),
    failNext: (count, status = 504) => {
      failing.count = count;
      failing.status = status;
    },
    requests,
    answerAfter: (next) => {
      gate = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
