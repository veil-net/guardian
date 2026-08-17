import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  connect as tcpConnect,
  type AddressInfo,
} from 'node:net';
import { join } from 'node:path';

/**
 * The deployment's own containers, as the e2e suite reaches them.
 *
 * `docker compose up -d` on the real compose file -- same images, same
 * configuration, same networks -- rather than a hand-rolled Postgres started
 * for the occasion. The pgaudit settings, the least-privilege roles and the
 * FIPS-mode Keycloak are all things a deployment is accredited on, and a suite
 * that stood up its own would be testing something else.
 *
 * Idempotent: `up -d` against an already-running stack is a no-op, so a
 * developer with the stack up pays nothing and CI pays the start once. Nothing
 * here stops the stack afterwards for the same reason -- it is the
 * deployment's, not the suite's.
 */

export const ROOT = join(__dirname, '..', '..', '..');

/** The deployment's own CA, which is what the servers' certificates chain to. */
export const CA_PATH = join(ROOT, 'secrets', 'tls', 'ca-public', 'ca.crt');

const compose = (...args: string[]): string =>
  execFileSync('docker', ['compose', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

/**
 * A loopback address that forwards to a container.
 *
 * Postgres lives on a network marked `internal`, and docker will not proxy a
 * published port onto one -- it accepts the binding and quietly creates no
 * listener. Asking compose to widen that network would change the posture the
 * deployment is accredited on, so the bytes are forwarded here instead.
 *
 * `localhost` is not incidental. `pg_hba.conf` admits the superuser only over
 * TLS, and the server's certificate names `postgres`, `localhost` and
 * `127.0.0.1` -- so this is the one address from which the connection both
 * reaches the container and verifies in full against the deployment's own CA.
 * Nothing is decrypted on the way through; this forwards bytes and nothing
 * else.
 */
async function forward(
  target: string,
): Promise<{ address: string; close(): void }> {
  const [host, port] = target.split(':');

  const server = createServer((client) => {
    const upstream = tcpConnect(Number(port), host);
    client.pipe(upstream).pipe(client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', drop);
    upstream.on('error', drop);
    // `pipe` forwards an orderly end but not a destroy, so a closed client
    // would otherwise leave its backend connected -- which shows up later as a
    // database that cannot be dropped without terminating somebody.
    client.on('close', drop);
    upstream.on('close', drop);
  });
  // `listen` is asynchronous, so the assigned port is not knowable until it
  // reports for duty.
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Nothing should be kept alive by a forwarder that exists to be torn down.
  server.unref();

  return {
    address: `localhost:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A secret as `setup.sh` wrote it, or null when this deployment has none. */
export function secret(name: string): string | null {
  const path = join(ROOT, 'secrets', name);
  if (!existsSync(path)) return null;
  const value = readFileSync(path, 'utf8').trim();
  return value.length > 0 ? value : null;
}

/**
 * Why the stack cannot be started, or null if it can.
 *
 * `setup.sh` generates the secrets, the internal PKI and the rendered realm,
 * and creates the volumes those are staged into. Compose fails obscurely
 * without them -- a missing secret file reads as a bind-mount error -- so this
 * says the useful thing instead, once, rather than nine times.
 */
export function blocker(): string | null {
  if (!secret('postgres_superuser_password')) {
    return 'no secrets in ./secrets -- run ./setup.sh first';
  }
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
  } catch {
    return 'cannot talk to the docker daemon';
  }
  return null;
}

export interface Stack {
  /** `localhost:port`, forwarded to Postgres on the internal network. */
  postgres: string;
  /** The deployed API, as the BFF reaches it. Used for the real token path. */
  apiUrl: string;
  keycloakUrl: string;
  /** Closes the forwarder. The containers are left running. */
  close(): void;
}

/**
 * Brings up the three services the suite reaches and waits for them to report
 * healthy.
 *
 * The API is started as well as used in-process. Both are the same code and
 * neither is redundant: the container is the only place `JwtStrategy` can run,
 * because `jwks-rsa` pulls in an ESM-only `jose` that jest's CommonJS runtime
 * cannot load, while the in-process instance is the only place the services can
 * be reached directly and pointed at a scratch database.
 */
export async function startStack(): Promise<Stack> {
  compose('up', '-d', 'postgres', 'keycloak', 'api');

  const services = ['postgres', 'keycloak', 'api'];
  let healthy = false;
  for (let i = 0; i < 240 && !healthy; i += 1) {
    healthy = services.every((service) => {
      try {
        return compose('ps', service, '--format', '{{.Status}}').includes(
          'healthy',
        );
      } catch {
        return false;
      }
    });
    if (!healthy) await sleep(1_000);
  }
  if (!healthy) throw new Error('postgres and keycloak did not become healthy');

  const postgres = await forward(`${containerAddress('postgres')}:5432`);

  return {
    postgres: postgres.address,
    // The API is not published either, and for the same reason: every
    // legitimate caller is in-stack. AC-6 in docs/compliance.md. It sits on the
    // edge network as well, so the host can reach it without a forwarder.
    apiUrl: `http://${containerAddress('api')}:3001`,
    keycloakUrl: process.env.KEYCLOAK_PUBLIC_URL ?? 'https://localhost:8443',
    close: () => postgres.close(),
  };
}

function containerAddress(service: string): string {
  const id = compose('ps', '-q', service);
  const addresses = execFileSync(
    'docker',
    [
      'inspect',
      '-f',
      '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
      id,
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (addresses.length === 0) throw new Error(`${service} has no address`);
  return addresses[0];
}

/**
 * A scratch database inside the deployment's own Postgres.
 *
 * The specs create realms and confluxes, and doing that to the deployment's
 * `guardian` database would make this a suite nobody could run twice, let alone
 * against anything they cared about. Created and dropped per run in the same
 * server, so what is exercised is still that server's extensions and settings.
 */
export function createDatabase(name: string): void {
  psql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  psql('postgres', `CREATE DATABASE ${name}`);
  // gen_random_uuid() comes from pgcrypto, which the deployment's init script
  // installs as superuser on the databases it creates.
  psql(name, 'CREATE EXTENSION IF NOT EXISTS pgcrypto');
}

export async function dropDatabase(name: string): Promise<void> {
  // Plain, and retried. The application drains its pool on shutdown, but the
  // backends take a moment to go with it, and a plain DROP is the only thing
  // that says so -- `WITH (FORCE)` would terminate whatever was left and a pool
  // that never drained would look exactly the same as this.
  for (let i = 0; i < 20; i += 1) {
    try {
      psql('postgres', `DROP DATABASE IF EXISTS ${name}`);
      return;
    } catch {
      await sleep(250);
    }
  }

  try {
    psql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } catch {
    // Teardown is best effort; a database already gone is the outcome.
  }
}

function psql(database: string, statement: string): void {
  // Over the container's unix socket, which pg_hba trusts. The application's
  // own role cannot create a database -- that is the point of it -- so this is
  // superuser work and is done where superuser access already exists.
  compose(
    'exec',
    '-T',
    'postgres',
    'psql',
    '-q',
    '-U',
    'postgres',
    '-d',
    database,
    '-c',
    statement,
  );
}

/**
 * The DSN the application under test is given.
 *
 * The superuser, because the application's own role cannot create a database
 * and the scratch one has to exist before anything connects to it. Verified TLS
 * either way: `pg_hba.conf` rejects an unencrypted connection outright, which
 * is the posture the deployment is accredited on and one the suite has no
 * business relaxing.
 */
export function scratchDsn(stack: Stack, database: string): string {
  const password = secret('postgres_superuser_password');
  return `postgresql://postgres:${encodeURIComponent(password!)}@${stack.postgres}/${database}`;
}
