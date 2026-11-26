import { certificatesCsv } from './pki.controller';
import type { CertificateView } from './pki.dto';
import {
  algorithmOf,
  commonNameOf,
  crlDue,
  escapeDn,
  EXPIRING_MS,
  issuerName,
  slugOf,
  statusOf,
  typedName,
  watchable,
} from './pki.service';

describe('the certificate service’s rules', () => {
  it('names the CA that signs, as conflux names it', () => {
    expect(issuerName({ name: 'Northern Command', intermediate: true })).toBe(
      'Northern Command Issuing CA',
    );
    expect(issuerName({ name: 'Lab', intermediate: false })).toBe(
      'Lab Root CA',
    );
  });

  it('makes a URL segment of any name', () => {
    expect(slugOf('Northern Command')).toBe('northern-command');
    expect(slugOf('  Café / Lab #2 ')).toBe('cafe-lab-2');
    expect(slugOf('***')).toBe('ca');
  });

  it('escapes what an RFC 4514 value cannot hold bare', () => {
    expect(escapeDn('a,b+c=d/e\\f')).toBe('a\\,b\\+c\\=d\\/e\\\\f');
  });

  it('types every alternative name, so conflux never guesses', () => {
    expect(typedName('intranet.office.example.gov')).toBe(
      'DNS:intranet.office.example.gov',
    );
    expect(typedName('10.20.0.40')).toBe('IP:10.20.0.40');
    expect(typedName('2001:db8::1')).toBe('IP:2001:db8::1');
  });

  it('watches a server’s certificate on its own name, and nothing else', () => {
    const cert = {
      profile: 'server' as const,
      commonName: 'intranet.office.example.gov',
      names: ['intranet.office.example.gov', '10.20.0.40'],
    };
    expect(watchable(cert)).toBe('intranet.office.example.gov');
    expect(watchable({ ...cert, profile: 'client' })).toBeNull();
    expect(
      watchable({ ...cert, commonName: '*.office.example.gov' }),
    ).toBeNull();
    expect(watchable({ ...cert, commonName: 'gateway-1' })).toBeNull();
  });

  it('makes a key again of the algorithm conflux described', () => {
    expect(algorithmOf('ML-DSA-65')).toBe('ml-dsa-65');
    expect(algorithmOf('ECDSA P-384')).toBe('ecdsa-p384');
    expect(algorithmOf('RSA 3072')).toBe('rsa-3072');
    expect(algorithmOf('Ed25519')).toBe('ed25519');
  });

  it('publishes a list again daily, and before its nextUpdate passes', () => {
    const now = Date.parse('2030-01-02T12:00:00Z');
    const hours = (h: number) => new Date(now + h * 3_600_000);
    // A list made for a day (crlDays 1), 23.5 hours ago: hourly looks would
    // otherwise first take it half an hour after its nextUpdate.
    expect(
      crlDue({ crlPublishedAt: hours(-23.5), crlNextUpdate: hours(0.5) }, now),
    ).toBe(true);
    expect(
      crlDue({ crlPublishedAt: hours(-25), crlNextUpdate: hours(143) }, now),
    ).toBe(true);
    expect(
      crlDue({ crlPublishedAt: hours(-1), crlNextUpdate: hours(23) }, now),
    ).toBe(false);
    expect(
      crlDue({ crlPublishedAt: hours(-20), crlNextUpdate: hours(148) }, now),
    ).toBe(false);
  });

  it('calls a certificate expiring within 30 days of its end', () => {
    const now = Date.UTC(2026, 10, 7);
    const at = (ms: number) => ({
      revokedAt: null,
      notAfter: new Date(now + ms),
    });
    expect(statusOf(at(EXPIRING_MS + 1), now)).toBe('valid');
    expect(statusOf(at(EXPIRING_MS), now)).toBe('expiring');
    expect(statusOf(at(0), now)).toBe('expired');
    expect(
      statusOf(
        { revokedAt: new Date(now), notAfter: new Date(now + EXPIRING_MS * 2) },
        now,
      ),
    ).toBe('revoked');
  });

  it('reads the CN out of the subject Go writes, unescaped', () => {
    expect(commonNameOf('CN=intranet.office.example.gov')).toBe(
      'intranet.office.example.gov',
    );
    expect(commonNameOf('CN=Acme\\, Inc,O=Example')).toBe('Acme, Inc');
    expect(commonNameOf('O=Example')).toBe('');
  });

  it('writes the table as CSV, a formula never left to run', () => {
    const row = {
      serial: '41:24',
      commonName: '=cmd',
      names: ['a.example', '10.0.0.1'],
      profile: 'server',
      keyAlgorithm: 'ML-DSA-65',
      keyClass: 'pqc',
      authentication: 'pqc',
      issuer: 'Lab Root CA',
      notBefore: '2026-11-01T00:00:00.000Z',
      notAfter: '2027-02-01T00:00:00.000Z',
      status: 'valid',
      revokedAt: null,
      revocationReason: null,
      keyOrigin: 'request',
      issuedAt: '2026-11-01T00:00:00.000Z',
      issuedBy: 'r.okafor',
      servedOn: [{ id: 'x', host: 'a.example', port: 443, serverName: null }],
    } as unknown as CertificateView;
    const [header, line] = certificatesCsv([row]).split('\r\n');
    expect(header.split(',')).toContain('served_on');
    expect(line).toContain("'=cmd");
    expect(line).toContain('a.example:443');
  });
});
