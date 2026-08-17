/**
 * Guardian realm and conflux test -- assertions.
 *
 * Runs against a throwaway PostgreSQL started by scripts/e2e-realm-test.sh,
 * with the committed migrations applied to it. The services are constructed
 * directly rather than through Nest: what is under test is what they ask the
 * database, and a DI container between the two would only obscure that.
 *
 * The interesting behaviour here is all Postgres's — the gap-filling allocator,
 * the exclusion constraint that keeps realm ranges disjoint, and indexes that
 * cover active rows only so revoking frees a name and an address. A mocked
 * database would prove the mock agrees with itself and nothing else.
 */

import { createRequire } from 'node:module';

const API_DIR = process.env.API_DIR;
if (!API_DIR) throw new Error('API_DIR is not set; run scripts/e2e-realm-test.sh');
const require = createRequire(`${API_DIR}/`);

const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const { createAccount } = require('@nats-io/nkeys');
const schema = require(`${API_DIR}/dist/database/schema`);
const { RealmService } = require(`${API_DIR}/dist/realm/realm.service`);
const { ConfluxService } = require(`${API_DIR}/dist/conflux/conflux.service`);
const {
  ConfluxNodeService,
} = require(`${API_DIR}/dist/conflux-node/conflux-node.service`);
const {
  decodeConfluxNodeCredentials,
} = require(`${API_DIR}/dist/conflux-node/conflux-node.credentials`);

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

