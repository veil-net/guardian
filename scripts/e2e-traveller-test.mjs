/**
 * Guardian architecture test -- assertions.
 *
 * Runs against the three servers scripts/e2e-traveller-test.sh brings up: a
 * temporary traveller in operator mode with TLS, this deployment's leaf node
 * bridged into it, and the database the services read.
 *
 * The claim under test, which nothing single-server can reach:
 *
 *     a conflux node on the guardian's own leaf node, and one connected
 *     straight to the traveller, are on the SAME FABRIC
 *
 * Everything else here exists to make that assertion meaningful — the leaf has
 * to be admitted by a real callout, `transmat` has to answer on both paths at
 * once, and both clients connect with nothing but the credentials this API
 * issued them.
 */

import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startGhost } from './traveller-sim/ghost.mjs';

const API_DIR = process.env.API_DIR;
const WORK = process.env.WORK;
const require = createRequire(`${API_DIR}/`);

const { connect, credsAuthenticator } = require('@nats-io/transport-node');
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

const credential = JSON.parse(readFileSync(`${WORK}/credential.json`, 'utf8'));
const keys = JSON.parse(readFileSync(`${WORK}/keys.json`, 'utf8')).ghost;
const CA = readFileSync(`${WORK}/tls/ca.crt`, 'utf8');

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
};
const section = (t) => console.log(`\n${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Connects using only what a credential carries, plus its CA where it has one. */
async function connectAs(credential, overrides = {}) {
  const { nats } = credential;
  try {
    const nc = await connect({
      servers: nats.servers,
      token: nats.token,
      inboxPrefix: nats.subjects.inboxPrefix,
      ...(nats.creds
        ? { authenticator: credsAuthenticator(new TextEncoder().encode(nats.creds)) }
        : {}),
      ...(nats.ca ? { tls: { ca: nats.ca } } : {}),
      timeout: 6_000,
      ...overrides,
    });
    return { admitted: true, nc };
  } catch (err) {
    return { admitted: false, error: err.message };
  }
}

/**
 * Publishes from one connection until another receives it, or gives up.
 *
 * Retried rather than sent once, because a leaf link propagates *interest*
 * asynchronously: a subscription flushed on one server has not necessarily
 * reached the other yet, so a single publish can be dropped with nothing wrong.
 * Retrying tests what is being claimed — that the message can cross — rather
 * than how quickly the two servers agree about who is listening.
 *
 * A broken bridge still fails: no number of retries makes a message cross a
 * link that is not there.
 */
async function carries(from, to, subject, attempts = 15) {
  const seen = [];
  to.subscribe(subject, {
    callback: (_e, m) => seen.push(new TextDecoder().decode(m.data)),
  });
  await to.flush();

  const marker = `msg-${randomBytes(4).toString('hex')}`;
  for (let i = 0; i < attempts; i += 1) {
    from.publish(subject, new TextEncoder().encode(marker));
    await from.flush();
    await sleep(200);
    if (seen.includes(marker)) return true;
  }

  return false;
}

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: `${API_DIR}/drizzle` });

  // -------------------------------------------------------------------------
  section('The traveller admits this guardian’s leaf node');

  const ghost = await startGhost({
    apiDir: API_DIR,
    url: process.env.TRAVELLER_URL,
    ca: CA,
    credsFile: `${WORK}/ghost.creds`,
    keys,
  });

  // The leaf retries on a backoff, so this waits rather than asserting once.
  let leafz = { leafs: [] };
  for (let i = 0; i < 40; i += 1) {
    leafz = await (
      await fetch(`${process.env.TRAVELLER_MONITOR}/leafz`)
    ).json();
    if ((leafz.leafs ?? []).length > 0) break;
    await sleep(500);
  }

  check(
    'the leaf attaches, pinned to the guardian account',
    (leafz.leafs ?? []).some((l) => l.account === keys.guardianAccount),
    JSON.stringify((leafz.leafs ?? []).map((l) => l.account)),
  );

  // -------------------------------------------------------------------------
  section('transmat answers on both paths at once');

  const config = {
    credential,
    sealKey: toSealKey(randomBytes(32).toString('base64'), 1),
    stun: { guardian: ['stun:veil.example.gov:3478'], traveller: [] },
    localUrl: process.env.NODE_URL,
    nodePublicUrl: process.env.NODE_URL,
    travellerUrl: process.env.TRAVELLER_URL,
    confluxAuthTtlSeconds: 60,
    turn: {
      authSecret: null, realm: 'e2e', publicHost: '',
      port: 3478, tlsPort: 5349, credentialTtlSeconds: 3600,
    },
  };

  const realms = new RealmService(db, config);
  const confluxes = new ConfluxService(db, realms);
  const nodes = new ConfluxNodeService(db, config, realms);

  // Counted so the test can tell "the callout refused it" from "the server
  // refused it before asking" — which is the difference between the credential
  // being a second factor and being a public value anyone could quote.
  let calloutsAsked = 0;
  const resolveToken = nodes.resolveToken.bind(nodes);
  nodes.resolveToken = (token) => {
    calloutsAsked += 1;
    return resolveToken(token);
  };

  const transmat = new TransmatService(config, nodes);
  await transmat.onModuleInit();
  await sleep(1_000);

  // A user that presented its own creds is reported by public key; one issued
  // through a callout is reported by the name the answer gave it. So the
  // service connections are keys and the leaf is 'e2e-node'.
  const travellerConnz = await (
    await fetch(`${process.env.TRAVELLER_MONITOR}/connz?auth=1`)
  ).json();
  check(
    'it is connected to the traveller alongside ghost',
    travellerConnz.connections.filter((c) => /^U[A-Z0-9]{40,}$/.test(c.authorized_user ?? ''))
      .length >= 2,
    JSON.stringify(travellerConnz.connections.map((c) => c.authorized_user)),
  );

  const nodeConnz = await (
    await fetch(`${process.env.NODE_MONITOR}/connz?auth=1`)
  ).json();
  check(
    'and to the local node as the config-mode service user',
    nodeConnz.connections.some((c) => c.authorized_user === 'transmat'),
  );

  // -------------------------------------------------------------------------
  section('Enrolment through the real services');

  const realm = await realms.create('field', '', '10.42.0.0/24', 'sub-admin');
  const local = await confluxes.create(realm.id, 'on-site', '', 'sub-admin');
  const roaming = await confluxes.create(realm.id, 'roaming', '', 'sub-admin');

  const localNode = await nodes.issue(realm, local, 'on-site-1', '', 'sub-admin');
  const roamingNode = await nodes.issue(realm, roaming, 'roaming-1', '', 'sub-admin');

  const localCred = decodeConfluxNodeCredentials(localNode.credentials.guardian);
  const roamingCred = decodeConfluxNodeCredentials(roamingNode.credentials.traveller);

  check('both kinds of credentials were issued',
    Boolean(localNode.credentials.guardian) && Boolean(roamingNode.credentials.traveller));
  check('the traveller kind carries its own NATS user and the traveller CA',
    roamingCred.nats.creds.includes('BEGIN NATS USER JWT') &&
    roamingCred.nats.ca.includes('BEGIN CERTIFICATE'));
  check('the guardian kind carries neither, because config mode takes neither',
    localCred.nats.creds === null && localCred.nats.ca === null);

  // -------------------------------------------------------------------------
  section('Both paths admit a node');

  const onLeaf = await connectAs(localCred);
  check('a node is admitted on this deployment’s own leaf node',
    onLeaf.admitted, onLeaf.error);

  const atTraveller = await connectAs(roamingCred);
  check('a node is admitted at the traveller, through the xkey-sealed callout',
    atTraveller.admitted, atTraveller.error);

  if (atTraveller.admitted) {
    const connz = await (
      await fetch(`${process.env.TRAVELLER_MONITOR}/connz?auth=1`)
    ).json();
    const client = connz.connections.find((c) => c.authorized_user === 'roaming-1');

    check('the traveller places it in the guardian account',
      client?.account === keys.guardianAccount, client?.account);
    check('and names the connection from the record',
      client?.authorized_user === 'roaming-1');
  }

  // -------------------------------------------------------------------------
  section('THE CLAIM: one fabric, two ways in');

  if (onLeaf.admitted && atTraveller.admitted) {
    check(
      'a node on the leaf reaches a node at the traveller, on the realm subject',
      await carries(onLeaf.nc, atTraveller.nc, localCred.nats.subjects.realm),
    );
    check(
      'and the traveller reaches back to the leaf',
      await carries(atTraveller.nc, onLeaf.nc, localCred.nats.subjects.realm),
    );
    check(
      'addressed directly, leaf → traveller',
      await carries(onLeaf.nc, atTraveller.nc, roamingCred.nats.subjects.node),
    );
    check(
      'addressed directly, traveller → leaf',
      await carries(atTraveller.nc, onLeaf.nc, localCred.nats.subjects.node),
    );

    // Request/reply across the bridge, which is what the protobuf service will
    // need and the one thing a bare publish does not prove.
    atTraveller.nc.subscribe(roamingCred.nats.subjects.node, {
      callback: (_e, m) => m.respond(new TextEncoder().encode('pong')),
    });
    await atTraveller.nc.flush();
    try {
      const reply = await onLeaf.nc.request(
        roamingCred.nats.subjects.node,
        new TextEncoder().encode('ping'),
        { timeout: 4_000 },
      );
      check('request/reply works across the bridge',
        new TextDecoder().decode(reply.data) === 'pong');
    } catch (err) {
      check('request/reply works across the bridge', false, err.message);
    }

    check('and both were handed the same realm secret',
      localCred.realm.secret === roamingCred.realm.secret);
  }

  // -------------------------------------------------------------------------
  section('The credential is a second factor, at the traveller only');

  // A second node, whose credential we borrow below.
  const second = await nodes.issue(realm, roaming, 'roaming-2', '', 'sub-admin');
  const secondCred = decodeConfluxNodeCredentials(second.credentials.traveller);

  // One node's token, presented with the other's NATS user. Both halves are
  // genuine; only their pairing is wrong.
  const asked = calloutsAsked;
  const swapped = {
    ...roamingCred,
    nats: { ...roamingCred.nats, creds: secondCred.nats.creds },
  };
  const mismatched = await connectAs(swapped);
  check('a valid token with another node’s credential is refused',
    !mismatched.admitted, 'the binding did not hold');
  check('and it was the callout that refused it, having been asked',
    calloutsAsked > asked,
    'the server rejected it first, so this proves nothing about the binding');
  if (mismatched.admitted) await mismatched.nc.close();

  // The other half of the claim: a credential whose seed does not match its
  // JWT. If the server checks the nonce signature, this never reaches the
  // callout — which is what makes the JWT's subject a proven identity rather
  // than a value the client merely quoted.
  const forgedCreds = secondCred.nats.creds.replace(
    /-----BEGIN USER NKEY SEED-----[\s\S]*?-----END USER NKEY SEED-----/,
    roamingCred.nats.creds.match(
      /-----BEGIN USER NKEY SEED-----[\s\S]*?-----END USER NKEY SEED-----/,
    )[0],
  );
  const beforeForged = calloutsAsked;
  const forged = await connectAs({
    ...secondCred,
    nats: { ...secondCred.nats, creds: forgedCreds },
  });
  check('a credential whose seed does not match its JWT is refused',
    !forged.admitted);
  check('and the server refused it without asking the callout at all',
    calloutsAsked === beforeForged,
    `callout was asked ${calloutsAsked - beforeForged} time(s)`);
  if (forged.admitted) await forged.nc.close();

  // -------------------------------------------------------------------------
  section('Revocation reaches both paths');

  await nodes.revoke(roaming.id, roamingNode.id, 'sub-admin');
  const revokedAtTraveller = await connectAs(roamingCred);
  check('a revoked node cannot reconnect at the traveller',
    !revokedAtTraveller.admitted);
  if (revokedAtTraveller.admitted) await revokedAtTraveller.nc.close();

  await nodes.revoke(local.id, localNode.id, 'sub-admin');
  const revokedOnLeaf = await connectAs(localCred);
  check('nor on the leaf node', !revokedOnLeaf.admitted);
  if (revokedOnLeaf.admitted) await revokedOnLeaf.nc.close();

  // -------------------------------------------------------------------------
  for (const c of [onLeaf, atTraveller]) if (c.admitted) await c.nc.close();
  await transmat.onModuleDestroy();
  await ghost.close();
  await pool.end();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
