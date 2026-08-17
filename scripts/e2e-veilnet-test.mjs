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
const { TransmatService } = require(`${API_DIR}/dist/veilnet/transmat.service`);

const URL = process.env.NATS_URL ?? 'nats://127.0.0.1:14222';
const MONITOR = process.env.NATS_MONITOR ?? 'http://127.0.0.1:18222';
const ACCOUNT = JSON.parse(process.env.TEST_ACCOUNT ?? '{}');
const LOCAL_PASSWORD = process.env.TEST_LOCAL_PASSWORD ?? 'localpw';

const GOOD_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const GOOD_TOKEN = `${GOOD_ID}.goodsecret`;
const REVOKED_TOKEN = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.revokedsecret';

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

/** Stands in for the Postgres-backed store: one live credential, nothing else. */
const conflux = {
  admitted: [],
  resolveToken(token) {
    // Mirrors ConfluxService: a revoked credential resolves to null, so the
    // callout cannot tell it apart from a token that names nothing.
    return Promise.resolve(
      token === GOOD_TOKEN ? { id: GOOD_ID, name: 'field-laptop' } : null,
    );
  },
  markAdmitted(id) {
    this.admitted.push(id);
  },
};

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
      formatVersion: 1,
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
    const received = new Promise((resolve) => {
      good.nc.subscribe('veilnet.e2e', {
        callback: (_err, msg) => resolve(new TextDecoder().decode(msg.data)),
      });
    });
    await good.nc.flush();
    good.nc.publish('veilnet.e2e', new TextEncoder().encode('hello'));
    check('the admitted client can publish and subscribe', (await received) === 'hello');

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
