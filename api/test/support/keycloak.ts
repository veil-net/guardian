import { randomBytes, randomInt } from 'node:crypto';

import { secret, type Deployment } from './deployment';

/**
 * Four seeded operators in the deployment's own Keycloak realm, and the tokens
 * they get.
 *
 * The suite drives the API with real bearer tokens, so what is under test is the
 * whole path: Keycloak signs, the JWKS endpoint publishes, `JwtStrategy`
 * verifies issuer, audience, algorithm and expiry, and `RolesGuard` decides.
 * Injecting a principal would leave half of that unasserted.
 *
 * **They are users, and that is a correction rather than a preference.** This
 * fixture used to mint a confidential client per tier and take a
 * `client_credentials` token for its service account. Those tokens were signed,
 * audience-mapped and role-bearing, so every test passed — but they carried no
 * `guardian_roles` claim, because the protocol mapper that emits it is declared
 * on the shipped `guardian-app` client and nothing put it on the fixture's
 * clients. The suite was therefore exercising `jwt.strategy.ts`'s fallback to
 * `realm_access.roles` on every single request, and never once the claim a real
 * operator's token actually carries. A mapper that silently stopped resolving
 * composites would have been invisible.
 *
 * So the login client below **copies its protocol mappers off `guardian-app`**
 * rather than declaring its own. It cannot drift from what ships: whatever the
 * real client emits into an operator's token is what these tests receive.
 */

const REALM = 'guardian';
const AUDIENCE = 'guardian-api';

/** The client whose mappers define what an operator's token looks like. */
const SHIPPED_CLIENT = 'guardian-app';

export type Who = 'admin' | 'manager' | 'auditor' | 'user';

export interface Keycloak {
  issuer: string;
  /** A bearer token for each tier, fetched once. */
  tokens: Record<Who, string>;
  /** The seeded username behind each token, for asserting attribution. */
  usernames: Record<Who, string>;
  /** Has a Guardian role but no audience mapper, so the API must refuse it. */
  noAudienceToken: string;
}

/**
 * One user per tier, each granted **exactly one** Keycloak realm role.
 *
 * That is the whole point of the fixture. The roles are composites — admin
 * contains manager contains auditor contains user — so a user granted only
 * `guardian-manager` proves the hierarchy resolves if their token reaches a
 * `@Roles(User)` route, and proves it does not if it cannot. Granting each user
 * the tiers below as well would make every boundary test pass whether the
 * composites worked or not, which is the one thing worth checking here.
 */
const USERS: { key: Who; role: string }[] = [
  { key: 'admin', role: 'guardian-admin' },
  { key: 'manager', role: 'guardian-manager' },
  { key: 'auditor', role: 'guardian-auditor' },
  { key: 'user', role: 'guardian-user' },
];

const username = (key: Who) => `e2e-${key}`;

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
    'https://localhost:8443/auth',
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
  for (const { role } of USERS) {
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

  const mappers = shippedMappers(deployment);
  assertEmitsRoles(mappers);

  // Two login clients over the same four users: one carrying every mapper the
  // shipped client has, one with the audience mapper withheld.
  const login = loginClient(deployment, 'guardian-e2e-login', mappers);
  const noaud = loginClient(
    deployment,
    'guardian-e2e-noaud',
    mappers.filter((m) => m.protocolMapper !== 'oidc-audience-mapper'),
  );

  const passwords = {} as Record<Who, string>;
  for (const { key, role } of USERS) {
    passwords[key] = seedUser(deployment, key, role);
  }

  const tokenUrl = `${deployment.keycloakUrl}/realms/${REALM}/protocol/openid-connect/token`;
  const token = (client: Client, who: Who) =>
    accessToken(tokenUrl, client, username(who), passwords[who]);

  return {
    issuer: deployment.issuer,
    tokens: {
      admin: await token(login, 'admin'),
      manager: await token(login, 'manager'),
      auditor: await token(login, 'auditor'),
      user: await token(login, 'user'),
    },
    usernames: {
      admin: username('admin'),
      manager: username('manager'),
      auditor: username('auditor'),
      user: username('user'),
    },
    noAudienceToken: await token(noaud, 'user'),
  };
}

