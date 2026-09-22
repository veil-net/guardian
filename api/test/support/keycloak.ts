import { randomBytes } from 'node:crypto';

import { secret, type Deployment } from './deployment';

/**
 * Short-lived clients in the deployment's own realm, and the tokens they get.
 *
 * The suite drives the API with real bearer tokens, so what is under test is
 * the whole path: Keycloak signs, the JWKS endpoint publishes, `JwtStrategy`
 * verifies issuer, audience, algorithm and expiry, and `RolesGuard` decides.
 * Injecting a principal would leave half of that unasserted.
 *
 * The shipped `guardian-app` and `guardian-api` clients deliberately do not
 * enable the client-credentials grant. Rather than weaken them to make testing
 * possible, this creates its own -- in a Keycloak that exists for ninety
 * seconds and is deleted with the rest of the deployment.
 */

const REALM = 'guardian';
const AUDIENCE = 'guardian-api';

export type Who = 'admin' | 'manager' | 'auditor' | 'user';

export interface Keycloak {
  issuer: string;
  /** A bearer token for each role, fetched once. */
  tokens: Record<Who, string>;
  /** Has a Guardian role but no audience mapper, so the API must refuse it. */
  noAudienceToken: string;
}

/**
 * One service account per tier, each granted **exactly one** Keycloak realm role.
 *
 * That is the whole point of the fixture. The roles are composites — admin
 * contains manager contains auditor contains user — so a client granted only
 * `guardian-manager` proves the hierarchy resolves if it can reach a
 * `@Roles(User)` route, and proves it does not if it cannot. Granting each
 * client the roles below it as well would make every tier test pass whether the
 * composites worked or not, which is the one thing worth checking here.
 */
const CLIENTS: { key: Who | 'noaud'; role: string; audience: boolean }[] = [
  { key: 'admin', role: 'guardian-admin', audience: true },
  { key: 'manager', role: 'guardian-manager', audience: true },
  { key: 'auditor', role: 'guardian-auditor', audience: true },
  { key: 'user', role: 'guardian-user', audience: true },
  { key: 'noaud', role: 'guardian-user', audience: false },
];

export async function provision(deployment: Deployment): Promise<Keycloak> {
  const kc = (...args: string[]) => deployment.kcadm(...args);

  // kcadm cannot read the server's BCFKS truststore -- it does not register the
  // BC-FIPS provider -- so setup.sh also emits a PKCS12 copy holding the CA.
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
    // Inside the container, where the certificate also names `localhost`.
    '--server',
    'https://localhost:8443',
    '--realm',
    'master',
    '--user',
    process.env.KC_BOOTSTRAP_ADMIN_USERNAME ?? 'bootstrap-admin',
    '--password',
    secret('keycloak_bootstrap_password')!,
  );

  // A Keycloak realm is imported once, on first boot, from the copy setup.sh
  // rendered into runtime/realms -- so a deployment whose realm was rendered
  // before a role existed is still running without it.
  //
  // **This used to create the missing role and warn, and that has to stop.** A
  // role created by `kcadm create roles` has no composites, so the suite would
  // manufacture a flat `guardian-manager`, pass every tier test that only needs
  // the role to exist, and fail to notice that the hierarchy the whole model
  // rests on was never imported. A stale realm now fails the run.
  for (const { role } of CLIENTS) {
    try {
      kc('get', `roles/${role}`, '-r', REALM, '--fields', 'name');
    } catch {
      throw new Error(
        `the Keycloak realm has no ${role}. runtime/realms is out of date -- ` +
          're-run ./setup.sh. On a deployment that has already booted, that is ' +
          'not enough on its own: --import-realm does nothing over a Keycloak ' +
          'realm that exists, and the realm lives in the keycloak database on ' +
          'postgres rather than in a volume. See docs/deployment.md#upgrades.',
      );
    }
  }

  const secrets: Record<string, string> = {};
  for (const { key, role, audience } of CLIENTS) {
    secrets[key] = create(deployment, key, role, audience);
  }

  const tokenUrl = `${deployment.keycloakUrl}/realms/${REALM}/protocol/openid-connect/token`;
  const token = (key: string) =>
    accessToken(tokenUrl, `guardian-e2e-${key}`, secrets[key]);

  return {
    issuer: deployment.issuer,
    tokens: {
      admin: await token('admin'),
      manager: await token('manager'),
      auditor: await token('auditor'),
      user: await token('user'),
    },
    noAudienceToken: await token('noaud'),
  };
}

function create(
  deployment: Deployment,
  key: string,
  role: string,
  audience: boolean,
): string {
  const kc = (...args: string[]) => deployment.kcadm(...args);
  const clientId = `guardian-e2e-${key}`;
  // Chosen here rather than read back, so the secret is known without a second
  // round trip and never has to be logged.
  const value = randomBytes(24).toString('hex');

  kc(
    'create',
    'clients',
    '-r',
    REALM,
    '-s',
    `clientId=${clientId}`,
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
    `clientId=${clientId}`,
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

  if (audience) {
    // Without this the token carries no `aud` for the API, which is exactly the
    // case the fourth client exists to prove is refused.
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

  return value;
}

/** An access token, fetched the way any confidential client would. */
async function accessToken(
  tokenUrl: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  if (!response.ok) {
    throw new Error(`token request for ${clientId} failed: ${response.status}`);
  }
  return ((await response.json()) as { access_token: string }).access_token;
}
