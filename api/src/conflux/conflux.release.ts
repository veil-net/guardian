/**
 * A conflux release: found, fetched (or handed over), checked, and laid out on disk.
 *
 * conflux is what every machine this guardian commissions runs, and what this API's
 * own `anchord` comes out of. Every build of it embeds the pinned `anchord` and the
 * lockdown `anchorctl` from anchor's release for its channel, so one release is both
 * what the console hands out (`GET /conflux`) and the daemon this API supervises. The
 * image takes the newest of its channel at build time, or a conflux it is given
 * (`setup.sh --conflux`), and `ConfluxUpdater` keeps a channel's current while the
 * API runs. traveller does the same for anchor's own release, which it runs and
 * serves, in its `release/anchor.release.ts` (its docs/release.md).
 *
 * **One implementation for every place that stages one.** The image build runs this
 * file directly (`scripts/conflux.mjs`, under Node's type stripping), and the API
 * imports it. So it uses Node's built-ins and nothing else, and only syntax that
 * strips to JavaScript: no enums, no parameter properties, `import type` for types.
 *
 * **What vouches for what arrives.** The release document, which GitHub's API answers
 * over TLS, gives each asset's SHA-256. Every file is held to that digest *and* to the
 * release's own `SHA256SUMS` before it is put anywhere it could run from, as conflux's
 * own `update` and install script hold theirs. Nothing reads a URL out of the
 * document: a download is built from the downloads base, the tag and the asset's
 * name, so a tag republished mid-fetch fails a compare rather than mixing releases.
 * conflux is public: no token is needed, and none is sent unless one is handed in.
 *
 * A local conflux (`stageLocal`) has no GitHub to vouch for it: whoever handed it over
 * does, by handing it over. What is asked of its linux build is the same.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

/** The release document, from GitHub's API. */
export const CONFLUX_API = 'https://api.github.com/repos/veil-net/conflux';

/** Where a release's files download from, by tag and name. */
export const CONFLUX_DOWNLOADS =
  'https://github.com/veil-net/conflux/releases/download';

/**
 * The two channels: `latest` is conflux's release (built from its `main`, with
 * anchor's `latest` embedded), `dev-latest` its dev build (built from its `main`
 * or another branch, with anchor's `dev-latest` embedded). A deployment runs the
 * first, the production release, unless `setup.sh` was told the second
 * (`--channel dev-latest`).
 */
export const CHANNELS = ['latest', 'dev-latest'] as const;
export type Channel = (typeof CHANNELS)[number];

export const isChannel = (value: unknown): value is Channel =>
  (CHANNELS as readonly unknown[]).includes(value);

/** The linux/amd64 build: the one this API runs, so the one checked by running it. */
export const HOST_BUILD = 'conflux-linux-amd64';

/** Written last into a staged release, so its presence means the rest is there. */
export const RELEASE_FILE = 'release.json';

/** The `anchord` extracted from `HOST_BUILD`, which the API supervises. */
export const ANCHORD_FILE = 'anchord';

/**
 * The lockdown `anchorctl` extracted beside it. The API never runs one; it is there
 * for an operator debugging a chain inside the container (`/usr/local/bin/anchorctl`
 * names the image's).
 */
export const ANCHORCTL_FILE = 'anchorctl';

export const SUMS = 'SHA256SUMS';

/** `conflux-<os>-<arch>[.exe]`: a build. Anything else a release lists is not served. */
const BUILD = /^conflux-([a-z0-9]+)-([a-z0-9]+)(?:\.exe)?$/;

/** One file a machine can download, as `GET /conflux` lists it. */
export type ConfluxAsset = {
  name: string;
  os: string;
  arch: string;
  bytes: number;
  sha256: string;
};

/** A staged release: what `release.json` holds. */
export type ConfluxRelease = {
  /** The channel it was fetched from; null for a local conflux. */
  channel: Channel | null;
  /** Set on a release staged from a conflux handed over (`stageLocal`). */
  local?: true;
  /** The channel's tag (`latest`, `dev-latest`), or `local`. */
  tag: string;
  /** GitHub's id for this release: a republished tag is a new id. 0 when local. */
  id: number;
  /** The conflux commit it was built from. */
  commit: string;
  /** When GitHub published it, or when a local one was staged. */
  publishedAt: string;
  assets: ConfluxAsset[];
  /** The digests of the extracted pair, as the conflux build itself reports them. */
  anchordSha256: string;
  anchorctlSha256: string;
};

/**
 * The parts of GitHub's release document this reads, and nothing else of it: what
 * `fetchReleaseDocument` hands back has been checked to be this shape.
 */
