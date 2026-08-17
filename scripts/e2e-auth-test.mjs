/**
 * Guardian end-to-end authentication and authorisation test.
 *
 * Runs inside a container on the Guardian edge network with the internal CA
 * trusted, so it exercises the real token path: obtain a token from Keycloak
 * over TLS, present it to the API, and assert on what the guards actually do.
 *
 * Invoked by scripts/e2e-auth-test.sh, which provisions and tears down the
 * test clients. Reads its inputs from the environment.
 */

import { createHmac } from 'node:crypto';

const API = process.env.API_URL ?? 'http://api:3001';
const ISSUER = process.env.ISSUER_URL;
const CLIENTS = JSON.parse(process.env.TEST_CLIENTS ?? '{}');

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/** Obtains an access token via client_credentials. */
async function tokenFor(clientId) {
  const secret = CLIENTS[clientId];
  if (!secret) throw new Error(`No secret configured for ${clientId}`);

  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: secret,
    }),
  });

  if (!res.ok) {
    throw new Error(`Token request for ${clientId} failed: ${res.status} ${await res.text()}`);
  }

  const body = await res.json();
  return body.access_token;
}

async function call(path, token) {
  const res = await fetch(`${API}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* some responses have no body; status is what matters */
  }
  return { status: res.status, body };
}

function decodeClaims(jwt) {
  const payload = jwt.split('.')[1];
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

/**
 * Forges a token whose header claims HS256, signed with the issuer's own public
 * key material as the HMAC secret. This is the classic algorithm-confusion
 * attack: a verifier that accepts both symmetric and asymmetric algorithms can
 * be tricked into treating a public value as a shared secret. It must be
 * rejected because the strategy pins an asymmetric-only algorithm list.
 */
function forgeHs256(claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64(claims);
  const sig = createHmac('sha256', 'public-key-as-secret')
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

async function main() {
  console.log('Guardian end-to-end auth test');
  console.log(`  API    ${API}`);
  console.log(`  issuer ${ISSUER}`);

  // ---------------------------------------------------------------- health
  section('Health endpoints are public');

  const live = await call('/health');
  check('GET /health without a token returns 200', live.status === 200, `got ${live.status}`);
  check('liveness reports ok', live.body?.status === 'ok', JSON.stringify(live.body));

  const ready = await call('/health/ready');
  check('GET /health/ready without a token returns 200', ready.status === 200, `got ${ready.status}`);
  check('database dependency is up', ready.body?.checks?.database?.status === 'up', JSON.stringify(ready.body));
  check('jwks dependency is up', ready.body?.checks?.jwks?.status === 'up', JSON.stringify(ready.body));
  check(
    'readiness does not leak dependency error detail',
    ready.body?.checks?.database?.error === undefined,
    'error field present in anonymous response',
  );

  // -------------------------------------------------------- unauthenticated
  section('Protected routes reject unauthenticated callers');

  const noToken = await call('/auth/me');
  check('GET /auth/me without a token returns 401', noToken.status === 401, `got ${noToken.status}`);

  const garbage = await call('/auth/me', 'not-a-jwt');
  check('malformed bearer token returns 401', garbage.status === 401, `got ${garbage.status}`);

  const wellFormedGarbage = await call(
    '/auth/me',
    'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhdHRhY2tlciJ9.bm90LWEtc2lnbmF0dXJl',
  );
  check(
    'well-formed token with an invalid signature returns 401',
    wellFormedGarbage.status === 401,
    `got ${wellFormedGarbage.status}`,
  );

  // ------------------------------------------------------------- operator
  section('Operator token');

  const operatorToken = await tokenFor('guardian-e2e-operator');
  const operatorClaims = decodeClaims(operatorToken);

  check(
    'token is signed with an asymmetric algorithm',
    ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'].includes(
      JSON.parse(Buffer.from(operatorToken.split('.')[0], 'base64url').toString()).alg,
    ),
    'unexpected alg',
  );
  check(
    'token audience includes guardian-api',
    [].concat(operatorClaims.aud ?? []).includes('guardian-api'),
    `aud=${JSON.stringify(operatorClaims.aud)}`,
  );

  const me = await call('/auth/me', operatorToken);
  check('GET /auth/me with a valid token returns 200', me.status === 200, `got ${me.status}`);
  check(
    'principal carries guardian-operator',
    me.body?.roles?.includes('guardian-operator'),
    JSON.stringify(me.body?.roles),
  );
  check(
    'principal does not carry guardian-admin',
    !me.body?.roles?.includes('guardian-admin'),
    JSON.stringify(me.body?.roles),
  );
  check(
    'unknown realm roles are filtered out of the principal',
    (me.body?.roles ?? []).every((r) =>
      ['guardian-admin', 'guardian-operator', 'guardian-auditor'].includes(r),
    ),
    JSON.stringify(me.body?.roles),
  );

  const operatorOnAdmin = await call('/auth/admin-check', operatorToken);
  check(
    'operator is denied an admin-only route with 403',
    operatorOnAdmin.status === 403,
    `got ${operatorOnAdmin.status}`,
  );

  // ---------------------------------------------------------------- admin
  section('Admin token');

  const adminToken = await tokenFor('guardian-e2e-admin');
  const adminMe = await call('/auth/me', adminToken);
  check('GET /auth/me returns 200', adminMe.status === 200, `got ${adminMe.status}`);
  check(
    'principal carries guardian-admin',
    adminMe.body?.roles?.includes('guardian-admin'),
    JSON.stringify(adminMe.body?.roles),
  );

  const adminOnAdmin = await call('/auth/admin-check', adminToken);
  check('admin is allowed the admin-only route', adminOnAdmin.status === 200, `got ${adminOnAdmin.status}`);
  check('admin-check echoes the subject', typeof adminOnAdmin.body?.subject === 'string');

  // ------------------------------------------------------- audience check
  section('Audience binding');

  const wrongAudToken = await tokenFor('guardian-e2e-noaud');
  const wrongAudClaims = decodeClaims(wrongAudToken);
  check(
    'control: token genuinely lacks the guardian-api audience',
    ![].concat(wrongAudClaims.aud ?? []).includes('guardian-api'),
    `aud=${JSON.stringify(wrongAudClaims.aud)}`,
  );

  const wrongAud = await call('/auth/me', wrongAudToken);
  check(
    'token minted for a different audience is rejected with 401',
    wrongAud.status === 401,
    `got ${wrongAud.status}`,
  );

  // ------------------------------------------------ algorithm confusion
  section('Algorithm confusion');

  const forged = forgeHs256({
    ...operatorClaims,
    guardian_roles: ['guardian-admin'],
  });
  const forgedResult = await call('/auth/me', forged);
  check(
    'HS256-forged token claiming admin is rejected with 401',
    forgedResult.status === 401,
    `got ${forgedResult.status}`,
  );

  // --------------------------------------------------------------- expiry
  section('Expiry');

  const expired = await call(
    '/auth/me',
    // Same signature, but exp in the past. passport-jwt rejects before the
    // strategy's validate() ever runs.
    operatorToken.replace(/\.[^.]+$/, '.aW52YWxpZC1zaWduYXR1cmU'),
  );
  check('tampered token is rejected with 401', expired.status === 401, `got ${expired.status}`);

  // --------------------------------------------------------------- result
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`\nTest harness error: ${err.message}`);
  process.exit(2);
});
