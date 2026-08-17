import { createAccount, createCurve } from '@nats-io/nkeys';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { GuardianCredential } from '../../src/config/guardian.config';
import { ROOT, secret } from './stack';

/**
 * This deployment's own leaf node, started from a guardian credential.
 *
 * A real nats-server in a container, running the config the traveller rendered,
 * because everything worth testing here is something a real server decides:
 * whether it accepts the user JWT `TransmatService` signs, whether the token in
 * a conflux node's credentials gets that node into the CONFLUX account, whether
 * a revoked one is turned away. A mock would agree with itself and prove
 * nothing.
 *
 * Two ways to get a credential, and the suite prefers the first:
 *
 *   - **A real one**, from `GUARDIAN_CREDENTIAL`, or `secrets/guardian_credential`,
 *     or a `*.cred` file in the repository root. Its config carries a
 *     `leafnodes` remote, so the node bridges into a live traveller and the
 *     traveller-path assertions run.
 *   - **A synthetic one**, minted here with genuine nkeys. Everything on the
 *     guardian path is exercised in full; there is no traveller to bridge to,
 *     so the assertions that need one skip.
 *
 * The config is used verbatim apart from the two listener ports, which move to
 * free ones so this can run beside a real deployment without fighting it for
 * 4222. Everything deciding identity, trust or routing is exactly what the
 * traveller wrote.
 */

export interface Leaf {
  credential: GuardianCredential;
  /** True when the credential came from a real enrolment. */
  enrolled: boolean;
  /** Where that credential was read from. Null when it was minted here. */
  credentialPath: string | null;
  /** As this process, and a conflux node, dial it. */
  url: string;
  monitorUrl: string;
  /** The traveller's client port, derived from the leaf URL. Null if none. */
  travellerUrl: string | null;
  stop(): void;
}

const IMAGE = `nats:${process.env.NATS_VERSION ?? '2.14'}-alpine`;

const docker = (...args: string[]): string =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port nothing holds right now, which is the most any caller can ask. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('no port'))));
    });
  });
}

