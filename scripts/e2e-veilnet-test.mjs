/**
 * Guardian VeilNet enrolment test -- assertions.
 *
 * The whole chain, against a real PostgreSQL and a real nats-server started by
 * scripts/e2e-veilnet-test.sh: create a realm, create a conflux, enrol a node,
 * and connect using **nothing but the credentials that call returned**.
 *
 * That constraint is the test. Two suites that each half-tested this would prove
 * the artifact contains plausible strings and that nats-server accepts some JWT,
 * and neither would notice if the two disagreed — so everything the client needs
 * here is read out of the decoded credential: the server URL, the token, the
 * inbox prefix, the subjects.
 *
 * The services are constructed directly rather than through Nest: what is under
 * test is what they produce and what NATS does with it, and a DI container
 * between the two would only obscure it. Not covered: the HTTP layer (guards,
 * roles, route nesting), and the traveller path, which needs a traveller.
 */

import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';

const API_DIR = process.env.API_DIR;
if (!API_DIR) throw new Error('API_DIR is not set; run scripts/e2e-veilnet-test.sh');
const require = createRequire(`${API_DIR}/`);

const { connect } = require('@nats-io/transport-node');
const { createCurve } = require('@nats-io/nkeys');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');

const schema = require(`${API_DIR}/dist/database/schema`);
const { toSealKey } = require(`${API_DIR}/dist/crypto/seal`);
const { RealmService } = require(`${API_DIR}/dist/realm/realm.service`);
const { ConfluxService } = require(`${API_DIR}/dist/conflux/conflux.service`);
const {
  ConfluxNodeService,
} = require(`${API_DIR}/dist/conflux-node/conflux-node.service`);
const {
  decodeConfluxNodeCredentials,
} = require(`${API_DIR}/dist/conflux-node/conflux-node.credentials`);
const { TransmatService } = require(`${API_DIR}/dist/transmat/transmat.service`);

const URL = process.env.NATS_URL;
const MONITOR = process.env.NATS_MONITOR;
const ACCOUNT = JSON.parse(process.env.TEST_ACCOUNT ?? '{}');
const LOCAL_PASSWORD = process.env.TEST_LOCAL_PASSWORD ?? 'localpw';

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

/**
 * Connects using only what a credential carries.
 *
 * Takes the decoded credential rather than a URL and a token, so the test
 * cannot accidentally supply something the artifact does not.
 */
async function connectAs(credential) {
  try {
    const nc = await connect({
      servers: credential.nats.servers,
      token: credential.nats.token,
      inboxPrefix: credential.nats.subjects.inboxPrefix,
      timeout: 5_000,
    });
    return { admitted: true, nc };
  } catch (err) {
    return { admitted: false, error: err.message };
  }
}

