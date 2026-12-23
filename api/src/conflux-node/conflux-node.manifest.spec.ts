import type { NodeRow, RealmRow } from '../database/schema';
import {
  buildManifest,
  collectorToken,
  controlManifest,
  dialPort,
  encodeManifest,
  exportBlock,
  exportCaCert,
  isPeer,
} from './conflux-node.manifest';

/**
 * The two documents conflux installs, against `docs/contracts/guardian-node.md`:
 * a machine's renews against this guardian, and an operator's control manifest
 * renews against nothing.
 */
describe('manifests', () => {
  const realm = { realmId: 'realm9', cidr: '10.20.0.0/24' } as RealmRow;
  const seed = Buffer.alloc(32, 1);
  const node = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    name: 'gateway-2',
    role: 'member',
    flows: true,
    chain: 'Y2hhaW4=',
    address: '10.20.0.7',
    publicAddr: null,
    issuedAt: new Date('2030-01-01T00:00:00Z'),
    lastRenewedAt: null,
    notAfter: new Date('2030-04-01T00:00:00Z'),
  } as unknown as NodeRow;
  const inputs = {
    node,
    realm,
    genesis: 'ab'.repeat(32),
    identitySeed: seed,
    renewalSecret: `${node.id}.secret`,
    taints: ['finance'],
    bootstrap: ['genesis-1:4700'],
    apiUrl: 'https://guardian.example.gov/',
    collector: null,
  };

  it('gives a machine everything it renews with, and its address in the realm', () => {
    expect(buildManifest(inputs)).toEqual({
      formatVersion: 1,
      kind: 'anchor',
      realm: 'realm9',
      genesis: 'ab'.repeat(32),
      identity: '01'.repeat(32),
      chain: 'Y2hhaW4=',
      notAfter: '2030-04-01T00:00:00.000Z',
      issuedAt: '2030-01-01T00:00:00.000Z',
      bootstrap: ['genesis-1:4700'],
      taints: ['finance'],
      renewalUrl: `https://guardian.example.gov/nodes/${node.id}/credential`,
      renewalAuth: 'node-secret',
      renewalSecret: `${node.id}.secret`,
      useExit: false,
      ipv4: '10.20.0.7/24',
    });
  });

  it('dates a renewed chain from its renewal, and binds a genesis node to its port, relay, and fallback', () => {
    const peer = `anchor${'a'.repeat(51)}q@tls://gen1.example.gov:443`;
    const renewed = buildManifest({
      ...inputs,
      fallbackPeers: [peer],
      node: {
        ...node,
        role: 'genesis',
        address: '10.0.0.1',
        publicAddr: 'gen1.example.gov:4700',
        fallback: {
          carriers: 'both',
          listenPort: 443,
          tls: 'acme',
          domain: 'gen1.example.gov',
          path: '/stream',
        },
        lastRenewedAt: new Date('2030-02-01T00:00:00Z'),
      },
    });

    expect(renewed.issuedAt).toBe('2030-02-01T00:00:00.000Z');
    expect(renewed.listenPort).toBe(4700);
    expect(renewed.relay).toBe(true);
    expect(renewed.fallbackListen).toBe(':443');
    expect(renewed.fallbackDomain).toBe('gen1.example.gov');
    expect(renewed.fallbackPath).toBe('/stream');
    expect(renewed.fallbackPeers).toEqual([peer]);
    // Genesis nodes run seed mode and carry no overlay IPv4 even if an upgraded row had one.
    expect(renewed).not.toHaveProperty('ipv4');
  });

  it('writes gateway and exit hints for forward-only gateway members without ipv4', () => {
    const gw = buildManifest({
      ...inputs,
      node: {
        ...node,
        role: 'member',
        address: null,
        gateway: true,
        exit: true,
      },
    });

    expect(gw.gateway).toBe(true);
    expect(gw.exit).toBe(true);
    expect(gw).not.toHaveProperty('ipv4');
    expect(gw).not.toHaveProperty('relay');
  });

  it('writes additive dataNode: true hint without S3 endpoint or secrets', () => {
    const dn = buildManifest({
      ...inputs,
      node: {
        ...node,
        dataNode: true,
        dataZone: 'hq-rack-a',
        dataS3Endpoint: 'overlay:9000',
      },
    });

    expect(dn.dataNode).toBe(true);
    expect(dn).not.toHaveProperty('dataZone');
    expect(dn).not.toHaveProperty('dataS3Endpoint');
    expect(dn).not.toHaveProperty('s3Listen');

    const regular = buildManifest({
      ...inputs,
      node: { ...node, dataNode: false },
    });
    expect(regular).not.toHaveProperty('dataNode');
  });

  describe('the export block', () => {
    const settings = {
      endpoint: 'guardian.example.gov:443',
      insecure: false,
      caCert: null,
      metricIntervalSeconds: 60,
    };
    const office = { realmId: 'realm9', name: 'office' };

    it('is anchor’s ExportConfig, labelled with the node, its realm and its role', () => {
      expect(
        exportBlock({
          node,
          realm: office,
          settings,
          collectorSecret: 's3cret',
        }),
      ).toEqual({
        enabled: true,
        endpoint: 'guardian.example.gov:443',
        insecure: false,
        metrics: true,
        flows: true,
        serviceName: 'anchord',
        headers: {
          // The token the collector's file lists for the node.
          authorization: `Basic ${collectorToken(node.id, 's3cret')}`,
        },
        resourceAttributes: {
          guardian_node: node.id,
          guardian_node_name: 'gateway-2',
          guardian_realm: 'realm9',
          guardian_realm_name: 'office',
          guardian_role: 'member',
        },
      });
    });

    it('turns flow records off for a node commissioned without them, and keeps its metrics', () => {
      const block = exportBlock({
        node: { ...node, flows: false },
        realm: office,
        settings,
        collectorSecret: 's3cret',
      });

      // Everything else as a flows node's: its metrics, its name, its token.
      expect(block).toEqual({
        ...exportBlock({
          node,
          realm: office,
          settings,
          collectorSecret: 's3cret',
        }),
        flows: false,
      });
    });

    it('is written into a node’s document where a collector is configured, and only there', () => {
      const block = exportBlock({
        node,
        realm,
        settings,
        collectorSecret: 's3cret',
      });

      expect(
        buildManifest({ ...inputs, collector: { settings, secret: 's3cret' } })
          .export,
      ).toEqual(block);
      expect(buildManifest(inputs)).not.toHaveProperty('export');
    });

    it('names the interval only where it is not anchor’s own, and the CA where one verifies the endpoint', () => {
      const pem =
        '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
      const block = exportBlock({
        node,
        realm: office,
        settings: { ...settings, caCert: pem, metricIntervalSeconds: 5 },
        collectorSecret: 's3cret',
      });

      expect(block.metricIntervalNanos).toBe(5_000_000_000);
      expect(block.caCert).toEqual(exportCaCert(pem, false).caCert);
      expect(
        exportBlock({ node, realm: office, settings, collectorSecret: 's' }),
      ).not.toHaveProperty('metricIntervalNanos');
    });
  });

  it('gives an operator a fixed-term document in a compartment of its own, relaying for nobody', () => {
    const manifest = controlManifest({
      realm,
      genesis: 'ab'.repeat(32),
      identitySeed: seed,
      chain: 'Y2hhaW4=',
      issuedAt: new Date('2030-01-01T00:00:00Z'),
      notAfter: new Date('2030-01-01T01:00:00Z'),
      bootstrap: ['genesis-1:4700'],
      taint: 'guardian-cli-00ff',
    });

    expect(manifest).toEqual({
      formatVersion: 1,
      kind: 'anchor',
      realm: 'realm9',
      genesis: 'ab'.repeat(32),
      identity: '01'.repeat(32),
      chain: 'Y2hhaW4=',
      notAfter: '2030-01-01T01:00:00.000Z',
      issuedAt: '2030-01-01T00:00:00.000Z',
      bootstrap: ['genesis-1:4700'],
      taints: ['guardian-cli-00ff'],
      relay: false,
      useExit: false,
    });
    // conflux reads a document naming none of the three as fixed-term.
    for (const field of ['renewalUrl', 'renewalAuth', 'renewalSecret']) {
      expect(manifest).not.toHaveProperty(field);
    }
    expect(
      JSON.parse(Buffer.from(encodeManifest(manifest), 'base64').toString()),
    ).toEqual(manifest);
  });

  it('takes a genesis address only as conflux keeps a bootstrap entry', () => {
    expect(dialPort('gen1.example.gov:4700')).toBe(4700);
    expect(dialPort('203.0.113.7:65535')).toBe(65535);
    // conflux drops a renewed list whole for any one of these.
    for (const bad of [
      'gen1.example.gov:0',
      'gen1.example.gov:65536',
      'gen1.example.gov:99999',
      'gen1,gen2.example.gov:4700',
      'someone@gen1.example.gov:4700',
      '[2001:db8::1]:4700',
      'gen1.example.gov',
    ]) {
      expect(dialPort(bad)).toBeNull();
    }
  });

  it('passes on an issuer entry only as conflux keeps a bootstrap entry', () => {
    const id = `anchor${'a'.repeat(51)}q`;
    for (const good of [
      'genesis.example.gov:4700',
      `${id}@genesis.example.gov:4700`,
      `${id.toUpperCase()}@203.0.113.7:0`,
      '[2001:db8::1]:4700',
    ]) {
      expect(isPeer(good)).toBe(true);
    }
    for (const bad of [
      '',
      'genesis.example.gov',
      'genesis.example.gov:65536',
      'genesis.example.gov:47a0',
      ':4700',
      '[]:4700',
      '2001:db8::1:4700',
      'a.example.gov:4700,b.example.gov:4700',
      'someone@genesis.example.gov:4700',
      // A last character setting bits past the 256 an AnchorID holds, and one
      // character short.
      `anchor${'a'.repeat(51)}b@genesis.example.gov:4700`,
      `anchor${'a'.repeat(51)}@genesis.example.gov:4700`,
      `${id}@`,
    ]) {
      expect(isPeer(bad)).toBe(false);
    }
  });

  it('carries the collector CA as anchor’s Secret: base64 of the PEM, inline', () => {
    // protojson bytes, so anchord decodes it back to the PEM it parses. The PEM
    // itself there would be refused as base64 by every node.
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    const block = exportCaCert(pem, false);

    expect(Object.keys(block.caCert ?? {})).toEqual(['inline']);
    expect(
      Buffer.from(block.caCert?.inline ?? '', 'base64').toString('utf8'),
    ).toBe(`${pem}\n`);
  });

  it('names no collector CA for plaintext export, or with none configured', () => {
    // No certificate to verify; and with none configured, the system pool.
    expect(exportCaCert('-----BEGIN CERTIFICATE-----', true)).toEqual({});
    expect(exportCaCert(null, false)).toEqual({});
  });
});
