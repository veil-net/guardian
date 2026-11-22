/**
 * conflux, stood in for: a build that answers the three things guardian asks of
 * one, and a server that answers for GitHub. traveller's `testing/conflux.fake.ts`
 * is the same stand-in.
 *
 * The real builds embed an `anchord` pinned to a genesis these specs do not hold,
 * so `fakeConfluxBuild` writes a script that behaves as a conflux build does where
 * guardian looks (`version`, `anchorctl`, extracting its pair into
 * `CONFLUX_DIR/bin/<set>/`) around whichever `anchord` and `anchorctl` it is handed:
 * the CI-pinned pair in `bin/`, or scripts.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

export const sha256Of = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

/**
 * Writes a stand-in conflux build to `path`, carrying `anchord` and `anchorctl`
 * (absolute paths, copied out at each `anchorctl` call as conflux extracts its pair).
 */
export function fakeConfluxBuild(
  path: string,
  pair: { anchord: string; anchorctl: string; commit?: string },
): void {
  const set = sha256Of(pair.anchord).slice(0, 16);
  const script = `#!/usr/bin/env bash
# A stand-in conflux build (api/src/testing/conflux.fake.ts).
set -u
case "\${1:-}" in
  version)
    printf 'conflux 0.0.0-test (%s) linux/amd64\\nanchor set %s\\n  anchord    %s\\n  anchorctl  %s\\n' \\
      '${pair.commit ?? 'test'}' '${set}' '${sha256Of(pair.anchord)}' '${sha256Of(pair.anchorctl)}'
    ;;
  anchorctl)
    shift
    d="\${CONFLUX_DIR:?}/bin/${set}"
    mkdir -p "$d" && cp '${pair.anchord}' "$d/anchord" && cp '${pair.anchorctl}' "$d/anchorctl" && : > "$d/.complete"
    exec "$d/anchorctl" "$@"
    ;;
  *)
    echo "conflux: this stand-in answers version and anchorctl" >&2
    exit 2
    ;;
esac
`;
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

/** Script stand-ins for the pair, for specs that run no daemon. */
export function fakePair(
  dir: string,
  options: { lockdown?: boolean } = {},
): { anchord: string; anchorctl: string } {
  const anchord = join(dir, 'fake-anchord');
  writeFileSync(
    anchord,
    `#!/usr/bin/env bash\necho "Usage of anchord:" >&2\necho "  -socket string" >&2\n`,
  );
  chmodSync(anchord, 0o755);

  const anchorctl = join(
    dir,
    options.lockdown === false ? 'fake-anchorctl-open' : 'fake-anchorctl',
  );
  const root =
    options.lockdown === false
      ? 'echo "anchorctl: no token: pass -token-file, or set ANCHORD_TOKEN" >&2; exit 1'
      : 'echo "anchorctl: unknown command \\"root\\"" >&2; exit 2';
  writeFileSync(
    anchorctl,
    `#!/usr/bin/env bash\nfor a in "$@"; do [ "$a" = root ] && { ${root}; }; done\necho "anchorctl — drive an anchor daemon"\n`,
  );
  chmodSync(anchorctl, 0o755);

  return { anchord, anchorctl };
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
  close: () => Promise<void>;
}> {
  const releases = new Map<string, FakeRelease>();
  const requests: string[] = [];
  const failing = { count: 0, status: 504 };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stand-in');
    requests.push(
      `${req.method} ${url.pathname} ${req.headers['if-none-match'] ?? ''}`.trim(),
    );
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
  });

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
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