async function main() {
  // -------------------------------------------------------------------------
  // the deployment, as setup.sh would have left it
  // -------------------------------------------------------------------------
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: `${API_DIR}/drizzle` });

  const curve = createCurve();
  const config = {
    bundle: {
      formatVersion: 2,
      guardian: {
        id: 'e2e',
        name: 'E2E',
        accountPublicKey: ACCOUNT.pub,
        // `free`, so only the local path starts. The traveller path needs a
        // traveller, which is not something a self-contained test can conjure.
        tier: 'free',
      },
      node: { credentialId: 'c1', name: 'e2e-node', token: 't', creds: 'c' },
      server: {
        leafUrl: '',
        credsPath: '/etc/nats/veilnet.creds',
        ca: '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n',
        caPath: '/etc/nats/veilnet-ca.pem',
        config: 'accounts {\n  CONFLUX {}\n}',
      },
      conflux: {
        entryAccountPublicKey: ACCOUNT.pub,
        serviceCreds: 'unused on this path',
        responseSigningSeed: ACCOUNT.seed,
        xkeySeed: new TextDecoder().decode(curve.getSeed()),
        localPassword: LOCAL_PASSWORD,
        clientEntryCreds: 'unused on this path',
      },
      clientSigningKey: { publicKey: ACCOUNT.pub, seed: ACCOUNT.seed },
      issuedAt: new Date().toISOString(),
    },
    sealKey: toSealKey(randomBytes(32).toString('base64'), 1),
    stun: { guardian: ['stun:veil.example.gov:3478'], traveller: [] },
    localUrl: URL,
    // What a credential will tell a client to dial — the same address this test
    // process uses, which is what makes "connect with only the credential"
    // mean anything.
    nodePublicUrl: URL,
    travellerUrl: '',
    confluxAuthTtlSeconds: 60,
    turn: {
      authSecret: null,
      realm: 'e2e',
      publicHost: '',
      port: 3478,
      tlsPort: 5349,
      credentialTtlSeconds: 3600,
    },
  };

  const realms = new RealmService(db, config);
  const confluxes = new ConfluxService(db, realms);
  const nodes = new ConfluxNodeService(db, config, realms);
  const ADMIN = 'sub-admin';

  const transmat = new TransmatService(config, nodes);
  await transmat.onModuleInit();
  // The subscription is established asynchronously after connect resolves.
  await new Promise((resolve) => setTimeout(resolve, 500));

  // -------------------------------------------------------------------------
  console.log('\nEnrolment, through the real services');

  const realm = await realms.create('field', 'Field devices', '10.42.0.0/24', ADMIN);
  const laptop = await confluxes.create(realm.id, 'laptop', '', ADMIN);
  const radio = await confluxes.create(realm.id, 'radio', '', ADMIN);

  const issued = await nodes.issue(realm, laptop, 'laptop-1', '', ADMIN);
  const sibling = await nodes.issue(realm, laptop, 'laptop-2', '', ADMIN);
  const peer = await nodes.issue(realm, radio, 'radio-1', '', ADMIN);

  check('a realm, two confluxes and three nodes exist',
    laptop.address === '10.42.0.1' && radio.address === '10.42.0.2');

  const cred = decodeConfluxNodeCredentials(issued.credentials.guardian);
  const siblingCred = decodeConfluxNodeCredentials(sibling.credentials.guardian);
  const peerCred = decodeConfluxNodeCredentials(peer.credentials.guardian);

  check('the credentials name this deployment and this machine',
    cred.kind === 'guardian' && cred.node.id === issued.id &&
    cred.conflux.address === '10.42.0.1');
  check('two nodes of one conflux share the address and the realm secret',
    siblingCred.conflux.address === cred.conflux.address &&
    siblingCred.realm.secret === cred.realm.secret);
  check('and differ in token, subject and inbox',
    siblingCred.nats.token !== cred.nats.token &&
    siblingCred.nats.subjects.node !== cred.nats.subjects.node &&
    siblingCred.nats.subjects.inboxPrefix !== cred.nats.subjects.inboxPrefix);

  // -------------------------------------------------------------------------
  console.log('\nConnecting with nothing but the credentials');

  const a = await connectAs(cred);
  check('a node is admitted using only what its credentials carry',
    a.admitted, a.error);

  const b = await connectAs(peerCred);
  const c = await connectAs(siblingCred);
  check('so are its peer and its sibling', b.admitted && c.admitted,
    [b.error, c.error].filter(Boolean).join('; '));

  if (a.admitted && b.admitted && c.admitted) {
    const connz = await (await fetch(`${MONITOR}/connz?auth=1`)).json();
    const client = connz.connections.find((x) => x.authorized_user === 'laptop-1');

    check('the server places it in the CONFLUX account', client?.account === 'CONFLUX');
    check('and names the connection from the record, not from the client',
      client?.authorized_user === 'laptop-1');
    check('the admission was written back to the database',
      (await nodes.findOne(laptop.id, issued.id)).lastAdmittedAt !== null);

    // --- the subjects the credential told it to use ------------------------
    const onRealm = [];
    b.nc.subscribe(cred.nats.subjects.realm, {
      callback: (_e, m) => onRealm.push(new TextDecoder().decode(m.data)),
    });
    const onOwn = [];
    a.nc.subscribe(cred.nats.subjects.node, {
      callback: (_e, m) => onOwn.push(new TextDecoder().decode(m.data)),
    });
    const onSibling = [];
    c.nc.subscribe(siblingCred.nats.subjects.node, {
      callback: (_e, m) => onSibling.push(new TextDecoder().decode(m.data)),
    });
    await Promise.all([a.nc.flush(), b.nc.flush(), c.nc.flush()]);

    a.nc.publish(cred.nats.subjects.realm, new TextEncoder().encode('broadcast'));
    b.nc.publish(cred.nats.subjects.node, new TextEncoder().encode('unicast'));
    await Promise.all([a.nc.flush(), b.nc.flush()]);
    await new Promise((r) => setTimeout(r, 250));

    check('the realm subject in the credential reaches the realm',
      onRealm.includes('broadcast'), JSON.stringify(onRealm));
    check('the node subject in the credential reaches that machine',
      onOwn.includes('unicast'), JSON.stringify(onOwn));
    check('and not its sibling at the same address',
      onSibling.length === 0, JSON.stringify(onSibling));

    // --- request/reply on the credential's inbox prefix --------------------
    b.nc.subscribe(peerCred.nats.subjects.node, {
      callback: (_e, m) => m.respond(new TextEncoder().encode('pong')),
    });
    await b.nc.flush();
    try {
      const reply = await a.nc.request(
        peerCred.nats.subjects.node,
        new TextEncoder().encode('ping'),
        { timeout: 3_000 },
      );
      check('request/reply works on the inbox prefix it was given',
        new TextDecoder().decode(reply.data) === 'pong');
    } catch (err) {
      check('request/reply works on the inbox prefix it was given', false, err.message);
    }

    await Promise.all([a.nc.close(), b.nc.close(), c.nc.close()]);
  }

  // -------------------------------------------------------------------------
  console.log('\nRevocation reaches NATS through the database');

  await nodes.revoke(laptop.id, issued.id, ADMIN);
  const afterRevoke = await connectAs(cred);
  check('a revoked node cannot reconnect', !afterRevoke.admitted);
  if (afterRevoke.admitted) await afterRevoke.nc.close();

  const stillFine = await connectAs(siblingCred);
  check('its sibling at the same address still can', stillFine.admitted, stillFine.error);
  if (stillFine.admitted) await stillFine.nc.close();

  // Revoking the address takes every machine on it.
  await confluxes.revoke(realm.id, laptop.id, ADMIN);
  const afterConfluxRevoke = await connectAs(siblingCred);
  check('revoking the conflux stops the sibling too', !afterConfluxRevoke.admitted);
  if (afterConfluxRevoke.admitted) await afterConfluxRevoke.nc.close();

  const untouched = await connectAs(peerCred);
  check('a node in an untouched conflux is unaffected', untouched.admitted);
  if (untouched.admitted) await untouched.nc.close();

  // -------------------------------------------------------------------------
  console.log('\nRefusal');

  const forged = { ...cred, nats: { ...cred.nats, token: `${peer.id}.wrong` } };
  check('a real node id with the wrong secret is refused',
    !(await connectAs(forged)).admitted);

  const malformed = { ...cred, nats: { ...cred.nats, token: 'not-a-token' } };
  check('a malformed token is refused', !(await connectAs(malformed)).admitted);

  const anonymous = { ...cred, nats: { ...cred.nats, token: undefined } };
  check('a client presenting no token at all is refused',
    !(await connectAs(anonymous)).admitted);

  await transmat.onModuleDestroy();
  await pool.end();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