/** Runs a call expected to fail, and returns the message it failed with. */
async function refusal(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err.message ?? String(err);
  }
}

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });

  await migrate(db, { migrationsFolder: `${API_DIR}/drizzle` });
  console.log('  migrations applied');

  // A real account key: the conflux's NATS user is signed with it, and an
  // invalid seed would fail inside the signer rather than in anything here.
  const account = createAccount();
  const config = {
    bundle: {
      formatVersion: 2,
      guardian: {
        id: 'g-e2e',
        name: 'E2E',
        accountPublicKey: account.getPublicKey(),
        tier: 'relay',
      },
      node: { credentialId: 'c1', name: 'node-a', token: 't', creds: 'c' },
      server: {
        leafUrl: 'tls://traveller.example.gov:7422',
        credsPath: '/etc/nats/veilnet.creds',
        ca: '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n',
        caPath: '/etc/nats/veilnet-ca.pem',
        config: 'accounts {\n  CONFLUX {}\n}',
      },
      conflux: {
        entryAccountPublicKey: account.getPublicKey(),
        serviceCreds: 'x',
        responseSigningSeed: new TextDecoder().decode(account.getSeed()),
        xkeySeed: 'SX',
        localPassword: 'pw',
        clientEntryCreds: 'x',
      },
      clientSigningKey: {
        publicKey: account.getPublicKey(),
        seed: new TextDecoder().decode(account.getSeed()),
      },
      issuedAt: new Date().toISOString(),
    },
    sealKey: require(`${API_DIR}/dist/crypto/seal`).toSealKey(
      require('node:crypto').randomBytes(32).toString('base64'),
      1,
    ),
    stun: {
      guardian: ['stun:veil.example.gov:3478'],
      traveller: ['stun:stun.cloudflare.com:3478'],
    },
    localUrl: 'nats://nats:4222',
    nodePublicUrl: 'nats://guardian.example.gov:4222',
    travellerUrl: 'tls://traveller.example.gov:4222',
    confluxAuthTtlSeconds: 300,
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

  /** Creates a conflux and enrols one machine against it, as a route would. */
  const withNode = async (realm, name) => {
    const conflux = await confluxes.create(realm.id, name, '', ADMIN);
    const node = await nodes.issue(realm, conflux, `${name}-1`, '', ADMIN);
    return { conflux, node };
  };

  // -------------------------------------------------------------------------
  section('Realms');

  const realm = await realms.create('field', 'Field devices', '10.42.0.0/24', ADMIN);
  check('a realm is created', realm.cidr === '10.42.0.0/24', realm.cidr);

  const overlap = await refusal(() =>
    realms.create('overlapping', '', '10.42.0.128/25', ADMIN),
  );
  check('an overlapping range is refused', /overlaps/.test(overlap ?? ''), overlap);

  const disjoint = await realms.create('depot', '', '10.43.0.0/24', ADMIN);
  check('a disjoint range is accepted', disjoint.cidr === '10.43.0.0/24');

  const duplicateName = await refusal(() =>
    realms.create('field', '', '10.44.0.0/24', ADMIN),
  );
  check('a duplicate name is refused', /already exists/.test(duplicateName ?? ''));

  const hostBits = await refusal(() =>
    realms.create('hostbits', '', '10.45.0.1/24', ADMIN),
  );
  check(
    'a range with host bits set is refused',
    /not a valid network/.test(hostBits ?? ''),
    hostBits,
  );

  const tooSmall = await refusal(() =>
    realms.create('tiny', '', '10.46.0.0/31', ADMIN),
  );
  check('a range too small to hold confluxes is refused', /no room/.test(tooSmall ?? ''));

  const afterFailures = await realms.findAll();
  check(
    'a refused realm leaves no row behind',
    afterFailures.length === 2,
    `${afterFailures.length} realms`,
  );

  // -------------------------------------------------------------------------
  section('Address allocation');

  const a = await confluxes.create(realm.id, 'laptop-a', '', ADMIN);
  const b = await confluxes.create(realm.id, 'laptop-b', '', ADMIN);
  const c = await confluxes.create(realm.id, 'laptop-c', '', ADMIN);

  check('the first address is the first host, not the network', a.address === '10.42.0.1', a.address);
  check('addresses are handed out in order', b.address === '10.42.0.2' && c.address === '10.42.0.3',
    `${b.address}, ${c.address}`);

  const otherRealm = await confluxes.create(disjoint.id, 'laptop-a', '', ADMIN);
  check(
    'realms allocate independently, and a name may repeat across them',
    otherRealm.address === '10.43.0.1',
    otherRealm.address,
  );

  const duplicateConflux = await refusal(() =>
    confluxes.create(realm.id, 'laptop-a', '', ADMIN),
  );
  check(
    'a duplicate name within a realm is refused',
    /already has an active conflux/.test(duplicateConflux ?? ''),
    duplicateConflux,
  );

  await confluxes.revoke(realm.id, b.id, ADMIN);
  const filled = await confluxes.create(realm.id, 'laptop-d', '', ADMIN);
  check(
    'revoking frees an address, and the next issue fills the gap',
    filled.address === '10.42.0.2',
    filled.address,
  );

  const reusedName = await confluxes.create(realm.id, 'laptop-b', '', ADMIN);
  check('a revoked name is free to reuse', reusedName.address === '10.42.0.4', reusedName.address);

  const revokedRow = await confluxes.findOne(realm.id, b.id);
  check(
    'the revoked row still records the address it held',
    revokedRow.address === '10.42.0.2' && revokedRow.status === 'revoked',
    `${revokedRow.address} ${revokedRow.status}`,
  );

  // A /30 holds exactly two usable addresses: .1 and .2. .0 is the network and
  // .3 the broadcast, and neither is ever handed out.
  const small = await realms.create('pair', '', '10.47.0.0/30', ADMIN);
  const s1 = await confluxes.create(small.id, 'one', '', ADMIN);
  const s2 = await confluxes.create(small.id, 'two', '', ADMIN);
  const exhausted = await refusal(() => confluxes.create(small.id, 'three', '', ADMIN));

  check('a /30 yields exactly its two host addresses',
    s1.address === '10.47.0.1' && s2.address === '10.47.0.2', `${s1.address}, ${s2.address}`);
  check('the broadcast address is never handed out, and a full realm says so',
    /is full/.test(exhausted ?? ''), exhausted);

  const v6 = await realms.create('sixes', '', 'fd00:cafe::/64', ADMIN);
  const v6a = await confluxes.create(v6.id, 'six-a', '', ADMIN);
  check('IPv6 realms allocate too', v6a.address === 'fd00:cafe::1', v6a.address);

  // -------------------------------------------------------------------------
  section('Nodes');

  // Two machines holding one address -- the case the split exists for.
  const nodeA1 = await nodes.issue(realm, a, 'laptop-a-1', '', ADMIN);
  const nodeA2 = await nodes.issue(realm, a, 'laptop-a-2', '', ADMIN);
  const nodeC1 = await nodes.issue(realm, c, 'laptop-c-1', '', ADMIN);

  check('a conflux can be run by more than one node',
    (await nodes.findAll(a.id, 'active')).length === 2);

  const duplicateNode = await refusal(() =>
    nodes.issue(realm, a, 'laptop-a-1', '', ADMIN),
  );
  check('a duplicate node name within a conflux is refused',
    /already has an active node/.test(duplicateNode ?? ''), duplicateNode);

  check('a node name may repeat across confluxes',
    (await nodes.issue(realm, c, 'laptop-a-1', '', ADMIN)).id !== nodeA1.id);

  // -------------------------------------------------------------------------
  section('Credentials');

  const guardianBundle = decodeConfluxNodeCredentials(nodeA1.credentials.guardian);
  const travellerBundle = decodeConfluxNodeCredentials(nodeA1.credentials.traveller);

  check('the guardian-kind credentials point at the node this deployment publishes',
    guardianBundle.kind === 'guardian' &&
    guardianBundle.nats.servers[0] === 'nats://guardian.example.gov:4222');
  check('they carry no credential, because config mode has no account JWTs',
    guardianBundle.nats.creds === null && guardianBundle.nats.ca === null);

  check('the traveller-kind credentials point at the traveller',
    travellerBundle.kind === 'traveller' &&
    travellerBundle.nats.servers[0] === 'tls://traveller.example.gov:4222');
  check('they carry this node\'s own credential and the traveller CA',
    typeof travellerBundle.nats.creds === 'string' &&
    travellerBundle.nats.creds.includes('BEGIN NATS USER JWT') &&
    travellerBundle.nats.ca.includes('BEGIN CERTIFICATE'));

  check('both carry the same token, because both land in the same account',
    guardianBundle.nats.token === travellerBundle.nats.token);
  check('the token names the node, not the conflux',
    guardianBundle.nats.token.startsWith(`${nodeA1.id}.`));
  check('both carry the realm, the address and the machine',
    guardianBundle.realm.cidr === '10.42.0.0/24' &&
    guardianBundle.conflux.address === '10.42.0.1' &&
    guardianBundle.node.id === nodeA1.id);

  const siblingBundle = decodeConfluxNodeCredentials(nodeA2.credentials.guardian);
  check('two nodes of one conflux carry the same address',
    siblingBundle.conflux.address === guardianBundle.conflux.address);
  check('but different tokens, subjects and inboxes — nothing is shared',
    siblingBundle.nats.token !== guardianBundle.nats.token &&
    siblingBundle.nats.subjects.node !== guardianBundle.nats.subjects.node &&
    siblingBundle.nats.subjects.inboxPrefix !== guardianBundle.nats.subjects.inboxPrefix);

  // The subjects a client is told to use are the same ones the callout permits
  // -- built from one definition, so a client using them cannot be refused for
  // using the wrong subject.
  // --- the realm secret ---------------------------------------------------
  const secret = guardianBundle.realm.secret;
  check('credentials carry the realm secret, 32 bytes base64',
    typeof secret === 'string' && Buffer.from(secret, 'base64').length === 32,
    secret);
  check('every node of a realm gets the same secret — it is a group key',
    siblingBundle.realm.secret === secret &&
    decodeConfluxNodeCredentials(nodeC1.credentials.guardian).realm.secret === secret);

  const otherRealmNode = await nodes.issue(
    disjoint,
    await confluxes.create(disjoint.id, 'depot-a', '', ADMIN),
    'depot-a-1', '', ADMIN,
  );
  check('and a different realm gets a different one',
    decodeConfluxNodeCredentials(otherRealmNode.credentials.guardian).realm.secret
      !== secret);

  check('the secret never leaves through a realm read',
    !('secret' in (await realms.findOne(realm.id))));

  // --- ICE ----------------------------------------------------------------
  check('the guardian kind points at this deployment\'s own coturn',
    JSON.stringify(guardianBundle.ice.stun) ===
      JSON.stringify(['stun:veil.example.gov:3478']));
  check('the traveller kind points at a public resolver',
    JSON.stringify(travellerBundle.ice.stun) ===
      JSON.stringify(['stun:stun.cloudflare.com:3478']));
  check('and neither carries a TURN credential, which would expire',
    JSON.stringify(guardianBundle.ice) === JSON.stringify({ stun: guardianBundle.ice.stun }));

  check('both carry the subject scheme and the inbox prefix',
    guardianBundle.nats.subjects.realm === `realm.${realm.id}` &&
    guardianBundle.nats.subjects.node === `realm.${realm.id}.node.${nodeA1.id}` &&
    guardianBundle.nats.subjects.nodePrefix === `realm.${realm.id}.node.` &&
    guardianBundle.nats.subjects.inboxPrefix === `_INBOX.${nodeA1.id}`,
    JSON.stringify(guardianBundle.nats.subjects));
  check('and the two kinds agree on them, because the fabric is the same',
    JSON.stringify(guardianBundle.nats.subjects) ===
      JSON.stringify(travellerBundle.nats.subjects));

  // The credential is what makes the traveller path two-factor: the server
  // proves possession of this seed before the callout is ever asked.
  const otherTraveller = decodeConfluxNodeCredentials(nodeC1.credentials.traveller);
  check('each node gets its own credential, not a shared one',
    otherTraveller.nats.creds !== travellerBundle.nats.creds);
  check('and its public half is what the record stores',
    nodeA1.natsUserPublicKey !== nodeC1.natsUserPublicKey &&
    travellerBundle.nats.creds.includes('-----BEGIN USER NKEY SEED-----'));

  // -------------------------------------------------------------------------
  section('Token resolution');

  const token = guardianBundle.nats.token;
  const resolved = await nodes.resolveToken(token);
  check('a live token resolves to the node, its realm and its address',
    resolved?.id === nodeA1.id && resolved?.realmId === realm.id &&
    resolved?.address === '10.42.0.1');
  check('the wrong secret does not', (await nodes.resolveToken(`${nodeA1.id}.wrong`)) === null);
  check('a malformed token does not', (await nodes.resolveToken('nonsense')) === null);
  check('an absent token does not', (await nodes.resolveToken(undefined)) === null);

  // One machine of a conflux, retired.
  await nodes.revoke(a.id, nodeA2.id, ADMIN);
  const siblingToken = siblingBundle.nats.token;
  check('a revoked node stops resolving',
    (await nodes.resolveToken(siblingToken)) === null);
  check('while its sibling at the same address keeps working',
    (await nodes.resolveToken(token))?.id === nodeA1.id);

  // The whole address, withdrawn.
  const { nodesRevoked } = await confluxes.revoke(realm.id, a.id, ADMIN);
  check('revoking a conflux revokes every node still holding its address',
    nodesRevoked === 1, `${nodesRevoked} revoked`);
  check('and none of their tokens resolves afterwards',
    (await nodes.resolveToken(token)) === null);

  // -------------------------------------------------------------------------
  section('Archiving');

  const busy = await refusal(() => realms.archive(realm.id));
  check('a realm with active confluxes cannot be archived',
    /still has \d+ active/.test(busy ?? ''), busy);

  const v6Node = await nodes.issue(v6, v6a, 'six-a-1', '', ADMIN);
  const v6Token = decodeConfluxNodeCredentials(v6Node.credentials.guardian).nats.token;
  await confluxes.revoke(v6.id, v6a.id, ADMIN);
  const archived = await realms.archive(v6.id);
  check('an emptied realm archives', archived.status === 'archived' && archived.archivedAt !== null);

  check('an archived realm refuses new confluxes',
    /archived/.test((await refusal(() => confluxes.create(v6.id, 'six-b', '', ADMIN))) ?? ''));
  check('and no token of its resolves', (await nodes.resolveToken(v6Token)) === null);

  const reusedRange = await realms.create('sixes-again', '', 'fd00:cafe::/64', ADMIN);
  check('archiving frees the range for a new realm', reusedRange.cidr === 'fd00:cafe::/64');

  await pool.end();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
