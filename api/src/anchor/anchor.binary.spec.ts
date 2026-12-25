import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  fetchReleaseDocument,
  RETRY,
  stageLocal,
  stageRelease,
} from '../conflux/conflux.release';
import {
  confluxStandIn,
  fakeConfluxBuild,
  fakePair,
  withSums,
} from '../testing/conflux.fake';
import { AnchorBinary } from './anchor.binary';
import { loadAnchorConfig, type AnchorConfig } from './anchor.config';

/**
 * What a boot runs: the image's release, or a newer one kept in the state volume
 * that GitHub still vouches for, and never one it does not. traveller's
 * anchor.binary.spec.ts covers the same.
 */
/**
 * Settles once `test` holds, asked again every few milliseconds; throws if it
 * has not in four seconds, so a spec waiting on it fails, and lets go of what
 * it holds, inside Jest's five.
 */
async function until(test: () => boolean): Promise<void> {
  const by = Date.now() + 4_000;
  while (!test()) {
    if (Date.now() > by) throw new Error('what was waited for never held');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('AnchorBinary', () => {
  let dir: string;
  let github: Awaited<ReturnType<typeof confluxStandIn>>;
  let config: AnchorConfig;

  /** Publishes release `id` and stages it into `into`, as the image or the updater would. */
  const release = async (id: number, publishedAt: string, into: string) => {
    const pair = fakePair(mkdtempSync(join(dir, 'pair-')));
    const build = join(dir, `build-${id}`);
    fakeConfluxBuild(build, pair);
    github.publish({
      tag: 'dev-latest',
      id,
      commit: `${id}`.padEnd(40, '0'),
      publishedAt,
      files: withSums(mkdtempSync(join(dir, 'sums-')), {
        'conflux-linux-amd64': build,
      }),
    });
    const fetched = await fetchReleaseDocument({
      channel: 'dev-latest',
      api: github.api,
    });
    if (fetched.status !== 'found') throw new Error('no release');

    return stageRelease({
      doc: fetched.doc,
      channel: 'dev-latest',
      dir: into,
      downloads: github.downloads,
    });
  };

  const keep = (set: string) =>
    writeFileSync(join(config.confluxDir, 'current'), `${set}\n`);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'anchor-binary-'));
    github = await confluxStandIn();
    config = {
      ...loadAnchorConfig({}),
      confluxChannel: 'dev-latest',
      confluxSeedDir: join(dir, 'seed'),
      confluxDir: join(dir, 'state'),
      confluxApi: github.api,
      confluxDownloads: github.downloads,
      confluxRetry: { attempts: 2, baseMs: 1 },
    };
    mkdirSync(config.confluxDir);
  });

  afterEach(async () => {
    await github.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('runs the configured anchord, and serves nothing, without a channel', async () => {
    const binary = await AnchorBinary.resolve({
      ...config,
      confluxChannel: null,
      binary: '/srv/bin/anchord',
    });

    expect(binary.live).toBeNull();
    expect(binary.path()).toBe('/srv/bin/anchord');
    expect(binary.status).toMatchObject({ channel: null, updates: false });
  });

  it('runs the image’s release when nothing newer is kept', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);

    const binary = await AnchorBinary.resolve(config);

    expect(binary.live?.source).toBe('image');
    expect(binary.path()).toBe(join(config.confluxSeedDir, 'anchord'));
    expect(binary.status).toMatchObject({
      channel: 'dev-latest',
      source: 'image',
      updates: true,
    });
  });

  it('runs a newer kept release that GitHub still lists byte for byte', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);

    const binary = await AnchorBinary.resolve(config);

    expect(binary.live).toMatchObject({ source: 'update', dir: set });
    expect(binary.path()).toBe(join(set, 'anchord'));
    // The answer that vouched for it, for the updater's first check to send.
    expect(binary.etag).toBe('"2"');
  });

  it('asks GitHub nothing with updates off, and runs the image’s', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    const asked = github.requests.length;

    const binary = await AnchorBinary.resolve({
      ...config,
      confluxUpdates: false,
    });

    expect(binary.live?.source).toBe('image');
    expect(binary.status.updates).toBe(false);
    expect(github.requests.length).toBe(asked);
  });

  it('runs a local conflux the image was given, and asks GitHub nothing', async () => {
    const build = join(dir, 'conflux-ci');
    fakeConfluxBuild(build, fakePair(mkdtempSync(join(dir, 'pair-'))));
    await stageLocal({ from: build, dir: config.confluxSeedDir });

    const binary = await AnchorBinary.resolve({
      ...config,
      confluxChannel: 'local',
    });

    expect(binary.live).toMatchObject({ source: 'local' });
    expect(binary.path()).toBe(join(config.confluxSeedDir, 'anchord'));
    expect(binary.status).toMatchObject({
      channel: null,
      source: 'local',
      tag: 'local',
      updates: false,
    });
    expect(github.requests).toEqual([]);

    // And a channel's image is not a local one, nor the other way round.
    await expect(AnchorBinary.resolve(config)).rejects.toThrow(
      /built for another channel/,
    );
  });

  it('runs the image’s instead of a kept release whose anchord was swapped', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    rmSync(join(set, 'anchord'));
    writeFileSync(join(set, 'anchord'), '#!/bin/sh\necho planted\n');

    const binary = await AnchorBinary.resolve(config);

    expect(binary.live?.source).toBe('image');
  });

  it('stops reading a kept release once GitHub has listed another', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    // GitHub lists a newer one now: the kept release is not run, and nothing
    // it hashes is wanted.
    await release(3, '2026-11-03T00:00:00Z', join(dir, 'unkept'));
    // Its anchorctl a pipe that never ends, held open for writing here: its
    // reader is open for as long as it goes on reading.
    const pipe = join(set, 'anchorctl');
    rmSync(pipe);
    execFileSync('mkfifo', [pipe]);
    const writer = openSync(pipe, 'r+');
    const path = realpathSync(pipe);
    const readers = () =>
      readdirSync('/proc/self/fd').filter((fd) => {
        try {
          const target = readlinkSync(join('/proc/self/fd', fd));
          return target === path || target === `${path} (deleted)`;
        } catch {
          return false;
        }
      }).length - 1;
    try {
      // GitHub answers once the pipe is being read, which it must be by then.
      const read = until(() => readers() === 1);
      github.answerAfter(read);

      const binary = await AnchorBinary.resolve(config);

      await read;
      expect(binary.live?.source).toBe('image');
      // A byte ends the read under way; a reader that went on would wait for
      // the next one, holding the pipe open.
      writeSync(writer, 'x');
      await until(() => readers() <= 0);
    } finally {
      closeSync(writer);
    }
  });

  it('runs the image’s when GitHub cannot be asked', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    await github.close();

    const binary = await AnchorBinary.resolve(config);

    expect(binary.live?.source).toBe('image');
  });

  it('runs the image’s at once when GitHub refuses the connection: nothing to wait for', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);

    // Where nothing listens: a stand-in closed before anything asked it. Not
    // the one the releases came from, closed: a connection kept alive to it is
    // reset, which is no answer, and asked again.
    const gone = await confluxStandIn();
    await gone.close();

    // The policy every fetch from GitHub runs under, which asks a 5xx again
    // over half a minute: a deployment with no way out does not spend the
    // boot's ten seconds on it, but asks once.
    const fetches = jest.spyOn(globalThis, 'fetch');
    try {
      const binary = await AnchorBinary.resolve({
        ...config,
        confluxApi: gone.api,
        confluxRetry: RETRY,
      });

      expect(binary.live?.source).toBe('image');
      expect(fetches).toHaveBeenCalledTimes(1);
      expect(binary.etag).toBeNull();
    } finally {
      fetches.mockRestore();
    }
  }, 20_000);

  it('runs the image’s when what is kept does not read: a torn release.json, or `current` not a file', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    writeFileSync(join(set, 'release.json'), '{"assets": [');

    await expect(AnchorBinary.resolve(config)).resolves.toMatchObject({
      live: { source: 'image' },
    });

    rmSync(join(config.confluxDir, 'current'), { force: true });
    mkdirSync(join(config.confluxDir, 'current'));
    await expect(AnchorBinary.resolve(config)).resolves.toMatchObject({
      live: { source: 'image' },
    });
  });

  it('refuses to boot with an anchoradmin build in the image’s release or a kept one', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    writeFileSync(join(set, 'anchoradmin'), 'a realm-root minting tool');

    await expect(AnchorBinary.resolve(config)).rejects.toThrow(/anchoradmin/);

    rmSync(join(set, 'anchoradmin'));
    writeFileSync(
      join(config.confluxSeedDir, 'anchoradmin-linux-amd64'),
      'a realm-root minting tool',
    );
    await expect(AnchorBinary.resolve(config)).rejects.toThrow(/anchoradmin/);
  });

  it('runs a release on trial in the signer alone, and serves and keeps only the live one', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const binary = await AnchorBinary.resolve(config);
    const set = join(config.confluxDir, 'dev-latest-2');
    const fetched = await release(2, '2026-11-02T00:00:00Z', set);

    binary.try({ dir: set, release: fetched, source: 'update' });

    expect(binary.path()).toBe(join(set, 'anchord'));
    // The admin nodes' daemons never run one on trial.
    expect(binary.liveAnchord.path()).toBe(
      join(config.confluxSeedDir, 'anchord'),
    );
    expect(binary.live?.release.id).toBe(1);
    expect(binary.status.tag).toBe('dev-latest');
    expect(binary.status.source).toBe('image');
    expect(existsSync(join(config.confluxDir, 'current'))).toBe(false);

    binary.endTrial();
    expect(binary.path()).toBe(join(config.confluxSeedDir, 'anchord'));
  });

  it('never follows `current` outside the state directory', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const elsewhere = join(dir, 'elsewhere');
    await release(2, '2026-11-02T00:00:00Z', elsewhere);
    keep(elsewhere);

    const binary = await AnchorBinary.resolve(config);

    expect(binary.live?.source).toBe('image');
  });

  it('refuses to boot without the image’s release, or with another channel’s', async () => {
    await expect(AnchorBinary.resolve(config)).rejects.toThrow(
      /holds no conflux release/,
    );

    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    await expect(
      AnchorBinary.resolve({ ...config, confluxChannel: 'latest' }),
    ).rejects.toThrow(/built for another channel/);
    await expect(
      AnchorBinary.resolve({ ...config, confluxChannel: 'local' }),
    ).rejects.toThrow(/built for another channel/);
  });

  it('keeps a fetched release for the next boot', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const binary = await AnchorBinary.resolve(config);
    const set = join(config.confluxDir, 'dev-latest-2');
    const fetched = await release(2, '2026-11-02T00:00:00Z', set);

    binary.use({ dir: set, release: fetched, source: 'update' });
    expect(binary.liveAnchord.path()).toBe(join(set, 'anchord'));
    await expect(AnchorBinary.resolve(config)).resolves.toMatchObject({
      live: { dir: set },
    });
  });

  it('compares publishedAt chronologically with Date.parse and rejects NaN timestamps', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    // Rewrite seeded release.json with a timezone offset that is
    // lexicographically greater than "2026-11-01T01:00:00Z" even though
    // chronologically it is 1h earlier (00:00Z).
    const seededMeta = JSON.parse(
      readFileSync(join(config.confluxSeedDir, 'release.json'), 'utf8'),
    ) as Record<string, unknown>;
    seededMeta.publishedAt = '2026-11-01T02:00:00+02:00';
    writeFileSync(
      join(config.confluxSeedDir, 'release.json'),
      JSON.stringify(seededMeta),
    );
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-01T01:00:00Z', set);
    keep(set);

    const binary = await AnchorBinary.resolve(config);
    expect(binary.live).toMatchObject({ source: 'update', dir: set });

    // Unparseable timestamp must not be accepted as newer.
    const meta = JSON.parse(
      readFileSync(join(set, 'release.json'), 'utf8'),
    ) as Record<string, unknown>;
    meta.publishedAt = 'not-a-timestamp';
    writeFileSync(join(set, 'release.json'), JSON.stringify(meta));
    const rejected = await AnchorBinary.resolve(config);
    expect(rejected.live?.source).toBe('image');
  });

  it('sweeps orphaned release directories at boot while keeping refused.json and the vouched release', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const orphan = join(config.confluxDir, 'dev-latest-99');
    mkdirSync(orphan);
    writeFileSync(join(orphan, 'stale'), 'x');
    writeFileSync(
      join(config.confluxDir, 'refused.json'),
      JSON.stringify({ ids: [99], last: null }),
    );
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);

    const binary = await AnchorBinary.resolve(config);
    expect(binary.live?.dir).toBe(set);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(join(config.confluxDir, 'refused.json'))).toBe(true);
    expect(existsSync(set)).toBe(true);

    // When booting the image's release, unvouched kept dirs are swept too.
    const unvouched = join(config.confluxDir, 'dev-latest-3');
    mkdirSync(unvouched);
    rmSync(join(config.confluxDir, 'current'));
    const fallback = await AnchorBinary.resolve(config);
    expect(fallback.live?.source).toBe('image');
    expect(existsSync(unvouched)).toBe(false);
    expect(existsSync(set)).toBe(false);
    expect(existsSync(join(config.confluxDir, 'refused.json'))).toBe(true);
  });

  it('skips a kept release listed in refused.json and surfaces a valid last refusal', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const set = join(config.confluxDir, 'dev-latest-2');
    await release(2, '2026-11-02T00:00:00Z', set);
    keep(set);
    const last = {
      tag: 'dev-latest',
      commit: '2'.padEnd(40, '0'),
      reason: 'its anchord is pinned elsewhere',
      at: '2026-11-02T01:00:00.000Z',
    };
    writeFileSync(
      join(config.confluxDir, 'refused.json'),
      JSON.stringify({ ids: [2], last }),
    );

    const binary = await AnchorBinary.resolve(config);
    expect(binary.live?.source).toBe('image');
    expect(binary.status.refused).toEqual(last);

    // Malformed last refusal is ignored without crashing.
    writeFileSync(
      join(config.confluxDir, 'refused.json'),
      JSON.stringify({ ids: [2], last: { tag: 123 } }),
    );
    const badLast = await AnchorBinary.resolve(config);
    expect(badLast.status.refused).toBeNull();
  });

  it('keeps a proven release live even if writing current fails, surfaces it in status.lastError, and retries via keep()', async () => {
    await release(1, '2026-11-01T00:00:00Z', config.confluxSeedDir);
    const binary = await AnchorBinary.resolve(config);
    const set = join(config.confluxDir, 'dev-latest-2');
    const fetched = await release(2, '2026-11-02T00:00:00Z', set);

    // Block writing `current` with a directory.
    mkdirSync(join(config.confluxDir, 'current'));

    expect(() =>
      binary.use({ dir: set, release: fetched, source: 'update' }),
    ).not.toThrow();
    expect(binary.live).toMatchObject({ dir: set, source: 'update' });
    expect(binary.liveAnchord.path()).toBe(join(set, 'anchord'));
    expect(binary.status.lastError).toMatch(
      /could not be kept for the next boot/,
    );

    // Clear the obstacle and retry.
    rmSync(join(config.confluxDir, 'current'), { recursive: true });
    binary.keep();
    expect(binary.status.lastError).toBeNull();
    await expect(AnchorBinary.resolve(config)).resolves.toMatchObject({
      live: { dir: set },
    });
  });
});

