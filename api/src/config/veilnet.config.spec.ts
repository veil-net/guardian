import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadVeilnetConfig, parseBundle } from './veilnet.config';

/**
 * The bundle is hand-carried between two systems and read once at boot, so
 * these tests are about what happens to a bad one: every failure has to be
 * loud, and every failure has to name the field.
 */

const VALID = {
  formatVersion: 2,
  guardian: {
    id: 'g1',
    name: 'Example',
    accountPublicKey: 'AGUARDIAN',
    tier: 'relay',
  },
  node: {
    credentialId: 'c1',
    name: 'node-a',
    token: 'g1.c1.secret',
    creds: '-----BEGIN NATS USER JWT-----',
  },
  server: {
    leafUrl: 'tls://nats.example.gov:7422',
    credsPath: '/etc/nats/veilnet.creds',
    ca: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n',
    caPath: '/etc/nats/veilnet-ca.pem',
    config: 'accounts {\n  CONFLUX {}\n}\n',
  },
  conflux: {
    entryAccountPublicKey: 'AENTRY',
    serviceCreds: 'creds',
    responseSigningSeed: 'SAENTRY',
    xkeySeed: 'SXCURVE',
    localPassword: 'pw',
    clientEntryCreds: 'creds',
  },
  clientSigningKey: { publicKey: 'ACLIENT', seed: 'SACLIENT' },
  issuedAt: '2026-01-01T00:00:00.000Z',
};

const bundleWith = (patch: Record<string, unknown>) =>
  JSON.stringify({ ...VALID, ...patch });

describe('parseBundle', () => {
  it('accepts a complete bundle', () => {
    const bundle = parseBundle(JSON.stringify(VALID), 'test');

    expect(bundle.guardian.id).toBe('g1');
    expect(bundle.guardian.tier).toBe('relay');
  });

  it('refuses a format version it does not know how to read', () => {
    // Refusing beats reading what it can. Version 1 is the case that matters:
    // it had no server.ca, so reading one as if it were current would render a
    // node that cannot verify the now-TLS leaf endpoint and never attaches.
    expect(() => parseBundle(bundleWith({ formatVersion: 1 }), 'test')).toThrow(
      /formatVersion 1/,
    );
    expect(() => parseBundle(bundleWith({ formatVersion: 3 }), 'test')).toThrow(
      /formatVersion 3/,
    );
  });

  it('requires the traveller CA regardless of tier', () => {
    // Both traveller listeners are TLS, so there is no bundle that legitimately
    // carries no anchor -- and a missing one is invisible until the first
    // connection attempt fails.
    const broken = bundleWith({
      guardian: { ...VALID.guardian, tier: 'free' },
      server: { ...VALID.server, ca: '' },
    });

    expect(() => parseBundle(broken, 'test')).toThrow(/server\.ca/);
  });

  it('names every missing field at once', () => {
    const broken = bundleWith({
      node: { ...VALID.node, token: '' },
      conflux: { ...VALID.conflux, xkeySeed: undefined },
    });

    // One field per restart is a bad way to spend a deployment window.
    expect(() => parseBundle(broken, 'test')).toThrow(/node\.token/);
    expect(() => parseBundle(broken, 'test')).toThrow(/conflux\.xkeySeed/);
  });

  it('rejects seeds of the wrong kind', () => {
    // The failure this catches is silent otherwise: signing with the wrong key
    // produces a response the server drops without saying why.
    expect(() =>
      parseBundle(
        bundleWith({ conflux: { ...VALID.conflux, xkeySeed: 'SAWRONG' } }),
        'test',
      ),
    ).toThrow(/not a curve seed/);

    expect(() =>
      parseBundle(
        bundleWith({ clientSigningKey: { publicKey: 'A', seed: 'SUWRONG' } }),
        'test',
      ),
    ).toThrow(/not an account seed/);
  });

  it('accepts an empty leafUrl, which is how a non-relaying tier is rendered', () => {
    const bundle = parseBundle(
      bundleWith({
        guardian: { ...VALID.guardian, tier: 'free' },
        server: { ...VALID.server, leafUrl: '' },
      }),
      'test',
    );

    expect(bundle.server.leafUrl).toBe('');
  });
});

describe('loadVeilnetConfig', () => {
  const writeBundle = (contents: string): string => {
    const path = join(mkdtempSync(join(tmpdir(), 'guardian-')), 'bundle.json');
    writeFileSync(path, contents);
    return path;
  };

  it('treats an absent bundle as a deployment that does not join VeilNet', () => {
    expect(loadVeilnetConfig({}).bundle).toBeNull();
  });

  it('treats an empty bundle file the same way', () => {
    // setup.sh writes an empty one so compose can declare the secret at all.
    expect(
      loadVeilnetConfig({ GUARDIAN_BUNDLE_FILE: writeBundle('') }).bundle,
    ).toBeNull();
  });

  it('throws when the bundle exists but cannot be read', () => {
    expect(() =>
      loadVeilnetConfig({ GUARDIAN_BUNDLE_FILE: '/nonexistent/bundle.json' }),
    ).toThrow(/unreadable/);
  });

  it('derives the traveller client endpoint from the leaf endpoint', () => {
    const config = loadVeilnetConfig({
      GUARDIAN_BUNDLE_FILE: writeBundle(JSON.stringify(VALID)),
    });

    // The leaf URL is where a node bridges; this API is an ordinary client.
    // The scheme stays tls: both traveller listeners are TLS, and a client URL
    // that quietly downgraded would fail against a listener that no longer
    // speaks plaintext.
    expect(config.travellerUrl).toBe('tls://nats.example.gov:4222');
  });

  it('lets an explicit traveller URL win over the derived one', () => {
    const config = loadVeilnetConfig({
      GUARDIAN_BUNDLE_FILE: writeBundle(JSON.stringify(VALID)),
      VEILNET_TRAVELLER_URL: 'tls://elsewhere.example.gov:4222',
    });

    expect(config.travellerUrl).toBe('tls://elsewhere.example.gov:4222');
  });

  it('floors the auth TTL at a minute', () => {
    // Below that the fleet spends more time re-attaching than connected.
    const config = loadVeilnetConfig({
      VEILNET_CONFLUX_AUTH_TTL_SECONDS: '5',
    });

    expect(config.confluxAuthTtlSeconds).toBe(60);
  });
});
