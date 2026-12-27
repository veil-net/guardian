import fs, {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  confluxStandIn,
  fakeConfluxBuild,
  fakePair,
  sha256Of,
  withSums,
} from '../testing/conflux.fake';
import { givenConflux, PINNED_BIN } from '../testing/credential';
import {
  fetchReleaseDocument,
  hashRelease,
  readRelease,
  ReleaseRefused,
  type RetryPolicy,
  stageLocal,
  stageRelease,
  verifyRelease,
  writeWhole,
  type ConfluxRelease,
  type ReleaseDocument,
} from './conflux.release';

/**
 * A release fetched from a stand-in GitHub, or handed over, built around ELF
 * stand-ins for the pair: what is under test is what is asked of a build and what
 * is refused, not the daemon, which conflux.pin.spec.ts runs for real.
 * traveller's release/anchor.release.spec.ts covers the same fetch, of anchor's
 * release.
 */
/** Tried again at once, so a case that gives up does not wait out the backoff. */
const QUICK: RetryPolicy = { attempts: 3, baseMs: 1 };

describe('conflux releases', () => {
  let dir: string;
  let github: Awaited<ReturnType<typeof confluxStandIn>>;

  const publish = (
    options: {
      lockdown?: boolean;
      extra?: Record<string, string>;
      id?: number;
    } = {},
  ) => {
    const pair = fakePair(dir, { lockdown: options.lockdown });
    const build = join(dir, `conflux-${options.id ?? 1}`);
    fakeConfluxBuild(build, pair);
    const darwin = join(dir, 'darwin');
    writeFileSync(darwin, 'a darwin build');
    const files = withSums(dir, {
      'conflux-linux-amd64': build,
      'conflux-darwin-arm64': darwin,
      ...options.extra,
    });
    github.publish({
      tag: 'dev-latest',
      id: options.id ?? 1,
      commit: 'c0ffee'.padEnd(40, '0'),
      publishedAt: '2026-11-01T16:33:17Z',
      files,
    });

    return { pair, files };
  };

  const doc = async (): Promise<ReleaseDocument> => {
    const fetched = await fetchReleaseDocument({
      channel: 'dev-latest',
      api: github.api,
      retry: QUICK,
    });
    if (fetched.status !== 'found') throw new Error('no release');

    return fetched.doc;
  };

  const stage = async (into = join(dir, 'set')) =>
    stageRelease({
      doc: await doc(),
      channel: 'dev-latest',
      dir: into,
      downloads: github.downloads,
      retry: QUICK,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'conflux-release-'));
    github = await confluxStandIn();
  });

  afterEach(async () => {
    await github.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stages every build, and the pair its linux build carries', async () => {
    const { pair, files } = publish();

    const release = await stage();

    expect(release.assets.map((a) => [a.name, a.os, a.arch])).toEqual([
      ['conflux-darwin-arm64', 'darwin', 'arm64'],
      ['conflux-linux-amd64', 'linux', 'amd64'],
    ]);
    expect(
      release.assets.find((a) => a.name === 'conflux-darwin-arm64')?.sha256,
    ).toBe(sha256Of(files['conflux-darwin-arm64']));
    expect(release.anchordSha256).toBe(sha256Of(pair.anchord));
    expect(release.anchorctlSha256).toBe(sha256Of(pair.anchorctl));
    expect(sha256Of(join(dir, 'set', 'anchord'))).toBe(sha256Of(pair.anchord));
    // The lockdown anchorctl beside it, for an operator in the container.
    expect(sha256Of(join(dir, 'set', 'anchorctl'))).toBe(
      sha256Of(pair.anchorctl),
    );
    expect(statSync(join(dir, 'set', 'anchorctl')).mode & 0o777).toBe(0o555);
    expect(release).toMatchObject({ channel: 'dev-latest', id: 1 });
    expect(release.local).toBeUndefined();
    expect(readRelease(join(dir, 'set'))).toEqual(release);
  });

  it('refuses a build whose anchorctl can mint a realm root, and leaves no release', async () => {
    publish({ lockdown: false });

    const refusal = stage();

    await expect(refusal).rejects.toThrow(
      /its anchorctl is not the lockdown build/,
    );
    await expect(refusal).rejects.toBeInstanceOf(ReleaseRefused);
    expect(readRelease(join(dir, 'set'))).toBeNull();
  });

  describe('a release still being uploaded', () => {
    // conflux deletes a release and creates it again, then uploads its files
    // one by one: until the last is up, the document lists only part of it.
    const unready: [string, (listed: ReleaseDocument) => void][] = [
      [
        'a file GitHub lists no digest for yet',
        (listed) => {
          listed.assets.find((a) => a.name === 'conflux-darwin-arm64')!.digest =
            null;
        },
      ],
      [
        'a file still uploading',
        (listed) => {
          Object.assign(
            listed.assets.find((a) => a.name === 'SHA256SUMS')!,
            {
              state: 'starter',
              digest: null,
            },
          );
        },
      ],
      [
        'no SHA256SUMS',
        (listed) => {
          listed.assets = listed.assets.filter((a) => a.name !== 'SHA256SUMS');
        },
      ],
      [
        'no linux build',
        (listed) => {
          listed.assets = listed.assets.filter(
            (a) => a.name !== 'conflux-linux-amd64',
          );
        },
      ],
    ];

    it.each(unready)(
      'is tried again later, not refused, when it lists %s, and nothing is fetched',
      async (_, change) => {
        publish();
        const listed = await doc();
        change(listed);
        const before = github.requests.length;

        const failure = stageRelease({
          doc: listed,
          channel: 'dev-latest',
          dir: join(dir, 'set'),
          downloads: github.downloads,
          retry: QUICK,
        });

        await expect(failure).rejects.toThrow(
          /^conflux dev-latest \(release 1\) is not all uploaded yet: /,
        );
        await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
        expect(github.requests).toHaveLength(before);
        expect(existsSync(join(dir, 'set'))).toBe(false);
      },
    );

    it('is tried again later when its SHA256SUMS names a build GitHub does not list yet', async () => {
      const { files } = publish();
      // Its SHA256SUMS is up, and the darwin build it names is not yet.
      github.publish({
        tag: 'dev-latest',
        id: 1,
        commit: 'c0ffee'.padEnd(40, '0'),
        publishedAt: '2026-11-01T16:33:17Z',
        files: Object.fromEntries(
          Object.entries(files).filter(
            ([name]) => name !== 'conflux-darwin-arm64',
          ),
        ),
      });

      const failure = stage();

      await expect(failure).rejects.toThrow(
        'conflux dev-latest (release 1) is not all uploaded yet: its SHA256SUMS ' +
          'names conflux-darwin-arm64, which GitHub does not list',
      );
      await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
    });
  });

  it('refuses nothing when a download does not answer: that is tried again', async () => {
    publish();

    const failure = stageRelease({
      doc: await doc(),
      channel: 'dev-latest',
      dir: join(dir, 'set'),
      downloads: 'http://127.0.0.1:1/download',
      retry: QUICK,
    });

    await expect(failure).rejects.toThrow();
    await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
  });

  it('asks GitHub again when it answers a 5xx, and stages the release once it answers', async () => {
    publish();
    const release = await doc();

    // The release document, and then the first download, each answered a 5xx twice first.
    github.failNext(2);
    expect((await doc()).id).toBe(release.id);
    github.failNext(2, 503);
    const staged = await stageRelease({
      doc: release,
      channel: 'dev-latest',
      dir: join(dir, 'set'),
      downloads: github.downloads,
      retry: QUICK,
    });

    expect(staged.assets.map((a) => a.name)).toContain('conflux-linux-amd64');
    const asked = (prefix: string) =>
      github.requests.filter((r) => r.startsWith(prefix)).length;
    expect(asked('GET /repos/')).toBe(1 + 3);
    expect(asked('GET /download/dev-latest/SHA256SUMS')).toBe(3);
  });

  it('gives up after the attempts it is allowed, as an answer to try again later, not a refusal', async () => {
    publish();
    const release = await doc();

    github.failNext(QUICK.attempts);
    const failure = stageRelease({
      doc: release,
      channel: 'dev-latest',
      dir: join(dir, 'set'),
      downloads: github.downloads,
      retry: QUICK,
    });

    await expect(failure).rejects.toThrow(/answered 504/);
    await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
  });

  describe('a release document GitHub answers', () => {
    /** GitHub's answer for the channel as the stand-in gives it, parsed. */
    const answered = async (): Promise<Record<string, unknown>> => {
      publish();
      const res = await fetch(`${github.api}/releases/tags/dev-latest`);

      return (await res.json()) as Record<string, unknown>;
    };
    /** Fetches the document as GitHub would answer `body`. */
    const fetchAnswering = (body: unknown) => {
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(body, { status: 200 }));

      return fetchReleaseDocument({
        channel: 'dev-latest',
        api: github.api,
        retry: QUICK,
      });
    };
    const firstAsset = (raw: Record<string, unknown>) =>
      (raw.assets as Record<string, unknown>[])[0];

    afterEach(() => jest.restoreAllMocks());

    it('keeps only the fields it reads', async () => {
      const raw = await answered();
      raw.body = 'release notes';
      firstAsset(raw).browser_download_url = 'https://elsewhere.example/x';

      const fetched = await fetchAnswering(raw);

      if (fetched.status !== 'found') throw new Error('no release');
      expect(Object.keys(fetched.doc).sort()).toEqual([
        'assets',
        'id',
        'published_at',
        'tag_name',
        'target_commitish',
      ]);
      expect(Object.keys(fetched.doc.assets[0]).sort()).toEqual([
        'digest',
        'name',
        'size',
        'state',
      ]);
    });

    // Its id names the directory a release is removed and staged into, and every
    // other field is compared, served, or names a file.
    it.each<[string, (raw: Record<string, unknown>) => void]>([
      ['an id that is no positive integer', (raw) => void (raw.id = 0)],
      ['an id that is a path', (raw) => void (raw.id = '1/../../elsewhere')],
      ['an id that is a fraction', (raw) => void (raw.id = 1.5)],
      [
        'a target that is a branch, not a commit',
        (raw) => void (raw.target_commitish = 'main'),
      ],
      [
        'a publication time that is no timestamp',
        (raw) => void (raw.published_at = 'yesterday'),
      ],
      ['no assets', (raw) => void delete raw.assets],
      ['an asset with no name', (raw) => void delete firstAsset(raw).name],
      [
        'an asset whose size is not a count',
        (raw) => void (firstAsset(raw).size = '1049'),
      ],
      [
        'an asset whose digest is neither text nor null',
        (raw) => void (firstAsset(raw).digest = 42),
      ],
      ['an asset with no state', (raw) => void delete firstAsset(raw).state],
    ])('is not read, and is no refusal, when it has %s', async (_, change) => {
      const raw = await answered();
      change(raw);

      const failure = fetchAnswering(raw);

      await expect(failure).rejects.toThrow(
        /answered a release document this does not read$/,
      );
      await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
    });
  });

  it("takes a 404 as GitHub's answer, and does not ask again", async () => {
    const before = github.requests.length;
    await expect(
      fetchReleaseDocument({
        channel: 'dev-latest',
        api: github.api,
        retry: QUICK,
      }),
    ).rejects.toThrow(/answered 404/);
    expect(github.requests.length - before).toBe(1);
  });

  it('fetches and serves only the builds a release lists, not its other files', async () => {
    const script = join(dir, 'install.sh');
    writeFileSync(script, '#!/bin/sh\n');
    publish({ extra: { 'install.sh': script } });

    const release = await stage();

    expect(release.assets.map((a) => a.name)).toEqual([
      'conflux-darwin-arm64',
      'conflux-linux-amd64',
    ]);
    expect(existsSync(join(dir, 'set', 'install.sh'))).toBe(false);
  });

  it('refuses a file that is not what SHA256SUMS lists, before it has its name', async () => {
    const { files } = publish();
    // The document is read first, as it was published; same-length bytes change after.
    const listed = await doc();
    writeFileSync(files['conflux-darwin-arm64'], 'a DARWIN build');

    await expect(
      stageRelease({
        doc: listed,
        channel: 'dev-latest',
        dir: join(dir, 'set'),
        downloads: github.downloads,
      }),
    ).rejects.toThrow(/not the [0-9a-f]{64} the release lists/);
    expect(existsSync(join(dir, 'set', 'conflux-darwin-arm64'))).toBe(false);
  });

  it('refuses a file whose streamed bytes exceed the size the release lists', async () => {
    const { files } = publish();
    const listed = await doc();
    appendFileSync(files['conflux-darwin-arm64'], ' and then some');

    await expect(
      stageRelease({
        doc: listed,
        channel: 'dev-latest',
        dir: join(dir, 'set'),
        downloads: github.downloads,
      }),
    ).rejects.toThrow(ReleaseRefused);
    expect(existsSync(join(dir, 'set', 'conflux-darwin-arm64'))).toBe(false);
  });

  it('treats a zero-byte build asset as not yet uploaded', async () => {
    publish();
    const listed = await doc();
    const zeroed: ReleaseDocument = {
      ...listed,
      assets: listed.assets.map((a) =>
        a.name === 'conflux-darwin-arm64' ? { ...a, size: 0 } : a,
      ),
    };

    await expect(
      stageRelease({
        doc: zeroed,
        channel: 'dev-latest',
        dir: join(dir, 'set'),
        downloads: github.downloads,
      }),
    ).rejects.toThrow(/not all uploaded yet/);
    expect(existsSync(join(dir, 'set'))).toBe(false);
  });

  it('refuses a release that lists an anchoradmin build, without fetching anything', async () => {
    const admin = join(dir, 'admin');
    writeFileSync(admin, 'a realm-root minting tool');
    publish({ extra: { 'anchoradmin-linux-amd64': admin } });

    await expect(stage()).rejects.toThrow(
      new ReleaseRefused('it lists an anchoradmin build'),
    );
    expect(existsSync(join(dir, 'set'))).toBe(false);
  });

  it('answers an unchanged release from its ETag alone', async () => {
    publish();
    const first = await fetchReleaseDocument({
      channel: 'dev-latest',
      api: github.api,
    });
    if (first.status !== 'found') throw new Error('no release');

    await expect(
      fetchReleaseDocument({
        channel: 'dev-latest',
        api: github.api,
        etag: first.etag,
      }),
    ).resolves.toEqual({ status: 'unchanged' });
    expect(github.requests.at(-1)).toBe(
      `GET /repos/veil-net/conflux/releases/tags/dev-latest ${first.etag}`,
    );
  });

  describe('a staged release kept in a writable directory', () => {
    it('is vouched for while GitHub lists the very bytes it holds', async () => {
      publish();
      const release = await stage();

      await expect(
        verifyRelease(join(dir, 'set'), release, await doc()),
      ).resolves.toBe(true);
    });

    it('is read no further once its caller has decided without the hashes', async () => {
      publish();
      const release = await stage();

      const read = await hashRelease(join(dir, 'set'), release);
      const unread = await hashRelease(
        join(dir, 'set'),
        release,
        AbortSignal.abort(),
      );

      expect([...read.values()]).not.toContain(null);
      expect(Object.fromEntries(unread)).toEqual(
        Object.fromEntries([...read.keys()].map((name) => [name, null])),
      );
    });

    it('is not, once its anchord or its anchorctl has been swapped', async () => {
      publish();
      const release = await stage();
      const other = join(dir, 'other');
      writeFileSync(other, '#!/bin/sh\necho -socket\n');

      for (const name of ['anchord', 'anchorctl']) {
        const kept = join(dir, `kept-${name}`);
        copyFileSync(join(dir, 'set', name), kept);
        rmSync(join(dir, 'set', name));
        copyFileSync(other, join(dir, 'set', name));

        await expect(
          verifyRelease(join(dir, 'set'), release, await doc()),
        ).resolves.toBe(false);

        rmSync(join(dir, 'set', name));
        copyFileSync(kept, join(dir, 'set', name));
      }
    });

    it('is not, once a build and its line in release.json have both been swapped', async () => {
      publish();
      const release = await stage();
      const swapped = join(dir, 'swapped');
      writeFileSync(swapped, 'another darwin build');
      copyFileSync(swapped, join(dir, 'set', 'conflux-darwin-arm64'));
      const rewritten: ConfluxRelease = {
        ...release,
        assets: release.assets.map((a) =>
          a.name === 'conflux-darwin-arm64'
            ? { ...a, sha256: sha256Of(swapped) }
            : a,
        ),
      };

      await expect(
        verifyRelease(join(dir, 'set'), rewritten, await doc()),
      ).resolves.toBe(false);
    });

    it('is not, when its release.json leaves out a build GitHub lists', async () => {
      publish();
      const release = await stage();
      const trimmed: ConfluxRelease = {
        ...release,
        assets: release.assets.filter((a) => a.name === 'conflux-linux-amd64'),
      };

      await expect(
        verifyRelease(join(dir, 'set'), trimmed, await doc()),
      ).resolves.toBe(false);
    });

    it('is not, when the release document lists an anchoradmin asset', async () => {
      publish();
      const release = await stage();
      const listed = await doc();
      const poisoned: ReleaseDocument = {
        ...listed,
        assets: [
          ...listed.assets,
          {
            name: 'anchoradmin-linux-amd64',
            size: 123,
            digest: `sha256:${'a'.repeat(64)}`,
            state: 'uploaded',
          },
        ],
      };

      await expect(
        verifyRelease(join(dir, 'set'), release, poisoned),
      ).resolves.toBe(false);
    });

    it('is not, when the release document omits SHA256SUMS', async () => {
      publish();
      const release = await stage();
      writeFileSync(join(dir, 'set', 'SHA256SUMS'), 'tampered\n');
      const listed = await doc();
      const withoutSums: ReleaseDocument = {
        ...listed,
        assets: listed.assets.filter((a) => a.name !== 'SHA256SUMS'),
      };

      await expect(
        verifyRelease(join(dir, 'set'), release, withoutSums),
      ).resolves.toBe(false);
    });

    it('is not, once the channel has moved to another release', async () => {
      publish();
      const release = await stage();
      publish({ id: 2 });

      await expect(
        verifyRelease(join(dir, 'set'), release, await doc()),
      ).resolves.toBe(false);
    });
  });

  describe('a local conflux', () => {
    it('stages one build as the linux build, marked local, and asks it what a fetched one is asked', async () => {
      const pair = fakePair(dir);
      const build = join(dir, 'conflux-ci');
      fakeConfluxBuild(build, { ...pair, commit: 'f00d'.padEnd(40, '0') });

      const release = await stageLocal({ from: build, dir: join(dir, 'set') });

      expect(release).toMatchObject({
        channel: null,
        local: true,
        tag: 'local',
        id: 0,
        commit: 'f00d'.padEnd(40, '0'),
        anchordSha256: sha256Of(pair.anchord),
        anchorctlSha256: sha256Of(pair.anchorctl),
      });
      expect(release.assets).toEqual([
        {
          name: 'conflux-linux-amd64',
          os: 'linux',
          arch: 'amd64',
          bytes: statSync(build).size,
          sha256: sha256Of(build),
        },
      ]);
      // A SHA256SUMS of exactly what is served, for `sha256sum -c`.
      expect(readFileSync(join(dir, 'set', 'SHA256SUMS'), 'utf8')).toBe(
        `${sha256Of(build)}  conflux-linux-amd64\n`,
      );
      expect(readRelease(join(dir, 'set'))).toEqual(release);
    });

    it('stages every build a release directory lists, each held to its line', async () => {
      const pair = fakePair(dir);
      const release = join(dir, 'dist');
      mkdirSync(release);
      fakeConfluxBuild(join(release, 'conflux-linux-amd64'), pair);
      writeFileSync(join(release, 'conflux-windows-amd64.exe'), 'a windows');
      writeFileSync(join(release, 'notes.txt'), 'not a build');
      withSums(release, {
        'conflux-linux-amd64': join(release, 'conflux-linux-amd64'),
        'conflux-windows-amd64.exe': join(release, 'conflux-windows-amd64.exe'),
        'notes.txt': join(release, 'notes.txt'),
      });

      const staged = await stageLocal({ from: release, dir: join(dir, 'set') });

      expect(staged.assets.map((a) => [a.name, a.os, a.arch])).toEqual([
        ['conflux-linux-amd64', 'linux', 'amd64'],
        ['conflux-windows-amd64.exe', 'windows', 'amd64'],
      ]);
      expect(existsSync(join(dir, 'set', 'notes.txt'))).toBe(false);

      appendFileSync(join(release, 'conflux-windows-amd64.exe'), ' changed');
      await expect(
        stageLocal({ from: release, dir: join(dir, 'again') }),
      ).rejects.toThrow(/conflux-windows-amd64.exe is [0-9a-f]{64}, not the/);
    });

    it('refuses a directory with no SHA256SUMS, or an anchoradmin in it', async () => {
      const release = join(dir, 'dist');
      mkdirSync(release);
      fakeConfluxBuild(join(release, 'conflux-linux-amd64'), fakePair(dir));

      await expect(
        stageLocal({ from: release, dir: join(dir, 'set') }),
      ).rejects.toThrow(/it has no SHA256SUMS/);

      writeFileSync(join(release, 'anchoradmin'), 'a realm-root minting tool');
      await expect(
        stageLocal({ from: release, dir: join(dir, 'set') }),
      ).rejects.toThrow(new ReleaseRefused('it holds an anchoradmin build'));
    });

    // conflux runs its pair from memory and writes it nowhere (1.2.0), so the
    // pair is cut out of the build: the real one, as CI builds it.
    it('stages a real conflux, its pair cut out byte for byte', async () => {
      const release = await stageLocal({
        from: givenConflux(),
        dir: join(dir, 'set'),
      });

      for (const name of ['anchord', 'anchorctl']) {
        expect(sha256Of(join(dir, 'set', name))).toBe(
          sha256Of(join(PINNED_BIN, `${name}-linux-amd64`)),
        );
      }
      expect(release.anchordSha256).toBe(
        sha256Of(join(PINNED_BIN, 'anchord-linux-amd64')),
      );
    });

    it('refuses a build that does not carry the anchord it declares', async () => {
      const declared = fakePair(mkdtempSync(join(dir, 'a-')), { mark: 'a' });
      const carried = fakePair(mkdtempSync(join(dir, 'b-')), { mark: 'b' });
      const build = join(dir, 'conflux-swapped');
      fakeConfluxBuild(build, declared);
      const bytes = readFileSync(build);
      const at = bytes.indexOf(readFileSync(declared.anchord));
      readFileSync(carried.anchord).copy(bytes, at);
      writeFileSync(build, bytes);

      await expect(
        stageLocal({ from: build, dir: join(dir, 'set') }),
      ).rejects.toThrow(
        new ReleaseRefused(
          `it carries 0 anchord matching the ${sha256Of(declared.anchord)} it declares, not one`,
        ),
      );
      expect(readRelease(join(dir, 'set'))).toBeNull();
    });

    it('refuses a build whose anchorctl can mint a realm root', async () => {
      const build = join(dir, 'conflux-open');
      fakeConfluxBuild(build, fakePair(dir, { lockdown: false }));

      await expect(
        stageLocal({ from: build, dir: join(dir, 'set') }),
      ).rejects.toThrow(/its anchorctl is not the lockdown build/);
      expect(readRelease(join(dir, 'set'))).toBeNull();
    });

    describe('a build that never ran', () => {
      /** `build`, killed outright when asked `word`, as a host that stops it would. */
      const killedOn = (build: string, word: string) => {
        const bytes = readFileSync(build);
        const after = bytes.indexOf('\n') + 1;
        writeFileSync(
          build,
          Buffer.concat([
            bytes.subarray(0, after),
            Buffer.from(`[ "\${1:-}" = ${word} ] && kill -KILL $$\n`),
            bytes.subarray(after),
          ]),
        );
      };

      // Ending with no exit status says something about this host for now, not
      // about the release: a plain error, asked again at the next check.
      it.each([
        ['asked for anchorctl root', 'anchorctl', /^its build did not run: /],
        ['asked its version', 'version', /^its build did not run: /],
      ])('refuses nothing when it is killed %s', async (_, word, message) => {
        const build = join(dir, 'conflux-killed');
        fakeConfluxBuild(build, fakePair(dir));
        killedOn(build, word);

        const failure = stageLocal({ from: build, dir: join(dir, 'set') });

        await expect(failure).rejects.toThrow(message);
        await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
        expect(readRelease(join(dir, 'set'))).toBeNull();
      });

      it('refuses nothing when its anchord is killed asked for -h', async () => {
        const pair = fakePair(dir);
        // ud2 where its code begins: SIGILL, before it writes a byte.
        const anchord = readFileSync(pair.anchord);
        anchord.set([0x0f, 0x0b], 120);
        writeFileSync(pair.anchord, anchord);
        const build = join(dir, 'conflux-illegal');
        fakeConfluxBuild(build, pair);

        const failure = stageLocal({ from: build, dir: join(dir, 'set') });

        await expect(failure).rejects.toThrow(/^its anchord did not run: /);
        await expect(failure).rejects.not.toBeInstanceOf(ReleaseRefused);
      });
    });
  });

  describe('a file written whole', () => {
    it('is written afresh over a .tmp a crash left, never through it', () => {
      const file = join(dir, 'current');
      const elsewhere = join(dir, 'elsewhere');
      writeFileSync(elsewhere, 'not this file');
      symlinkSync(elsewhere, `${file}.tmp`);

      writeWhole(file, 'written\n');

      expect(readFileSync(elsewhere, 'utf8')).toBe('not this file');
      expect(lstatSync(file).isFile()).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe('written\n');
      expect(existsSync(`${file}.tmp`)).toBe(false);
    });

    it('never writes through a link put at its .tmp once a leftover is removed', () => {
      const file = join(dir, 'token');
      const elsewhere = join(dir, 'elsewhere');
      writeFileSync(elsewhere, 'not this file');
      // Planted in the moment between the leftover's removal and the write.
      const remove = fs.rmSync;
      jest.spyOn(fs, 'rmSync').mockImplementationOnce((path, options) => {
        remove(path, options);
        symlinkSync(elsewhere, `${file}.tmp`);
      });

      try {
        expect(() => writeWhole(file, 'secret\n', 0o600)).toThrow(/EEXIST/);
      } finally {
        jest.restoreAllMocks();
      }

      expect(readFileSync(elsewhere, 'utf8')).toBe('not this file');
      expect(existsSync(file)).toBe(false);
      expect(() => lstatSync(`${file}.tmp`)).toThrow(/ENOENT/);
    });

    it('leaves no .tmp behind when it cannot be put in place', () => {
      // A directory holds the name, so the rename fails after the write.
      const file = join(dir, 'nodes.tokens');
      mkdirSync(join(file, 'held'), { recursive: true });

      expect(() => writeWhole(file, 'every node’s secret\n', 0o600)).toThrow();

      expect(existsSync(`${file}.tmp`)).toBe(false);
    });

    it('has the mode it is written with, whatever a leftover .tmp had', () => {
      const file = join(dir, 'refused.json');
      writeFileSync(`${file}.tmp`, '[1', { mode: 0o600 });

      writeWhole(file, '[1]\n', 0o644);

      expect(statSync(file).mode & 0o777).toBe(0o644);
      expect(readFileSync(file, 'utf8')).toBe('[1]\n');
    });
  });

  it('reads nothing from a directory a crash left without release.json', () => {
    writeFileSync(join(dir, 'anchord'), readFileSync(__filename));

    expect(readRelease(dir)).toBeNull();
  });

  it('reads nothing from a release.json that does not parse, or from no directory', async () => {
    publish();
    await stage();
    writeFileSync(join(dir, 'set', 'release.json'), '{"assets": [');

    expect(readRelease(join(dir, 'set'))).toBeNull();
    expect(readRelease(join(dir, 'set', 'anchord'))).toBeNull();
    expect(readRelease(join(dir, 'missing'))).toBeNull();
  });

  it('reads nothing from a release whose anchorctl is gone', async () => {
    publish();
    await stage();
    rmSync(join(dir, 'set', 'anchorctl'));

    expect(readRelease(join(dir, 'set'))).toBeNull();
  });

  it('refuses outright a directory holding an anchoradmin build', async () => {
    publish();
    await stage();
    writeFileSync(join(dir, 'set', 'anchoradmin'), 'a realm-root minting tool');

    expect(() => readRelease(join(dir, 'set'))).toThrow(/anchoradmin/);
  });
});
