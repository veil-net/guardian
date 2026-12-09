import { Ajv } from 'ajv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { InventoryFlowRow } from '../database/schema';
import { cbom, mergeBoms, type CycloneDx } from './inventory.cbom';
import type { InventoryQuery } from './inventory.dto';
import { pairId, type Scope } from './inventory.view';

/**
 * The CBOM against the official CycloneDX 1.6 JSON schema, committed beside
 * this spec as fetched from CycloneDX/specification at tag 1.6.1
 * (`testdata/cyclonedx/`: `bom-1.6.schema.json` and the two it references,
 * `spdx.schema.json` and `jsf-0.82.schema.json`, Apache-2.0). Draft-07, which
 * Ajv reads by default; its four string formats are checked here, three of
 * them as any string.
 */
const SCHEMAS = join(__dirname, 'testdata', 'cyclonedx');
const schema = (name: string) =>
  JSON.parse(readFileSync(join(SCHEMAS, name), 'utf8')) as object;

const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat(
  'date-time',
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
);
for (const format of ['iri-reference', 'idn-email', 'uri']) {
  ajv.addFormat(format, true);
}
ajv.addSchema(schema('spdx.schema.json'));
ajv.addSchema(schema('jsf-0.82.schema.json'));
const validate = ajv.compile(schema('bom-1.6.schema.json'));

const NOW = Date.UTC(2026, 10, 2, 12);
const REALM = { id: '0b6c1a5e-0000-4000-8000-0000000000aa', name: 'Office' };
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const B = '6f1c2a5e-0000-4000-8000-000000000002';
const Q: InventoryQuery = { window: '7d', source: 'all', policy: 'nist' };

let ids = 0;
const row = (over: Partial<InventoryFlowRow> = {}): InventoryFlowRow => ({
  id: `row-${(ids += 1)}`,
  nodeId: A,
  source: 'interfaces',
  role: 'client',
  server: 'api.example.com',
  serverPort: 443,
  transport: 'tcp',
  protocol: 'tls',
  application: 'curl',
  keyExchange: 'hybrid',
  group: 'X25519MLKEM768',
  lagging: null,
  tlsVersion: 'TLS 1.3',
  cipher: 'TLS_AES_128_GCM_SHA256',
  flows: 1,
  bytesToServer: 1,
  bytesToClient: 1,
  packetsToServer: 1,
  packetsToClient: 1,
  clientOfferedPq: true,
  standing: 'nist',
  authentication: 'unobservable',
  peer: null,
  unit: null,
  evidence: {},
  firstSeen: new Date(NOW - 7_200_000),
  lastSeen: new Date(NOW - 3_600_000),
  ...over,
});

const ROWS = [
  row(),
  row({ nodeId: B, cipher: 'TLS_AES_256_GCM_SHA384' }),
  row({
    server: 'legacy.example.com',
    keyExchange: 'classical',
    group: 'rsa',
    standing: null,
    lagging: 'unknown',
    tlsVersion: 'TLS 1.2',
    cipher: 'TLS_RSA_WITH_AES_128_GCM_SHA256',
  }),
  row({
    server: 'git.example.com',
    serverPort: 22,
    protocol: 'ssh',
    application: 'ssh',
    keyExchange: 'classical',
    group: 'curve25519-sha256',
    standing: null,
    lagging: 'server',
    tlsVersion: null,
    cipher: null,
  }),
  row({
    server: 'bastion.example.com',
    serverPort: 22,
    protocol: 'ssh',
    application: 'ssh',
    group: 'sntrup761x25519-sha512',
    standing: 'non-nist',
    tlsVersion: null,
    cipher: null,
  }),
  row({
    server: 'vpn.example.com',
    serverPort: 500,
    transport: 'udp',
    protocol: 'ikev2',
    application: 'charon',
    group: 'ecp256+ml-kem-768',
    tlsVersion: null,
    cipher: null,
  }),
  row({ server: 'cdn.example.com', transport: 'udp', protocol: 'quic' }),
  row({
    server: 'intranet',
    serverPort: 80,
    protocol: null,
    application: null,
    keyExchange: 'none',
    group: null,
    standing: null,
    tlsVersion: null,
    cipher: null,
  }),
  row({ server: 'resumed.example.com', keyExchange: 'resumed', group: null }),
  row({
    source: 'overlay',
    server: 'fd00:6e7f::2',
    peer: 'anchorpeer',
    serverPort: 8443,
  }),
];

