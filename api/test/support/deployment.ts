import { createAccount, createCurve } from '@nats-io/nkeys';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  connect as tcpConnect,
  type AddressInfo,
  type Server,
} from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import type { GuardianCredential } from '../../src/config/guardian.config';

/**
 * A whole Guardian deployment, brought up for the run and taken down after.
 *
 * Postgres, Keycloak in strict FIPS mode, the API, and this guardian's own leaf
 * node -- the deployment's real images with the deployment's real TLS material,
 * on a private docker network, **publishing nothing**. What the suite exercises
 * is the stack a deployment is accredited on, not a convenient stand-in for it.
 *
 * The services find each other by container alias, exactly as they do under
 * compose: `postgres:5432`, `keycloak:8443`, `nats:4222`. The suite runs on the
 * host, so it reaches in through loopback forwarders opened here -- ephemeral,
 * bound to 127.0.0.1, closed at teardown. TLS stays honest through them,
 * because every certificate names `localhost` alongside its service name.
 *
 * **The traveller is assumed to be on this machine**, on the host's 4222 and
 * 7422. That is what `localhost` means in a credential it issued. The suite is
 * on the host already; the leaf node and the API are not, so they are given an
 * `/etc/hosts` in which `localhost` is this network's gateway. Docker's own
 * `extra_hosts` cannot do this -- it appends after the built-in
 * `127.0.0.1 localhost`, which then wins -- and container aliases are
 * unaffected, because those resolve through docker's DNS rather than this file.
 *
 * Everything created here is named `guardian-e2e-*` and labelled `guardian-e2e`,
 * and `sweep()` removes anything wearing either. A run killed half way through
 * -- ^C, a crashed jest, a closed laptop -- leaves containers no `afterAll` will
 * ever reach, so the next run clears them before it starts. By hand:
 *
 *   docker rm -f $(docker ps -aqf name=guardian-e2e)
 *   docker network rm $(docker network ls -qf name=guardian-e2e)
 */

export const ROOT = join(__dirname, '..', '..', '..');

const PREFIX = 'guardian-e2e';
const LABEL = `${PREFIX}=true`;
const NETWORK = PREFIX;

const PG_CONTAINER = `${PREFIX}-postgres`;
const KC_CONTAINER = `${PREFIX}-keycloak`;
const API_CONTAINER = `${PREFIX}-api`;
const NATS_CONTAINER = `${PREFIX}-nats`;

const PG_IMAGE = 'guardian/postgres:18.6';
const KC_IMAGE = 'guardian/keycloak:26.7.1';
const API_IMAGE = 'guardian/api:0.1.0';
const NATS_IMAGE = `nats:${process.env.NATS_VERSION ?? '2.14'}-alpine`;

