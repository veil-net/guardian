import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { ROOT, secret } from './stack';

/**
 * Short-lived clients in the deployment's own Keycloak realm.
 *
 * The suite drives the API with real bearer tokens rather than an injected
 * principal, so what is under test is the whole path: Keycloak signs, the JWKS
 * endpoint publishes, `JwtStrategy` verifies issuer, audience, algorithm and
 * expiry, and `RolesGuard` decides. Half of that is assertion-free if the
 * principal is handed in.
 *
 * The shipped `guardian-app` and `guardian-api` clients deliberately do not
 * enable the client-credentials grant. Rather than weaken them to make testing
 * possible, this creates its own and removes them afterwards.
 *
 * Everything goes through `kcadm` inside the running container, because that is
 * the only client already trusted to reach the admin API over the deployment's
 * internal TLS. It needs the bootstrap admin, which `setup.sh` tells operators
 * to rotate away -- so this reports unavailability rather than failing, and the
 * spec falls back to an injected principal when it cannot log in.
 */

const REALM = 'guardian';
const AUDIENCE = 'guardian-api';

export interface TestClient {
  clientId: string;
  secret: string;
}

export interface Keycloak {
  issuer: string;
  tokenUrl: string;
  /** Holds `guardian-admin`. */
  admin: TestClient;
  /** Holds `guardian-user`, so the admin-only routes must refuse it. */
  user: TestClient;
  /** Holds `guardian-auditor`: reads, and nothing else. */
  auditor: TestClient;
  /** Has a role but no audience mapper, so its token must be rejected outright. */
  noAudience: TestClient;
}

const CLIENTS: {
  key: keyof Omit<Keycloak, 'issuer' | 'tokenUrl'>;
  role: string;
  aud: boolean;
}[] = [
  { key: 'admin', role: 'guardian-admin', aud: true },
  { key: 'user', role: 'guardian-user', aud: true },
  { key: 'auditor', role: 'guardian-auditor', aud: true },
  { key: 'noAudience', role: 'guardian-user', aud: false },
];

const clientId = (key: string) => `guardian-e2e-${key.toLowerCase()}`;