const scope = (rows: InventoryFlowRow[]): Scope => ({
  nodes: [
    { id: A, name: 'alpha', realmId: REALM.id, flows: true },
    { id: B, name: 'bravo', realmId: REALM.id, flows: true },
  ],
  rows,
  now: NOW,
  since: NOW - 7 * 86_400_000,
});

type Component = CycloneDx['components'][number];
const byRef = (bom: CycloneDx) =>
  new Map(bom.components.map((c) => [c['bom-ref'], c]));
const property = (c: Component, name: string) =>
  c.properties?.find((p) => p.name === `guardian:inventory:${name}`)?.value;

describe('cbom', () => {
  it('is a valid CycloneDX 1.6 document', () => {
    const bom = cbom(scope(ROWS), Q, REALM);

    expect(validate(bom)).toBe(true);
    expect(validate.errors ?? []).toEqual([]);
    expect(bom).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.6' });
  });

  it('is checked by a schema that refuses what 1.6 does not define', () => {
    const bom = cbom(scope(ROWS), Q, REALM);
    const quic = bom.components.find(
      (c) => c['bom-ref'] === 'crypto/protocol/quic',
    )!;
    // 1.6 has no "quic" protocol type, which is why QUIC is "other".
    (quic.cryptoProperties!.protocolProperties as { type: string }).type =
      'quic';

    expect(validate(bom)).toBe(false);
    expect(validate({ ...bom, components: [{ name: 'no type' }] })).toBe(false);
  });

  it('is valid with nothing in it', () => {
    const bom = cbom(scope([]), Q, REALM);
    expect(validate(bom)).toBe(true);
    expect(bom.components).toEqual([]);
  });

  it('refers only to what it holds, each once', () => {
    const bom = cbom(scope(ROWS), Q, REALM);
    const refs = bom.components.map((c) => c['bom-ref']);
    const known = new Set([...refs, `realm/${REALM.id}`]);

    expect(new Set(refs).size).toBe(refs.length);
    for (const dep of bom.dependencies) {
      expect(known.has(dep.ref)).toBe(true);
      for (const on of dep.dependsOn ?? []) expect(known.has(on)).toBe(true);
    }
    expect(bom.dependencies.map((d) => d.ref).sort()).toEqual(
      [...known].sort(),
    );
  });

  it('has a protocol asset for each protocol and version seen, none for traffic with no cryptography', () => {
    const refs = byRef(cbom(scope(ROWS), Q, REALM));

    expect(refs.get('crypto/protocol/tls@1.3')).toMatchObject({
      type: 'cryptographic-asset',
      name: 'TLS 1.3',
      cryptoProperties: {
        assetType: 'protocol',
        protocolProperties: {
          type: 'tls',
          version: '1.3',
          cipherSuites: [
            { name: 'TLS_AES_128_GCM_SHA256' },
            { name: 'TLS_AES_256_GCM_SHA384' },
          ],
          cryptoRefArray: ['crypto/algorithm/X25519MLKEM768'],
        },
      },
    });
    expect(refs.get('crypto/protocol/tls@1.2')).toMatchObject({
      name: 'TLS 1.2',
    });
    expect(refs.get('crypto/protocol/ssh@2')).toMatchObject({
      cryptoProperties: {
        protocolProperties: {
          type: 'ssh',
          version: '2',
          cryptoRefArray: [
            'crypto/algorithm/curve25519-sha256',
            'crypto/algorithm/sntrup761x25519-sha512',
          ],
        },
      },
    });
    expect(refs.get('crypto/protocol/ikev2@2')).toMatchObject({
      name: 'IKEv2',
      cryptoProperties: { protocolProperties: { type: 'ike' } },
    });
    expect(refs.get('crypto/protocol/quic')).toMatchObject({
      name: 'QUIC',
      cryptoProperties: { protocolProperties: { type: 'other' } },
    });
    expect(
      [...refs.keys()].filter((r) => r.startsWith('crypto/protocol/')),
    ).toHaveLength(5);
  });

  it('names WireGuard and OpenVPN as their makers write them, each of type other', () => {
    const tunnel = (protocol: string, server: string, group: string) =>
      row({
        server,
        serverPort: 51820,
        transport: 'udp',
        protocol,
        application: null,
        keyExchange: 'classical',
        group,
        standing: null,
        lagging: 'client',
        tlsVersion: null,
        cipher: null,
      });
    const bom = cbom(
      scope([
        tunnel('wireguard', 'wg.example.com', 'x25519'),
        tunnel('openvpn', 'ovpn.example.com', 'secp384r1'),
      ]),
      Q,
      REALM,
    );
    expect(validate(bom)).toBe(true);
    const refs = byRef(bom);

    // CycloneDX 1.6 has a protocol type for neither.
    expect(refs.get('crypto/protocol/wireguard')).toMatchObject({
      name: 'WireGuard',
      cryptoProperties: {
        protocolProperties: {
          type: 'other',
          cryptoRefArray: ['crypto/algorithm/x25519'],
        },
      },
    });
    expect(refs.get('crypto/protocol/openvpn')).toMatchObject({
      name: 'OpenVPN',
      cryptoProperties: { protocolProperties: { type: 'other' } },
    });
  });

  it('describes each key exchange by its primitive and NIST category', () => {
    const refs = byRef(cbom(scope(ROWS), Q, REALM));
    const alg = (name: string) =>
      refs.get(`crypto/algorithm/${name}`)?.cryptoProperties
        ?.algorithmProperties;

    expect(alg('X25519MLKEM768')).toEqual({
      primitive: 'kem',
      parameterSetIdentifier: '768',
      nistQuantumSecurityLevel: 3,
      cryptoFunctions: ['keygen', 'encapsulate', 'decapsulate'],
    });
    expect(alg('ecp256+ml-kem-768')).toMatchObject({
      nistQuantumSecurityLevel: 3,
    });
    // Post-quantum, but no NIST category to claim.
    expect(alg('sntrup761x25519-sha512')).toEqual({
      primitive: 'kem',
      cryptoFunctions: ['keygen', 'encapsulate', 'decapsulate'],
    });
    expect(alg('curve25519-sha256')).toMatchObject({
      primitive: 'key-agree',
      nistQuantumSecurityLevel: 0,
    });
    expect(alg('rsa')).toMatchObject({
      primitive: 'pke',
      nistQuantumSecurityLevel: 0,
    });
  });

  it('makes each service pair a component, its risk and blocker properties, its crypto its dependencies', () => {
    const bom = cbom(scope(ROWS), Q, REALM);
    const refs = byRef(bom);
    const git = refs.get(`service/${pairId(ROWS[3])}`)!;

    expect(git).toMatchObject({
      type: 'application',
      name: 'git.example.com:22',
    });
    expect(property(git, 'risk')).toBe('high');
    expect(property(git, 'blocker')).toBe('server');
    expect(property(git, 'riskReason')).toBe(
      'Classical key exchange: harvest now, decrypt later',
    );
    expect(property(git, 'nodes')).toBe('alpha');
    expect(
      bom.dependencies.find((d) => d.ref === git['bom-ref'])?.dependsOn,
    ).toEqual(['crypto/algorithm/curve25519-sha256', 'crypto/protocol/ssh@2']);

    const api = refs.get(`service/${pairId(ROWS[0])}`)!;
    expect(property(api, 'nodes')).toBe('alpha, bravo');
    expect(property(api, 'risk')).toBe('safe');
    expect(property(api, 'blocker')).toBeUndefined();

    // No cryptographic protocol: a service with no crypto to depend on.
    const plain = `service/${pairId(ROWS[7])}`;
    expect(property(refs.get(plain)!, 'risk')).toBe('none');
    expect(bom.dependencies.find((d) => d.ref === plain)?.dependsOn).toEqual(
      [],
    );
  });

  it('reads the source asked for, and says what it was asked', () => {
    const bom = cbom(scope(ROWS), { ...Q, source: 'overlay' }, REALM);
    const services = bom.components.filter((c) => c.type === 'application');

    expect(services.map((c) => c.name)).toEqual(['fd00:6e7f::2:8443']);
    expect(bom.metadata).toMatchObject({
      component: { 'bom-ref': `realm/${REALM.id}`, name: 'Office' },
    });
    const asked = bom.metadata.properties as { name: string; value: string }[];
    expect(asked).toContainEqual({
      name: 'guardian:inventory:source',
      value: 'overlay',
    });
    expect(asked).toContainEqual({
      name: 'guardian:inventory:window',
      value: '7d',
    });
    expect(asked).toContainEqual({
      name: 'guardian:inventory:policy',
      value: 'nist',
    });
    expect(validate(bom)).toBe(true);
  });
});

