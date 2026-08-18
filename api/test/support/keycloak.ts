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

export type Who = 'admin' | 'user' | 'auditor';

export interface Keycloak {
  issuer: string;
  /** A bearer token for each role, fetched once. */
  tokens: Record<Who, string>;
  /** Has a Guardian role but no audience mapper, so the API must refuse it. */
  noAudienceToken: string;
}

const CLIENTS: { key: Who | 'noaud'; role: string; audience: boolean }[] = [
  { key: 'admin', role: 'guardian-admin', audience: true },
  { key: 'user', role: 'guardian-user', audience: true },
  { key: 'auditor', role: 'guardian-auditor', audience: true },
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

  // A realm is imported once, on first boot, from the copy setup.sh rendered
  // into runtime/realms -- so a deployment whose realm was rendered before a
  // role existed is still running without it. In a Keycloak that lives for the
  // length of one run, creating what is missing costs nothing and leaves
  // nothing behind. Attempted rather than checked first, because kcadm's csv
  // output is not worth parsing to find out.
  for (const { role } of CLIENTS) {
    try {
      kc('create', 'roles', '-r', REALM, '-s', `name=${role}`);
      console.warn(
        `realm had no ${role}: runtime/realms is out of date -- re-run ./setup.sh`,
      );
    } catch {
      // Already declared, which is the ordinary case.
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
      user: await token('user'),
      auditor: await token('auditor'),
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