export type ReleaseDocument = {
  /** A positive integer: `<tag>-<id>` names the directory a release is staged in. */
  id: number;
  tag_name: string;
  /** The conflux commit, 40 hex: conflux publishes on the commit it built. */
  target_commitish: string;
  published_at: string;
  assets: {
    name: string;
    size: number;
    /** `sha256:<hex>`, which GitHub computes as the asset is uploaded. */
    digest: string | null;
    /** `uploaded` once the whole asset is there. */
    state: string;
  }[];
};

/**
 * A release that failed a check: what it holds is not what it says, or not what
 * this deployment may run. Kept refused until the channel moves.
 *
 * Only a positive answer refuses. Anything that could pass on another try is a plain
 * `Error`, which the next check asks again from scratch: GitHub or a download not
 * answering, a build that could not be run at all, and a release still being
 * uploaded (conflux deletes a release and creates it again, then uploads its files
 * one by one under the new id).
 *
 * `message` is shown to operators (`GET /conflux`), so it names what failed and
 * never a local path; `detail` is for the log.
 */
export class ReleaseRefused extends Error {
  readonly detail: string;

  constructor(message: string, detail = '') {
    super(message);
    this.name = 'ReleaseRefused';
    this.detail = detail;
  }
}

export type Fetched =
  | { status: 'unchanged' }
  | { status: 'found'; doc: ReleaseDocument; etag: string | null };

const USER_AGENT = 'veilnet-guardian';

/**
 * How a fetch from GitHub is tried again. GitHub's release downloads answer a 5xx,
 * a 504 above all, often enough that one is no news of the release, and an image
 * build or an hourly check that gave up on the first would fail on nothing. So a
 * 408, 429 or 5xx, or no answer at all (refused, reset, cut part way), is tried
 * `attempts` times in all, waiting `baseMs` and then twice as long each time, or as
 * long as a `Retry-After` asks within a minute. Anything else GitHub answers -- a
 * 404, a 403 -- is its answer, and a file that is not what the release lists is
 * refused (`ReleaseRefused`): neither is tried again.
 */
export interface RetryPolicy {
  attempts: number;
  baseMs: number;
  /**
   * Whether a host that cannot be found or refuses the connection is asked again;
   * so unless false. False where nothing waits on GitHub being there at all -- a
   * boot's vouch, which runs the image's release instead -- so a deployment with
   * no way out answers at once rather than when the asking times out.
   */
  unreachable?: boolean;
}

/** Five tries, over about half a minute: 2, 4, 8 and 16 s between them. */
export const RETRY: RetryPolicy = { attempts: 5, baseMs: 2_000 };

/** An answer worth asking again for: see `RetryPolicy`. */
class Transient extends Error {
  readonly waitMs: number | null;

  constructor(message: string, waitMs: number | null) {
    super(message);
    this.name = 'Transient';
    this.waitMs = waitMs;
  }
}

/**
 * GitHub's answer, when it is not what was asked for: a 4xx other than 408 and
 * 429, or a release document this does not read, or another tag's. Not asked
 * again, and not GitHub failing to answer, which a caller tells it apart from
 * (`ConfluxUpdater`'s `lastError`).
 */
export class NotARelease extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotARelease';
  }
}

/** Throws the answer a fetch got when it is not a success, as one to ask again for or not. */
function refuseAnswer(url: string, res: Response): never {
  const message = `${url} answered ${res.status} ${res.statusText}`;
  if (res.status === 408 || res.status === 429 || res.status >= 500) {
    const after = Number(res.headers.get('retry-after'));
    throw new Transient(
      message,
      Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : null,
    );
  }
  throw new NotARelease(message);
}

/**
 * Whether a failure is the network's: undici's fetch fails with a `TypeError`
 * ("fetch failed", "terminated") and a socket error carries its code.
 */
function noAnswer(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    codesOf(error).some((code) =>
      /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|UND_ERR)/.test(
        code,
      ),
    )
  );
}

/** Whether a failure is no way to GitHub at all: no such host, or no listener. */
function unreachable(error: unknown): boolean {
  return codesOf(error).some((code) =>
    /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)$/.test(code),
  );
}

/** The codes a failure carries, its own and its cause's, where undici puts a socket's. */
function codesOf(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const { code, cause } = error as {
    code?: unknown;
    cause?: { code?: unknown };
  };

  return [code, cause?.code].filter((c): c is string => typeof c === 'string');
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

/** Runs `attempt` under `policy`, as `RetryPolicy` says. */
async function retrying<T>(
  policy: RetryPolicy,
  signal: AbortSignal | undefined,
  attempt: () => Promise<T>,
): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      const again =
        error instanceof Transient ||
        (noAnswer(error) &&
          (policy.unreachable !== false || !unreachable(error)));
      if (!again || n >= policy.attempts || signal?.aborted) throw error;
      const backoff = policy.baseMs * 2 ** (n - 1);
      await pause(
        error instanceof Transient && error.waitMs !== null
          ? Math.max(backoff, error.waitMs)
          : backoff,
        signal,
      );
    }
  }
}

