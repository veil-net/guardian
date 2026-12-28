import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Subject } from 'rxjs';

import { AnchorBinary } from '../anchor/anchor.binary';
import { loadAnchorConfig, type AnchorConfig } from '../anchor/anchor.config';
import type { AnchorDaemon } from '../anchor/anchor.daemon';
import type { GuardianService } from '../guardian/guardian.service';
import {
  confluxStandIn,
  fakeConfluxBuild,
  fakePair,
  withSums,
} from '../testing/conflux.fake';
import { ConfluxPin, PinRefused, type Tree } from './conflux.pin';
import { fetchReleaseDocument, stageRelease } from './conflux.release';
import { ConfluxUpdater } from './conflux.updater';

const PIN = `realm${'a'.repeat(52)}`;
const ELSEWHERE = `realm${'b'.repeat(52)}`;
const TREE: Tree = {
  genesis: 'ab',
  chain: Buffer.from('chain'),
  rootSeed: Buffer.from('seed'),
  severedAt: null,
};

/**
 * The updater against a stand-in GitHub, with the signer and the pin stood in
 * for: what is under test is the order of things (stage, restart, prove, keep or
 * go back, refuse), with the real staging and the real `AnchorBinary`.
 * conflux.pin.spec.ts proves a pin against a real anchord, and traveller's
 * release/release.updater.spec.ts covers the same order, for anchor's release.
 */
