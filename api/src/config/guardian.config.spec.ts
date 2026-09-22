import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadGuardianConfig } from './guardian.config';

const base = () => ({ GUARDIAN_PUBLIC_URL: 'https://guardian.example.gov' });

function file(contents: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'guardian-config-')), 'secret');
  writeFileSync(path, contents);

  return path;
}

describe('loadGuardianConfig', () => {
  it('runs with no credential at all', () => {
    // The supported first boot: the stack comes up, Keycloak authenticates, and
    // the UI says there is a credential to be given. A configuration that
    // refused to load without one would make that state indistinguishable from
    // a fault.
    expect(loadGuardianConfig(base()).credential).toBeNull();
  });

  it('reads an empty credential file as none', () => {
    // setup.sh writes an empty file so compose can declare the secret on a
    // deployment that has not been given one. Treating it as present would
    // start a guardian that fails on the first parse instead.
    expect(
      loadGuardianConfig({ ...base(), GUARDIAN_CREDENTIAL_FILE: file('') })
        .credential,
    ).toBeNull();
  });

  it('refuses a credential path it cannot read', () => {
    // A mount that did not happen. Treating it as absent would start a
    // deployment that silently cannot do the thing it was configured for.
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_CREDENTIAL_FILE: '/nonexistent/credential',
      }),
    ).toThrow(/unreadable/);
  });

  it('requires a public URL, because every manifest carries it', () => {
    expect(() => loadGuardianConfig({})).toThrow(/GUARDIAN_PUBLIC_URL/);
  });

  it('strips a trailing slash so a renewal URL has one separator', () => {
    const config = loadGuardianConfig({
      GUARDIAN_PUBLIC_URL: 'https://guardian.example.gov/',
    });

    expect(config.publicUrl).toBe('https://guardian.example.gov');
  });

  it('refuses a URL where anchor wants a host and a port', () => {
    // anchor's ExportConfig takes host:port and decides the scheme from
    // `insecure`. A URL here reaches every node in a manifest and fails on each
    // of them, weeks apart.
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_OTLP_ENDPOINT: 'https://otlp.example.gov:4317',
      }),
    ).toThrow(/host:port/);
  });

  it('refuses a node window anchor would refuse at issuance', () => {
    // MaxCredLifetime is ninety days. Caught here, where the message can name
    // the variable, rather than at the first commissioning.
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_NODE_CREDENTIAL_DAYS: '120',
      }),
    ).toThrow(/between 1 and 90/);
  });

  it('refuses a sealing key that is not 32 bytes', () => {
    expect(() =>
      loadGuardianConfig({ ...base(), SEAL_KEY_FILE: file('too-short') }),
    ).toThrow(/32 bytes/);
  });

  it('accepts the base64url key setup.sh generates', () => {
    // `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`, which is what is in
    // ./secrets. A key the generator makes and the loader refuses would be a
    // deployment that cannot mint anything and says nothing useful about why.
    const key = Buffer.alloc(32, 7).toString('base64url');
    const config = loadGuardianConfig({ ...base(), SEAL_KEY_FILE: file(key) });

    expect(config.sealKey?.key).toHaveLength(32);
    expect(config.sealKey?.version).toBe(1);
  });
});