/**
 * The channel's release document. With an `etag` from an earlier answer, an unchanged
 * release is a 304 and costs nothing to read. Tried again as `retry` says.
 */
export async function fetchReleaseDocument(options: {
  channel: Channel;
  api?: string;
  etag?: string | null;
  token?: string;
  signal?: AbortSignal;
  retry?: RetryPolicy;
}): Promise<Fetched> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (options.etag) headers['If-None-Match'] = options.etag;
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const url = `${options.api ?? CONFLUX_API}/releases/tags/${options.channel}`;
  return retrying(options.retry ?? RETRY, options.signal, async () => {
    const res = await fetch(url, { headers, signal: options.signal });
    if (res.status === 304) {
      await res.body?.cancel();
      return { status: 'unchanged' } as const;
    }
    if (!res.ok) {
      await res.body?.cancel();
      refuseAnswer(url, res);
    }

    const doc = documentOf(await res.json());
    if (!doc) {
      throw new NotARelease(
        `${url} answered a release document this does not read`,
      );
    }
    if (doc.tag_name !== options.channel) {
      throw new NotARelease(`${url} answered the release ${doc.tag_name}`);
    }

    return { status: 'found', doc, etag: res.headers.get('etag') } as const;
  });
}

/**
 * Fetches a release into `dir`, checks it, and writes `release.json` last.
 *
 * `dir` must not exist: a staged release is never written over, so a crash leaves a
 * directory without `release.json`, which nothing reads. Every build is fetched;
 * `HOST_BUILD` is the one run, so the pair it carries is extracted beside it and
 * checked. A release still being uploaded is a plain `Error`, fetched afresh next
 * time.
 */
export async function stageRelease(options: {
  doc: ReleaseDocument;
  channel: Channel;
  dir: string;
  downloads?: string;
  signal?: AbortSignal;
  retry?: RetryPolicy;
}): Promise<ConfluxRelease> {
  const { doc, channel, dir } = options;
  const retry = options.retry ?? RETRY;
  const base = `${options.downloads ?? CONFLUX_DOWNLOADS}/${doc.tag_name}`;

  checkListing(doc);
  // Every file is held to the digest GitHub lists for it, SHA256SUMS included,
  // which `checkListing` has seen listed for each.
  const sumsAsset = doc.assets.find((a) => a.name === SUMS)!;
  const builds = buildsOf(doc);

  // One signal for every download, so the first that fails stops the rest
  // before the caller removes the directory they are writing into.
  const stop = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, stop.signal])
    : stop.signal;

  mkdirSync(dir, { recursive: false, mode: 0o755 });

  await download(`${base}/${SUMS}`, join(dir, SUMS), {
    expect: digestOf(sumsAsset)!,
    size: sumsAsset.size,
    signal,
    retry,
  });
  const sums = parseSums(readFileSync(join(dir, SUMS), 'utf8'));
  const missing = [...sums.keys()].filter(
    (name) => BUILD.test(name) && !builds.some((a) => a.name === name),
  );
  if (missing.length > 0) {
    throw new Error(
      `conflux ${doc.tag_name} (release ${doc.id}) is not all uploaded yet: its ` +
        `${SUMS} names ${missing.join(', ')}, which GitHub does not list`,
    );
  }

  const fetching = builds.map(async (asset): Promise<ConfluxAsset> => {
    const listed = sums.get(asset.name);
    if (!listed) {
      throw new ReleaseRefused(`${asset.name} is not in its ${SUMS}`);
    }
    if (digestOf(asset) !== listed) {
      throw new ReleaseRefused(
        `${asset.name}: GitHub lists ${digestOf(asset)}, ${SUMS} ${listed}`,
      );
    }
    await download(`${base}/${asset.name}`, join(dir, asset.name), {
      expect: listed,
      size: asset.size,
      signal,
      retry,
    });

    return assetOf(asset, listed);
  });
  let assets: ConfluxAsset[];
  try {
    assets = await Promise.all(fetching);
  } catch (error) {
    stop.abort();
    await Promise.allSettled(fetching);
    throw error;
  }

  const pair = await extractPair(join(dir, HOST_BUILD), dir, options.signal);

  return writeRelease(dir, {
    channel,
    tag: doc.tag_name,
    id: doc.id,
    commit: doc.target_commitish,
    publishedAt: doc.published_at,
    assets: assets.sort((a, b) => a.name.localeCompare(b.name)),
    anchordSha256: pair.anchord,
    anchorctlSha256: pair.anchorctl,
  });
}