interface Mapper {
  name: string;
  protocol: string;
  protocolMapper: string;
  config: Record<string, string>;
}

interface Client {
  clientId: string;
  secret: string;
}

/**
 * The protocol mappers declared on the shipped client, read off the realm.
 *
 * Read rather than restated. A copy of `realm-roles-to-claim` written out here
 * would be a second description of the token's shape, and the first time the
 * two disagreed the suite would go on passing against a token no operator ever
 * receives -- which is the failure this whole fixture was rewritten to close.
 */
function shippedMappers(deployment: Deployment): Mapper[] {
  const kc = (...args: string[]) => deployment.kcadm(...args);
  const id = clientUuid(deployment, SHIPPED_CLIENT);

  const raw = kc('get', `clients/${id}/protocol-mappers/models`, '-r', REALM);

  return (JSON.parse(raw) as Mapper[]).map(
    ({ name, protocol, protocolMapper, config }) => ({
      name,
      protocol,
      protocolMapper,
      config,
    }),
  );
}

/**
 * The shipped client must emit `guardian_roles`, or these tests mean less than
 * they appear to.
 *
 * `jwt.strategy.ts` falls back to `realm_access.roles`, which Keycloak puts in
 * every token and which already carries the effective composite set. That
 * fallback is deliberate and stays -- but it also means a token with no
 * `guardian_roles` claim at all authorises perfectly, so the absence of the
 * mapper cannot be detected by any assertion about a response status. It is
 * asserted here, against the realm, where it is a fact rather than an inference.
 */
function assertEmitsRoles(mappers: Mapper[]): void {
  const roles = mappers.find(
    (m) => m.protocolMapper === 'oidc-usermodel-realm-role-mapper',
  );

  if (roles?.config['claim.name'] !== 'guardian_roles') {
    throw new Error(
      `${SHIPPED_CLIENT} does not map realm roles into a guardian_roles claim. ` +
        'Operator tokens would authorise only through the realm_access ' +
        'fallback in jwt.strategy.ts, and every role test in this suite would ' +
        'pass without exercising the mapper.',
    );
  }
}

/**
 * A confidential client that will exchange a username and password for a token.
 *
 * The shipped `guardian-app` has `directAccessGrantsEnabled: false`, correctly:
 * a browser client that can take a password has no business doing so. Rather
 * than weaken it to make testing possible, this creates its own -- in a Keycloak
 * that exists for a few minutes and is deleted with the rest of the deployment
 * -- and gives it `guardian-app`'s mappers so the token is shaped identically.
 */
function loginClient(
  deployment: Deployment,
  clientId: string,
  mappers: Mapper[],
): Client {
  const kc = (...args: string[]) => deployment.kcadm(...args);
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
    'serviceAccountsEnabled=false',
    '-s',
    'standardFlowEnabled=false',
    '-s',
    'directAccessGrantsEnabled=true',
  );

  const id = clientUuid(deployment, clientId);

  for (const mapper of mappers) {
    // Rebuilt as -s flags rather than posted as a document, because kcadm here
    // is a fixed argv with no stdin. The dotted config keys have to stay quoted
    // or kcadm reads them as a path into a nested object.
    kc(
      'create',
      `clients/${id}/protocol-mappers/models`,
      '-r',
      REALM,
      '-s',
      `name=${mapper.name}`,
      '-s',
      `protocol=${mapper.protocol}`,
      '-s',
      `protocolMapper=${mapper.protocolMapper}`,
      ...Object.entries(mapper.config ?? {}).flatMap(([k, v]) => [
        '-s',
        `config."${k}"=${v}`,
      ]),
    );
  }

  return { clientId, secret: value };
}

/**
 * One operator, one Keycloak realm role, a password that satisfies the policy.
 *
 * **`requiredActions` is emptied, and that is the only way these accounts are
 * unlike a real one.** The realm makes `CONFIGURE_TOTP` a default action, so a
 * freshly created local account cannot complete any login until it has enrolled
 * a second factor -- which is the right policy and is why it is not being
 * changed. What this suite tests begins after Keycloak has issued a token: how
 * the human proved themselves is upstream of every decision `RolesGuard` makes,
 * and an account that cannot log in cannot test it.
 */
