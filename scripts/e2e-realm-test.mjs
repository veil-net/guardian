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
const { decodeConfluxBundle } = require(`${API_DIR}/dist/conflux/conflux.bundle`);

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

  const realms = new RealmService(db);
  const confluxes = new ConfluxService(db, config, realms);
  const ADMIN = 'sub-admin';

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

  const a = await confluxes.issue(realm.id, 'laptop-a', '', ADMIN);
  const b = await confluxes.issue(realm.id, 'laptop-b', '', ADMIN);
  const c = await confluxes.issue(realm.id, 'laptop-c', '', ADMIN);

  check('the first address is the first host, not the network', a.address === '10.42.0.1', a.address);
  check('addresses are handed out in order', b.address === '10.42.0.2' && c.address === '10.42.0.3',
    `${b.address}, ${c.address}`);

  const otherRealm = await confluxes.issue(disjoint.id, 'laptop-a', '', ADMIN);
  check(
    'realms allocate independently, and a name may repeat across them',
    otherRealm.address === '10.43.0.1',
    otherRealm.address,
  );

  const duplicateConflux = await refusal(() =>
    confluxes.issue(realm.id, 'laptop-a', '', ADMIN),
  );
  check(
    'a duplicate name within a realm is refused',
    /already has an active conflux/.test(duplicateConflux ?? ''),
    duplicateConflux,
  );

  await confluxes.revoke(realm.id, b.id, ADMIN);
  const filled = await confluxes.issue(realm.id, 'laptop-d', '', ADMIN);
  check(
    'revoking frees an address, and the next issue fills the gap',
    filled.address === '10.42.0.2',
    filled.address,
  );

  const reusedName = await confluxes.issue(realm.id, 'laptop-b', '', ADMIN);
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
  const s1 = await confluxes.issue(small.id, 'one', '', ADMIN);
  const s2 = await confluxes.issue(small.id, 'two', '', ADMIN);
  const exhausted = await refusal(() => confluxes.issue(small.id, 'three', '', ADMIN));

  check('a /30 yields exactly its two host addresses',
    s1.address === '10.47.0.1' && s2.address === '10.47.0.2', `${s1.address}, ${s2.address}`);
  check('the broadcast address is never handed out, and a full realm says so',
    /is full/.test(exhausted ?? ''), exhausted);

  const v6 = await realms.create('sixes', '', 'fd00:cafe::/64', ADMIN);
  const v6a = await confluxes.issue(v6.id, 'six-a', '', ADMIN);
  check('IPv6 realms allocate too', v6a.address === 'fd00:cafe::1', v6a.address);

  // -------------------------------------------------------------------------
  section('Bundles');

  const guardianBundle = decodeConfluxBundle(a.bundles.guardian);
  const travellerBundle = decodeConfluxBundle(a.bundles.traveller);

  check('the guardian bundle points at the node this deployment publishes',
    guardianBundle.kind === 'guardian' &&
    guardianBundle.nats.servers[0] === 'nats://guardian.example.gov:4222');
  check('it carries no credential, because config mode has no account JWTs',
    guardianBundle.nats.creds === null && guardianBundle.nats.ca === null);

  check('the traveller bundle points at the traveller',
    travellerBundle.kind === 'traveller' &&
    travellerBundle.nats.servers[0] === 'tls://traveller.example.gov:4222');
  check('it carries this conflux\'s own credential and the traveller CA',
    typeof travellerBundle.nats.creds === 'string' &&
    travellerBundle.nats.creds.includes('BEGIN NATS USER JWT') &&
    travellerBundle.nats.ca.includes('BEGIN CERTIFICATE'));

  check('both carry the same token, because both land in the same account',
    guardianBundle.nats.token === travellerBundle.nats.token);
  check('the token names the conflux', guardianBundle.nats.token.startsWith(`${a.id}.`));
  check('both carry the realm and the address',
    guardianBundle.realm.cidr === '10.42.0.0/24' && guardianBundle.conflux.address === '10.42.0.1');

  // The subjects a client is told to use are the same ones the callout permits
  // -- built from one definition, so a client using them cannot be refused for
  // using the wrong subject.
  check('both carry the subject scheme and the inbox prefix',
    guardianBundle.nats.subjects.realm === `realm.${realm.id}` &&
    guardianBundle.nats.subjects.conflux === `realm.${realm.id}.conflux.${a.id}` &&
    guardianBundle.nats.subjects.confluxPrefix === `realm.${realm.id}.conflux.` &&
    guardianBundle.nats.subjects.inboxPrefix === `_INBOX.${a.id}`,
    JSON.stringify(guardianBundle.nats.subjects));
  check('and the two kinds agree on them, because the fabric is the same',
    JSON.stringify(guardianBundle.nats.subjects) ===
      JSON.stringify(travellerBundle.nats.subjects));

  // The credential is what makes the traveller path two-factor: the server
  // proves possession of this seed before the callout is ever asked.
  const otherTraveller = decodeConfluxBundle(c.bundles.traveller);
  check('each conflux gets its own credential, not a shared one',
    otherTraveller.nats.creds !== travellerBundle.nats.creds);
  check('and its public half is what the record stores',
    a.natsUserPublicKey !== c.natsUserPublicKey &&
    travellerBundle.nats.creds.includes('-----BEGIN USER NKEY SEED-----'));

  // -------------------------------------------------------------------------
  section('Token resolution');

  const token = guardianBundle.nats.token;
  check('a live token resolves', (await confluxes.resolveToken(token))?.id === a.id);
  check('the wrong secret does not', (await confluxes.resolveToken(`${a.id}.wrong`)) === null);
  check('a malformed token does not', (await confluxes.resolveToken('nonsense')) === null);
  check('an absent token does not', (await confluxes.resolveToken(undefined)) === null);

  const revokedToken = decodeConfluxBundle(reusedName.bundles.guardian).nats.token;
  await confluxes.revoke(realm.id, reusedName.id, ADMIN);
  check('a revoked conflux stops resolving',
    (await confluxes.resolveToken(revokedToken)) === null);

  // -------------------------------------------------------------------------
  section('Archiving');

  const busy = await refusal(() => realms.archive(realm.id));
  check('a realm with active confluxes cannot be archived',
    /still has \d+ active/.test(busy ?? ''), busy);

  const v6Token = decodeConfluxBundle(v6a.bundles.guardian).nats.token;
  await confluxes.revoke(v6.id, v6a.id, ADMIN);
  const archived = await realms.archive(v6.id);
  check('an emptied realm archives', archived.status === 'archived' && archived.archivedAt !== null);

  check('an archived realm refuses new confluxes',
    /archived/.test((await refusal(() => confluxes.issue(v6.id, 'six-b', '', ADMIN))) ?? ''));
  check('and no token of its resolves', (await confluxes.resolveToken(v6Token)) === null);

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
