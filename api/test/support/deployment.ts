import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  connect as tcpConnect,
  type AddressInfo,
  type Server,
} from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { AnchorClient } from '../../src/anchor/anchor.client';
import {
  Capability,
  CredentialLink_Kind,
} from '../../src/anchor/gen/anchor/v1/credentials';
import type { GuardianCredential } from '../../src/guardian/guardian.credential';
import { inline } from '../../src/realm/realm.chain';
import { givenCredential, PINNED_BIN } from '../../src/testing/credential';
import { startSigner } from '../../src/testing/signer';
import { confluxSource } from './conflux';

/**
 * A whole Guardian deployment, brought up for the run and taken down after.
 *
 * Postgres, Keycloak in strict FIPS mode, the API, Prometheus and the
 * collector -- the deployment's real images with the deployment's real TLS
 * material, on a private docker network, **publishing nothing and reaching
 * nothing**: the network is `--internal`, so no container in it has egress, and
 * every case runs as an offline deployment does. What the suite exercises is
 * the stack a deployment is accredited on, not a convenient stand-in for it.
 *
 * The services find each other by container alias, exactly as they do under
 * compose: `postgres:5432`, `keycloak:8443`. The suite runs on the host, so it
 * reaches in through loopback forwarders opened here -- ephemeral, bound to
 * 127.0.0.1, closed at teardown. TLS stays honest through them, because every
 * certificate names `localhost` alongside its service name.
 *
 * **Traveller is a stub on that network** (`traveller-stub.mjs`), built from
 * traveller's contract and answering `POST /guardians/:id/delegation` over
 * HTTPS as `deployment.traveller` tells it to. No test reaches the live API.
 *
 * The realm credential is **the CI tree's**, `ci/tree/guardian.credentials`
 * (`src/testing/credential.ts`) — offline, under a genesis nothing real trusts —
 * and never `secrets/guardian_credential`, a deployment's own, whose
 * renewal bearer a suite that ingested it would present to a real
 * `renewalUrl`. The API image takes its anchord out of conflux, as a
 * deployment's does: the conflux checkout's build (`CONFLUX_SRC`), handed to
 * the image as a local conflux, as `setup.sh --conflux` does. That build has
 * to carry the pair pinned to the credential's genesis, or the API refuses to
 * boot on it. So the API signs under the pin and verifies
 * chains that were actually signed, and the `pathLen` it enforces is the one
 * the realm above put there. The network has no way out all the same, so
 * nothing a test does can reach anything beyond this host.
 *
 * Every image is built under this suite's own tag, so nothing it builds ever
 * takes a tag the deployment runs.
 *
 * Everything created here is named `guardian-e2e-*` and labelled `guardian-e2e`,
 * and `sweep()` removes anything wearing either, the work directories in the
 * temp directory included. A run killed half way through -- ^C, a crashed jest,
 * a closed laptop -- leaves what no `afterAll` will ever reach, so the next run
 * clears it before it starts. By hand:
 *
 *   docker rm -f $(docker ps -aqf name=guardian-e2e)
 *   docker network rm $(docker network ls -qf name=guardian-e2e)
 *   rm -rf "${TMPDIR:-/tmp}"/guardian-e2e-*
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
const TRAVELLER_CONTAINER = `${PREFIX}-traveller`;

/**
 * The volume the API writes node credentials into and the collector reads.
 *
 * Named for the prefix so `sweep()` finds it: a killed run otherwise leaves one
 * fleet's credentials where the next run's collector reads them, and a node
 * that should be refused would be admitted by a file nobody meant to keep.
 */
const COLLECTOR_VOLUME = `${PREFIX}-collector-credentials`;

/** Never a tag the deployment runs: see the note at the top. */
const image = (service: string) => `${PREFIX}/${service}:test`;
const PG_IMAGE = image('postgres');
const KC_IMAGE = image('keycloak');
const API_IMAGE = image('api');
const COLLECTOR_IMAGE = image('collector');
const PROMETHEUS_IMAGE = image('prometheus');