/**
 * Stages a conflux handed over rather than fetched: `setup.sh --conflux`, for CI's
 * conflux built around a pair pinned to its own tree, and for an install with no way
 * out to GitHub.
 *
 * `from` is one build, taken as `conflux-linux-amd64` whatever its name, or a
 * directory laid out as a release is (conflux's `dist/`): a `SHA256SUMS`, and every
 * build it lists beside it, each held to its line. Only builds are taken. Either way
 * the linux build is run and asked exactly what a fetched one is, and the release is
 * marked `local`: no channel, so nothing ever replaces it but another image.
 */
export async function stageLocal(options: {
  from: string;
  dir: string;
}): Promise<ConfluxRelease> {
  const { dir } = options;
  const builds = localBuilds(options.from);

  mkdirSync(dir, { recursive: false, mode: 0o755 });

  const assets: ConfluxAsset[] = [];
  for (const build of builds) {
    const target = join(dir, build.name);
    copyFileSync(build.path, `${target}.part`);
    const sha256 = await sha256File(`${target}.part`);
    if (build.sha256 && sha256 !== build.sha256) {
      rmSync(`${target}.part`, { force: true });
      throw new ReleaseRefused(
        `${build.name} is ${sha256}, not the ${build.sha256} its ${SUMS} lists`,
      );
    }
    renameSync(`${target}.part`, target);
    assets.push(
      assetOf({ name: build.name, size: statSync(target).size }, sha256),
    );
  }
  assets.sort((a, b) => a.name.localeCompare(b.name));
  // Written afresh, for exactly what is served: `sha256sum -c` against it checks
  // every build a machine can download here, and nothing it cannot.
  writeFileSync(
    join(dir, SUMS),
    assets.map((a) => `${a.sha256}  ${a.name}\n`).join(''),
  );

  const pair = await extractPair(join(dir, HOST_BUILD), dir);

  return writeRelease(dir, {
    channel: null,
    local: true,
    tag: 'local',
    id: 0,
    commit: pair.revision,
    publishedAt: new Date().toISOString(),
    assets,
    anchordSha256: pair.anchord,
    anchorctlSha256: pair.anchorctl,
  });
}

/**
 * A staged release, or null for a directory that holds none, only part of one, or
 * a `release.json` that does not parse.
 *
 * **An `anchoradmin` file in it is refused outright**, which fails a boot: it is
 * the one build that can create a realm root, and a release holding one must never
 * be served (no release lists one, so it can only have been put there).
 */
export function readRelease(dir: string): ConfluxRelease | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  if (names.some((name) => name.startsWith('anchoradmin'))) {
    throw new Error(
      `${dir} holds an anchoradmin build, the one that can create a realm root. ` +
        `Remove it; nothing here ships it.`,
    );
  }
  let release: ConfluxRelease | null;
  try {
    release = JSON.parse(
      readFileSync(join(dir, RELEASE_FILE), 'utf8'),
    ) as ConfluxRelease | null;
  } catch {
    return null;
  }
  const present = (name: unknown) =>
    typeof name === 'string' &&
    (name === ANCHORD_FILE ||
      name === ANCHORCTL_FILE ||
      name === SUMS ||
      BUILD.test(name)) &&
    names.includes(name);
  if (
    typeof release !== 'object' ||
    release === null ||
    !Array.isArray(release.assets) ||
    !present(ANCHORD_FILE) ||
    !present(ANCHORCTL_FILE) ||
    !present(SUMS) ||
    !release.assets.every((a: ConfluxAsset | null) => present(a?.name))
  ) {
    return null;
  }

  return release;
}

/**
 * What the files of a release kept in `dir` hash to, a missing one as null: read
 * while GitHub is asked about them, and running nothing. Only `SHA256SUMS`, the
 * builds `release.json` names and the pair are read, and none once `signal` is
 * aborted (each file not yet hashed then is null): a caller that has decided
 * without the hashes stops reading the builds.
 */
export async function hashRelease(
  dir: string,
  release: ConfluxRelease,
  signal?: AbortSignal,
): Promise<Map<string, string | null>> {
  const names = [
    SUMS,
    ...release.assets.map((a) => a.name).filter((name) => BUILD.test(name)),
    ANCHORD_FILE,
    ANCHORCTL_FILE,
  ];

  return new Map(
    await Promise.all(
      names.map(
        async (name) =>
          [
            name,
            await sha256File(join(dir, name), signal).catch(() => null),
          ] as const,
      ),
    ),
  );
}

