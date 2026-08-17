import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGuardianConfig, parseGuardianCredential } from './guardian.config';

/**
 * The credential is hand-carried between two systems and read once at boot, so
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
    nodeId: 'c1',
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

const credentialWith = (patch: Record<string, unknown>) =>
  JSON.stringify({ ...VALID, ...patch });

describe('parseGuardianCredential', () => {
  it('accepts a complete credential', () => {
    const credential = parseGuardianCredential(JSON.stringify(VALID), 'test');

    expect(credential.guardian.id).toBe('g1');
    expect(credential.guardian.tier).toBe('relay');
  });

  it('refuses a format version it does not know how to read', () => {
    // Refusing beats reading what it can. Version 1 is the case that matters:
    // it had no server.ca, so reading one as if it were current would render a
    // node that cannot verify the now-TLS leaf endpoint and never attaches.
    expect(() =>
      parseGuardianCredential(credentialWith({ formatVersion: 1 }), 'test'),
    ).toThrow(/formatVersion 1/);
    expect(() =>
      parseGuardianCredential(credentialWith({ formatVersion: 3 }), 'test'),
    ).toThrow(/formatVersion 3/);
  });

  it('requires the traveller CA regardless of tier', () => {
    // Both traveller listeners are TLS, so there is no credential that legitimately
    // carries no anchor -- and a missing one is invisible until the first
    // connection attempt fails.
    const broken = credentialWith({
      guardian: { ...VALID.guardian, tier: 'free' },
      server: { ...VALID.server, ca: '' },
    });

    expect(() => parseGuardianCredential(broken, 'test')).toThrow(/server\.ca/);
  });

  it('names every missing field at once', () => {
    const broken = credentialWith({
      node: { ...VALID.node, token: '' },
      conflux: { ...VALID.conflux, xkeySeed: undefined },
    });

    // One field per restart is a bad way to spend a deployment window.
    expect(() => parseGuardianCredential(broken, 'test')).toThrow(
      /node\.token/,
    );
    expect(() => parseGuardianCredential(broken, 'test')).toThrow(
      /conflux\.xkeySeed/,
    );
  });

  it('rejects seeds of the wrong kind', () => {
    // The failure this catches is silent otherwise: signing with the wrong key
    // produces a response the server drops without saying why.
    expect(() =>
      parseGuardianCredential(
        credentialWith({ conflux: { ...VALID.conflux, xkeySeed: 'SAWRONG' } }),
        'test',
      ),
    ).toThrow(/not a curve seed/);

    expect(() =>
      parseGuardianCredential(
        credentialWith({
          clientSigningKey: { publicKey: 'A', seed: 'SUWRONG' },
        }),
        'test',
      ),
    ).toThrow(/not an account seed/);
  });

  it('accepts an empty leafUrl, which is how a non-relaying tier is rendered', () => {
    const credential = parseGuardianCredential(
      credentialWith({
        guardian: { ...VALID.guardian, tier: 'free' },
        server: { ...VALID.server, leafUrl: '' },
      }),
      'test',
    );

    expect(credential.server.leafUrl).toBe('');
  });
});

describe('loadGuardianConfig', () => {
  const writeCredential = (contents: string): string => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'guardian-')),
      'credential.json',
    );
    writeFileSync(path, contents);
    return path;
  };

  it('treats an absent credential as a deployment that does not join VeilNet', () => {
    expect(loadGuardianConfig({}).credential).toBeNull();
  });

  it('treats an empty credential file the same way', () => {
    // setup.sh writes an empty one so compose can declare the secret at all.
    expect(
      loadGuardianConfig({ GUARDIAN_CREDENTIAL_FILE: writeCredential('') })
        .credential,
    ).toBeNull();
  });

  it('throws when the credential exists but cannot be read', () => {
    expect(() =>
      loadGuardianConfig({
        GUARDIAN_CREDENTIAL_FILE: '/nonexistent/credential.json',
      }),
    ).toThrow(/unreadable/);
  });

  it('derives the traveller client endpoint from the leaf endpoint', () => {
    const config = loadGuardianConfig({
      GUARDIAN_CREDENTIAL_FILE: writeCredential(JSON.stringify(VALID)),
    });

    // The leaf URL is where a node bridges; this API is an ordinary client.
    // The scheme stays tls: both traveller listeners are TLS, and a client URL
    // that quietly downgraded would fail against a listener that no longer
    // speaks plaintext.
    expect(config.travellerUrl).toBe('tls://nats.example.gov:4222');
  });

  it('lets an explicit traveller URL win over the derived one', () => {
    const config = loadGuardianConfig({
      GUARDIAN_CREDENTIAL_FILE: writeCredential(JSON.stringify(VALID)),
      VEILNET_TRAVELLER_URL: 'tls://elsewhere.example.gov:4222',
    });

    expect(config.travellerUrl).toBe('tls://elsewhere.example.gov:4222');
  });

  it('floors the auth TTL at a minute', () => {
    // Below that the fleet spends more time re-attaching than connected.
    const config = loadGuardianConfig({
      VEILNET_CONFLUX_AUTH_TTL_SECONDS: '5',
    });

    expect(config.confluxAuthTtlSeconds).toBe(60);
  });
});