const docker = (...args: string[]): string =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const quietly = (...args: string[]): void => {
  try {
    docker(...args);
  } catch {
    // Removing what is not there is the outcome wanted, not a failure.
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Removes everything this suite has ever created, running or not. */
async function sweep(): Promise<void> {
  // By label and by name. The label survives a rename; the name catches
  // anything left by a build of this file that predates the label, and is what
  // a person greps for.
  const find = (kind: 'container' | 'network'): string[] => {
    const base = kind === 'container' ? ['ps', '-aq'] : ['network', 'ls', '-q'];
    const ids = new Set<string>();
    for (const filter of [`label=${PREFIX}`, `name=${PREFIX}`]) {
      for (const id of docker(...base, '--filter', filter).split('\n')) {
        if (id) ids.add(id);
      }
    }
    return [...ids];
  };

  const containers = find('container');
  if (containers.length > 0) quietly('rm', '-f', ...containers);

  // `rm -f` leaves each container's endpoint behind, and the network then
  // refuses to go with "has active endpoints" naming containers that no longer
  // exist. Disconnect by force, then retry: left behind, the network would
  // survive into the next run and fail it on a name already in use.
  for (const network of find('network')) {
    for (const name of endpointsOn(network)) {
      quietly('network', 'disconnect', '-f', network, name);
    }
    for (let i = 0; i < 20; i += 1) {
      try {
        docker('network', 'rm', network);
        break;
      } catch {
        await sleep(200);
      }
    }
  }
}

/** The names docker still believes are attached to a network. */
function endpointsOn(network: string): string[] {
  try {
    return docker(
      'network',
      'inspect',
      network,
      '-f',
      '{{ range .Containers }}{{ .Name }} {{ end }}',
    )
      .split(/\s+/)
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** A secret as `setup.sh` wrote it, or null when this deployment has none. */
export function secret(name: string): string | null {
  const path = join(ROOT, 'secrets', name);
  if (!existsSync(path)) return null;
  const value = readFileSync(path, 'utf8').trim();
  return value.length > 0 ? value : null;
}

/** The deployment's own CA, which every certificate here chains to. */
export const CA_PATH = join(ROOT, 'secrets', 'tls', 'ca-public', 'ca.crt');

/**
 * Why the deployment cannot be brought up, or null if it can.
 *
 * `setup.sh` generates the secrets, the internal PKI, the rendered realm and
 * the volumes that TLS material is staged into with in-container ownership
 * applied. Without them docker fails obscurely -- a missing secret reads as a
 * mount error -- so this says the useful thing once instead.
 */
export function blocker(): string | null {
  for (const name of ['postgres_superuser_password', 'guardian_seal_key']) {
    if (!secret(name)) return `no secrets/${name} -- run ./setup.sh first`;
  }
  if (!existsSync(join(ROOT, 'runtime', 'realms'))) {
    return 'no rendered realm in runtime/realms -- run ./setup.sh first';
  }
  for (const volume of ['guardian_pgtls', 'guardian_kctls', 'guardian_catls']) {
    try {
      docker('volume', 'inspect', volume);
    } catch {
      return `no ${volume} volume -- run ./setup.sh first`;
    }
  }
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
  } catch {
    return 'cannot talk to the docker daemon';
  }
  return null;
}

// --- the guardian credential -------------------------------------------------

export interface StagedCredential {
  credential: GuardianCredential;
  /** Where it came from, or null when it was minted for this run. */
  source: string | null;
  enrolled: boolean;
}

/**
 * Where a real credential is.
 *
 * A `*.cred` in the project root is the ordinary case: enrolling this Guardian
 * with a traveller drops one there, and the suite is meant to find it without
 * being told. Newest wins -- re-enrolling leaves the old file beside the new
 * one, and picking whichever the filesystem listed first would make a run
 * depend on directory order.
 */
function credentialPath(): string | null {
  const explicit = process.env.GUARDIAN_CREDENTIAL;
  if (explicit && existsSync(explicit)) return explicit;

  const loose = readdirSync(ROOT)
    .filter((f) => f.endsWith('.cred'))
    .map((f) => join(ROOT, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (loose.length > 0) return loose[0];

  return secret('guardian_credential')
    ? join(ROOT, 'secrets', 'guardian_credential')
    : null;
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
 * A credential for a machine that has not enrolled.
 *
 * The nkeys are genuine, because `TransmatService` signs with them and the
 * server checks the signatures. `free` is not a shortcut either: it is what a
 * traveller issues to a guardian that does not relay, and it is the state a
 * credential-less machine can honestly test.
 */
function mintCredential(): GuardianCredential {
  const account = createAccount();
  const seed = new TextDecoder().decode(account.getSeed());
  const password = `e2e-${Math.random().toString(36).slice(2)}`;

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
    TRANSMAT { users = [ { user: transmat, password: "${password}" } ] }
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
      localPassword: password,
      clientEntryCreds: '',
    },
    clientSigningKey: { publicKey: account.getPublicKey(), seed },
    issuedAt: new Date().toISOString(),
  };
}

// --- loopback forwarders -----------------------------------------------------

interface Forwarder {
  port: number;
  close(): void;
}

/** A port nothing holds right now, which is the most any caller can ask. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Forwards a loopback port into the network.
 *
 * The alternative is publishing a port, and a deployment that publishes its
 * database is a finding rather than a convenience. Bytes are forwarded and
 * nothing else: the TLS session is between this process and the server, and it
 * is dialled as `localhost`, which is one of the names in the certificate.
 *
 * The port is chosen before the containers start, because Keycloak stamps the
 * address it is reached at into the `iss` claim of every token and the API has
 * to be told the same one.
 */
async function forward(port: number, target: () => string): Promise<Forwarder> {
  const server: Server = createServer((client) => {
    const [host, upstreamPort] = target().split(':');
    const upstream = tcpConnect(Number(upstreamPort), host);
    client.pipe(upstream).pipe(client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
    };
    for (const socket of [client, upstream]) {
      socket.on('error', drop);
      // `pipe` forwards an orderly end but not a destroy, so without this a
      // closed client would leave its server-side connection open.
      socket.on('close', drop);
    }
  });

  await new Promise<void>((resolve) =>
    server.listen(port, '127.0.0.1', resolve),
  );
  server.unref();

  return { port, close: () => server.close() };
}

function containerAddress(name: string): string {
  return docker(
    'inspect',
    '-f',
    `{{ (index .NetworkSettings.Networks "${NETWORK}").IPAddress }}`,
    name,
  );
}

async function waitFor(
  what: string,
  probe: () => boolean | Promise<boolean>,
  attempts = 240,
): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      if (await probe()) return;
    } catch {
      // Not ready is not an error until we run out of patience.
    }
    await sleep(500);
  }
  throw new Error(`${what} did not become ready`);
}

/** Waits on the image's own HEALTHCHECK rather than on a guess about it. */
const healthy = (container: string) => () =>
  docker('inspect', '-f', '{{ .State.Health.Status }}', container) ===
  'healthy';

// --- the deployment ----------------------------------------------------------

export interface Deployment {
  /** The credential the leaf node and the API were started from. */
  staged: StagedCredential;
  /** The deployed API, as this process calls it. */
  apiUrl: string;
  /** Keycloak, as this process dials it. */
  keycloakUrl: string;
  /** The `iss` Keycloak stamps into its tokens, which is a service name. */
  issuer: string;
  /** How this process, acting as a conflux node, dials the leaf node. */
  natsUrl: string;
  natsMonitorUrl: string;
  /** The traveller's client endpoint, or null on a tier with no bridge. */
  travellerUrl: string | null;
  /** Runs kcadm inside the deployment's own Keycloak. */
  kcadm(...args: string[]): string;
  stop(): Promise<void>;
}

export async function deploy(): Promise<Deployment> {
  const work = mkdtempSync(join(tmpdir(), 'guardian-e2e-'));
  const forwarders: Forwarder[] = [];

  const stop = async () => {
    for (const f of forwarders) f.close();
    // Kept only when asked. A failing run is much easier to read with the
    // containers still there -- `docker logs guardian-e2e-api` -- and the next
    // run sweeps them anyway, so this cannot leak past the next invocation.
    if (process.env.E2E_KEEP) {
      console.warn(
        'E2E_KEEP: leaving guardian-e2e-* up; the next run removes them',
      );
      return;
    }
    await sweep();
    rmSync(work, { recursive: true, force: true });
  };

  try {
    await sweep();
    docker('network', 'create', '--label', LABEL, NETWORK);

    // The API is built every run. It is the thing under test, and a suite that
    // silently exercised whatever image happened to be on the machine would
    // pass just as happily against last week's code. Docker's layer cache makes
    // an unchanged tree cheap. Postgres and Keycloak are built only when
    // missing: they are the deployment's furniture, not its subject.
    docker(
      'build',
      '-q',
      '--build-arg',
      `NODE_BASE=${process.env.NODE_BASE ?? 'node:24-bookworm-slim'}`,
      '-t',
      API_IMAGE,
      join(ROOT, 'api'),
    );
    if (!imageExists(PG_IMAGE)) {
      docker(
        'build',
        '-q',
        '--build-arg',
        'PG_MAJOR=18',
        '-t',
        PG_IMAGE,
        join(ROOT, 'postgres'),
      );
    }
    if (!imageExists(KC_IMAGE)) {
      docker('build', '-q', '-t', KC_IMAGE, join(ROOT, 'keycloak'));
    }

    // Chosen up front: Keycloak puts the address it is reached at into every
    // token, and the API validates against the same string.
    const [kcPort, apiPort, natsPort, monitorPort] = await Promise.all([
      freePort(),
      freePort(),
      freePort(),
      freePort(),
    ]);
    const keycloakUrl = `https://localhost:${kcPort}`;

    const secretMount = (name: string) =>
      `${join(ROOT, 'secrets', name)}:/run/secrets/${name}:ro`;

    // --- Postgres ----------------------------------------------------------
    //
    // The deployment's own image, so the extensions, the TLS enforcement and
    // the least-privilege roles its init script creates are the real ones. No
    // volume: the data lives in the container and goes with it, which is what
    // makes every run start clean.
    docker(
      'run',
      '-d',
      '--name',
      PG_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'postgres',
      '-e',
      'POSTGRES_USER=postgres',
      '-e',
      'POSTGRES_PASSWORD_FILE=/run/secrets/postgres_superuser_password',
      '-e',
      'POSTGRES_DB=postgres',
      '-e',
      'GUARDIAN_DB_NAME=guardian',
      '-e',
      'GUARDIAN_DB_USER=guardian',
      '-e',
      'GUARDIAN_DB_PASSWORD_FILE=/run/secrets/guardian_db_password',
      '-e',
      'KEYCLOAK_DB_NAME=keycloak',
      '-e',
      'KEYCLOAK_DB_USER=keycloak',
      '-e',
      'KEYCLOAK_DB_PASSWORD_FILE=/run/secrets/keycloak_db_password',
      '-v',
      secretMount('postgres_superuser_password'),
      '-v',
      secretMount('guardian_db_password'),
      '-v',
      secretMount('keycloak_db_password'),
      // Staged by setup.sh with in-container ownership applied; the server
      // refuses to start on a key it does not own.
      '-v',
      'guardian_pgtls:/etc/postgresql/tls:ro',
      '--tmpfs',
      '/run/postgresql:uid=999,gid=999,mode=0700',
      PG_IMAGE,
    );

    // A ready socket is not a ready database: the image restarts the server
    // during init, so a connection can succeed before the roles exist.
    await waitFor('postgres', () => {
      docker(
        'exec',
        PG_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-d',
        'guardian',
        '-c',
        'SELECT 1',
      );
      return true;
    });

    // --- the leaf node -----------------------------------------------------
    const source = credentialPath();
    const credential = source ? readCredential(source) : mintCredential();
    const staged: StagedCredential = {
      credential,
      source,
      enrolled: source !== null,
    };

    if (credential.formatVersion !== 2) {
      throw new Error(
        `credential formatVersion is ${credential.formatVersion}; this Guardian reads 2`,
      );
    }
    for (const field of ['credsPath', 'caPath'] as const) {
      const path = credential.server[field];
      if (dirname(path) !== '/etc/nats') {
        throw new Error(
          `credential expects ${field} at ${path}; the mount has to move`,
        );
      }
    }

    // Verbatim. On a private network the node is the only thing on 4222, so the
    // listener ports stay where the traveller put them and everything deciding
    // identity, trust or routing is exactly what it wrote.
    const conf = join(work, 'nats');
    mkdirSync(conf, { recursive: true });
    writeFileSync(join(conf, 'nats-server.conf'), credential.server.config);
    writeFileSync(
      join(conf, basename(credential.server.credsPath)),
      credential.node.creds,
    );
    writeFileSync(
      join(conf, basename(credential.server.caPath)),
      credential.server.ca,
    );

    const gateway = docker(
      'network',
      'inspect',
      NETWORK,
      '-f',
      '{{ (index .IPAM.Config 0).Gateway }}',
    );
    const hosts = join(work, 'hosts');
    writeFileSync(
      hosts,
      `${gateway}\tlocalhost\n::1\tip6-localhost ip6-loopback\n`,
    );

    docker(
      'run',
      '-d',
      '--name',
      NATS_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'nats',
      '-v',
      `${join(conf, 'nats-server.conf')}:/etc/nats/nats-server.conf:ro`,
      '-v',
      `${join(conf, basename(credential.server.credsPath))}:${credential.server.credsPath}:ro`,
      '-v',
      `${join(conf, basename(credential.server.caPath))}:${credential.server.caPath}:ro`,
      '-v',
      `${hosts}:/etc/hosts:ro`,
      NATS_IMAGE,
    );

    forwarders.push(
      await forward(natsPort, () => `${containerAddress(NATS_CONTAINER)}:4222`),
      await forward(
        monitorPort,
        () => `${containerAddress(NATS_CONTAINER)}:8222`,
      ),
    );
    const natsMonitorUrl = `http://localhost:${monitorPort}`;
    await waitFor(
      'nats-server',
      async () => (await fetch(`${natsMonitorUrl}/healthz`)).ok,
    );

    // --- Keycloak ----------------------------------------------------------
    //
    // Strict FIPS, BCFKS keystores, the rendered realm: the identity provider a
    // deployment is accredited on rather than a dev-mode stand-in. It is also
    // the slowest thing here, which is the price of that.
    docker(
      'run',
      '-d',
      '--name',
      KC_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'keycloak',
      '-e',
      'KC_DB=postgres',
      '-e',
      'KC_DB_URL=jdbc:postgresql://postgres:5432/keycloak?ssl=true&sslmode=verify-full&sslrootcert=/opt/keycloak/tls/ca.crt',
      '-e',
      'KC_DB_USERNAME=keycloak',
      '-e',
      'KC_DB_PASSWORD_FILE=/run/secrets/keycloak_db_password',
      '-e',
      'KC_FIPS_MODE=strict',
      '-e',
      'KC_HTTPS_KEY_STORE_FILE=/opt/keycloak/tls/keycloak.bcfks',
      '-e',
      'KC_HTTPS_KEY_STORE_TYPE=bcfks',
      '-e',
      'KC_HTTPS_KEY_STORE_PASSWORD_FILE=/run/secrets/keycloak_keystore_password',
      '-e',
      'KC_HTTPS_TRUST_STORE_FILE=/opt/keycloak/tls/truststore.bcfks',
      '-e',
      'KC_HTTPS_TRUST_STORE_TYPE=bcfks',
      '-e',
      'KC_HTTPS_TRUST_STORE_PASSWORD_FILE=/run/secrets/keycloak_truststore_password',
      '-e',
      'KC_HTTP_ENABLED=false',
      '-e',
      'KC_TRUSTSTORE_PATHS=/opt/keycloak/tls/ca.crt',
      // The address the suite reaches it at, which is therefore the `iss` of
      // every token and what the API is told to expect.
      '-e',
      'KC_HOSTNAME=https://keycloak:8443',
      '-e',
      'KC_HOSTNAME_STRICT=true',
      '-e',
      'KC_HEALTH_ENABLED=true',
      '-e',
      'KC_HTTP_MANAGEMENT_SCHEME=http',
      '-e',
      `KC_BOOTSTRAP_ADMIN_USERNAME=${process.env.KC_BOOTSTRAP_ADMIN_USERNAME ?? 'bootstrap-admin'}`,
      '-e',
      'KC_BOOTSTRAP_ADMIN_PASSWORD_FILE=/run/secrets/keycloak_bootstrap_password',
      '-e',
      `KC_IMPORT_REALM_FILE=${process.env.KC_IMPORT_REALM_FILE ?? 'standalone.json'}`,
      '-e',
      'KC_LOG_LEVEL=warn',
      '-v',
      secretMount('keycloak_db_password'),
      '-v',
      secretMount('keycloak_bootstrap_password'),
      '-v',
      secretMount('keycloak_keystore_password'),
      '-v',
      secretMount('keycloak_truststore_password'),
      '-v',
      'guardian_kctls:/opt/keycloak/tls:ro',
      '-v',
      `${join(ROOT, 'runtime', 'realms')}:/opt/keycloak/data/import-available:ro`,
      // 'exec' is required, not incidental: BouncyCastle FIPS dlopen()s a probe
      // library out of /tmp during self-test, and a noexec mount disables FIPS.
      '--tmpfs',
      '/tmp:mode=1777,exec',
      KC_IMAGE,
      'start',
      '--optimized',
      '--import-realm',
    );

    forwarders.push(
      await forward(kcPort, () => `${containerAddress(KC_CONTAINER)}:8443`),
    );
    // The container reports healthy on its management port well before the
    // realm is imported and the endpoints answer -- "Request received during
    // bootstrapping" is a 503 -- so what is waited on is the discovery
    // document, which is the first thing a client actually needs.
    const discovery = `${keycloakUrl}/realms/guardian/.well-known/openid-configuration`;
    await waitFor('keycloak', async () => (await fetch(discovery)).ok);

    // And read the issuer back rather than assuming it. Keycloak stamps this
    // into the `iss` of every token and the API has to expect the same string,
    // and what it settles on is not simply what KC_HOSTNAME was set to: a port
    // given there is ignored in favour of the one it listens on. The suite
    // still dials the forwarder -- `iss` is a string to be matched, not an
    // address the client has to have used.
    const issuer = (
      (await (await fetch(discovery)).json()) as { issuer: string }
    ).issuer;

    // --- the API -----------------------------------------------------------
    //
    // Enrolled with the same credential the leaf node runs, so its callout
    // admits conflux clients on both paths.
    writeFileSync(join(work, 'credential'), JSON.stringify(credential));

    docker(
      'run',
      '-d',
      '--name',
      API_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'api',
      '-e',
      'NODE_ENV=production',
      '-e',
      'PORT=3001',
      '-e',
      `OIDC_ISSUER_URL=${issuer}`,
      '-e',
      'OIDC_AUDIENCE=guardian-api',
      // Fetched over the private network rather than back out through the
      // forwarder, which is what a deployment does too.
      '-e',
      'OIDC_JWKS_URI_INTERNAL=https://keycloak:8443/realms/guardian/protocol/openid-connect/certs',
      '-e',
      'DATABASE_URL_FILE=/run/secrets/guardian_database_url',
      '-e',
      'NODE_EXTRA_CA_CERTS=/srv/app/tls/ca.crt',
      '-e',
      'GUARDIAN_CREDENTIAL_FILE=/run/secrets/guardian_credential',
      '-e',
      'VEILNET_LOCAL_URL=nats://nats:4222',
      // What a conflux node is told to dial. The suite plays those nodes from
      // the host, so this is the forwarder -- and it is the one value in a
      // node's credentials that nobody but the operator can know.
      '-e',
      `VEILNET_NODE_PUBLIC_URL=nats://localhost:${natsPort}`,
      '-e',
      'VEILNET_CONFLUX_AUTH_TTL_SECONDS=300',
      '-e',
      'SEAL_KEY_FILE=/run/secrets/guardian_seal_key',
      '-e',
      'SEAL_KEY_VERSION=1',
      '-e',
      'TURN_AUTH_SECRET_FILE=/run/secrets/turn_auth_secret',
      '-e',
      'TURN_PUBLIC_HOST=turn.e2e.internal',
      '-e',
      'TURN_REALM=veilnet.local',
      '-v',
      secretMount('guardian_database_url'),
      '-v',
      secretMount('guardian_seal_key'),
      '-v',
      secretMount('turn_auth_secret'),
      '-v',
      `${join(work, 'credential')}:/run/secrets/guardian_credential:ro`,
      '-v',
      'guardian_catls:/srv/app/tls:ro',
      // The API answers the traveller's callouts as well as its own node's, so
      // it dials `tls://localhost:4222` and needs localhost to mean the host.
      '-v',
      `${hosts}:/etc/hosts:ro`,
      '--tmpfs',
      '/tmp:mode=1777',
      API_IMAGE,
    );

    forwarders.push(
      await forward(apiPort, () => `${containerAddress(API_CONTAINER)}:3001`),
    );
    await waitFor('api', healthy(API_CONTAINER));

    return {
      staged,
      apiUrl: `http://localhost:${apiPort}`,
      keycloakUrl,
      issuer,
      natsUrl: `nats://localhost:${natsPort}`,
      natsMonitorUrl,
      // A leaf dials 7422 and a client dials 4222 on the same host. This
      // process is on the host already, so `localhost` needs no help here.
      travellerUrl: credential.server.leafUrl
        ? credential.server.leafUrl.replace(/:\d+$/, ':4222')
        : null,
      kcadm: (...args: string[]) =>
        docker(
          'exec',
          '-i',
          KC_CONTAINER,
          '/opt/keycloak/bin/kcadm.sh',
          ...args,
        ),
      stop,
    };
  } catch (error) {
    // Whatever came up before the failure still has to come down.
    const logs = [PG_CONTAINER, KC_CONTAINER, API_CONTAINER, NATS_CONTAINER]
      .map((c) => {
        try {
          return `\n--- ${c} ---\n${docker('logs', '--tail', '15', c)}`;
        } catch {
          return '';
        }
      })
      .join('');
    await stop();
    throw new Error(`${(error as Error).message}${logs}`);
  }
}

function imageExists(image: string): boolean {
  try {
    docker('image', 'inspect', image);
    return true;
  } catch {
    return false;
  }
}

/** Whether the leaf node has attached to a traveller, waited for not assumed. */
export async function leafAttached(deployment: Deployment): Promise<boolean> {
  if (!deployment.staged.enrolled || !deployment.travellerUrl) return false;

  for (let i = 0; i < 60; i += 1) {
    try {
      const leafz = (await (
        await fetch(`${deployment.natsMonitorUrl}/leafz`)
      ).json()) as { leafs?: { account?: string }[] };
      if ((leafz.leafs ?? []).some((l) => l.account === 'CONFLUX')) return true;
    } catch {
      // The node is up before its remote is; not attached yet is not an error.
    }
    await sleep(500);
  }
  return false;
}
