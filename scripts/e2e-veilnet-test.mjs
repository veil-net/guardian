/**
 * Guardian VeilNet callout test -- assertions.
 *
 * Runs against a throwaway nats-server started by scripts/e2e-veilnet-test.sh,
 * configured exactly the way the traveller renders a node's config: config
 * mode, a TRANSMAT account holding the auth service, a CONFLUX account for
 * admitted clients, and an auth_callout pointing at the first.
 *
 * What it proves is the part that cannot be proven by reading the code: that
 * the user JWT this API signs is one nats-server actually accepts, that an
 * admitted client lands in CONFLUX rather than TRANSMAT, and that the name on
 * the connection is the one the credential carries rather than one the client
 * asserted.
 *
 * The credential store is stubbed. This test is about the NATS half; the
 * database half is covered by the unit tests.
 */

import { createRequire } from 'node:module';

// Resolved against the API package rather than against this file. ESM resolves
// bare specifiers from the *importing file's* directory, and scripts/ has no
// node_modules of its own -- so without this the test would need a second copy
// of the NATS libraries the thing it is testing already depends on.
const API_DIR = process.env.API_DIR;
if (!API_DIR) throw new Error('API_DIR is not set; run scripts/e2e-veilnet-test.sh');
const require = createRequire(`${API_DIR}/`);

const { connect } = require('@nats-io/transport-node');
const { createCurve } = require('@nats-io/nkeys');
const { TransmatService } = require(`${API_DIR}/dist/transmat/transmat.service`);
const {
  inboxPrefix,
  nodeSubject,
  realmSubject,
} = require(`${API_DIR}/dist/conflux-node/conflux-node.subjects`);

const URL = process.env.NATS_URL ?? 'nats://127.0.0.1:14222';
const MONITOR = process.env.NATS_MONITOR ?? 'http://127.0.0.1:18222';
const ACCOUNT = JSON.parse(process.env.TEST_ACCOUNT ?? '{}');
const LOCAL_PASSWORD = process.env.TEST_LOCAL_PASSWORD ?? 'localpw';

const REALM_A = '11111111-1111-4111-8111-111111111111';
const REALM_B = '22222222-2222-4222-8222-222222222222';

// Nodes, not confluxes: the credential and the subject both belong to a
// machine. GOOD and SIBLING deliberately share one address, which is the case
// the two-level split exists for — they are two machines holding one conflux,
// and nothing about their NATS identities is shared.
const GOOD_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const GOOD_TOKEN = `${GOOD_ID}.goodsecret`;
const SIBLING_ID = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
const SIBLING_TOKEN = `${SIBLING_ID}.siblingsecret`;
const PEER_ID = 'cccccccc-3333-4333-8333-cccccccccccc';
const PEER_TOKEN = `${PEER_ID}.peersecret`;
const OUTSIDER_ID = 'dddddddd-4444-4444-8444-dddddddddddd';
const OUTSIDER_TOKEN = `${OUTSIDER_ID}.outsidersecret`;
const REVOKED_TOKEN = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.revokedsecret';

const NODES = {
  [GOOD_TOKEN]: {
    id: GOOD_ID, realmId: REALM_A, name: 'field-laptop', address: '10.42.0.1',
  },
  [SIBLING_TOKEN]: {
    // Same address as GOOD, different machine.
    id: SIBLING_ID, realmId: REALM_A, name: 'field-laptop-spare', address: '10.42.0.1',
  },
  [PEER_TOKEN]: {
    id: PEER_ID, realmId: REALM_A, name: 'field-radio', address: '10.42.0.2',
  },
  [OUTSIDER_TOKEN]: {
    id: OUTSIDER_ID, realmId: REALM_B, name: 'depot-pi', address: '10.43.0.1',
  },
};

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
 * Stands in for the Postgres-backed store.
 *
 * The database half is covered by scripts/e2e-realm-test.sh against a real
 * Postgres. What is under test here is what nats-server does with the answer
 * this service builds, so the store is the one part worth faking.
 */
const conflux = {
  admitted: [],
  resolveToken(token) {
    // Mirrors ConfluxService: a revoked conflux resolves to null, so the
    // callout cannot tell it apart from a token that names nothing.
    const found = NODES[token];
    return Promise.resolve(
      found
        ? {
            ...found,
            // Only consulted on the traveller path; the local server generates
            // its own key for the connection.
            natsUserPublicKey: 'UNOTCHECKEDONTHELOCALPATH',
          }
        : null,
    );
  },
  markAdmitted(id) {
    this.admitted.push(id);
  },
};

