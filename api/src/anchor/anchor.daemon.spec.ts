import { firstValueFrom } from 'rxjs';
import { ChildProcess } from 'node:child_process';
import { Logger } from '@nestjs/common';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { AnchordSource } from './anchor.binary';
import { loadAnchorConfig } from './anchor.config';
import { AnchorDaemon } from './anchor.daemon';

/**
 * How a stand-in `anchord` behaves: it listens until SIGTERM (`listens`), exits
 * at once (`exits`), stops after SIGTERM only once its goodbye is over, as
 * anchord saying an admin node's goodbye does (`slow`: until the test writes
 * `goodbye` beside its socket), or never stops for one (`stubborn`).
 */
type Behaviour = 'listens' | 'exits' | 'slow' | 'stubborn';

/** What each behaviour does once it has started, beside its socket. */
const behaviours: Record<Behaviour, string> = {
  exits: `process.stderr.write('panic: the last words, with no newline after them');
process.exitCode = 1;`,
  listens: `listen();
process.on('SIGTERM', () => {
  record('terms');
  server.close(() => process.exit(0));
});`,
  slow: `listen();
process.on('SIGTERM', () => {
  record('terms');
  const over = path.join(path.dirname(socket), 'goodbye');
  const saying = setInterval(() => {
    if (!fs.existsSync(over)) return;
    clearInterval(saying);
    server.close(() => process.exit(0));
  }, 10);
});`,
  stubborn: `listen();
process.on('SIGTERM', () => record('terms'));`,
};

/**
 * A stand-in `anchord`: a node script that records each run, and each SIGTERM it
 * receives, beside its socket, and behaves as `behaviour` says. The supervisor
 * only ever sees a process and a socket, so that is all this is. Traveller's
 * `anchor.daemon.spec.ts` pins the same supervision.
 */