function container(): string {
  return execFileSync('docker', ['compose', 'ps', '-q', 'keycloak'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
}

const kc = (...args: string[]): string =>
  execFileSync(
    'docker',
    ['exec', '-i', container(), '/opt/keycloak/bin/kcadm.sh', ...args],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  ).trim();

function remove(key: string): void {
  try {
    const id = kc(
      'get',
      'clients',
      '-r',
      REALM,
      '-q',
      `clientId=${clientId(key)}`,
      '--fields',
      'id',
      '--format',
      'csv',
      '--noquotes',
    ).split('\n')[0];
    if (id) kc('delete', `clients/${id}`, '-r', REALM);
  } catch {
    // Nothing to remove, which is the ordinary case on a first run.
  }
}

function create(key: string, role: string, withAudience: boolean): TestClient {
  // Chosen here rather than read back, so the secret is known without a second
  // round trip and without ever being logged.
  const value = randomBytes(24).toString('hex');
  remove(key);

  kc(
    'create',
    'clients',
    '-r',
    REALM,
    '-s',
    `clientId=${clientId(key)}`,
    '-s',
    'enabled=true',
    '-s',
    'protocol=openid-connect',
    '-s',
    'publicClient=false',
    '-s',
    `secret=${value}`,
    '-s',
    'serviceAccountsEnabled=true',
    '-s',
    'standardFlowEnabled=false',
    '-s',
    'directAccessGrantsEnabled=false',
  );

  const id = kc(
    'get',
    'clients',
    '-r',
    REALM,
    '-q',
    `clientId=${clientId(key)}`,
    '--fields',
    'id',
    '--format',
    'csv',
    '--noquotes',
  ).split('\n')[0];

  const serviceAccount = kc(
    'get',
    `clients/${id}/service-account-user`,
    '-r',
    REALM,
    '--fields',
    'id',
    '--format',
    'csv',
    '--noquotes',
  ).split('\n')[0];

  kc('add-roles', '-r', REALM, '--uid', serviceAccount, '--rolename', role);

  if (withAudience) {
    // Without this the token carries no `aud` for the API, which is exactly
    // what `noAudience` exists to prove is refused.
    kc(
      'create',
      `clients/${id}/protocol-mappers/models`,
      '-r',
      REALM,
      '-s',
      'name=guardian-api-audience',
      '-s',
      'protocol=openid-connect',
      '-s',
      'protocolMapper=oidc-audience-mapper',
      '-s',
      `config."included.client.audience"=${AUDIENCE}`,
      '-s',
      'config."access.token.claim"=true',
    );
  }

  return { clientId: clientId(key), secret: value };
}

/**
 * Realm roles this suite had to create, so teardown can put the realm back.
 *
 * A realm is imported once, on Keycloak's first boot, and never again -- so a
 * deployment that started before a role was added to `keycloak/realms/*.json`
 * is still running without it. Creating the missing one is convergent with what
 * the shipped realm now declares, and it is removed afterwards either way.
 */
const created: string[] = [];

function ensureRole(name: string): void {
  const roles = kc(
    'get',
    'roles',
    '-r',
    REALM,
    '--fields',
    'name',
    '--format',
    'csv',
    '--noquotes',
  ).split('\n');

  if (roles.includes(name)) return;
  kc('create', 'roles', '-r', REALM, '-s', `name=${name}`);
  created.push(name);
}

/** Provisioned clients, or null when this deployment cannot be administered. */
export function provision(url: string): Keycloak | null {
  const password = secret('keycloak_bootstrap_password');
  if (!password) return null;

  try {
    // kcadm cannot read the server's BCFKS truststore -- it does not register
    // the BC-FIPS provider -- so setup.sh also emits a PKCS12 copy of the CA.
    kc(
      'config',
      'truststore',
      '--trustpass',
      secret('keycloak_truststore_password') ?? '',
      '/opt/keycloak/tls/truststore.p12',
    );
    kc(
      'config',
      'credentials',
      '--server',
      'https://localhost:8443',
      '--realm',
      'master',
      '--user',
      process.env.KC_BOOTSTRAP_ADMIN_USERNAME ?? 'bootstrap-admin',
      '--password',
      password,
    );

    for (const { role } of CLIENTS) ensureRole(role);

    const clients = Object.fromEntries(
      CLIENTS.map(({ key, role, aud }) => [key, create(key, role, aud)]),
    ) as Omit<Keycloak, 'issuer' | 'tokenUrl'>;

    return {
      ...clients,
      issuer: `${url}/realms/${REALM}`,
      tokenUrl: `${url}/realms/${REALM}/protocol/openid-connect/token`,
    };
  } catch (error) {
    // The bootstrap admin is rotated away by any deployment that followed the
    // guide, and that is not a failure -- it is the token path being
    // unavailable here. Said out loud, because it silences four assertions.
    console.warn(
      `Keycloak could not be provisioned, so the token path is skipped: ${
        error instanceof Error ? error.message.split('\n')[0] : String(error)
      }`,
    );
    teardown();
    return null;
  }
}

export function teardown(): void {
  for (const { key } of CLIENTS) remove(key);
  for (const role of created.splice(0)) {
    try {
      kc('delete', `roles/${role}`, '-r', REALM);
    } catch {
      // Already gone, which is the outcome teardown wanted.
    }
  }
}

/** An access token, fetched the way any confidential client would. */
export async function accessToken(
  keycloak: Keycloak,
  client: TestClient,
): Promise<string> {
  const response = await fetch(keycloak.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: client.clientId,
      client_secret: client.secret,
    }),
  });

  if (!response.ok) {
    throw new Error(
      `token request for ${client.clientId} failed: ${response.status}`,
    );
  }
  const body = (await response.json()) as { access_token: string };
  return body.access_token;
}