describe('ConfluxUpdater', () => {
  let dir: string;
  let github: Awaited<ReturnType<typeof confluxStandIn>>;
  let config: AnchorConfig;
  let binary: AnchorBinary;
  let updater: ConfluxUpdater;
  let daemon: {
    generation: number;
    recycles: number;
    running: string;
    /** The release served at each restart. */
    shelf: number[];
    /** Whether a restarted daemon stays silent, as one that never listens. */
    silent: boolean;
    /**
     * The restarts (1 for the first) that a spawn begun before them comes up
     * ahead of, on the anchord it read then: the one running before.
     */
    late: Set<number>;
    /** Run at each restart, as it is asked for: the API stopping then, say. */
    onRecycle: () => void;
  };
  let started$: Subject<number>;
  /** Which anchords prove pinned to this guardian's genesis; any other is refused. */
  let pinned: Set<string>;
  let tree: Tree | null;
  let prove: jest.Mock;
  /** What `pinOf` says has been proven: null, unless a spec says otherwise. */
  let proven: string | null;
  let pin: ConfluxPin;
  let release = 0;

  /** A build of its own: `fresh` gives it an anchord with bytes no other has. */
  const build = (fresh: boolean): string => {
    const pair = fakePair(mkdtempSync(join(dir, 'pair-')), {
      mark: `${release}`,
    });
    if (!fresh) copyFileSync(join(dir, 'base-anchord'), pair.anchord);
    const path = join(dir, `build-${release}`);
    fakeConfluxBuild(path, pair);

    return path;
  };

  const publish = (path: string) => {
    release += 1;
    github.publish({
      tag: 'dev-latest',
      id: release,
      commit: `${release}`.padEnd(40, '0'),
      publishedAt: `2026-11-0${release}T00:00:00Z`,
      files: withSums(mkdtempSync(join(dir, 'sums-')), {
        'conflux-linux-amd64': path,
      }),
    });
  };

  // The same config object unless something is overridden, so a test can move
  // the download base under a running updater.
  const make = (
    overrides?: Partial<AnchorConfig>,
    guardian: Partial<GuardianService> = { ready: () => Promise.resolve() },
  ) =>
    new ConfluxUpdater(
      overrides ? { ...config, ...overrides } : config,
      binary,
      {
        get generation() {
          return daemon.generation;
        },
        started$,
        runs: (path: string) => daemon.running === path,
        recycle: (generation: number) => {
          if (generation !== daemon.generation) return;
          daemon.recycles += 1;
          daemon.shelf.push(binary.live!.release.id);
          daemon.onRecycle();
          if (daemon.late.has(daemon.recycles)) {
            setImmediate(() => {
              daemon.generation += 1;
              started$.next(daemon.generation);
            });
          }
          // The next spawn reads the binary then, as AnchorDaemon does.
          setImmediate(() => {
            daemon.running = binary.path();
            if (daemon.silent) return;
            daemon.generation += 1;
            started$.next(daemon.generation);
          });
        },
      } as unknown as AnchorDaemon,
      pin,
      guardian as GuardianService,
    );

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'conflux-updater-'));
    github = await confluxStandIn();
    release = 0;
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

    // The image's release, whose anchord every `fresh: false` build shares.
    const base = fakePair(mkdtempSync(join(dir, 'pair-')));
    copyFileSync(base.anchord, join(dir, 'base-anchord'));
    publish(build(false));
    const fetched = await fetchReleaseDocument({
      channel: 'dev-latest',
      api: github.api,
    });
    if (fetched.status !== 'found') throw new Error('no release');
    await stageRelease({
      doc: fetched.doc,
      channel: 'dev-latest',
      dir: config.confluxSeedDir,
      downloads: github.downloads,
    });

    binary = await AnchorBinary.resolve(config);
    pinned = new Set([binary.path()]);
    tree = TREE;
    started$ = new Subject<number>();
    daemon = {
      generation: 1,
      recycles: 0,
      running: binary.path(),
      shelf: [],
      silent: false,
      late: new Set(),
      onRecycle: () => undefined,
    };
    prove = jest.fn(() =>
      pinned.has(daemon.running)
        ? Promise.resolve(PIN)
        : Promise.reject(
            new PinRefused(
              `its anchord is pinned to ${ELSEWHERE}, and this guardian's ` +
                `realm descends from ${PIN}`,
            ),
          ),
    );
    proven = null;
    pin = {
      tree: () => Promise.resolve(tree),
      prove,
      pinOf: () => proven,
    } as unknown as ConfluxPin;

    updater = make();
  });

  afterEach(async () => {
    updater.onModuleDestroy();
    await github.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('changes nothing while the channel holds the live release', async () => {
    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: false });
    expect(result.status.checkedAt).not.toBeNull();
    expect(daemon.recycles).toBe(0);
  });

  it('asks again with the ETag it was given, and is answered with a 304', async () => {
    await updater.update();
    await updater.update();

    expect(
      github.requests.filter((r) => r.includes('/releases/tags/')).at(-1),
    ).toMatch(/^GET \S+ "1"$/);
  });

  it('asks first with the ETag that vouched for the kept release it booted on', async () => {
    publish(build(false));
    const fetched = await fetchReleaseDocument({
      channel: 'dev-latest',
      api: github.api,
    });
    if (fetched.status !== 'found') throw new Error('no release');
    const set = join(config.confluxDir, 'dev-latest-2');
    await stageRelease({
      doc: fetched.doc,
      channel: 'dev-latest',
      dir: set,
      downloads: github.downloads,
    });
    writeFileSync(join(config.confluxDir, 'current'), `${set}\n`);
    binary = await AnchorBinary.resolve(config);
    updater.onModuleDestroy();
    updater = make();
    const asked = github.requests.length;

    await updater.update();

    expect(binary.live?.release.id).toBe(2);
    expect(
      github.requests.slice(asked).filter((r) => r.includes('/releases/tags/')),
    ).toEqual([expect.stringMatching(/^GET \S+ "2"$/)]);
    expect(daemon.recycles).toBe(0);
  });

  it('moves what is served alone onto a release whose anchord is the one running', async () => {
    publish(build(false));

    const result = await updater.update();

    expect(result).toMatchObject({ changed: true, anchordRestarted: false });
    expect(binary.live).toMatchObject({ source: 'update', release: { id: 2 } });
    expect(daemon.recycles).toBe(0);
    expect(
      readFileSync(join(config.confluxDir, 'current'), 'utf8').trim(),
    ).toBe(binary.live!.dir);
  });

  it('restarts the signer onto a new anchord, and keeps the release once it has proved its pin', async () => {
    publish(build(true));
    const next = join(config.confluxDir, 'dev-latest-2', 'anchord');
    pinned.add(next);
    const moved = new Subject<void>();
    binary.changed$.subscribe(() => moved.next());

    const result = await updater.update();

    expect(result).toMatchObject({ changed: true, anchordRestarted: true });
    expect(daemon.recycles).toBe(1);
    expect(daemon.running).toBe(next);
    // On trial, the live release was still served; it moved once proven.
    expect(daemon.shelf).toEqual([1]);
    expect(binary.live?.release.id).toBe(2);
    expect(binary.liveAnchord.path()).toBe(next);
    expect(prove).toHaveBeenLastCalledWith(
      TREE,
      binary.live!.release.anchordSha256,
    );
    expect(result.status.updatedAt).not.toBeNull();
  });

  it('goes back to the anchord before when the new one is pinned elsewhere, and refuses it', async () => {
    const before = binary.path();
    publish(build(true));

    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: true });
    expect(daemon.recycles).toBe(2);
    expect(daemon.running).toBe(before);
    expect(binary.live?.release.id).toBe(1);
    expect(result.status.refused).toMatchObject({
      tag: 'dev-latest',
      reason: `its anchord is pinned to ${ELSEWHERE}, and this guardian's realm descends from ${PIN}`,
    });
    expect(result.status.tag).toBe('dev-latest');
    expect(result.status.updatedAt).toBeNull();
    // Nothing of the refused release is left, and `current` never named it.
    expect(readdirSync(config.confluxDir)).toEqual(['refused.json']);
  });

  it('takes no start of the anchord before for the trial of a new one', async () => {
    const before = binary.path();
    publish(build(true));
    // A spawn begun before the trial, on the anchord before, comes up first.
    daemon.late.add(1);

    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: true });
    expect(result.status.refused?.reason).toMatch(/is pinned to realmb/);
    expect(binary.live?.release.id).toBe(1);
    expect(daemon.running).toBe(before);
  });

  it('takes no start of the new anchord for the return to the live one', async () => {
    const before = binary.path();
    publish(build(true));
    // Going back, a spawn begun on the new anchord comes up first.
    daemon.late.add(2);

    const result = await updater.update();

    expect(result.status.refused?.reason).toMatch(/is pinned to realmb/);
    expect(daemon.recycles).toBe(2);
    expect(daemon.running).toBe(before);
  });

  it('refuses nothing for a trial that failed with no verdict, and takes the release at the next check', async () => {
    publish(build(true));
    const next = join(config.confluxDir, 'dev-latest-2', 'anchord');
    // The signer comes up on it and then times out once, as under load.
    prove.mockImplementationOnce(() =>
      Promise.reject(new Error('the call timed out after 5000 ms')),
    );
    pinned.add(next);

    const first = await updater.update();
    expect(first).toMatchObject({ changed: false, anchordRestarted: true });
    expect(first.status.refused).toBeNull();
    expect(first.status.lastError).toMatch(
      /could not be adopted \(this guardian's signer could not sign with its anchord\), attempt 1 of 3/,
    );
    expect(binary.live?.release.id).toBe(1);

    const second = await updater.update();
    expect(second).toMatchObject({ changed: true, anchordRestarted: true });
    expect(binary.live?.release.id).toBe(2);
    expect(daemon.running).toBe(next);
  });

  it('refuses a release whose trials keep failing with no verdict', async () => {
    publish(build(true));
    prove.mockImplementation(() =>
      Promise.reject(new Error('the call timed out after 5000 ms')),
    );

    await updater.update();
    await updater.update();
    const third = await updater.update();

    expect(third.status.refused).toMatchObject({
      tag: 'dev-latest',
      reason: "this guardian's signer could not sign with its anchord",
    });
    expect(binary.live?.release.id).toBe(1);
    const asked = github.requests.length;
    await updater.update();
    // Refused: the release is not staged or tried again.
    expect(daemon.recycles).toBe(6);
    expect(github.requests.length).toBeGreaterThan(asked);
  });

  it('does not try a refused release again, even after a restart', async () => {
    publish(build(true));
    await updater.update();
    const asked = github.requests.length;

    const again = make();
    // A fresh process has no ETag, so it reads the document again, and stops there.
    await expect(again.update()).resolves.toMatchObject({ changed: false });
    expect(
      github.requests.slice(asked).every((r) => r.includes('/releases/tags/')),
    ).toBe(true);
    again.onModuleDestroy();
  });

  it('refuses a release that fails a check, and leaves what is live alone', async () => {
    const pair = fakePair(mkdtempSync(join(dir, 'pair-')), { lockdown: false });
    const unlocked = join(dir, 'unlocked');
    fakeConfluxBuild(unlocked, pair);
    publish(unlocked);

    const result = await updater.update();

    expect(result.changed).toBe(false);
    expect(result.status.refused?.reason).toBe(
      'it failed verification: its anchorctl is not the lockdown build (the root command exited 1)',
    );
    expect(binary.live?.release.id).toBe(1);
    expect(daemon.recycles).toBe(0);
    expect(existsSync(join(config.confluxDir, 'dev-latest-2'))).toBe(false);
  });

  it('refuses nothing for a release still being uploaded, and takes it once it is whole', async () => {
    const path = build(false);
    release += 1;
    const whole = {
      tag: 'dev-latest',
      id: release,
      commit: `${release}`.padEnd(40, '0'),
      publishedAt: `2026-11-0${release}T00:00:00Z`,
      files: withSums(mkdtempSync(join(dir, 'sums-')), {
        'conflux-linux-amd64': path,
      }),
    };
    // Its build is up, and its SHA256SUMS not yet.
    github.publish({ ...whole, files: { 'conflux-linux-amd64': path } });

    const first = await updater.update();

    expect(first).toMatchObject({ changed: false, anchordRestarted: false });
    expect(first.status.refused).toBeNull();
    expect(first.status.lastError).toBe(
      'conflux dev-latest could not be fetched and checked; it will be retried at the next check',
    );
    expect(existsSync(join(config.confluxDir, 'refused.json'))).toBe(false);

    github.publish(whole);
    const second = await updater.update();

    expect(second).toMatchObject({ changed: true, anchordRestarted: false });
    expect(second.status.lastError).toBeNull();
    expect(binary.live?.release.id).toBe(2);
  });

  it('stages nothing from a release document it does not read, and removes nothing outside its own directory', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'kept'), 'a file of its own');
    github.publish({
      tag: 'dev-latest',
      // Joined to CONFLUX_STATE_DIR, this id names `outside`.
      id: '1/../../outside' as unknown as number,
      commit: '2'.padEnd(40, '0'),
      publishedAt: '2026-11-02T00:00:00Z',
      files: withSums(mkdtempSync(join(dir, 'sums-')), {
        'conflux-linux-amd64': build(false),
      }),
    });

    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: false });
    expect(result.status.refused).toBeNull();
    expect(result.status.lastError).toBe(
      'GitHub answered no release this reads for conflux dev-latest; it will be retried at the next check',
    );
    expect(readFileSync(join(outside, 'kept'), 'utf8')).toBe(
      'a file of its own',
    );
    expect(binary.live?.release.id).toBe(1);
  });

  it('refuses nothing when a download fails, and fetches the release afresh at the next check', async () => {
    publish(build(false));
    const downloads = config.confluxDownloads;
    config.confluxDownloads = 'http://127.0.0.1:1/download';

    const failed = await updater.update();

    expect(failed).toMatchObject({ changed: false, anchordRestarted: false });
    expect(failed.status.refused).toBeNull();
    expect(failed.status.lastError).toBe(
      'conflux dev-latest could not be fetched and checked; it will be retried at the next check',
    );
    expect(existsSync(join(config.confluxDir, 'refused.json'))).toBe(false);

    config.confluxDownloads = downloads;
    const again = await updater.update();

    expect(again).toMatchObject({ changed: true, anchordRestarted: false });
    expect(again.status.lastError).toBeNull();
    expect(binary.live?.release.id).toBe(2);
  });

  it('restarts nothing, and refuses nothing, for a new anchord while no realm credential is held', async () => {
    tree = null;
    publish(build(true));

    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: false });
    expect(result.status.refused).toBeNull();
    expect(result.status.lastError).toMatch(/its pin cannot be verified/);
    expect(daemon.recycles).toBe(0);
    expect(readdirSync(config.confluxDir)).toEqual([]);
  });

  it('refuses nothing when the API stops while the signer is coming up on a new anchord', async () => {
    const before = binary.path();
    publish(build(true));
    daemon.silent = true;
    // Stopped once the signer has been asked onto the new anchord, however
    // long staging it took.
    daemon.onRecycle = () => updater.onModuleDestroy();

    const result = await updater.update();

    expect(result).toMatchObject({ changed: false, anchordRestarted: true });
    expect(result.status.refused).toBeNull();
    expect(binary.path()).toBe(before);
    // No going back once stopping: Nest stops the updater before the daemon,
    // and a restart then would end the signer under requests still being
    // served, and could be spawned again before the shutdown stops it.
    expect(daemon.recycles).toBe(1);
    expect(readdirSync(config.confluxDir)).toEqual([]);
  });

  describe('stopped before the signer is asked', () => {
    /** Nothing moved: what runs, what is served, and what a restart boots. */
    const unmoved = (before: string) => {
      expect(daemon.recycles).toBe(0);
      expect(binary.path()).toBe(before);
      expect(binary.live?.release.id).toBe(1);
      expect(existsSync(join(config.confluxDir, 'current'))).toBe(false);
      expect(readdirSync(config.confluxDir)).toEqual([]);
    };

    it('restarts nothing onto a new anchord when the API stops as the realm is read', async () => {
      const before = binary.path();
      publish(build(true));
      pinned.add(join(config.confluxDir, 'dev-latest-2', 'anchord'));
      (pin as { tree: () => Promise<Tree | null> }).tree = () => {
        updater.onModuleDestroy();
        return Promise.resolve(tree);
      };

      const result = await updater.update();

      expect(result).toMatchObject({ changed: false, anchordRestarted: false });
      expect(result.status.refused).toBeNull();
      unmoved(before);
    });

    it('serves nothing new when the API stops while the release is checked', async () => {
      const before = binary.path();
      // Its build waits when staging asks its version, after every download
      // and before staging is done, until the API has been stopped.
      const path = build(false);
      const asked = join(dir, 'asked');
      const go = join(dir, 'go');
      const bytes = readFileSync(path);
      const after = bytes.indexOf('\n') + 1;
      writeFileSync(
        path,
        Buffer.concat([
          bytes.subarray(0, after),
          Buffer.from(
            `[ "\${1:-}" = version ] && { : > '${asked}'; ` +
              `while [ ! -e '${go}' ]; do sleep 0.01; done; }\n`,
          ),
          bytes.subarray(after),
        ]),
      );
      publish(path);

      const pending = updater.update();
      while (!existsSync(asked)) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      updater.onModuleDestroy();
      writeFileSync(go, '');
      const result = await pending;

      expect(result).toMatchObject({ changed: false, anchordRestarted: false });
      unmoved(before);
    });
  });

  it('reports GitHub not answering, and changes nothing', async () => {
    await github.close();

    const result = await updater.update();

    expect(result.changed).toBe(false);
    expect(result.status.lastError).toMatch(/GitHub did not respond/);
  });

  it('reports GitHub answering no release apart from not answering', async () => {
    github.failNext(1, 404);

    const result = await updater.update();

    expect(result.changed).toBe(false);
    expect(result.status.refused).toBeNull();
    expect(result.status.lastError).toMatch(
      /^GitHub answered no release this reads for conflux dev-latest/,
    );
  });

  it('refuses a check where updates are off, the conflux is local, or there is none', () => {
    for (const overrides of [
      { confluxUpdates: false },
      { confluxChannel: 'local' as const },
      { confluxChannel: null },
    ]) {
      const off = make(overrides);
      expect(() => off.update()).toThrow(ConflictException);
    }
  });

  describe('at boot', () => {
    it('proves the release it runs, and asks GitHub nothing with updates off', async () => {
      const off = make({ confluxUpdates: false });
      const asked = github.requests.length;

      await off.onApplicationBootstrap();

      expect(prove).toHaveBeenCalledWith(
        TREE,
        binary.live!.release.anchordSha256,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(github.requests).toHaveLength(asked);
      off.onModuleDestroy();
    });

    it('fails the boot on a release pinned elsewhere, naming both', async () => {
      pinned.clear();
      const off = make({ confluxUpdates: false });

      await expect(off.onApplicationBootstrap()).rejects.toThrow(
        `conflux dev-latest (100000000000, image) cannot run this guardian: ` +
          `its anchord is pinned to ${ELSEWHERE}, and this guardian's realm ` +
          `descends from ${PIN}`,
      );
    });

    /** A boot whose mounted credential the signer has not answered for yet, and its verdict to give. */
    const unchecked = (
      overrides: Partial<AnchorConfig> = { confluxUpdates: false },
    ) => {
      let settle!: () => void;
      const verdict = new Promise<void>((resolve) => (settle = resolve));
      const off = make(overrides, {
        ready: () => Promise.resolve(),
        checking: true,
        settled: () => verdict,
      });
      return { off, settle };
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    it('proves the pin once a credential still being read at boot has its verdict', async () => {
      const { off, settle } = unchecked();

      await expect(off.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(prove).not.toHaveBeenCalled();

      settle();
      await flush();
      expect(prove).toHaveBeenCalledWith(
        TREE,
        binary.live!.release.anchordSha256,
      );
      off.onModuleDestroy();
    });

    it('stops the API on a release found pinned elsewhere then, as the boot would have', async () => {
      pinned.clear();
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const end = jest
        .spyOn(
          ConfluxUpdater.prototype as unknown as { end: () => void },
          'end',
        )
        .mockImplementation(() => undefined);
      const { off, settle } = unchecked();
      await off.onApplicationBootstrap();

      settle();
      await flush();

      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('cannot run this guardian'),
      );
      expect(end).toHaveBeenCalledTimes(1);
      logged.mockRestore();
      end.mockRestore();
      off.onModuleDestroy();
    });

    it('ends as a stop would, and exits on its own if the stop is held open', () => {
      jest.useFakeTimers();
      const kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
      const exit = jest
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      try {
        (updater as unknown as { end: () => void }).end();

        expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM');
        jest.advanceTimersByTime(29_999);
        expect(exit).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(exit).toHaveBeenCalledWith(1);
      } finally {
        kill.mockRestore();
        exit.mockRestore();
        jest.useRealTimers();
      }
    });

    it('proves nothing once the API is stopping, nor what a check has proven since', async () => {
      const stopping = unchecked();
      await stopping.off.onApplicationBootstrap();
      stopping.off.onModuleDestroy();
      stopping.settle();
      await flush();
      expect(prove).not.toHaveBeenCalled();

      proven = PIN;
      const since = unchecked();
      await since.off.onApplicationBootstrap();
      since.settle();
      await flush();
      expect(prove).not.toHaveBeenCalled();
      since.off.onModuleDestroy();
    });

    it('proves it in turn with a check under way', async () => {
      let answer!: () => void;
      github.answerAfter(new Promise<void>((resolve) => (answer = resolve)));
      const { off, settle } = unchecked({});
      const asked = github.requests.length;
      await off.onApplicationBootstrap();
      // The boot's first check, asking GitHub, which has not answered.
      while (github.requests.length === asked) await flush();

      settle();
      await flush();
      expect(prove).not.toHaveBeenCalled();

      answer();
      while (prove.mock.calls.length === 0) await flush();
      expect(prove).toHaveBeenCalledWith(
        TREE,
        binary.live!.release.anchordSha256,
      );
      off.onModuleDestroy();
    });

    it('boots without a realm credential, the pin unproven', async () => {
      tree = null;
      const off = make({ confluxUpdates: false });

      await expect(off.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(prove).not.toHaveBeenCalled();
    });

    it('defers without restarting or refusing when notAfter is future and severedAt is past', async () => {
      const older = binary.live!;
      tree = {
        ...TREE,
        notAfter: new Date(Date.now() + 86_400_000),
        severedAt: new Date(Date.now() - 60_000),
      };
      publish(build(true));

      const result = await updater.update();
      expect(result.changed).toBe(false);
      expect(result.anchordRestarted).toBe(false);
      expect(result.status.refused).toBeNull();
      expect(result.status.lastError).toMatch(/severed|expired/);
      expect(prove).not.toHaveBeenCalled();
      expect(binary.live!.release.commit).toBe(older.release.commit);
      expect(daemon.shelf).toEqual([]);
    });

    it('defers without refusing when pin proof fails with anchord 4b7da325 BadRequestException on expired delegation', async () => {
      const older = binary.live!;
      publish(build(true));
      prove.mockRejectedValue(
        new BadRequestException(
          'issuing: credential expired: parent link 0 expired 5 seconds ago',
        ),
      );

      let last = await updater.update();
      for (let i = 0; i < 3; i++) {
        last = await updater.update();
      }
      // Stayed on the older release and did NOT permanently refuse the new one.
      expect(binary.live!.release.commit).toBe(older.release.commit);
      expect(last.status.refused).toBeNull();
    });

    it('does not clear etag, set lastError, or warn when stopped mid-fetch', async () => {
      // Prime the ETag with a first check.
      await updater.update();
      expect((updater as unknown as { etag: string | null }).etag).toBe('"1"');

      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        github.answerAfter(
          new Promise<void>((resolve) => {
            setTimeout(() => {
              updater.onModuleDestroy();
              resolve();
            }, 10);
          }),
        );
        const result = await updater.update();

        expect(result).toMatchObject({
          changed: false,
          anchordRestarted: false,
        });
        expect((updater as unknown as { etag: string | null }).etag).toBe(
          '"1"',
        );
        expect(result.status.lastError).toBeNull();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('lets all five default RETRY attempts complete without ASK_WITHIN_MS aborting attempt 5', async () => {
      jest.useFakeTimers();
      const timeoutSpy = jest
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation((ms: number) => {
          const controller = new AbortController();
          setTimeout(
            () =>
              controller.abort(
                new DOMException(
                  'The operation was aborted due to timeout',
                  'TimeoutError',
                ),
              ),
            ms,
          );
          return controller.signal;
        });
      let attempts = 0;
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation((_url, init) => {
          attempts += 1;
          const attempt = attempts;
          const signal = init?.signal;
          return new Promise<Response>((resolve, reject) => {
            if (signal?.aborted) {
              reject(signal.reason as Error);
              return;
            }
            const onAbort = () => {
              clearTimeout(timer);
              reject(signal!.reason as Error);
            };
            const timer = setTimeout(() => {
              signal?.removeEventListener('abort', onAbort);
              resolve(
                attempt < 5
                  ? new Response(null, {
                      status: 503,
                      statusText: 'Service Unavailable',
                    })
                  : new Response(null, { status: 304 }),
              );
            }, 100);
            signal?.addEventListener('abort', onAbort, { once: true });
          });
        });

      const retryingUpdater = make({ confluxRetry: undefined });
      try {
        const pending = retryingUpdater.update();
        await jest.advanceTimersByTimeAsync(35_000);
        const result = await pending;

        expect(attempts).toBe(5);
        expect(result.status.lastError).toBeNull();
      } finally {
        retryingUpdater.onModuleDestroy();
        fetchSpy.mockRestore();
        timeoutSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });
});
