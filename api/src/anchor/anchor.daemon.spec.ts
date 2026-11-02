import { firstValueFrom } from 'rxjs';
import {
  chmodSync,
  existsSync,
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
 * A stand-in `anchord`: a node script that records each run beside its socket,
 * then either listens on `-socket` until told to stop or exits at once. The
 * supervisor only ever sees a process and a socket, so that is all this is.
 * Traveller's `anchor.daemon.spec.ts` pins the same supervision.
 */
const script = (listens: boolean) => `#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const args = process.argv.slice(2);
const socket = args[args.indexOf('-socket') + 1];
fs.appendFileSync(path.join(path.dirname(socket), 'runs'), 'x');
${
  listens
    ? `fs.rmSync(socket, { force: true });
const server = net.createServer((c) => c.end()).listen(socket);
process.on('SIGTERM', () => server.close(() => process.exit(0)));`
    : 'process.exit(1);'
}
`;

describe('AnchorDaemon', () => {
  let dir: string;
  let daemon: AnchorDaemon | undefined;

  const runs = () => {
    try {
      return readFileSync(join(dir, 'runs'), 'utf8').length;
    } catch {
      return 0;
    }
  };

  const build = (listens: boolean, source?: AnchordSource): AnchorDaemon => {
    const binary = join(dir, 'anchord');
    writeFileSync(binary, script(listens));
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
        shutdownGraceMs: 5_000,
        callTimeoutMs: 5_000,
        verbose: false,
      },
      source,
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
    daemon = build(false);

    await expect(daemon.onModuleInit()).rejects.toThrow(/before it listened/);

    // Longer than the first backoff: a supervisor that had scheduled a respawn
    // would have run the binary again by now, outliving the boot it failed.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(runs()).toBe(1);
  });

  it('restarts a daemon that dies after it listened, and stops it for good on shutdown', async () => {
    daemon = build(true);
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
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(runs()).toBe(2);
  });

  it('runs what its source names at each spawn, and recycles only the generation asked for', async () => {
    // Two copies of the stand-in: the daemon is moved from one to the other the
    // way a conflux release is, by naming another file before the next spawn.
    build(true);
    const first = join(dir, 'anchord');
    const second = join(dir, 'anchord-next');
    writeFileSync(second, readFileSync(first));
    chmodSync(second, 0o755);
    let current = first;
    daemon = build(true, { path: () => current });

    await daemon.onModuleInit();
    expect(daemon.generation).toBe(1);
    expect(daemon.runs(first)).toBe(true);

    // A generation that is not the one running restarts nothing.
    current = second;
    daemon.recycle(0);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(daemon.generation).toBe(1);
    expect(runs()).toBe(1);

    const restarted = firstValueFrom(daemon.started$);
    daemon.recycle(1);

    await expect(restarted).resolves.toBe(2);
    expect(daemon.runs(second)).toBe(true);
    expect(daemon.runs(first)).toBe(false);
    expect(runs()).toBe(2);
  });
});
