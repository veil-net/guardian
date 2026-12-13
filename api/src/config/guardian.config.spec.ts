import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadGuardianConfig } from './guardian.config';

const tempDirs: string[] = [];

function file(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-config-'));
  tempDirs.push(dir);
  const path = join(dir, 'secret');
  writeFileSync(path, contents);

  return path;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const KEY = Buffer.alloc(32, 7).toString('base64url');

// A P-256 CA and a leaf it signed, both good for a century: fixtures, holding no
// key anything trusts.
const CA_PEM = `-----BEGIN CERTIFICATE-----
MIIBkDCCATegAwIBAgIUJWPGK50d3DfE89ocNHZ8XbujB8UwCgYIKoZIzj0EAwIw
FTETMBEGA1UEAwwKRml4dHVyZSBDQTAgFw0yNjEwMTcxMzUwNDBaGA8yMTI2MDky
MzEzNTA0MFowFTETMBEGA1UEAwwKRml4dHVyZSBDQTBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABBQ7P6F4/Ir/poRbCNVw0UO95Kc7mw62Da7Hue4p0ZsbVwDXQcp1
f3maq3b6lQfAu/6hD5M6dk8cwEWWdaneRyejYzBhMB0GA1UdDgQWBBRveS/26Hmy
38mO87pBt7BhY73zVDAfBgNVHSMEGDAWgBRveS/26Hmy38mO87pBt7BhY73zVDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwICBDAKBggqhkjOPQQDAgNHADBE
AiBatsj3XcPMXsNZJxGDbOQEqh6sT3cUolj0lDgWiLD/owIgaBREJkZZUcqe1iCI
wbkk/lV7d6E2odHUYUGylHnocJw=
-----END CERTIFICATE-----`;
const LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIBpzCCAU+gAwIBAgIUe83ZyYOpOxk9Uka0uh3iv4ySCGswCgYIKoZIzj0EAwIw
FTETMBEGA1UEAwwKRml4dHVyZSBDQTAgFw0yNjEwMTcxMzUwNDBaGA8yMTI2MDky
MzEzNTA0MFowHzEdMBsGA1UEAwwUZ3VhcmRpYW4uZXhhbXBsZS5nb3YwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQU0sS+KY32ySB/YC7qwf6il+TmMCQdGLJGqHD1
wGwhCseXqoV6Y85pk0XqIga3+98/6udmtJmBC8ARebK/HXono3EwbzAMBgNVHRMB
Af8EAjAAMB8GA1UdEQQYMBaCFGd1YXJkaWFuLmV4YW1wbGUuZ292MB0GA1UdDgQW
BBR9XKRCvVzKRT6N77bmcLdZkFvwDjAfBgNVHSMEGDAWgBRveS/26Hmy38mO87pB
t7BhY73zVDAKBggqhkjOPQQDAgNGADBDAiATI6ujP3cwisptaVDWGl8QE0gF/Jx8
8cHD6V0QjPjF8wIfaCosALsSnxipl2UAQr3kLDzODxGJ214kf6HYH8xIXw==
-----END CERTIFICATE-----`;
const base = () => ({
  GUARDIAN_API_URL: 'https://guardian.example.gov',
  SEAL_KEY_FILE: file(KEY),
});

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

  it('refuses a credential path it cannot read, naming the setting and the path', () => {
    // A mount that did not happen. Treating it as absent would start a
    // deployment that silently cannot do the thing it was configured for.
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_CREDENTIAL_FILE: '/nonexistent/credential',
      }),
    ).toThrow(
      'GUARDIAN_CREDENTIAL_FILE points at /nonexistent/credential, which is unreadable',
    );
  });

  it('requires a public URL, because every manifest carries it', () => {
    expect(() =>
      loadGuardianConfig({ ...base(), GUARDIAN_API_URL: undefined }),
    ).toThrow(/GUARDIAN_API_URL/);
  });

  it('strips a trailing slash so a renewal URL has one separator', () => {
    const config = loadGuardianConfig({
      ...base(),
      GUARDIAN_API_URL: 'https://guardian.example.gov/',
    });

    expect(config.apiUrl).toBe('https://guardian.example.gov');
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

  it('carries no CA for the collector unless one is named', () => {
    // The system pool, which is what a certificate from a public CA wants.
    expect(loadGuardianConfig(base()).otlpCaCert).toBeNull();
  });

  it('reads the CA nodes verify the collector against', () => {
    expect(
      loadGuardianConfig({
        ...base(),
        GUARDIAN_OTLP_CA_FILE: file(`${CA_PEM}\n`),
      }).otlpCaCert,
    ).toBe(CA_PEM);
  });

  it('refuses a collector CA that is not a CA certificate', () => {
    // Every manifest would carry it, and each node would fail its exports on
    // it -- so it is refused once, here, rather than by the fleet.
    for (const contents of [LEAF_PEM, 'not a certificate']) {
      expect(() =>
        loadGuardianConfig({
          ...base(),
          GUARDIAN_OTLP_CA_FILE: file(contents),
        }),
      ).toThrow(/GUARDIAN_OTLP_CA_FILE/);
    }
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_OTLP_CA_FILE: '/nonexistent/ca.crt',
      }),
    ).toThrow(
      'GUARDIAN_OTLP_CA_FILE points at /nonexistent/ca.crt, which is unreadable',
    );
  });

  it('signs node credentials for ninety days and sub-realms for longer, by default', () => {
    // Ninety is guardian's own choice of node window. A sub-realm delegation
    // shorter than it would clamp every member credential beneath it.
    const config = loadGuardianConfig(base());

    expect(config.nodeCredentialDays).toBe(90);
    expect(config.delegationDays).toBeGreaterThan(config.nodeCredentialDays);
  });

  it('refuses an API URL with a path, which conflux and caddy would both drop', () => {
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_API_URL: 'https://guardian.example.gov/api',
      }),
    ).toThrow(/origin/);
  });

  it('refuses an API URL carrying a user or a password, which every manifest would repeat', () => {
    for (const url of [
      'https://ops@guardian.example.gov',
      'https://:secret@guardian.example.gov',
    ]) {
      expect(() =>
        loadGuardianConfig({ ...base(), GUARDIAN_API_URL: url }),
      ).toThrow(/origin/);
    }
  });

  it('refuses a node window longer than this guardian allows', () => {
    // Ninety days is Guardian's ceiling on revocation latency. anchor no longer
    // has one, so this is the only thing that stops a longer window.
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_NODE_CREDENTIAL_DAYS: '120',
      }),
    ).toThrow(/GUARDIAN_NODE_CREDENTIAL_DAYS is 120.*between 1 and 90/);
  });

  it('refuses windows that would not do what they say together', () => {
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_DELEGATION_DAYS: '30',
        GUARDIAN_RENEWAL_LEAD_DAYS: '30',
      }),
    ).toThrow(/must be shorter than GUARDIAN_DELEGATION_DAYS/);
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_DELEGATION_DAYS: '30',
        GUARDIAN_NODE_CREDENTIAL_DAYS: '90',
      }),
    ).toThrow(/shorter than GUARDIAN_NODE_CREDENTIAL_DAYS/);
    expect(
      loadGuardianConfig({
        ...base(),
        GUARDIAN_DELEGATION_DAYS: '30',
        GUARDIAN_NODE_CREDENTIAL_DAYS: '30',
      }).delegationDays,
    ).toBe(30);
  });

  it('keeps flow records 14 days by default, and from 1 to 90 days when set', () => {
    expect(loadGuardianConfig(base()).recordRetentionDays).toBe(14);
    expect(
      loadGuardianConfig({ ...base(), GUARDIAN_RECORD_RETENTION_DAYS: '90' })
        .recordRetentionDays,
    ).toBe(90);
    for (const value of ['0', '91', '7.5', 'two weeks']) {
      expect(() =>
        loadGuardianConfig({
          ...base(),
          GUARDIAN_RECORD_RETENTION_DAYS: value,
        }),
      ).toThrow(
        new RegExp(
          `GUARDIAN_RECORD_RETENTION_DAYS is ${value}.*days between 1 and 90`,
        ),
      );
    }
  });

  it('asks in-band every 30 s and leaves the export interval at anchor’s 60 s, by default', () => {
    const config = loadGuardianConfig(base());

    expect(config.inBandIntervalSeconds).toBe(30);
    expect(config.metricIntervalSeconds).toBe(60);
  });

  it('takes quicker telemetry intervals, down to 5 s and no lower', () => {
    const config = loadGuardianConfig({
      ...base(),
      GUARDIAN_INBAND_INTERVAL_SECONDS: '5',
      GUARDIAN_METRIC_INTERVAL_SECONDS: '5',
    });
    expect(config.inBandIntervalSeconds).toBe(5);
    expect(config.metricIntervalSeconds).toBe(5);

    expect(() =>
      loadGuardianConfig({ ...base(), GUARDIAN_INBAND_INTERVAL_SECONDS: '1' }),
    ).toThrow(
      /GUARDIAN_INBAND_INTERVAL_SECONDS is 1.*seconds between 5 and 300/,
    );
    expect(() =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_METRIC_INTERVAL_SECONDS: '2.5',
      }),
    ).toThrow(/GUARDIAN_METRIC_INTERVAL_SECONDS/);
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

    expect(config.sealKey.key).toHaveLength(32);
    expect(config.sealKey.version).toBe(1);
  });

  it('refuses to start with no sealing key, or a version it cannot seal under', () => {
    expect(() =>
      loadGuardianConfig({ ...base(), SEAL_KEY_FILE: undefined }),
    ).toThrow(/SEAL_KEY_FILE/);
    expect(() =>
      loadGuardianConfig({
        ...base(),
        SEAL_KEY_FILE: '/nonexistent/seal.key',
      }),
    ).toThrow(
      'SEAL_KEY_FILE points at /nonexistent/seal.key, which is unreadable',
    );
    expect(() =>
      loadGuardianConfig({ ...base(), SEAL_KEY_VERSION: 'x' }),
    ).toThrow(/SEAL_KEY_VERSION/);
  });

  it('refuses GUARDIAN_OTLP_ENDPOINT with port 0 or above 65535', () => {
    for (const bad of [
      'collector.example.gov:0',
      'collector.example.gov:65536',
      'collector.example.gov:99999',
    ]) {
      expect(() =>
        loadGuardianConfig({ ...base(), GUARDIAN_OTLP_ENDPOINT: bad }),
      ).toThrow(/GUARDIAN_OTLP_ENDPOINT/);
    }
  });

  it("marks a report with the profile's own marking, us-dod's unless one is set", () => {
    const marking = (env: NodeJS.ProcessEnv) => {
      const c = loadGuardianConfig({ ...base(), ...env });
      return [c.profile, c.reportMarking];
    };
    expect(marking({})).toEqual(['us-dod', 'CUI']);
    expect(marking({ GUARDIAN_PROFILE: 'us-dod' })).toEqual(['us-dod', 'CUI']);
    expect(marking({ GUARDIAN_PROFILE: 'au-ism' })).toEqual([
      'au-ism',
      'OFFICIAL: Sensitive',
    ]);
    expect(marking({ GUARDIAN_PROFILE: 'uk-mod' })).toEqual([
      'uk-mod',
      'OFFICIAL-SENSITIVE',
    ]);
  });

  it('refuses a profile that is none of the three', () => {
    expect(() =>
      loadGuardianConfig({ ...base(), GUARDIAN_PROFILE: 'nz-gcsb' }),
    ).toThrow(/GUARDIAN_PROFILE is nz-gcsb, and wants one of us-dod/);
  });

  it('takes GUARDIAN_REPORT_MARKING over the profile, trimmed, empty as unset', () => {
    const marking = (value: string) =>
      loadGuardianConfig({
        ...base(),
        GUARDIAN_PROFILE: 'au-ism',
        GUARDIAN_REPORT_MARKING: value,
      }).reportMarking;
    expect(marking('  PROTECTED//REL AUS, NZL  ')).toBe(
      'PROTECTED//REL AUS, NZL',
    );
    expect(marking('OFFICIAL: Sensitive — Legal privilege')).toBe(
      'OFFICIAL: Sensitive — Legal privilege',
    );
    expect(marking('   ')).toBe('OFFICIAL: Sensitive');
    expect(marking('x'.repeat(64))).toHaveLength(64);
  });

  it('refuses a marking that is no one line of a page: too long, a quote, a backslash, a tag, a control character', () => {
    for (const value of [
      'x'.repeat(65),
      'CUI" } body { display: none',
      'CUI \\A',
      'CUI</style>',
      'CUI\u0000',
      'CUI\nSECRET',
    ]) {
      expect(() =>
        loadGuardianConfig({ ...base(), GUARDIAN_REPORT_MARKING: value }),
      ).toThrow(/GUARDIAN_REPORT_MARKING .* at most 64 printable characters/);
    }
  });
});
