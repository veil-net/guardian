import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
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
import { join } from 'node:path';

import { AnchorClient } from '../../src/anchor/anchor.client';
import {
  loadAnchorConfig,
  type AnchorConfig,
} from '../../src/anchor/anchor.config';
import { AnchorDaemon } from '../../src/anchor/anchor.daemon';
import type { GuardianCredential } from '../../src/guardian/guardian.credential';

/**
 * A whole Guardian deployment, brought up for the run and taken down after.
 *
 * Postgres, Keycloak in strict FIPS mode and the API -- the deployment's real
 * images with the deployment's real TLS material, on a private docker network,
 * **publishing nothing**. What the suite exercises is the stack a deployment is
 * accredited on, not a convenient stand-in for it.
 *
 * The services find each other by container alias, exactly as they do under
 * compose: `postgres:5432`, `keycloak:8443`. The suite runs on the host, so it
 * reaches in through loopback forwarders opened here -- ephemeral, bound to
 * 127.0.0.1, closed at teardown. TLS stays honest through them, because every
 * certificate names `localhost` alongside its service name.
 *
 * **Nothing here assumes a traveller on this machine any more.** It used to:
 * the leaf node dialled a URL a traveller had written into a credential, where
 * `localhost` meant the host rather than the container, so both the leaf and the
 * API were given an `/etc/hosts` in which `localhost` was this network's
 * gateway. That went with the leaf node. Guardian makes exactly one outbound
 * call now -- its own delegation renewal -- and nothing in this suite needs it
 * to succeed, because a failed renewal is required not to stop anything.
 *
 * The realm credential is **minted here, with a real `anchord`**, rather than
 * being stood in for. A genesis root, a guardian realm root, and a real
 * delegation between them: so the API verifies a chain that was actually signed,
 * against a genesis it was actually given, and the `pathLen` it enforces is one
 * anchor put there. A hand-written document would test the parser and nothing
 * else.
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
const COLLECTOR_CONTAINER = `${PREFIX}-collector`;
const PROMETHEUS_CONTAINER = `${PREFIX}-prometheus`;

/**
 * The volume the API writes node credentials into and the collector reads.
 *
 * Named for the prefix so `sweep()` finds it: a killed run otherwise leaves one
 * fleet's credentials where the next run's collector reads them, and a node
 * that should be refused would be admitted by a file nobody meant to keep.
 */
const COLLECTOR_VOLUME = `${PREFIX}-collector-credentials`;

const PG_IMAGE = 'guardian/postgres:18.6';
const KC_IMAGE = 'guardian/keycloak:26.7.1';
const API_IMAGE = 'guardian/api:0.1.0';
const COLLECTOR_IMAGE = 'guardian/collector:0.144.0';
const PROMETHEUS_IMAGE = 'guardian/prometheus:3.8.1';

const docker = (...args: string[]): string =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/**
 * A container's output, **both streams**.
 *
 * `docker logs` puts container stdout on stdout and container stderr on stderr,
 * and `docker()` above reads only the first. Anything that logs to stderr --
 * which is most things, the collector and anchord included -- comes back empty
 * through it, so a readiness check written on `docker('logs', …)` waits the full
 * two minutes and then reports that a perfectly healthy container never became
 * ready. That is exactly what happened, and it is why this exists separately
 * rather than as a flag on the one above.
 */