const NODE_BASE = process.env.NODE_BASE ?? 'node:26-trixie-slim';
/**
 * Keycloak's Debian stages' base, when one is given: behind a proxy that
 * inspects TLS, a base that trusts its CA, as `NODE_BASE` is for the API. Left
 * to the Dockerfile's pinned default otherwise.
 */
const DEBIAN_BASE = process.env.DEBIAN_BASE;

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
const dockerLogs = (container: string, sinceStart = false): string => {
  const since = sinceStart
    ? ['--since', docker('inspect', '-f', '{{ .State.StartedAt }}', container)]
    : [];
  const result = spawnSync('docker', ['logs', ...since, container], {
    encoding: 'utf8',
  });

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

  // And every run's work directory in the temp directory: the API image's
  // build context, a conflux among it, some 63 MB a run, which a run kept by
  // E2E_KEEP or killed half way through leaves there. Only this user's: on a
  // shared host another's is theirs, and one this user cannot remove fails
  // nothing but itself.
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(`${PREFIX}-`)) continue;
    const path = join(tmpdir(), name);
    try {
      if (lstatSync(path).uid !== process.getuid?.()) continue;
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      console.warn(`Left ${path}: ${(error as Error).message}`);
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
  for (const name of ['anchord-linux-amd64', 'anchorctl-linux-amd64']) {
    if (!existsSync(join(PINNED_BIN, name))) {
      return `no bin/${name} -- fetch dev-latest from veil-net/anchor-public-releases: ci/anchor-pair.sh bin`;
    }
  }
  try {
    givenCredential();
  } catch (error) {
    return (error as Error).message;
  }
  for (const name of [
    'postgres_superuser_password',
    'guardian_seal_key',
    'inventory_token',
  ]) {
    if (!secret(name)) return `no secrets/${name} -- run ./setup.sh first`;
  }
  if (!existsSync(join(ROOT, 'secrets', 'realms'))) {
    return 'no rendered realm in secrets/realms -- run ./setup.sh first';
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

// --- the realm credential -------------------------------------------------

/** A guardian id as traveller issues them: twenty alphanumerics. */
const GUARDIAN_ID = 'E2EGuardian000000001';

/** Where the stub answers, as the API on the network reaches it. */
const RENEWAL_URL = `https://traveller/guardians/${GUARDIAN_ID}/delegation`;

/** One delegation, as the stub or a credential carries it. */
export interface Delegation {
  chain: string;
  notAfter: string;
}

/**
 * The credentials a run is deployed from, every one of them the CI tree's
 * `guardian.credentials`, under the genesis the CI pair is pinned to. Nothing
 * is minted. Only unsigned fields differ, in this run's own copies, and only
 * as the cases need:
 *
 *  - `credential`: what the deployment ingests, with a renewal pair pointing at
 *    the stub, so the API renews against it; the run's renewal lead makes it
 *    due at every boot.
 *  - `renewed`: the stub's answer to a renewal: the same chain and date, as
 *    traveller answers until a paid period rolls over.
 *  - `fresh`: the same credential re-issued for an offline deployment: issued
 *    later, with no renewal pair.
 *
 * And what the pinned `anchord` reads off its chain, which the API must report:
 * the realm, and the signed `pathLen`.
 */
export interface Tree {
  credential: GuardianCredential;
  renewed: Delegation;
  fresh: GuardianCredential;
  realmId: string;
  pathLen: number;
}

/** How long the run's delegation has left: under the year's lead, so it is due. */
const DELEGATION_DAYS = 200;

/**
 * The tree, made and read with the pinned `anchord` on the host. The given test
 * guardian realm is delegated until 2036, so no renewal of it would ever fall
 * due; the run delegates a fresh test guardian realm beneath `given` (`pathLen: 1`,
 * still allowing flat sub-realms at `pathLen: 0` and nodes beneath them) for
 * `DELEGATION_DAYS`, which the year's lead the API is given makes due at every
 * boot. Then one anchor is issued beneath it, so the chain is verified to the
 * genesis rather than parsed. Works with any offline test credential of
 * `pathLen >= 2` (dev-genesis CI credential or `ci/tree/`), with no parent key
 * file needed.
 */
export async function givenTree(): Promise<Tree> {
  const given = givenCredential();
  // Whole seconds, as a link carries them; written as the API writes a date.
  const notAfter = new Date(
    Math.floor((Date.now() + DELEGATION_DAYS * 86_400_000) / 1000) * 1000,
  );
  const { root, chain, read } = await withSigner(async (client) => {
    const now = BigInt(Date.now()) * 1_000_000n;
    const root = await client.generateRealmRoot();
    const { chain } = await client.issueRealmCred({
      root: inline(given.key),
      rootPassphrase: undefined,
      parentChain: given.chain,
      subjectPublicKey: Buffer.from(root.publicKey),
      // Guardian only delegates one flat level of sub-realms (depth=1 -> nodes).
      pathLen: 1,
      notBeforeUnixNanos: now,
      notAfterUnixNanos: BigInt(notAfter.getTime()) * 1_000_000n,
      caps: [Capability.CAPABILITY_ALL],
      maxRealms: 0,
      maxNodes: 0,
    });
    const probe = await client.generateIdentity();
    const { chain: member } = await client.issueAnchorCred({
      root: inline(Buffer.from(root.seed)),
      rootPassphrase: undefined,
      parentChain: Buffer.from(chain),
      member: probe.id,
      notBeforeUnixNanos: now,
      notAfterUnixNanos: now + 3_600_000_000_000n,
      caps: [],
      taints: [],
    });
    return {
      root,
      chain: Buffer.from(chain),
      read: await client.inspectCredential(
        Buffer.from(member),
        inline(given.genesis),
      ),
    };
  });
  if (!read.verified) {
    throw new Error(
      `guardian.credentials does not verify to its genesis: ${read.verifyReason}`,
    );
  }
  const delegation = read.links.findLast(
    (link) => link.kind === CredentialLink_Kind.KIND_REALM,
  )!;

  const named = {
    ...given.credential,
    guardianId: GUARDIAN_ID,
    guardianName: 'E2E',
    realmId: root.realmId,
    parent: given.credential.realmId ?? given.credential.parent,
    pub: Buffer.from(root.publicKey).toString('hex'),
    key: Buffer.from(root.seed).toString('hex'),
    chain: chain.toString('base64'),
    notAfter: notAfter.toISOString(),
    // The issuer's own genesis nodes, as traveller lists them: written after
    // this guardian's own into every manifest. Unsigned, so the run's to name.
    bootstrap: ['issuer.example.gov:4700'],
  };

  return {
    credential: {
      ...named,
      renewal: {
        url: RENEWAL_URL,
        token: `${GUARDIAN_ID}.${randomBytes(24).toString('base64url')}`,
      },
    },
    // What traveller answers before a paid period rolls over: the same
    // delegation, in the same signature.
    renewed: { chain: named.chain, notAfter: named.notAfter },
    fresh: { ...named, renewal: null, issuedAt: new Date().toISOString() },
    realmId: read.realmPath.at(-1)!,
    pathLen: delegation.pathLen,
  };
}

/**
 * The pinned signing `anchord`, on the host, for the length of `fn`: up
 * (`startSigner`), handed to it, and stopped and swept away whatever it does.
 */
export async function withSigner<T>(
  fn: (client: AnchorClient) => Promise<T>,
): Promise<T> {
  const { client, stop } = await startSigner('e2e-anchor');

  try {
    return await fn(client);
  } finally {
    await stop();
  }
}

/**
 * The credential as the artifact is handed over: base64 of anchor's realm
 * manifest plus traveller's fields, with the renewal pair spelled as traveller
 * spells it and left out entirely when there is none.
 */
export function encodeCredential(credential: GuardianCredential): string {
  const { renewal, ...rest } = credential;

  return Buffer.from(
    JSON.stringify({
      ...rest,
      ...(renewal
        ? { renewalUrl: renewal.url, renewalToken: renewal.token }
        : {}),
    }),
  ).toString('base64');
}

// --- the traveller stub ------------------------------------------------------

/** What the stub answers next, until told otherwise. */
export interface StubState {
  status: number;
  delayMs?: number;
  body: unknown;
}

export interface Traveller {
  /** Changes what the stub answers from the next request on. */
  set(state: StubState): void;
  /** Every request it has been sent, oldest first. */
  requests(): { method: string; path: string; authorization: string | null }[];
}

/** traveller's answer to a renewal, as `GuardianDelegationResponseSchema` has it. */
export function renewalAnswer(delegation: Delegation): StubState {
  return {
    status: 200,
    body: {
      chain: delegation.chain,
      link: delegation.chain,
      notAfter: delegation.notAfter,
      severedAt: null,
      bootstrap: ['traveller-bootstrap.e2e:4700'],
    },
  };
}

/** A self-signed certificate for `traveller`, which the API is told to trust. */
function stubCertificate(dir: string): void {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=traveller',
      '-addext',
      'subjectAltName=DNS:traveller',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-keyout',
      join(dir, 'tls.key'),
      '-out',
      join(dir, 'tls.crt'),
    ],
    { stdio: 'ignore' },
  );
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
  /** The credentials this deployment runs on, all of them the given one. */
  tree: Tree;
  /** The traveller stub on the network. */
  traveller: Traveller;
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
  /**
   * One read-only query against guardian's database, as the superuser inside
   * its own container: its rows, a line each, columns split by `|`. For what no
   * route shows yet, such as the flow store's rows.
   */
  sql(query: string): string[][];
  /**
   * Mounts another credential and restarts the API, which reads it at boot:
   * ingests, re-adopts or refuses it, and runs its renewal tick.
   */
  restartApi(credential?: GuardianCredential): Promise<void>;
  /** The API container's log since it last started. */
  apiLogs(): string;
  /**
   * The collector's token file as the API last wrote it, one entry a line.
   * Secrets: compare against them, never print them.
   */
  collectorTokens(): string[];
  stop(): Promise<void>;
}