/**
 * Whether the files in `dir` are, byte for byte, what `doc` lists, and its pair is
 * the one its linux build carries.
 *
 * What a release kept in a writable directory has to pass before it is run again
 * after a restart. The API can write there, so nothing it wrote is taken on its own
 * word: **the set of files and their digests come from GitHub's answer**, not from
 * `release.json`, every one is hashed (`hashed`, from `hashRelease`, which a caller
 * starts beside the fetch) before anything is run, and the pair is held to what the
 * build just checked against GitHub names.
 */
export async function verifyRelease(
  dir: string,
  release: ConfluxRelease,
  doc: ReleaseDocument,
  hashed: Promise<Map<string, string | null>> = hashRelease(dir, release),
): Promise<boolean> {
  if (doc.assets.some((a) => a.name.startsWith('anchoradmin'))) {
    return false;
  }
  const builds = buildsOf(doc);
  const sums = doc.assets.filter((a) => a.name === SUMS);
  if (
    doc.id !== release.id ||
    doc.tag_name !== release.tag ||
    doc.target_commitish !== release.commit ||
    doc.published_at !== release.publishedAt ||
    sums.length === 0 ||
    !builds.some((a) => a.name === HOST_BUILD) ||
    !Array.isArray(release.assets) ||
    builds.length !== release.assets.length
  ) {
    return false;
  }
  const hashes = await hashed;
  for (const listed of [...sums, ...builds]) {
    const digest = digestOf(listed);
    if (!digest || hashes.get(listed.name) !== digest) return false;
    if (listed.name === SUMS) continue;
    const kept = release.assets.find((a) => a.name === listed.name);
    if (JSON.stringify(kept) !== JSON.stringify(assetOf(listed, digest))) {
      return false;
    }
  }
  if (
    hashes.get(ANCHORD_FILE) !== release.anchordSha256 ||
    hashes.get(ANCHORCTL_FILE) !== release.anchorctlSha256
  ) {
    return false;
  }
  // Run only now: its digest is the one GitHub lists.
  const reported = await embeddedDigests(join(dir, HOST_BUILD));

  return (
    reported.anchord === release.anchordSha256 &&
    reported.anchorctl === release.anchorctlSha256
  );
}

/** SHA-256 of a file, hex, streamed: rejected once `signal` is aborted. */
export async function sha256File(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash, { signal });

  return hash.digest('hex');
}

/**
 * Writes `file` whole: to a `.tmp` beside it, then renamed into place, so a crash
 * mid-write leaves the previous file, or none, rather than half of a new one, and
 * nothing reading it meets half. The `.tmp` is created afresh (`wx`, once a
 * leftover is removed): `mode` applies only when a file is created, and a write
 * that opened whatever is at that name would write through a link put there. It
 * is removed again when the write fails, as it can hold a secret.
 *
 * The one way this API writes a small file whole: a release's `release.json`,
 * the `current` that names it and the updater's `refused.json`, the daemons'
 * token and pid, the collector's credentials. A release's downloads arrive as
 * `.part` files renamed once their digest matches; the anchord and anchorctl
 * carved from its build, and a local release's SHA256SUMS, are written straight
 * into its staging directory, which nothing reads before `release.json` is.
 * Here because this module imports nothing but Node's own, so everything else
 * can import it.
 */