/** Where a real credential is, if this machine has one. */
function credentialPath(): string | null {
  const explicit = process.env.GUARDIAN_CREDENTIAL;
  if (explicit && existsSync(explicit)) return explicit;

  if (secret('guardian_credential'))
    return join(ROOT, 'secrets', 'guardian_credential');

  const loose = execFileSync(
    'sh',
    ['-c', `ls ${ROOT}/*.cred 2>/dev/null || true`],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split('\n')
    .filter(Boolean);

  return loose[0] ?? null;
}

function readCredential(path: string): GuardianCredential {
  const raw = readFileSync(path, 'utf8');
  const packed = raw.replace(/\s/g, '');
  // setup.sh writes the secret decoded; a file handed straight from the
  // traveller is still base64. Both are the same credential.
  const json = /^[A-Za-z0-9+/=_-]+$/.test(packed)
    ? Buffer.from(packed, 'base64').toString('utf8')
    : raw;
  return JSON.parse(json) as GuardianCredential;
}

/**
 * A credential for a deployment that has not enrolled.
 *
 * The nkeys are genuine because `TransmatService` signs with them and the
 * server checks the signatures. The `free` tier is not a shortcut: it is what a
 * traveller issues to a guardian that does not relay, and it is the state a
 * credential-less machine can honestly test.
 */
function mintCredential(localPassword: string): GuardianCredential {
  const account = createAccount();
  const seed = new TextDecoder().decode(account.getSeed());

  return {
    formatVersion: 2,
    guardian: {
      id: 'e2e',
      name: 'E2E',
      accountPublicKey: account.getPublicKey(),
      tier: 'free',
    },
    node: {
      nodeId: 'n1',
      name: 'e2e-node',
      token: 'unused-without-a-traveller',
      creds: '',
    },
    server: {
      leafUrl: '',
      credsPath: '/etc/nats/veilnet.creds',
      ca: '',
      caPath: '/etc/nats/veilnet-ca.pem',
      config: `server_name: guardian-e2e
listen: 0.0.0.0:4222
monitor_port: 8222

accounts {
    TRANSMAT { users = [ { user: transmat, password: "${localPassword}" } ] }
    CONFLUX {}
}

authorization {
    timeout: 3
    auth_callout {
        issuer: ${account.getPublicKey()}
        account: TRANSMAT
        auth_users: [ transmat ]
    }
}
`,
    },
    conflux: {
      entryAccountPublicKey: account.getPublicKey(),
      serviceCreds: '',
      responseSigningSeed: seed,
      xkeySeed: new TextDecoder().decode(createCurve().getSeed()),
      localPassword,
      clientEntryCreds: '',
    },
    clientSigningKey: { publicKey: account.getPublicKey(), seed },
    issuedAt: new Date().toISOString(),
  };
}

export async function startLeaf(name: string): Promise<Leaf> {
  const path = credentialPath();
  const enrolled = path !== null;
  const credential = enrolled
    ? readCredential(path)
    : mintCredential(`e2e-${Math.random().toString(36).slice(2)}`);

  const work = mkdtempSync(join(tmpdir(), 'guardian-e2e-'));
  const port = await freePort();
  const monitorPort = await freePort();

  const config = credential.server.config
    .replace(/^listen:.*$/m, `listen: 0.0.0.0:${port}`)
    .replace(/^monitor_port:.*$/m, `monitor_port: ${monitorPort}`);

  writeFileSync(join(work, 'nats-server.conf'), config);
  writeFileSync(join(work, 'veilnet.creds'), credential.node.creds);
  writeFileSync(join(work, 'veilnet-ca.pem'), credential.server.ca);

  try {
    docker('rm', '-f', name);
  } catch {
    // Nothing to remove, which is the ordinary case on a first run.
  }
  // Host networking: a real credential's leaf remote names the traveller by a
  // host address, and inside a bridge network that address is the container.
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--network',
    'host',
    '-v',
    `${join(work, 'nats-server.conf')}:/etc/nats/nats-server.conf:ro`,
    '-v',
    `${join(work, 'veilnet.creds')}:/etc/nats/veilnet.creds:ro`,
    '-v',
    `${join(work, 'veilnet-ca.pem')}:/etc/nats/veilnet-ca.pem:ro`,
    IMAGE,
  );

  const monitorUrl = `http://127.0.0.1:${monitorPort}`;
  let up = false;
  for (let i = 0; i < 60 && !up; i += 1) {
    try {
      up = (await fetch(`${monitorUrl}/healthz`)).ok;
    } catch {
      // Still starting.
    }
    if (!up) await sleep(500);
  }
  if (!up) {
    throw new Error(
      `leaf node did not start: ${docker('logs', '--tail', '20', name)}`,
    );
  }

  return {
    credential,
    enrolled,
    credentialPath: path,
    url: `nats://127.0.0.1:${port}`,
    monitorUrl,
    // The leaf URL names the traveller's *leaf* listener; conflux clients
    // arrive on its client port, which is the standard one beside it.
    travellerUrl: credential.server.leafUrl
      ? credential.server.leafUrl.replace(/:\d+$/, ':4222')
      : null,
    stop() {
      try {
        docker('rm', '-f', name);
      } catch {
        // Already gone, which is the outcome teardown wanted.
      }
      rmSync(work, { recursive: true, force: true });
    },
  };
}

/** Whether the leaf has attached to a traveller, waited for rather than assumed. */
export async function leafAttached(leaf: Leaf): Promise<boolean> {
  if (!leaf.enrolled || !leaf.travellerUrl) return false;

  for (let i = 0; i < 40; i += 1) {
    try {
      const leafz = (await (
        await fetch(`${leaf.monitorUrl}/leafz`)
      ).json()) as {
        leafs?: { account?: string }[];
      };
      if ((leafz.leafs ?? []).some((l) => l.account === 'CONFLUX')) return true;
    } catch {
      // Not up yet.
    }
    await sleep(500);
  }
  return false;
}