describe('loadAnchorConfig, for conflux', () => {
  it('runs no conflux, and asks nothing, when the image names no channel', () => {
    expect(loadAnchorConfig({})).toMatchObject({
      confluxChannel: null,
      confluxUpdates: true,
      confluxSeedDir: '/opt/conflux',
      confluxDir: '/var/lib/conflux',
    });
  });

  it('takes a channel, local, and the off switch', () => {
    expect(
      loadAnchorConfig({
        CONFLUX_CHANNEL: 'latest',
        GUARDIAN_CONFLUX_UPDATES: 'off',
      }),
    ).toMatchObject({ confluxChannel: 'latest', confluxUpdates: false });
    expect(loadAnchorConfig({ CONFLUX_CHANNEL: 'local' }).confluxChannel).toBe(
      'local',
    );
  });

  it('refuses another channel, a typo in the switch, and an anchord named beside a channel', () => {
    expect(() => loadAnchorConfig({ CONFLUX_CHANNEL: 'stable' })).toThrow(
      /latest, dev-latest or local/,
    );
    expect(() =>
      loadAnchorConfig({ GUARDIAN_CONFLUX_UPDATES: 'false' }),
    ).toThrow(/wants on or off/);
    expect(() =>
      loadAnchorConfig({
        CONFLUX_CHANNEL: 'dev-latest',
        ANCHORD_BIN: '/usr/local/bin/anchord',
      }),
    ).toThrow(/Remove ANCHORD_BIN/);
  });
});