export function writeWhole(
  file: string,
  data: string | Uint8Array,
  mode = 0o666,
): void {
  const tmp = `${file}.tmp`;
  rmSync(tmp, { force: true });
  try {
    writeFileSync(tmp, data, { mode, flag: 'wx' });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

// ---------------------------------------------------------------------------

/**
 * What GitHub's release document must list before anything is fetched or run, read
 * off the document alone.
 *
 * An `anchoradmin` build refuses the release whole: conflux carries the lockdown
 * `anchorctl` and never `anchoradmin`, the one build that can create a realm root.
 * Anything else missing is a release not yet whole, which a later check may find
 * complete: an asset still uploading, no `SHA256SUMS`, no linux build, or a file
 * GitHub lists no digest for yet (each file is held to that digest, and with none
 * it would rest on nothing but the bytes that arrived).
 */
function checkListing(doc: ReleaseDocument): void {
  if (doc.assets.some((a) => a.name.startsWith('anchoradmin'))) {
    throw new ReleaseRefused('it lists an anchoradmin build');
  }
  const unready = doc.assets
    .filter(
      (a) =>
        (a.name === SUMS || BUILD.test(a.name)) &&
        (a.state !== 'uploaded' || !digestOf(a) || a.size < 1),
    )
    .map((a) => a.name);
  for (const name of [SUMS, HOST_BUILD]) {
    if (!doc.assets.some((a) => a.name === name)) unready.push(name);
  }
  if (unready.length > 0) {
    throw new Error(
      `conflux ${doc.tag_name} (release ${doc.id}) is not all uploaded yet: ` +
        `${unready.join(', ')} not listed as uploaded, with a digest`,
    );
  }
}

/** Writes `release.json` last, and whole: its presence is what says the rest is there. */
function writeRelease(dir: string, release: ConfluxRelease): ConfluxRelease {
  writeWhole(join(dir, RELEASE_FILE), `${JSON.stringify(release, null, 2)}\n`);

  return release;
}

/** What a local conflux holds: its builds, and the digest each is held to. */
function localBuilds(
  from: string,
): { name: string; path: string; sha256: string | null }[] {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(from);
  } catch (error) {
    throw new Error(`${from} cannot be read: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (stat.isFile()) return [{ name: HOST_BUILD, path: from, sha256: null }];
  if (!stat.isDirectory()) {
    throw new Error(`${from} is neither a conflux build nor a directory`);
  }

  const names = readdirSync(from);
  if (names.some((name) => name.startsWith('anchoradmin'))) {
    throw new ReleaseRefused('it holds an anchoradmin build');
  }
  if (!names.includes(SUMS)) {
    throw new ReleaseRefused(
      `it has no ${SUMS}: a directory is taken as a release, every build held to its line`,
    );
  }
  const builds = [...parseSums(readFileSync(join(from, SUMS), 'utf8'))]
    .filter(([name]) => BUILD.test(name))
    .map(([name, sha256]) => ({ name, path: join(from, name), sha256 }));
  for (const build of builds) {
    if (!names.includes(build.name)) {
      throw new ReleaseRefused(`${build.name} is in its ${SUMS} but not there`);
    }
  }
  if (!builds.some((b) => b.name === HOST_BUILD)) {
    throw new ReleaseRefused(`it has no ${HOST_BUILD}, which this API runs`);
  }

  return builds;
}

/**
 * Takes the linux build's pair out of it, and runs what it took.
 *
 * Three answers are required, and each is asked rather than read:
 *
 * - its `anchorctl` is the lockdown build: asked for `root`, it answers
 *   `unknown command "root"` with exit status 2. Anything else is refused;
 * - the pair it carries is the one `conflux version` names. conflux embeds
 *   each binary whole and writes neither to disk (it runs them from memory),
 *   so they are cut out of the build: every ELF image in it, sized by its own
 *   headers, of which exactly one must be each digest it declares;
 * - that `anchord` runs here and is the daemon (`-h` names `-socket`).
 *
 * Only an answer refuses. A build that ended with no exit status (it would not
 * spawn, it was killed, or it ran past the timeout) says something about this host
 * for now, not about the release: a plain error, asked again at the next check.
 *
 * Run with `PATH` and a scratch `HOME` and nothing else of this process's
 * environment, which holds every secret the API has.
 */
async function extractPair(
  conflux: string,
  dir: string,
  signal?: AbortSignal,
): Promise<{ anchord: string; anchorctl: string; revision: string }> {
  chmodSync(conflux, 0o755);
  const scratch = join(dir, `.extract-${randomBytes(6).toString('hex')}`);
  mkdirSync(scratch, { mode: 0o700 });

  try {
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: scratch };

    const root = await run(
      conflux,
      [
        'anchorctl',
        '-socket',
        '/nonexistent/anchor.sock',
        'root',
        '-out',
        '/nonexistent/root.key',
      ],
      env,
      signal,
    );
    if (root.status === null) {
      throw new Error(`its build did not run: ${root.output.slice(-400)}`);
    }
    if (root.status !== 2 || !root.output.includes('unknown command "root"')) {
      throw new ReleaseRefused(
        `its anchorctl is not the lockdown build (the root command exited ${root.status})`,
        root.output.slice(-400),
      );
    }

    const reported = await embeddedDigests(conflux, env, signal);

    // Each image hashed once, and held to both digests.
    const images = elfImages(readFileSync(conflux)).map((image) => ({
      image,
      sha256: sha256Of(image),
    }));
    for (const [name, sha256] of [
      [ANCHORD_FILE, reported.anchord],
      [ANCHORCTL_FILE, reported.anchorctl],
    ] as const) {
      const found = images
        .filter((candidate) => candidate.sha256 === sha256)
        .map((candidate) => candidate.image);
      if (found.length !== 1) {
        throw new ReleaseRefused(
          `it carries ${found.length} ${name} matching the ${sha256} it declares, not one`,
        );
      }
      writeFileSync(join(dir, name), found[0], { mode: 0o555 });
      chmodSync(join(dir, name), 0o555);
    }

    const daemon = await run(
      join(dir, ANCHORD_FILE),
      ['-h'],
      { PATH: env.PATH },
      signal,
    );
    if (daemon.status === null) {
      throw new Error(`its anchord did not run: ${daemon.output.slice(-400)}`);
    }
    if (!daemon.output.includes('-socket')) {
      throw new ReleaseRefused(
        'its anchord does not run here',
        daemon.output.slice(-400),
      );
    }

    return reported;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Every 64-bit little-endian ELF image embedded in `build` past its own header,
 * each cut to the extent its headers give: the furthest of its program
 * segments, its sections' contents and its section header table. A candidate
 * whose headers run past the build is no image; one that is not what a build
 * declares is never used (`extractPair` holds each to a digest).
 */
export function elfImages(build: Buffer): Buffer[] {
  const MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
  const images: Buffer[] = [];
  for (
    let at = build.indexOf(MAGIC, 1);
    at !== -1;
    at = build.indexOf(MAGIC, at + 1)
  ) {
    const end = elfExtent(build, at);
    if (end !== null) images.push(build.subarray(at, at + end));
  }

  return images;
}

/** How far the ELF64 image at `at` reaches, or null if it is not one. */
function elfExtent(build: Buffer, at: number): number | null {
  const fits = (offset: number, length: number) =>
    Number.isSafeInteger(offset) && at + offset + length <= build.length;
  if (!fits(0, 64) || build[at + 4] !== 2 || build[at + 5] !== 1) return null;
  const phoff = Number(build.readBigUInt64LE(at + 0x20));
  const shoff = Number(build.readBigUInt64LE(at + 0x28));
  const phentsize = build.readUInt16LE(at + 0x36);
  const phnum = build.readUInt16LE(at + 0x38);
  const shentsize = build.readUInt16LE(at + 0x3a);
  const shnum = build.readUInt16LE(at + 0x3c);
  if (phentsize !== 56 || shentsize !== 64 || phnum === 0) return null;
  if (!fits(phoff, phnum * 56) || !fits(shoff, shnum * 64)) return null;

  let end = shoff + shnum * 64;
  for (let i = 0; i < phnum; i++) {
    const ph = at + phoff + i * 56;
    end = Math.max(
      end,
      Number(build.readBigUInt64LE(ph + 8)) +
        Number(build.readBigUInt64LE(ph + 32)),
    );
  }
  for (let i = 0; i < shnum; i++) {
    const sh = at + shoff + i * 64;
    // SHT_NOBITS (.bss) takes no room in the file.
    if (build.readUInt32LE(sh + 4) === 8) continue;
    end = Math.max(
      end,
      Number(build.readBigUInt64LE(sh + 24)) +
        Number(build.readBigUInt64LE(sh + 32)),
    );
  }

  return fits(0, end) ? end : null;
}

const sha256Of = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/**
 * The `anchord` and `anchorctl` digests a conflux build prints in `version`, and the
 * commit it names itself by. A build that ended with no exit status is a plain
 * error, as in `extractPair`.
 */
async function embeddedDigests(
  conflux: string,
  env?: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ anchord: string; anchorctl: string; revision: string }> {
  const scratch = env
    ? null
    : join(conflux, '..', `.version-${randomBytes(6).toString('hex')}`);
  if (scratch) mkdirSync(scratch, { mode: 0o700 });
  try {
    const answer = await run(
      conflux,
      ['version'],
      env ?? { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: scratch! },
      signal,
    );
    if (answer.status === null) {
      throw new Error(`its build did not run: ${answer.output.slice(-400)}`);
    }
    const anchord = /^\s*anchord\s+([0-9a-f]{64})\s*$/m.exec(
      answer.output,
    )?.[1];
    const anchorctl = /^\s*anchorctl\s+([0-9a-f]{64})\s*$/m.exec(
      answer.output,
    )?.[1];
    if (answer.status !== 0 || !anchord || !anchorctl) {
      throw new ReleaseRefused(
        `its version output did not name its anchord and anchorctl pair (exit ${answer.status})`,
        answer.output.slice(-400),
      );
    }
    // `conflux <version> (<commit>) <os>/<arch>`.
    const revision =
      /^conflux \S+ \(([^)\s]*)\)/m.exec(answer.output)?.[1] ?? '';

    return { anchord, anchorctl, revision };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/** A build's exit status and output: status null when it ended without one. */
function run(
  file: string,
  args: string[],
  env: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) =>
    execFile(
      file,
      args,
      { env, signal, timeout: 60_000, maxBuffer: 4 << 20 },
      (error, stdout, stderr) => {
        const code = (error as { code?: unknown } | null)?.code;
        resolve({
          status: error ? (typeof code === 'number' ? code : null) : 0,
          output: `${stdout}${stderr}${error && typeof code !== 'number' ? error.message : ''}`,
        });
      },
    ),
  );
}

/**
 * Streams one file to `path` through a hash, and renames it into place only when the
 * size and hash match what the release lists: nothing that failed the compare ever
 * has its final name, and a stream exceeding `options.size` is cut short rather than
 * filling disk. Tried again whole, from the first byte, as `retry` says; a file that
 * arrives whole and is not the one listed is refused, never fetched again.
 */
async function download(
  url: string,
  path: string,
  options: {
    expect: string;
    size: number;
    signal?: AbortSignal;
    retry: RetryPolicy;
  },
): Promise<void> {
  const part = `${path}.part`;
  const name = url.slice(url.lastIndexOf('/') + 1);
  await retrying(options.retry, options.signal, async () => {
    rmSync(part, { force: true });
    const res = await fetch(url, {
      redirect: 'follow',
      signal: options.signal,
      headers: { 'User-Agent': USER_AGENT },
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      refuseAnswer(url, res);
    }

    const declared = res.headers.get('content-length');
    if (declared !== null) {
      const len = Number(declared);
      if (Number.isFinite(len) && len > options.size) {
        await res.body.cancel();
        throw new ReleaseRefused(
          `${name} is ${len} bytes, larger than the ${options.size} the release lists`,
        );
      }
    }

    const hash = createHash('sha256');
    let received = 0;
    const body = Readable.fromWeb(
      res.body as unknown as WebReadableStream<Uint8Array>,
    );
    body.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > options.size) {
        body.destroy(
          new ReleaseRefused(
            `${name} exceeded the ${options.size} bytes the release lists`,
          ),
        );
        return;
      }
      hash.update(chunk);
    });
    try {
      await pipeline(body, createWriteStream(part, { mode: 0o644 }), {
        signal: options.signal,
      });
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }

    if (received !== options.size) {
      rmSync(part, { force: true });
      throw new ReleaseRefused(
        `${name} is ${received} bytes, not the ${options.size} the release lists`,
      );
    }

    const got = hash.digest('hex');
    if (got !== options.expect) {
      rmSync(part, { force: true });
      throw new ReleaseRefused(
        `${name} is ${got}, not the ${options.expect} the release lists`,
      );
    }
  });
  renameSync(part, path);
}

/** `SHA256SUMS`, as `sha256sum` writes it: a digest, two spaces, a name. */
function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1]);
  }

  return sums;
}

/**
 * GitHub's answer, held to the parts of a release document this reads, and only
 * those kept: its id names a directory that is removed and staged into, and every
 * other field is compared, served, or names a file.
 */
function documentOf(json: unknown): ReleaseDocument | null {
  const count = (value: unknown, min: number): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
  const doc = json as Record<string, unknown> | null;
  if (
    typeof doc !== 'object' ||
    doc === null ||
    !count(doc.id, 1) ||
    typeof doc.tag_name !== 'string' ||
    typeof doc.target_commitish !== 'string' ||
    !/^[0-9a-f]{40}$/.test(doc.target_commitish) ||
    typeof doc.published_at !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(
      doc.published_at,
    ) ||
    !Array.isArray(doc.assets)
  ) {
    return null;
  }
  const assets: ReleaseDocument['assets'] = [];
  for (const entry of doc.assets as unknown[]) {
    const asset = entry as Record<string, unknown> | null;
    if (
      typeof asset !== 'object' ||
      asset === null ||
      typeof asset.name !== 'string' ||
      !count(asset.size, 0) ||
      (asset.digest !== null && typeof asset.digest !== 'string') ||
      typeof asset.state !== 'string'
    ) {
      return null;
    }
    assets.push({
      name: asset.name,
      size: asset.size,
      digest: asset.digest,
      state: asset.state,
    });
  }

  return {
    id: doc.id,
    tag_name: doc.tag_name,
    target_commitish: doc.target_commitish,
    published_at: doc.published_at,
    assets,
  };
}

/** The hex digest GitHub lists for an asset (`sha256:<hex>`), when it lists one. */
function digestOf(asset: { digest: string | null }): string | null {
  const match = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? '');

  return match ? match[1] : null;
}

/** The builds a release lists: what is fetched, checked and served. */
function buildsOf(doc: ReleaseDocument): ReleaseDocument['assets'] {
  return doc.assets.filter((a) => BUILD.test(a.name));
}

/** A build as `GET /conflux` lists it, from its name, size and the digest it was held to. */
function assetOf(
  listed: { name: string; size: number },
  sha256: string,
): ConfluxAsset {
  const [, os, arch] = BUILD.exec(listed.name)!;

  return { name: listed.name, os, arch, bytes: listed.size, sha256 };
}