const dockerLogs = (container: string): string => {
  const result = spawnSync('docker', ['logs', container], { encoding: 'utf8' });

  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
};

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
  const find = (kind: 'container' | 'network' | 'volume'): string[] => {
    const base =
      kind === 'container'
        ? ['ps', '-aq']
        : kind === 'network'
          ? ['network', 'ls', '-q']
          : ['volume', 'ls', '-q'];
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

  // Volumes last, because a container holding one refuses the removal. This is
  // the collector's credential file: left behind, the next run's collector
  // would start against a previous fleet's credentials and admit machines this
  // deployment has never heard of.
  const volumes = find('volume');
  if (volumes.length > 0) quietly('volume', 'rm', '-f', ...volumes);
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

/** Whether a file on disk is an artifact this build reads at all. */
function isRealmCredential(path: string): boolean {
  try {
    const doc = readCredential(path) as Partial<GuardianCredential>;

    return doc.formatVersion === 1 && doc.kind === 'realm';
  } catch {
    return false;
  }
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
 * A realm credential, minted for this run with a real `anchord`.
 *
 * A genesis root, a guardian realm root, and a genuine delegation between them.
 * Nothing here is stood in for, and that is the point: the API verifies this
 * chain the way it verifies a real one — by minting a throwaway anchor under it
 * and checking that against the genesis — so a hand-written document would fail
 * at the first thing that matters rather than exercising it.
 *
 * `pathLen: 1`, which is what tier2 buys: one level of sub-realms. That is the
 * arrangement the product is for, so it is the one the suite runs against. A
 * separate case covers 0, where sub-realms are refused.
 *
 * The daemon runs on the host from `./bin`, lives for the length of this call,
 * and is stopped before it returns. Nothing about it reaches the deployment —
 * the API spawns its own inside its own container.
 */
export async function mintRealmCredential(
  options: { pathLen?: number; delegationDays?: number } = {},
): Promise<GuardianCredential> {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'guardian-e2e-anchor-'));

  const config: AnchorConfig = {
    ...loadAnchorConfig({}),
    binary: join(ROOT, 'bin', 'anchord-linux-amd64'),
    runtimeDir,
    credentialsDir: join(runtimeDir, 'creds'),
    socketPath: join(runtimeDir, 'd.sock'),
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
  };

  const daemon = new AnchorDaemon(config);
  const client = new AnchorClient(daemon, config);

  try {
    await client.ready();

    const genesis = await client.generateRealmRoot();
    const realm = await client.generateRealmRoot();

    const now = new Date();
    const notAfter = new Date(
      now.getTime() + (options.delegationDays ?? 90) * 86_400_000,
    );

    const { chain } = await client.issueRealmCred({
      root: { source: { $case: 'inline', inline: genesis.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      subjectPublicKey: realm.publicKey,
      pathLen: options.pathLen ?? 1,
      notBeforeUnixNanos: BigInt(now.getTime()) * 1_000_000n,
      notAfterUnixNanos: BigInt(notAfter.getTime()) * 1_000_000n,
    });

    return {
      formatVersion: 1,
      kind: 'realm',
      guardianId: 'g-e2e',
      guardianName: 'E2E',
      // tier2 is the pathLen the delegation above actually carries. The two
      // agree here on purpose; a case that makes them disagree asserts the
      // warning rather than a refusal, because the signature is what decides.
      tier: (options.pathLen ?? 1) >= 1 ? 'tier2' : 'tier1',
      realmId: realm.realmId,
      genesis: genesis.publicKey.toString('hex'),
      parent: genesis.realmId,
      pub: realm.publicKey.toString('hex'),
      key: realm.seed.toString('hex'),
      chain: Buffer.from(chain).toString('base64'),
      notAfter: notAfter.toISOString(),
      severedAt: null,
      bootstrap: [],
      // Pointed at a host nothing answers on, deliberately. The delegation
      // renewal is required to fail without stopping anything, and a suite that
      // never exercises the failing path never checks that.
      renewalUrl: 'https://renewal.invalid/guardians/g-e2e/delegation',
      renewalToken: 'g-e2e.not-a-real-secret',
      release: {
        manifestUrl: 'https://renewal.invalid/anchor/release',
        pin: null,
        binaries: [],
      },
      issuedAt: now.toISOString(),
    };
  } finally {
    await daemon.onApplicationShutdown();
    rmSync(runtimeDir, { recursive: true, force: true });
  }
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
  /** The realm the ingested credential delegated, as anchor names it. */
  realmId: string;
  /** `host:port` of the collector, as a node inside the network dials it. */
  otlpEndpoint: string;
  /** The private network, for a test that wants to put a machine on it. */
  network: string;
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
      // The named context compose declares, spelled the way `docker build`
      // spells it. The image supervises anchord, so without this the build
      // fails on a COPY that reads as a registry pull and says nothing about
      // ./bin -- which is the failure this line exists to avoid.
      '--build-context',
      `anchorbin=${join(ROOT, 'bin')}`,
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
    if (!imageExists(COLLECTOR_IMAGE)) {
      docker('build', '-q', '-t', COLLECTOR_IMAGE, join(ROOT, 'collector'));
    }
    if (!imageExists(PROMETHEUS_IMAGE)) {
      docker('build', '-q', '-t', PROMETHEUS_IMAGE, join(ROOT, 'prometheus'));
    }
    if (!imageExists(KC_IMAGE)) {
      docker('build', '-q', '-t', KC_IMAGE, join(ROOT, 'keycloak'));
    }

    // Chosen up front: Keycloak puts the address it is reached at into every
    // token, and the API validates against the same string.
    const [kcPort, apiPort] = await Promise.all([freePort(), freePort()]);
    // Under /auth, which the image is built with: in a deployment caddy puts
    // Keycloak and the console on one address, and Keycloak owns that path.
    const keycloakUrl = `https://localhost:${kcPort}/auth`;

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

    // --- the realm credential ----------------------------------------------
    //
    // Whatever a real deployment was given, or one minted here with a real
    // anchord. Both paths end in a document the API has to verify against a
    // genesis it was handed, which is the thing worth exercising.
    // A real deployment's own credential when there is one, so the suite
    // exercises the artifact an operator was actually handed. One from a
    // product version that no longer exists is not that, and is stepped over
    // loudly rather than failing a run on a developer machine that still has an
    // old deployment sitting beside this checkout.
    let source = credentialPath();
    if (source && !isRealmCredential(source)) {
      console.warn(
        `${source} is not a realm credential this build can read; minting one ` +
          'with anchord instead.',
      );
      source = null;
    }

    const credential = source
      ? readCredential(source)
      : await mintRealmCredential();
    const staged: StagedCredential = {
      credential,
      source,
      enrolled: source !== null,
    };

    if (credential.formatVersion !== 1 || credential.kind !== 'realm') {
      throw new Error(
        `${source ?? 'the minted credential'} is formatVersion ` +
          `${credential.formatVersion} kind ${String(credential.kind)}, and this ` +
          'guardian reads formatVersion 1 kind "realm". Both are compared for ' +
          'equality and refused on mismatch, which is what the deployment does ' +
          'too. Move the old artifact aside, or set GUARDIAN_CREDENTIAL to one ' +
          'this build can read; with neither, the suite mints its own.',
      );
    }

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
      'KC_HOSTNAME=https://keycloak:8443/auth',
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
    // Five minutes, not two. Keycloak in strict FIPS imports a realm on first
    // start -- Liquibase, then the realm document, then the WebAuthn and OTP
    // policies -- and on a machine that has just built an image it routinely
    // runs past two minutes. A deadline that is sometimes enough produces a
    // suite that fails for a reason that has nothing to do with what it tests,
    // which is worse than one that waits.
    await waitFor('keycloak', async () => (await fetch(discovery)).ok, 600);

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
      'OIDC_JWKS_URI_INTERNAL=https://keycloak:8443/auth/realms/guardian/protocol/openid-connect/certs',
      '-e',
      'DATABASE_URL_FILE=/run/secrets/guardian_database_url',
      '-e',
      'NODE_EXTRA_CA_CERTS=/srv/app/tls/ca.crt',
      '-e',
      'GUARDIAN_CREDENTIAL_FILE=/run/secrets/guardian_credential',
      // What a commissioned machine is told to come back to: the container
      // alias, because the machines that use it are containers on this network.
      //
      // Not the host forwarder, and the difference matters. conflux checks that
      // a manifest's renewalUrl names the same host as its own --api, which is
      // the check that stops a stored field redirecting a POST -- so a manifest
      // written for `localhost:<ephemeral>` is one no container can install.
      // The suite's own machine-route tests build their requests against the
      // forwarder regardless, because they are the client rather than the
      // document.
      '-e',
      'GUARDIAN_API_URL=http://api:3001',
      // The collector, by container alias, exactly as under compose. Every
      // manifest issued in this run carries it, so the export block and the
      // per-node credential are exercised rather than defaulted away.
      '-e',
      'GUARDIAN_OTLP_ENDPOINT=collector:4317',
      '-e',
      'GUARDIAN_OTLP_INSECURE=true',
      '-e',
      'GUARDIAN_COLLECTOR_HTPASSWD=/srv/app/collector/nodes.htpasswd',
      // A real Prometheus, queried by container alias exactly as under compose.
      // No node is exporting in this suite, so what it answers is an empty
      // result -- which is the interesting case: "nothing is reporting" and
      // "the store is unreachable" have to be distinguishable, and only a real
      // store on the other end proves they are.
      '-e',
      'GUARDIAN_PROMETHEUS_URL=http://prometheus:9090',
      '-e',
      'SEAL_KEY_FILE=/run/secrets/guardian_seal_key',
      '-e',
      'SEAL_KEY_VERSION=1',
      '-v',
      secretMount('guardian_database_url'),
      '-v',
      secretMount('guardian_seal_key'),
      '-v',
      `${join(work, 'credential')}:/run/secrets/guardian_credential:ro`,
      '-v',
      'guardian_catls:/srv/app/tls:ro',
      // Shared with the collector, and written from this side. Named for the
      // run so a killed suite does not leave one fleet's credentials where the
      // next run's collector will read them.
      '-v',
      `${COLLECTOR_VOLUME}:/srv/app/collector`,
      '--tmpfs',
      '/tmp:mode=1777',
      API_IMAGE,
    );

    forwarders.push(
      await forward(apiPort, () => `${containerAddress(API_CONTAINER)}:3001`),
    );
    await waitFor('api', healthy(API_CONTAINER));

    // --- Prometheus --------------------------------------------------------
    //
    // Before the API, because the API queries it. Internal-only under compose
    // and unpublished here for the same reason: it holds every node's
    // operational detail and has no authentication of its own.
    docker(
      'run',
      '-d',
      '--name',
      PROMETHEUS_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'prometheus',
      PROMETHEUS_IMAGE,
    );

    await waitFor('prometheus', async () => {
      const address = containerAddress(PROMETHEUS_CONTAINER);
      if (!address) return false;

      return (await fetch(`http://${address}:9090/-/ready`)).ok;
    });

    // --- the collector -----------------------------------------------------
    //
    // Read off the image rather than assumed: `node` is uid 1000 on the stock
    // base and 10001 on the FIPS one, and setup.sh does exactly this for the
    // same reason.
    const nodeUid = docker(
      'run',
      '--rm',
      '--entrypoint',
      'id',
      API_IMAGE,
      '-u',
    );

    //
    // After the API, because the API writes the credential file the collector
    // reads at startup. A collector started first refuses every node until it
    // is restarted, which is a real ordering constraint rather than a test
    // detail -- compose expresses it as `depends_on: api: service_healthy`.
    docker(
      'run',
      '-d',
      '--name',
      COLLECTOR_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'collector',
      '-v',
      `${COLLECTOR_VOLUME}:/etc/otelcol/credentials:ro`,
      // The same uid the API wrote that file with. It is 0600 and owned by the
      // writer, and the upstream collector image runs as 10001 -- so without
      // this it exits at startup with "permission denied" on a file that is
      // there. compose expresses the same thing as `user: ${NODE_UID}`.
      '--user',
      `${nodeUid}:${nodeUid}`,
      COLLECTOR_IMAGE,
    );

    await waitFor('collector', () => {
      const logs = dockerLogs(COLLECTOR_CONTAINER);

      // It exits rather than retrying when its credential file is missing, so a
      // dead container has to be reported as dead rather than waited out for
      // two minutes. `basicauth` refuses to start without an htpasswd, which is
      // the right behaviour and the reason the API creates the directory in its
      // own image -- see api/Dockerfile.
      if (
        docker('inspect', '-f', '{{ .State.Running }}', COLLECTOR_CONTAINER) ===
        'false'
      ) {
        throw new Error(`the collector exited:\n${logs}`);
      }

      return logs.includes('Everything is ready');
    });

    return {
      staged,
      apiUrl: `http://localhost:${apiPort}`,
      keycloakUrl,
      issuer,
      realmId: credential.realmId,
      otlpEndpoint: 'collector:4317',
      network: NETWORK,
      // A leaf dials 7422 and a client dials 4222 on the same host. This
      // process is on the host already, so `localhost` needs no help here.
      kcadm: (...args: string[]) => {
        try {
          return docker(
            'exec',
            '-i',
            KC_CONTAINER,
            '/opt/keycloak/bin/kcadm.sh',
            ...args,
          );
        } catch (error) {
          // execFileSync puts the whole command line in its message, and kcadm
          // takes its passwords as arguments -- they stay out of the report.
          const hidden = args.filter((_, i) =>
            ['--password', '--trustpass'].includes(args[i - 1]),
          );
          const message = hidden.reduce(
            (m, value) => m.split(value).join('***'),
            error instanceof Error ? error.message : String(error),
          );
          throw new Error(message);
        }
      },
      stop,
    };
  } catch (error) {
    // Whatever came up before the failure still has to come down.
    const logs = [
      PG_CONTAINER,
      KC_CONTAINER,
      API_CONTAINER,
      COLLECTOR_CONTAINER,
    ]
      .map((c) => {
        try {
          return `\n--- ${c} ---\n${dockerLogs(c).split('\n').slice(-15).join('\n')}`;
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