function seedUser(deployment: Deployment, who: Who, role: string): string {
  const kc = (...args: string[]) => deployment.kcadm(...args);
  const name = username(who);
  const password = policyPassword();

  kc(
    'create',
    'users',
    '-r',
    REALM,
    '-s',
    `username=${name}`,
    '-s',
    'enabled=true',
    '-s',
    'emailVerified=true',
    '-s',
    `email=${name}@guardian.test`,
    '-s',
    `firstName=${who}`,
    '-s',
    'lastName=e2e',
    '-s',
    'requiredActions=[]',
  );

  kc(
    'set-password',
    '-r',
    REALM,
    '--username',
    name,
    '--new-password',
    password,
  );

  kc('add-roles', '-r', REALM, '--uusername', name, '--rolename', role);

  // Cleared afterwards, not at creation, and observed rather than assumed:
  // `create users` is given an empty requiredActions and Keycloak adds
  // CONFIGURE_TOTP anyway, because the realm marks it a default action. Doing
  // it last also survives anything `set-password` adds.
  //
  // This is the only way these accounts are unlike a real operator's, and it
  // only holds while nothing in the realm re-derives an action at login time.
  // A password policy with `forceExpiredPasswordChange` would put
  // UPDATE_PASSWORD straight back on every authentication -- which is not
  // hypothetical, and is why `accessToken` below reports the body verbatim.
  const uid = userUuid(deployment, name);
  kc('update', `users/${uid}`, '-r', REALM, '-s', 'requiredActions=[]');

  return password;
}

function userUuid(deployment: Deployment, name: string): string {
  const id = deployment
    .kcadm(
      'get',
      'users',
      '-r',
      REALM,
      '-q',
      `username=${name}`,
      '--fields',
      'id',
      '--format',
      'csv',
      '--noquotes',
    )
    .split('\n')[0]
    .trim();

  if (!id)
    throw new Error(`user ${name} was not created in the ${REALM} realm`);
  return id;
}

/**
 * A password the realm will accept.
 *
 * The policy is `length(14|15) and upperCase(1) and lowerCase(1) and digits(1)
 * and specialChars(1)`, varying by jurisdiction profile. Drawing at random from
 * a mixed alphabet satisfies that with overwhelming probability but not
 * certainty, and a fixture that fails one run in a few hundred is worse than no
 * fixture. One character of each class is placed deliberately and the rest is
 * entropy.
 */
function policyPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digit = '23456789';
  const special = '!@#$%^&*-_=+';
  const all = upper + lower + digit + special;

  const pick = (set: string) => set[randomInt(set.length)];
  const chars = [pick(upper), pick(lower), pick(digit), pick(special)];
  while (chars.length < 28) chars.push(pick(all));

  // Fisher-Yates, so the mandated classes are not always in the first four
  // positions -- which `notUsername` and friends do not care about, but a
  // future policy with a repetition rule might.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

function clientUuid(deployment: Deployment, clientId: string): string {
  const id = deployment
    .kcadm(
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
    )
    .split('\n')[0]
    .trim();

  if (!id) throw new Error(`no client ${clientId} in the ${REALM} realm`);
  return id;
}

/** An access token, fetched the way the BFF fetches one for a signed-in person. */
async function accessToken(
  tokenUrl: string,
  client: Client,
  user: string,
  password: string,
): Promise<string> {
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: client.clientId,
      client_secret: client.secret,
      username: user,
      password,
      scope: 'openid',
    }),
  });

  if (!response.ok) {
    // The body names the reason -- an unmet password policy and a pending
    // required action fail identically from the outside otherwise.
    throw new Error(
      `token request for ${user} via ${client.clientId} failed: ` +
        `${response.status} ${await response.text()}`,
    );
  }
  return ((await response.json()) as { access_token: string }).access_token;
}

/** The claims inside a token, for tests that are about the token itself. */
export function claims(token: string): Record<string, unknown> {
  const payload = token.split('.')[1];
  return JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as Record<string, unknown>;
}

/** Guardian's own audience, for a test that wants to name it. */
export const GUARDIAN_AUDIENCE = AUDIENCE;