const script = (behaviour: Behaviour) => `#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const args = process.argv.slice(2);
const socket = args[args.indexOf('-socket') + 1];
const record = (file) => fs.appendFileSync(path.join(path.dirname(socket), file), 'x');
let server;
const listen = () => {
  fs.rmSync(socket, { force: true });
  server = net.createServer((c) => c.end()).listen(socket);
};
record('runs');
${behaviours[behaviour]}
`;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('AnchorDaemon', () => {
  let dir: string;
  let daemon: AnchorDaemon | undefined;

  const count = (file: string) => {
    try {
      return readFileSync(join(dir, file), 'utf8').length;
    } catch {
      return 0;
    }
  };
  const runs = () => count('runs');
  const terms = () => count('terms');
  /** Ends a `slow` stand-in's goodbye. */
  const goodbye = () => writeFileSync(join(dir, 'goodbye'), '');
  /** Settles once `done` holds, however long the host takes to get there. */
  const until = async (done: () => boolean) => {
    while (!done()) await wait(10);
  };

  const build = (
    behaviour: Behaviour,
    options: { source?: AnchordSource; shutdownGraceMs?: number } = {},
  ): AnchorDaemon => {
    const binary = join(dir, 'anchord');
    writeFileSync(binary, script(behaviour));
    chmodSync(binary, 0o755);

    return new AnchorDaemon(
      {
        ...loadAnchorConfig({}),
        name: 'anchord under test',
        binary,
        runtimeDir: dir,
        credentialsDir: join(dir, 'creds'),
        socketPath: join(dir, 'control.sock'),
        tokenFile: join(dir, 'token'),
        pidFile: join(dir, 'anchord.pid'),
        allowCredentials: true,
        startTimeoutMs: 5_000,
        shutdownGraceMs: options.shutdownGraceMs ?? 5_000,
        callTimeoutMs: 5_000,
        verbose: false,
      },
      options.source,
    );
  };

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  beforeEach(() => {
    // Under /tmp, because a Unix socket path is capped near 104 bytes.
    dir = mkdtempSync('/tmp/grd-daemon-');
    daemon = undefined;
  });

  afterEach(async () => {
    await daemon?.onApplicationShutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  it('fails the boot when the first spawn never listens, and starts nothing after it', async () => {
    daemon = build('exits');

    await expect(daemon.onModuleInit()).rejects.toThrow(/before it listened/);

    // Longer than the first backoff: a supervisor that had scheduled a respawn
    // would have run the binary again by now, outliving the boot it failed.
    await wait(600);
    expect(runs()).toBe(1);
  });

  it('explains a daemon that never listened with its last words, newline or not', async () => {
    daemon = build('exits');

    await expect(daemon.onModuleInit()).rejects.toThrow(
      /The last of anchord's output:\n {2}panic: the last words, with no newline after them$/,
    );
  });

  it('goes on restarting when a restart fails before there is a child to exit', async () => {
    daemon = build('listens');
    await daemon.onModuleInit();
    // The token file cannot be written while a directory holds its name.
    rmSync(join(dir, 'token'));
    mkdirSync(join(dir, 'token'));
    writeFileSync(join(dir, 'token', 'held'), '');

    const restarted = firstValueFrom(daemon.started$);
    daemon.recycle(1);
    await wait(400);
    expect(runs()).toBe(1);
    rmSync(join(dir, 'token'), { recursive: true });

    // No exit was coming for a spawn that made no child: the supervisor's own
    // notice is what keeps the backoff going.
    await expect(restarted).resolves.toBe(2);
    expect(runs()).toBe(2);
  });

  it('starts though the pid cannot be recorded: the file only serves to reclaim an orphan', async () => {
    mkdirSync(join(dir, 'anchord.pid'));
    writeFileSync(join(dir, 'anchord.pid', 'held'), '');
    daemon = build('listens');

    await daemon.onModuleInit();
    expect(daemon.generation).toBe(1);
    expect(daemon.degraded).toBeNull();
    // What the test put in the pid file's place, not the daemon's to remove.
    rmSync(join(dir, 'anchord.pid'), { recursive: true });
  });

  it('restarts a daemon that dies after it listened, and stops it for good on shutdown', async () => {
    daemon = build('listens');
    await daemon.onModuleInit();
    expect(runs()).toBe(1);

    const first = Number(readFileSync(join(dir, 'anchord.pid'), 'utf8'));
    const restarted = firstValueFrom(daemon.started$);
    process.kill(first, 'SIGKILL');

    await restarted;
    expect(runs()).toBe(2);

    const second = Number(readFileSync(join(dir, 'anchord.pid'), 'utf8'));
    expect(second).not.toBe(first);

    await daemon.onApplicationShutdown();
    daemon = undefined;

    // Nothing left: no process, and neither the pid file nor the token.
    expect(alive(second)).toBe(false);
    expect(existsSync(join(dir, 'anchord.pid'))).toBe(false);
    expect(existsSync(join(dir, 'token'))).toBe(false);
    await wait(600);
    expect(runs()).toBe(2);
  });

  it('warns and continues when chmodSync returns EPERM, but rejects on EACCES', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const err = (code: string) =>
      Object.assign(new Error(`chmod failed: ${code}`), { code });
    type DaemonWithChmod = { chmod: (path: string, mode: number) => void };

    try {
      daemon = build('listens');
      const epermSpy = jest
        .spyOn(daemon as unknown as DaemonWithChmod, 'chmod')
        .mockImplementationOnce(() => {
          throw err('EPERM');
        });
      await expect(daemon.onModuleInit()).resolves.toBeUndefined();
      expect(epermSpy).toHaveBeenCalledWith(dir, 0o700);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('EPERM'));
      await daemon.onApplicationShutdown();
      daemon = undefined;

      daemon = build('listens');
      jest
        .spyOn(daemon as unknown as DaemonWithChmod, 'chmod')
        .mockImplementationOnce(() => {
          throw err('EACCES');
        });
      await expect(daemon.onModuleInit()).rejects.toThrow(/EACCES/);
    } finally {
      warn.mockRestore();
    }
  });

  it('runs what its source names at each spawn, and recycles only the generation asked for', async () => {
    // Two copies of the stand-in: the daemon is moved from one to the other the
    // way a conflux release is, by naming another file before the next spawn.
    build('listens');
    const first = join(dir, 'anchord');
    const second = join(dir, 'anchord-next');
    writeFileSync(second, readFileSync(first));
    chmodSync(second, 0o755);
    let current = first;
    daemon = build('listens', { source: { path: () => current } });

    await daemon.onModuleInit();
    expect(daemon.generation).toBe(1);
    expect(daemon.runs(first)).toBe(true);

    // A generation that is not the one running restarts nothing.
    current = second;
    daemon.recycle(0);
    await wait(600);
    expect(daemon.generation).toBe(1);
    expect(runs()).toBe(1);

    const restarted = firstValueFrom(daemon.started$);
    daemon.recycle(1);

    await expect(restarted).resolves.toBe(2);
    expect(daemon.runs(second)).toBe(true);
    expect(daemon.runs(first)).toBe(false);
    expect(runs()).toBe(2);
  });

  describe('stopping a daemon', () => {
    /**
     * The SIGTERMs the supervisor sent, counted as it sends them: the stand-in
     * may end its goodbye before it has handled a second, and miss it.
     */
    let sent: () => number;

    beforeEach(() => {
      const kills = jest.spyOn(ChildProcess.prototype, 'kill');
      sent = () =>
        kills.mock.calls.filter(([signal]) => signal === 'SIGTERM').length;
    });

    afterEach(() => jest.restoreAllMocks());

    // anchord takes a second signal as its default action, which ends it on the
    // spot and cuts an admin node's goodbye short.
    it('signals it once however often it is recycled', async () => {
      daemon = build('slow');
      await daemon.onModuleInit();

      const restarted = firstValueFrom(daemon.started$);
      daemon.recycle(1);
      // Asked again while the first is still saying goodbye, once it has seen
      // the first: two signals sent at once arrive as one.
      await until(() => terms() === 1);
      daemon.recycle(1);
      goodbye();

      await expect(restarted).resolves.toBe(2);
      expect(sent()).toBe(1);
      expect(terms()).toBe(1);
    });

    it('kills a recycled daemon that will not stop, and restarts it', async () => {
      daemon = build('stubborn', { shutdownGraceMs: 300 });
      await daemon.onModuleInit();

      const restarted = firstValueFrom(daemon.started$);
      daemon.recycle(1);

      // Only SIGKILL ends this one, after the grace.
      await expect(restarted).resolves.toBe(2);
      expect(terms()).toBe(1);
    });

    it('waits out a recycle under way at shutdown, without a second signal or a restart', async () => {
      daemon = build('slow');
      await daemon.onModuleInit();
      const pid = Number(readFileSync(join(dir, 'anchord.pid'), 'utf8'));

      daemon.recycle(1);
      // Shut down while it is still saying goodbye, once it has seen the signal.
      await until(() => terms() === 1);
      const stopped = daemon.onApplicationShutdown();
      goodbye();
      await stopped;
      // Recycling once stopping does nothing: no successor is coming.
      daemon.recycle(1);
      await wait(600);

      expect(alive(pid)).toBe(false);
      expect(sent()).toBe(1);
      expect(terms()).toBe(1);
      expect(runs()).toBe(1);
    });

    it('ignores a stale child exit without clobbering its replacement or triggering a spurious respawn', async () => {
      daemon = build('listens');
      await daemon.onModuleInit();

      const first = Number(readFileSync(join(dir, 'anchord.pid'), 'utf8'));
      const firstChild = (daemon as unknown as { child: ChildProcess }).child;
      // Pretend a replacement child is now tracked while the old one's exit fires late.
      const fakeReplacement = new ChildProcess();
      (daemon as unknown as { child: ChildProcess }).child = fakeReplacement;

      firstChild.emit('exit', 0, null);
      await wait(400);

      expect((daemon as unknown as { child: ChildProcess }).child).toBe(
        fakeReplacement,
      );
      expect(runs()).toBe(1);

      // Restore the real child so afterEach shuts it down cleanly.
      (daemon as unknown as { child: ChildProcess }).child = firstChild;
      expect(alive(first)).toBe(true);
    });

    it('does not SIGKILL a tracked stopping child when shutdown runs while waitForSocket resolves', async () => {
      const kills = jest.spyOn(ChildProcess.prototype, 'kill');
      daemon = build('slow');
      // Stop as soon as the stand-in has been spawned (still inside waitForSocket).
      let stopPromise: Promise<void> | undefined;
      type DaemonWithWait = {
        waitForSocket: (e: () => string | null) => Promise<void>;
      };
      const waitable = daemon as unknown as DaemonWithWait;
      // Save the prototype method before spying so the mock can delegate to it.
      const waitMethod = waitable.waitForSocket;
      jest
        .spyOn(waitable, 'waitForSocket')
        .mockImplementation(async (ended) => {
          await Reflect.apply<
            DaemonWithWait,
            [() => string | null],
            Promise<void>
          >(waitMethod, waitable, [ended]);
          stopPromise = daemon!.onApplicationShutdown();
          await until(() => terms() === 1);
        });

      await daemon.onModuleInit();
      const sigkills = kills.mock.calls.filter(
        ([signal]) => signal === 'SIGKILL',
      ).length;
      expect(sigkills).toBe(0);
      goodbye();
      await stopPromise;
      daemon = undefined;
    });

    it('does not SIGKILL a tracked stopping child when shutdown runs while waitForSocket rejects', async () => {
      const kills = jest.spyOn(ChildProcess.prototype, 'kill');
      try {
        daemon = build('slow');
        let stopPromise: Promise<void> | undefined;
        type DaemonWithWait = {
          waitForSocket: (e: () => string | null) => Promise<void>;
        };
        const waitable = daemon as unknown as DaemonWithWait;
        const waitMethod = waitable.waitForSocket;
        jest
          .spyOn(waitable, 'waitForSocket')
          .mockImplementation(async (ended) => {
            await Reflect.apply<
              DaemonWithWait,
              [() => string | null],
              Promise<void>
            >(waitMethod, waitable, [ended]);
            stopPromise = daemon!.onApplicationShutdown();
            await until(() => terms() === 1);
            throw new Error('anchord did not listen within 5000ms');
          });

        await expect(daemon.onModuleInit()).rejects.toThrow(
          /anchord did not listen within 5000ms/,
        );
        const sigkills = kills.mock.calls.filter(
          ([signal]) => signal === 'SIGKILL',
        ).length;
        expect(sigkills).toBe(0);
        goodbye();
        await stopPromise;
        daemon = undefined;
      } finally {
        kills.mockRestore();
      }
    });
  });
});
