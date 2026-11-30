import type { AccountView } from '../../accounts/accounts.dto';
import type {
  AuthorityView,
  CertificateView,
  EndpointView,
} from '../../pki/pki.dto';
import { REASONS } from '../../inventory/inventory.risk';
import { CATALOGUE } from '../catalogue';
import { CHECKS, controlStatus, overdue, type Gathered } from './checks';

const now = new Date('2026-11-07T12:00:00Z');
const account = (over: Partial<AccountView>): AccountView => ({
  id: '0b0f1c55-1a51-4d7e-9a0b-000000000001',
  username: 'rhea',
  firstName: 'R',
  lastName: 'O',
  email: null,
  enabled: true,
  role: null,
  createdAt: null,
  pending: [],
  federated: false,
  protected: null,
  externalAuditor: false,
  self: false,
  lastSignInAt: null,
  lockedOut: false,
  disabledAt: null,
  disabledBy: null,
  ...over,
});
const empty = (): Gathered => ({
  now,
  accounts: [],
  accountEvents: [],
  machines: [],
  refusedRenewals: [],
  renewedAfterRevocation: [],
  revokedMachines: 0,
  services: [],
  blocks: [],
  certificates: [],
  authorities: [],
  endpoints: [],
});

describe('the audit tests', () => {
  it('never passes on a source it could not read: services, endpoints, certificates and authorities unread are attention', () => {
    const unread = {
      ...empty(),
      services: null,
      endpoints: null,
      certificates: null,
      authorities: null,
    };
    for (const id of [
      'no-weak-transport',
      'endpoints-hold-pqc',
      'certificates-on-quantum-safe-keys',
      'revocation-lists-current',
      'no-expired-certificate',
      'authorities-sign-with-ml-dsa',
    ] as const) {
      expect({ id, status: CHECKS[id](unread).status }).toEqual({
        id,
        status: 'attention',
      });
    }
  });

  it('has a check for every test the catalogue names, and every one passes on nothing', () => {
    expect(Object.keys(CHECKS).sort()).toEqual(
      CATALOGUE.tests.map((t) => t.id).sort(),
    );
    for (const [id, check] of Object.entries(CHECKS)) {
      expect({ id, status: check(empty()).status }).toEqual({
        id,
        status: 'passing',
      });
    }
  });

  it('fails a NULL cipher, TLS below 1.2 or DTLS 1.0, resumed or not, and lets TLS 1.2, 1.3 and protocols with no cryptography by', () => {
    const g: Gathered = {
      ...empty(),
      services: [
        {
          realm: 'field',
          server: 'db',
          port: 5432,
          risk: 'critical',
          tlsVersion: 'TLS 1.2',
          protocol: 'tls',
          riskCode: 'null-cipher',
          reason: REASONS['null-cipher'],
        },
        {
          realm: 'field',
          server: 'ns',
          port: 53,
          risk: 'none',
          tlsVersion: null,
          protocol: 'dns',
          riskCode: 'none',
          reason: REASONS.none,
        },
        {
          realm: 'field',
          server: 'old',
          port: 443,
          risk: 'high',
          tlsVersion: 'TLS 1.0',
          protocol: 'tls',
          riskCode: 'legacy-tls',
          reason: 'old TLS',
        },
        {
          realm: 'field',
          server: 'ok',
          port: 443,
          risk: 'high',
          tlsVersion: 'TLS 1.2',
          protocol: 'tls',
          riskCode: 'classical',
          reason: 'classical',
        },
        {
          realm: 'field',
          server: 'new',
          port: 443,
          risk: 'safe',
          tlsVersion: 'TLS 1.3',
          protocol: 'tls',
          riskCode: 'hybrid',
          reason: 'hybrid',
        },
        {
          realm: 'field',
          server: 'dtls',
          port: 4433,
          risk: 'critical',
          tlsVersion: 'DTLS 1.0',
          protocol: 'dtls',
          riskCode: 'legacy-tls',
          reason: 'DTLS 1.0',
        },
        {
          realm: 'field',
          server: 'resumed',
          port: 443,
          risk: 'unassessed',
          tlsVersion: 'TLS 1.0',
          protocol: 'tls',
          riskCode: 'resumed',
          reason: 'resumed',
        },
      ],
    };
    const r = CHECKS['no-weak-transport'](g);
    expect(r).toMatchObject({ status: 'failing', total: 7 });
    // DTLS 1.0 is TLS 1.1's, and a resumed session's version is still seen.
    expect(r.items.map((i) => i.label)).toEqual([
      'db:5432',
      'old:443',
      'dtls:4433',
      'resumed:443',
    ]);
  });

  it('fails an active machine whose credential has lapsed, and not a revoked one or a phone that is away', () => {
    const g = {
      ...empty(),
      machines: [
        {
          realm: 'field',
          name: 'late',
          kind: 'machine' as const,
          status: 'active',
          notAfter: new Date('2026-11-01T00:00:00Z'),
          issuedBy: '0b0f1c55-1a51-4d7e-9a0b-000000000001',
          revokedAt: null,
        },
        {
          realm: 'field',
          name: 'gone',
          kind: 'machine' as const,
          status: 'revoked',
          notAfter: new Date('2026-11-01T00:00:00Z'),
          issuedBy: '0b0f1c55-1a51-4d7e-9a0b-000000000001',
          revokedAt: new Date('2026-10-01T00:00:00Z'),
        },
        // Switched off since October: it renews at its next start.
        {
          realm: 'field',
          name: 'phone-ana',
          kind: 'phone' as const,
          status: 'active',
          notAfter: new Date('2026-11-01T00:00:00Z'),
          issuedBy: '0b0f1c55-1a51-4d7e-9a0b-000000000001',
          revokedAt: null,
        },
      ],
    };
    const found = CHECKS['no-expired-machine-credential'](g);
    expect(found.items.map((i) => i.label)).toEqual(['late']);
    // Of the machines in service: neither the revoked one nor the phone.
    expect(found).toMatchObject({ status: 'failing', total: 1 });
  });

  it('fails a renewal granted after revocation, and an access change someone made to themselves', () => {
    expect(
      CHECKS['revoked-refused']({
        ...empty(),
        revokedMachines: 1,
        renewedAfterRevocation: [
          { realm: 'field', machine: 'rugged-05', at: now },
        ],
      }).status,
    ).toBe('failing');
    const self = {
      actorSubject: 'a',
      actorUsername: 'a',
      targetSubject: 'a',
      targetUsername: 'a',
      action: 'role-changed',
      at: now,
      outcome: 'done',
    };
    expect(
      CHECKS['no-self-change']({ ...empty(), accountEvents: [self] }).status,
    ).toBe('failing');
  });

  it('fails a change never confirmed, and only asks attention for one Keycloak refused', () => {
    const e = (outcome: string, minutesAgo: number) => ({
      actorSubject: 'a',
      actorUsername: 'a',
      targetSubject: 'b',
      targetUsername: 'b',
      action: 'disabled',
      at: new Date(now.getTime() - minutesAgo * 60_000),
      outcome,
    });
    expect(
      CHECKS['changes-settled']({
        ...empty(),
        accountEvents: [e('failed', 30)],
      }).status,
    ).toBe('attention');
    expect(
      CHECKS['changes-settled']({
        ...empty(),
        accountEvents: [e('pending', 30)],
      }).status,
    ).toBe('failing');
    // Still being settled: not yet a finding.
    expect(
      CHECKS['changes-settled']({
        ...empty(),
        accountEvents: [e('pending', 1)],
      }).status,
    ).toBe('passing');
  });

  it('asks attention for someone without an authenticator, more than two admins, a classical certificate or authority', () => {
    expect(
      CHECKS['everyone-has-an-authenticator']({
        ...empty(),
        accounts: [
          account({ pending: ['CONFIGURE_TOTP'] }),
          account({
            username: 'idp',
            pending: ['CONFIGURE_TOTP'],
            federated: true,
          }),
        ],
      }).items.map((i) => i.label),
    ).toEqual(['rhea']);
    const admins = ['a', 'b', 'c'].map((u) =>
      account({ username: u, role: 'guardian-admin' as AccountView['role'] }),
    );
    expect(
      CHECKS['fewest-admins']({ ...empty(), accounts: admins.slice(0, 2) })
        .status,
    ).toBe('passing');
    expect(
      CHECKS['fewest-admins']({ ...empty(), accounts: admins }).status,
    ).toBe('attention');
    const cert = {
      serial: 's',
      commonName: 'mail',
      keyClass: 'classical',
      keyAlgorithm: 'RSA-3072',
      status: 'valid',
      replacedBy: null,
      servedOn: [],
      notAfter: '',
    } as unknown as CertificateView;
    expect(
      CHECKS['certificates-on-quantum-safe-keys']({
        ...empty(),
        certificates: [cert],
      }).status,
    ).toBe('attention');
    const ca = {
      name: 'Field',
      tiers: [
        { role: 'root', algorithm: 'ML-DSA-87' },
        { role: 'issuing', algorithm: 'ECDSA-P384' },
      ],
      crl: { nextUpdate: '2026-11-08T00:00:00Z' },
    } as unknown as AuthorityView;
    expect(
      CHECKS['authorities-sign-with-ml-dsa']({ ...empty(), authorities: [ca] })
        .status,
    ).toBe('attention');
    expect(
      CHECKS['revocation-lists-current']({ ...empty(), authorities: [ca] })
        .status,
    ).toBe('passing');
    expect(
      CHECKS['revocation-lists-current']({
        ...empty(),
        now: new Date('2026-11-09T00:00:00Z'),
        authorities: [ca],
      }).status,
    ).toBe('failing');
  });

  it('says what it could not read rather than passing it', () => {
    expect(
      CHECKS['blocks-have-reasons']({ ...empty(), blocks: null }),
    ).toMatchObject({ status: 'attention', total: 0 });
    expect(CHECKS['fewest-admins']({ ...empty(), accounts: null }).status).toBe(
      'attention',
    );
    const probed = {
      host: 'mail',
      port: 443,
      report: { group: 'X25519', groupClass: 'classical' },
    } as unknown as EndpointView;
    expect(
      CHECKS['endpoints-hold-pqc']({ ...empty(), endpoints: [probed] }).status,
    ).toBe('attention');
  });

  it("is overdue once wrong longer than its deadline, and a requirement takes its tests' worst", () => {
    const since = new Date('2026-11-01T12:00:00Z');
    expect(overdue('failing', since, 5, now)).toBe(true);
    expect(overdue('failing', since, 7, now)).toBe(false);
    expect(overdue('passing', since, 1, now)).toBe(false);
    expect(overdue('failing', since, null, now)).toBe(false);
    const latest = new Map([
      ['fewest-admins', 'passing' as const],
      ['no-self-change', 'attention' as const],
      ['changes-settled', 'failing' as const],
    ]);
    expect(controlStatus([], latest)).toBe('untested');
    expect(controlStatus(['fewest-admins'], latest)).toBe('passing');
    expect(controlStatus(['fewest-admins', 'no-self-change'], latest)).toBe(
      'attention',
    );
    expect(
      controlStatus(
        ['fewest-admins', 'no-self-change', 'changes-settled'],
        latest,
      ),
    ).toBe('failing');
  });
});
