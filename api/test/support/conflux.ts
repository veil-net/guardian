import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ROOT } from './deployment';

/**
 * A real machine, running the real `conflux`, on the deployment's own network.
 *
 * **The other half of the contract is in another repository**, so this is the
 * only place the two sides meet. Everything guardian asserts about a manifest on
 * its own is an assertion about a document it wrote; what matters is whether the
 * tool that consumes it accepts one — and that question has exactly one honest
 * answer, which is to run it.
 *
 * systemd inside the container, because the property worth testing is that a
 * machine which was up before is up again afterwards with nothing typed.
 * Restarting the container is the reboot.
 *
 * The binary comes from a conflux checkout rather than from a release, so what
 * runs is what that repository currently produces. `CONFLUX_SRC` overrides the
 * location; the default assumes the two are siblings. Its `bin/conflux` must
 * carry the pair pinned to the CI tree, which `ci/conflux-build.sh` builds there:
 * conflux's own `make build` embeds whatever pair its `anchor/bin/` holds.
 */

const IMAGE = 'guardian-e2e/conflux:test';

export interface ConfluxNode {
  /** Runs a command inside the machine and returns its combined output. */
  run(...args: string[]): { out: string; code: number };
  /** Runs it and fails the caller when it does not succeed. */
  must(...args: string[]): string;
  /** Stops and starts the container. The reboot. */
  reboot(): void;
  stop(): void;
}

/**
 * Where the conflux source is, and a refusal that names the fix.
 *
 * **Not a skip.** A suite that quietly covers nothing on a machine without the
 * checkout is a suite that covers nothing on CI the day somebody moves it.
 */
export function confluxSource(): string {
  const src = process.env.CONFLUX_SRC ?? join(ROOT, '..', 'conflux');

  if (!existsSync(join(src, 'go.mod'))) {
    throw new Error(
      `No conflux checkout at ${src}. This suite drives the real tool against ` +
        'the manifests guardian writes, because the other half of the contract ' +
        'lives in that repository and a document is only correct if it is ' +
        'accepted. Set CONFLUX_SRC, or clone it beside this one.',
    );
  }

  if (!existsSync(join(src, 'bin', 'conflux'))) {
    throw new Error(
      `${src} has no bin/conflux. Build it there around the CI pair first: ` +
        `ci/conflux-build.sh ${src} bin ${src}/bin/conflux (docs/ci.md). It is ` +
        'built from the checkout rather than downloaded, so what runs is what ' +
        'that repository currently produces, with only its pin changed.',
    );
  }

  return src;
}

/** Builds the machine image from the conflux checkout. */
export function buildConfluxImage(): void {
  const src = confluxSource();

  execFileSync(
    'docker',
    [
      'build',
      '-q',
      '-f',
      join(__dirname, 'conflux.Dockerfile'),
      '-t',
      IMAGE,
      join(src, 'bin'),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/**
 * Starts one machine on the deployment's network.
 *
 * `CAP_NET_ADMIN` and `/dev/net/tun`, because TUN mode is what a real node runs
 * and a userspace stand-in would not exercise the same bring-up; `CAP_SYS_ADMIN`
 * because conflux's unit asks systemd for a sandbox it sets up with it, and
 * fails the start without (as the system suite's machines, `Machine`).
 */
export function startConfluxNode(
  network: string,
  name: string,
  labels: string[],
): ConfluxNode {
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--name',
      name,
      ...labels,
      '--network',
      network,
      '--cap-add',
      'NET_ADMIN',
      '--cap-add',
      'SYS_ADMIN',
      '--device',
      '/dev/net/tun',
      '--tmpfs',
      '/run:exec',
      '--tmpfs',
      '/run/lock',
      '-v',
      '/sys/fs/cgroup:/sys/fs/cgroup:rw',
      '--cgroupns',
      'host',
      // The deployment's API is plain http on a private network. conflux
      // refuses a non-https API base otherwise, which is correct everywhere
      // else and is exactly what this variable exists to relax for a test.
      '-e',
      'CONFLUX_ALLOW_INSECURE_API=1',
      IMAGE,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const exec = (...args: string[]) => {
    const result = spawnSync('docker', ['exec', name, ...args], {
      encoding: 'utf8',
    });

    return {
      out: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      code: result.status ?? -1,
    };
  };

  return {
    run: exec,
    must(...args: string[]): string {
      const { out, code } = exec(...args);
      if (code !== 0) {
        throw new Error(`\`${args.join(' ')}\` exited ${code}:\n${out}`);
      }

      return out;
    },
    reboot(): void {
      execFileSync('docker', ['restart', '-t', '20', name], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    },
    stop(): void {
      spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    },
  };
}

/** Writes a manifest into the machine, the way an operator would. */
export function installManifest(
  node: ConfluxNode,
  name: string,
  manifest: string,
): string {
  const work = mkdtempSync(join(tmpdir(), 'guardian-e2e-manifest-'));
  const path = join(work, 'manifest.b64');

  try {
    writeFileSync(path, manifest, { mode: 0o600 });
    execFileSync('docker', ['cp', path, `${name}:/tmp/manifest.b64`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  return '/tmp/manifest.b64';
}