/**
 * Runs something the server should refuse, and returns the violation it pushed
 * back — or null if none arrived.
 *
 * Permission errors are asynchronous in NATS: the publish or subscribe call
 * itself succeeds locally, and the server reports the violation on the
 * connection's status channel afterwards. A test that only checked the return
 * value would pass whether or not the permission existed.
 */
async function violation(nc, fn) {
  let seen = null;
  const listening = (async () => {
    for await (const status of nc.status()) {
      if (status.type === 'error' || status.type === 'permissionViolation') {
        seen = status;
        return;
      }
    }
  })();

  fn();
  await nc.flush().catch(() => undefined);
  await Promise.race([listening, new Promise((r) => setTimeout(r, 700))]);

  return seen;
}

/** Attempts a connection and reports whether the server admitted it. */
async function tryConnect(options) {
  try {
    const nc = await connect({ servers: URL, timeout: 5_000, ...options });
    return { admitted: true, nc };
  } catch (err) {
    return { admitted: false, error: err.message };
  }
}

async function main() {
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
    localUrl: URL,
    nodePublicUrl: 'nats://guardian.example.gov:4222',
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

  const transmat = new TransmatService(config, conflux);
  await transmat.onModuleInit();
  // The subscription is established asynchronously after connect resolves.
  await new Promise((resolve) => setTimeout(resolve, 500));

  console.log('\nAdmission');

  const good = await tryConnect({ token: GOOD_TOKEN });
  check('a live credential is admitted', good.admitted, good.error);

  if (good.admitted) {
    // On its realm's subject, which is what it is permitted to use. A subject
    // outside the scheme is refused, and the isolation section below is where
    // that is asserted.
    const subject = realmSubject(REALM_A);

    const received = new Promise((resolve) => {
      good.nc.subscribe(subject, {
        callback: (_err, msg) => resolve(new TextDecoder().decode(msg.data)),
      });
    });
    await good.nc.flush();
    good.nc.publish(subject, new TextEncoder().encode('hello'));
    check('the admitted client can publish and subscribe on its realm',
      (await received) === 'hello');

    check(
      'the admission was recorded',
      conflux.admitted.includes(GOOD_ID),
      JSON.stringify(conflux.admitted),
    );

    // The server's own view. This is the assertion worth having: it is the
    // difference between "the JWT parsed" and "the JWT placed this connection
    // where it was meant to go".
    const connz = await (await fetch(`${MONITOR}/connz?auth=1`)).json();
    const client = connz.connections.find((c) => c.account === 'CONFLUX');
    const service = connz.connections.find((c) => c.account === 'TRANSMAT');

    check('the client lands in the CONFLUX account', Boolean(client),
      JSON.stringify(connz.connections.map((c) => c.account)));
    check(
      'the server names the connection from the credential, not from the client',
      client?.authorized_user === 'field-laptop',
      client?.authorized_user,
    );
    check('the auth service itself is in TRANSMAT', service?.authorized_user === 'transmat');

    await good.nc.close();
  }

  // -------------------------------------------------------------------------
  console.log('\nSubjects and isolation');

  // Four machines: three in one realm — two of them sharing an address — and
  // one in another. Each sets the inbox prefix its bundle would carry, because
  // the default `_INBOX.>` is not on any of their subscribe lists.
  const a = await tryConnect({
    token: GOOD_TOKEN,
    inboxPrefix: inboxPrefix(GOOD_ID),
  });
  const peer = await tryConnect({
    token: PEER_TOKEN,
    inboxPrefix: inboxPrefix(PEER_ID),
  });
  const outsider = await tryConnect({
    token: OUTSIDER_TOKEN,
    inboxPrefix: inboxPrefix(OUTSIDER_ID),
  });
  const sibling = await tryConnect({
    token: SIBLING_TOKEN,
    inboxPrefix: inboxPrefix(SIBLING_ID),
  });

  check('four nodes across two realms are admitted',
    a.admitted && peer.admitted && outsider.admitted && sibling.admitted,
    [a.error, peer.error, outsider.error, sibling.error].filter(Boolean).join('; '));

  if (a.admitted && peer.admitted && outsider.admitted && sibling.admitted) {
    // --- the realm's own subject: everyone in it, nobody outside ------------
    const onRealm = [];
    peer.nc.subscribe(realmSubject(REALM_A), {
      callback: (_e, m) => onRealm.push(new TextDecoder().decode(m.data)),
    });
    await peer.nc.flush();

    a.nc.publish(realmSubject(REALM_A), new TextEncoder().encode('broadcast'));
    await a.nc.flush();
    await new Promise((r) => setTimeout(r, 200));

    check('a node reaches its realm, and a peer in it receives',
      onRealm.includes('broadcast'), JSON.stringify(onRealm));

    // The outsider is in realm B, so realm A's subject is not on either of its
    // lists. Publishing is the violation the server reports.
    const crossRealm = await violation(outsider.nc, () =>
      outsider.nc.publish(realmSubject(REALM_A), new TextEncoder().encode('nope')),
    );
    check('a node in another realm cannot publish to this one',
      crossRealm !== null, 'no permission violation was raised');

    const crossRealmSub = await violation(outsider.nc, () =>
      outsider.nc.subscribe(realmSubject(REALM_A), { callback: () => {} }),
    );
    check('nor subscribe to it', crossRealmSub !== null,
      'no permission violation was raised');

    // --- unicast: a peer may send to it, only the owner receives -----------
    const onOwn = [];
    a.nc.subscribe(nodeSubject(REALM_A, GOOD_ID), {
      callback: (_e, m) => onOwn.push(new TextDecoder().decode(m.data)),
    });
    await a.nc.flush();

    peer.nc.publish(
      nodeSubject(REALM_A, GOOD_ID),
      new TextEncoder().encode('unicast'),
    );
    await peer.nc.flush();
    await new Promise((r) => setTimeout(r, 200));

    check('a peer in the realm can address one node directly',
      onOwn.includes('unicast'), JSON.stringify(onOwn));

    const eavesdrop = await violation(peer.nc, () =>
      peer.nc.subscribe(nodeSubject(REALM_A, GOOD_ID), { callback: () => {} }),
    );
    check('but cannot subscribe to a subject that is not its own',
      eavesdrop !== null, 'no permission violation was raised');

    // --- request/reply ------------------------------------------------------
    //
    // The point of the inbox prefix and of `resp`: the responder has no publish
    // permission for any inbox, and answers only because the server remembers
    // the reply subject it just handed it.
    peer.nc.subscribe(nodeSubject(REALM_A, PEER_ID), {
      callback: (_e, m) => m.respond(new TextEncoder().encode('pong')),
    });
    await peer.nc.flush();

    try {
      const reply = await a.nc.request(
        nodeSubject(REALM_A, PEER_ID),
        new TextEncoder().encode('ping'),
        { timeout: 3_000 },
      );
      check('request/reply works between nodes in a realm',
        new TextDecoder().decode(reply.data) === 'pong');
    } catch (err) {
      check('request/reply works between nodes in a realm', false, err.message);
    }

    const inboxSnoop = await violation(peer.nc, () =>
      peer.nc.subscribe(`${inboxPrefix(GOOD_ID)}.>`, { callback: () => {} }),
    );
    check('a node cannot subscribe to another\'s reply inbox',
      inboxSnoop !== null, 'no permission violation was raised');

    // --- two machines, one address -----------------------------------------
    //
    // The case the two-level split exists for. Nothing at the NATS layer is
    // shared between them: each has its own subject, and neither can subscribe
    // to the other's — so holding the same address is a fact about the overlay,
    // not about the broker.
    const siblingSnoop = await violation(sibling.nc, () =>
      sibling.nc.subscribe(nodeSubject(REALM_A, GOOD_ID), { callback: () => {} }),
    );
    check('a node cannot subscribe to a sibling sharing its own address',
      siblingSnoop !== null, 'no permission violation was raised');

    const onSibling = [];
    sibling.nc.subscribe(nodeSubject(REALM_A, SIBLING_ID), {
      callback: (_e, m) => onSibling.push(new TextDecoder().decode(m.data)),
    });
    await sibling.nc.flush();
    a.nc.publish(
      nodeSubject(REALM_A, SIBLING_ID),
      new TextEncoder().encode('to-sibling'),
    );
    await a.nc.flush();
    await new Promise((r) => setTimeout(r, 200));

    check('but can be addressed individually, like any other peer',
      onSibling.includes('to-sibling'), JSON.stringify(onSibling));

    await Promise.all([
      a.nc.close(), peer.nc.close(), outsider.nc.close(), sibling.nc.close(),
    ]);
  }

  console.log('\nRefusal');

  const revoked = await tryConnect({ token: REVOKED_TOKEN });
  check('a credential that resolves to nothing is refused', !revoked.admitted);
  if (revoked.admitted) await revoked.nc.close();

  const wrongSecret = await tryConnect({ token: `${GOOD_ID}.wrongsecret` });
  check('the right id with the wrong secret is refused', !wrongSecret.admitted);
  if (wrongSecret.admitted) await wrongSecret.nc.close();

  const malformed = await tryConnect({ token: 'not-a-token' });
  check('a malformed token is refused', !malformed.admitted);
  if (malformed.admitted) await malformed.nc.close();

  const anonymous = await tryConnect({});
  check('a client presenting no token at all is refused', !anonymous.admitted);
  if (anonymous.admitted) await anonymous.nc.close();

  await transmat.onModuleDestroy();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