describe('every realm in one BOM', () => {
  const OTHER = { id: '0b6c1a5e-0000-4000-8000-0000000000bb', name: 'Field' };

  it('is a valid CycloneDX 1.6 document, each realm a platform and its services its own', () => {
    const office = cbom(scope(ROWS), Q, REALM);
    const field = cbom(scope(ROWS), Q, OTHER);
    const bom = mergeBoms(
      [
        { realm: REALM, bom: office },
        { realm: OTHER, bom: field },
      ],
      { name: 'Agency guardian', at: new Date(NOW) },
      Q,
    );

    expect(validate(bom)).toBe(true);
    expect(validate.errors ?? []).toEqual([]);
    // How many realms, and what they were read under, as a realm's own says.
    expect(bom.metadata.properties).toEqual([
      { name: 'guardian:inventory:realms', value: '2' },
      { name: 'guardian:inventory:window', value: '7d' },
      { name: 'guardian:inventory:source', value: 'all' },
      { name: 'guardian:inventory:policy', value: 'nist' },
    ]);
    const refs = bom.components.map((c) => c['bom-ref']);
    expect(new Set(refs).size).toBe(refs.length);
    expect(refs).toEqual(
      expect.arrayContaining([`realm/${REALM.id}`, `realm/${OTHER.id}`]),
    );
    // The same pair in two realms stays two; an algorithm seen in both is one.
    const services = refs.filter((r) => r.includes('/service/'));
    expect(services.length).toBe(
      office.components.filter((c) => c['bom-ref'].startsWith('service/'))
        .length * 2,
    );
    const assets = refs.filter((r) => r.startsWith('crypto/'));
    expect(assets.length).toBe(
      office.components.filter((c) => c['bom-ref'].startsWith('crypto/'))
        .length,
    );

    const known = new Set([...refs, 'guardian']);
    for (const dep of bom.dependencies) {
      expect(known.has(dep.ref)).toBe(true);
      for (const on of dep.dependsOn ?? []) expect(known.has(on)).toBe(true);
    }
  });

  it('is valid with no realm at all', () => {
    const bom = mergeBoms(
      [],
      { name: 'Agency guardian', at: new Date(NOW) },
      Q,
    );
    expect(validate(bom)).toBe(true);
  });

  it('emits SSL 3 for anchor’s bare "3" tls.protocol.version', () => {
    const bom = cbom(
      scope([
        row({
          server: 'ssl3.example.com',
          protocol: 'tls',
          tlsVersion: '3',
          keyExchange: 'classical',
          group: 'rsa',
          standing: null,
          cipher: 'TLS_RSA_WITH_AES_128_CBC_SHA',
        }),
      ]),
      Q,
      REALM,
    );
    expect(validate(bom)).toBe(true);
    expect(bom.components).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          'bom-ref': 'crypto/protocol/ssl@3',
          name: 'SSL 3',
        }),
      ]),
    );
  });
});