/**
 * The API image's build context, in the run's own directory: `api/`'s files as
 * `git ls-files` lists them -- tracked, and untracked but not ignored, as
 * ci/system/inside.sh copies the tree -- with the conflux checkout's build in
 * its `conflux-local/`, where the image's conflux-local stage takes a conflux
 * given, as `setup.sh --conflux` puts one in the checkout's. That one, a
 * conflux a deployment was handed, is never read or replaced.
 */
function apiContext(work: string): string {
  const files = execFileSync(
    'git',
    ['-C', ROOT, 'ls-files', '-co', '--exclude-standard', '-z', '--', 'api'],
    { encoding: 'utf8' },
  )
    .split('\0')
    // A tracked file deleted from the working tree is listed all the same.
    .filter((file) => file && existsSync(join(ROOT, file)));
  for (const file of files) {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(work, file));
  }
  const local = join(work, 'api', 'conflux-local');
  mkdirSync(local);
  copyFileSync(join(confluxSource(), 'bin', 'conflux'), join(local, 'conflux'));
  return join(work, 'api');
}

export async function deploy(): Promise<Deployment> {
  // Before this run's own work directory is made, which the sweep would take.
  await sweep();
  const work = mkdtempSync(join(tmpdir(), `${PREFIX}-`));
  const forwarders: Forwarder[] = [];

  const stop = async () => {
    for (const f of forwarders) f.close();
    // Kept only when asked. A failing run is much easier to read with the
    // containers still there -- `docker logs guardian-e2e-api` -- and the next
    // run sweeps them anyway, its work directory with them, so this cannot
    // leak past the next invocation.
    if (process.env.E2E_KEEP) {
      console.warn(
        `E2E_KEEP: leaving guardian-e2e-* up, and ${work}; the next run removes them`,
      );
      return;
    }
    await sweep();
  };

  try {
    // Internal: no route out of it from any container. The host still reaches
    // each container's address, which is what the forwarders below dial.
    docker('network', 'create', '--internal', '--label', LABEL, NETWORK);

    // Every image is built every run, under this suite's own tags. The API is
    // the thing under test, and the rest are built from the same Dockerfiles a
    // deployment is, so a suite that silently ran whatever happened to be on
    // the machine would pass just as happily against last week's tree. Docker's
    // layer cache makes an unchanged one cheap.
    const tree = await givenTree();
    docker(
      'build',
      '-q',
      '--build-arg',
      `NODE_BASE=${NODE_BASE}`,
      '--build-arg',
      'CONFLUX_CHANNEL=local',
      '-t',
      API_IMAGE,
      apiContext(work),
    );
    docker('build', '-q', '-t', PG_IMAGE, join(ROOT, 'postgres'));
    for (const [tag, dir] of [
      [COLLECTOR_IMAGE, 'collector'],
      [PROMETHEUS_IMAGE, 'prometheus'],
    ]) {
      docker('build', '-q', '-t', tag, join(ROOT, dir));
    }
    docker(
      'build',
      '-q',
      ...(DEBIAN_BASE ? ['--build-arg', `DEBIAN_BASE=${DEBIAN_BASE}`] : []),
      '-t',
      KC_IMAGE,
      join(ROOT, 'keycloak'),
    );

    // --- the traveller stub -------------------------------------------------
    //
    // On the private network as `traveller`, over HTTPS with a certificate the
    // API is told to trust and nothing else is.
    const stubDir = join(work, 'traveller');
    mkdirSync(stubDir);
    stubCertificate(stubDir);
    writeFileSync(join(stubDir, 'requests.log'), '');
    const traveller: Traveller = {
      set: (state) =>
        writeFileSync(join(stubDir, 'state.json'), JSON.stringify(state)),
      requests: () =>
        readFileSync(join(stubDir, 'requests.log'), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as ReturnType<Traveller['requests']>[number],
          ),
    };
    // Failing until a case says otherwise: a renewal that fails is required to
    // stop nothing, and the cases before the renewal ones run against that.
    traveller.set({ status: 503, body: { statusCode: 503, message: 'stub' } });
    docker(
      'run',
      '-d',
      '--name',
      TRAVELLER_CONTAINER,
      '--label',
      LABEL,
      '--network',
      NETWORK,
      '--network-alias',
      'traveller',
      '-v',
      `${stubDir}:/stub`,
      '-v',
      `${join(__dirname, 'traveller-stub.mjs')}:/srv/stub.mjs:ro`,
      NODE_BASE,
      'node',
      '/srv/stub.mjs',
    );
    // The API trusts the deployment's CA, as it does under compose, and this
    // run's stub.
    const caBundle = join(work, 'ca-bundle.crt');
    writeFileSync(
      caBundle,
      `${readFileSync(CA_PATH, 'utf8')}\n${readFileSync(join(stubDir, 'tls.crt'), 'utf8')}`,
    );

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

    const credentialFile = join(work, 'credential');
    writeFileSync(credentialFile, encodeCredential(tree.credential));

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
      'KC_HTTPS_KEY_STORE_PASSWORD_FILE=/run/secrets/keycloak_keystore_password',
      '-e',
      'KC_HTTPS_TRUST_STORE_FILE=/opt/keycloak/tls/truststore.bcfks',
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
      `${join(ROOT, 'secrets', 'realms')}:/opt/keycloak/data/import-available:ro`,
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
      'NODE_EXTRA_CA_CERTS=/srv/app/extra-ca/bundle.crt',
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
      'GUARDIAN_COLLECTOR_TOKENS=/srv/app/collector/nodes.tokens',
      // The bearer on the inventory's ingestion route, which the collector
      // below presents: setup.sh's, mounted into both, as compose does.
      '-e',
      'GUARDIAN_INVENTORY_TOKEN_FILE=/run/secrets/inventory_token',
      // A real Prometheus, queried by container alias exactly as under compose.
      // No node is exporting in this suite, so what it answers is an empty
      // result -- which is the interesting case: "nothing is reporting" and
      // "the store is unreachable" have to be distinguishable, and only a real
      // store on the other end proves they are.
      '-e',
      'GUARDIAN_PROMETHEUS_URL=http://prometheus:9090',
      // A renewal lead of a year, so the given credential -- under a year
      // left -- is due at every boot and the API asks the stub each time; and
      // sub-realms delegated for longer than that, as the API requires.
      '-e',
      'GUARDIAN_RENEWAL_LEAD_DAYS=365',
      '-e',
      'GUARDIAN_DELEGATION_DAYS=400',
      '-e',
      'SEAL_KEY_FILE=/run/secrets/guardian_seal_key',
      '-e',
      'SEAL_KEY_VERSION=1',
      '-v',
      secretMount('guardian_database_url'),
      '-v',
      secretMount('guardian_seal_key'),
      '-v',
      secretMount('inventory_token'),
      '-v',
      `${credentialFile}:/run/secrets/guardian_credential:ro`,
      '-v',
      `${caBundle}:/srv/app/extra-ca/bundle.crt:ro`,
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
    // After the API, which asks it only when a route does and never at boot.
    // Internal-only under compose and unpublished here for the same reason: it
    // holds every node's operational detail and has no authentication of its
    // own.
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
      // Its bearer for the inventory's route on the API, which its
      // configuration reads at start: without it, it does not start.
      '-v',
      secretMount('inventory_token'),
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

      // It exits when its credential file never appears, so a dead container
      // has to be reported as dead rather than waited out for two minutes.
      // `wait_for_token_file` is what makes it exit, which is the right
      // behaviour and the reason the API creates the directory in its own
      // image -- see api/Dockerfile and collector/config.yaml.
      if (
        docker('inspect', '-f', '{{ .State.Running }}', COLLECTOR_CONTAINER) ===
        'false'
      ) {
        throw new Error(`the collector exited:\n${logs}`);
      }

      return logs.includes('Everything is ready');
    });

    return {
      tree,
      traveller,
      apiUrl: `http://localhost:${apiPort}`,
      keycloakUrl,
      issuer,
      realmId: tree.realmId,
      otlpEndpoint: 'collector:4317',
      network: NETWORK,
      restartApi: async (credential?: GuardianCredential) => {
        // Rewritten in place, so the single-file bind mount keeps its inode.
        if (credential)
          writeFileSync(credentialFile, encodeCredential(credential));
        docker('restart', '-t', '20', API_CONTAINER);
        await waitFor('api', healthy(API_CONTAINER));
      },
      apiLogs: () => dockerLogs(API_CONTAINER, true),
      sql: (query: string) =>
        docker(
          'exec',
          PG_CONTAINER,
          'psql',
          '-U',
          'postgres',
          '-d',
          'guardian',
          '-v',
          'ON_ERROR_STOP=1',
          '-AtX',
          '-c',
          `BEGIN READ ONLY; ${query}; COMMIT`,
        )
          .split('\n')
          .filter((line) => line && line !== 'BEGIN' && line !== 'COMMIT')
          .map((line) => line.split('|')),
      collectorTokens: () =>
        docker('exec', API_CONTAINER, 'cat', '/srv/app/collector/nodes.tokens')
          .split('\n')
          .filter(Boolean),
      kcadm: (...args: string[]) => {
        try {
          // The deployment's own passwords by environment, never on a command
          // line, where `ps` on the host shows them to anyone: kcadm reads
          // both from there, and `docker exec -e NAME` passes the value on
          // without it appearing in either process's arguments.
          return execFileSync(
            'docker',
            [
              'exec',
              '-i',
              '-e',
              'KC_CLI_PASSWORD',
              '-e',
              'KC_CLI_TRUSTSTORE_PASSWORD',
              KC_CONTAINER,
              '/opt/keycloak/bin/kcadm.sh',
              ...args,
            ],
            {
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
              env: {
                ...process.env,
                KC_CLI_PASSWORD: secret('keycloak_bootstrap_password') ?? '',
                KC_CLI_TRUSTSTORE_PASSWORD:
                  secret('keycloak_truststore_password') ?? '',
              },
            },
          ).trim();
        } catch (error) {
          // execFileSync puts the whole command line in its message, and a
          // seeded operator's throwaway password is on it -- it stays out of
          // the report all the same.
          const hidden = args.filter((_, i) =>
            ['--new-password'].includes(args[i - 1]),
          );
          const message = hidden.reduce(
            (m, value) => m.split(value).join('***'),
            error instanceof Error ? error.message : String(error),
          );
          // No `cause`, deliberately: the original's message is the command
          // line, passwords included, which is what this rewrites.
          // eslint-disable-next-line preserve-caught-error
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
      PROMETHEUS_CONTAINER,
      TRAVELLER_CONTAINER,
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
    throw new Error(`${(error as Error).message}${logs}`, { cause: error });
  }
}
