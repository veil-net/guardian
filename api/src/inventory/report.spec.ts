import { GuardianRole } from '../auth/roles';
import type { InventoryFlowRow } from '../database/schema';
import type { CertificateView, EndpointView } from '../pki/pki.dto';
import type { InventoryQuery } from './inventory.dto';
import { planView } from './inventory.plan';
import { inventoryView } from './inventory.view';
import { FINDINGS, type Severity } from './findings';
import { REASONS } from './inventory.risk';
import { readinessReport, type RealmScope, type ReportInput } from './report';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 8, 23, 5, 46);
const OFFICE = '0b6c1a5e-0000-4000-8000-0000000000aa';
const FIELD = '0b6c1a5e-0000-4000-8000-0000000000bb';
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const B = '6f1c2a5e-0000-4000-8000-000000000002';
const C = '6f1c2a5e-0000-4000-8000-000000000003';
const D = '6f1c2a5e-0000-4000-8000-000000000005';
const F = '6f1c2a5e-0000-4000-8000-000000000004';
const Q: InventoryQuery = { window: '7d', source: 'all', policy: 'nist' };

let ids = 0;

/** A hybrid curl → api.example.com:443 row on alpha, seen an hour ago, unless told otherwise. */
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
  flows: 3,
  bytesToServer: 100,
  bytesToClient: 1_000,
  packetsToServer: 1,
  packetsToClient: 2,
  clientOfferedPq: true,
  standing: 'nist',
  authentication: 'unobservable',
  peer: null,
  unit: null,
  evidence: {},
  firstSeen: new Date(NOW - 2 * 3_600_000),
  lastSeen: new Date(NOW - 3_600_000),
  ...over,
});

/** A classical exchange the server held back, as anchor reports one. */
const classical = (over: Partial<InventoryFlowRow> = {}) =>
  row({
    keyExchange: 'classical',
    group: 'x25519',
    standing: null,
    lagging: 'server',
    ...over,
  });

const office = (rows: InventoryFlowRow[]): RealmScope => ({
  realm: { id: OFFICE, name: 'office', cidr: '10.20.0.0/24' },
  scope: {
    nodes: [
      { id: A, name: 'alpha', realmId: OFFICE, flows: true },
      { id: B, name: 'bravo', realmId: OFFICE, flows: true },
      { id: C, name: 'charlie', realmId: OFFICE, flows: false },
      { id: D, name: 'delta', realmId: OFFICE, flows: true },
    ],
    rows,
    lastRecord: new Map(rows.map((r) => [r.nodeId, r.lastSeen])),
    now: NOW,
    since: NOW - 7 * DAY,
  },
});

const field = (rows: InventoryFlowRow[]): RealmScope => ({
  realm: { id: FIELD, name: 'field', cidr: '10.30.0.0/24' },
  scope: {
    nodes: [{ id: F, name: 'foxtrot', realmId: FIELD, flows: true }],
    rows: rows.map((r) => ({ ...r, nodeId: F })),
    lastRecord: new Map(rows.map((r) => [F, r.lastSeen])),
    now: NOW,
    since: NOW - 7 * DAY,
  },
});

/** The office's traffic: one of every critical kind, classical, not NIST, resumed, none, safe. */
const ROWS = [
  row(),
  row({ server: 'mail.office.example.gov', application: 'thunderbird' }),
  row({
    source: 'overlay',
    server: '10.20.0.1',
    application: 'conflux',
    protocol: 'quic',
  }),
  classical({ tlsVersion: 'TLS 1.0', server: 'printer', serverPort: 631 }),
  classical({ tlsVersion: 'SSLv3', server: 'legacy', application: 'java' }),
  classical({ tlsVersion: 'DTLS 1.0', server: 'voip', transport: 'udp' }),
  classical({
    tlsVersion: 'TLS 1.2',
    cipher: 'TLS_RSA_WITH_AES_256_GCM_SHA384',
    group: 'rsa',
    server: 'syslog',
    serverPort: 6514,
    application: 'rsyslogd',
    evidence: { 'network.protocol.name': 'syslog' },
    flows: 40,
  }),
  classical({ server: 'intranet.office.example.gov', flows: 9 }),
  classical({
    server: 'files.pythonhosted.org',
    application: 'python3',
    lagging: 'client',
    nodeId: B,
    flows: 5,
  }),
  row({
    protocol: 'ssh',
    server: 'git',
    serverPort: 22,
    application: 'ssh',
    group: 'sntrup761x25519-sha512',
    standing: 'non-nist',
    tlsVersion: null,
    cipher: null,
  }),
  row({ server: 'cache', keyExchange: 'resumed', group: null }),
  row({
    server: 'dns',
    serverPort: 53,
    transport: 'udp',
    protocol: 'dns',
    keyExchange: 'none',
    group: null,
    tlsVersion: null,
    cipher: null,
  }),
];

const endpoint = (over: Partial<EndpointView>): EndpointView => ({
  id: `e-${(ids += 1)}`,
  host: 'portal.example.gov',
  port: 443,
  serverName: null,
  origin: 'operator',
  addedAt: '2026-09-01T00:00:00.000Z',
  addedBy: 'r.okafor',
  probedAt: '2026-09-23T00:00:00.000Z',
  outcome: 'holds',
  report: {
    version: 'TLS 1.3',
    group: 'X25519MLKEM768',
    groupClass: 'hybrid',
    signature: 'ML-DSA-65',
    signatureClass: 'pqc',
  },
  served: null,
  ...over,
});

const ENDPOINTS = [
  endpoint({}),
  // Also a server the flows saw agree a classical exchange: counted there.
  endpoint({
    host: 'intranet.office.example.gov',
    outcome: 'fails',
    report: {
      version: 'TLS 1.3',
      group: 'x25519',
      groupClass: 'classical',
      signatureClass: 'classical',
    },
  }),
  endpoint({
    host: 'vpn.example.gov',
    port: 8443,
    outcome: 'fails',
    report: { version: 'TLS 1.2', group: 'P-256', groupClass: 'classical' },
  }),
  endpoint({
    host: 'old.example.gov',
    report: {
      version: 'TLS 1.3',
      group: 'X25519MLKEM768',
      groupClass: 'hybrid',
      signature: 'ECDSA P-256',
      signatureClass: 'classical',
    },
  }),
  endpoint({
    host: 'gone.example.gov',
    outcome: 'unreachable',
    report: { problem: 'connection refused' },
  }),
];

const certificate = (over: Partial<CertificateView>): CertificateView =>
  ({
    serial: `0${(ids += 1)}`,
    commonName: 'svc.example.gov',
    issuer: 'Northern Command Issuing CA',
    keyAlgorithm: 'ML-DSA-65',
    keyClass: 'pqc',
    notAfter: '2027-09-01T00:00:00.000Z',
    status: 'valid',
    ...over,
  }) as CertificateView;

const CERTIFICATES = [
  certificate({}),
  certificate({ keyAlgorithm: 'ECDSA P-256', keyClass: 'classical' }),
  certificate({ keyAlgorithm: 'RSA 3072', keyClass: 'classical' }),
  // Neither live: no finding.
  certificate({ keyClass: 'classical', status: 'revoked' }),
  certificate({ keyClass: 'classical', status: 'expired' }),
];

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  id: '7c1e2a90-4b6d-4f1e-9d2a-1f0c5e8b3a17',
  generatedAt: new Date(NOW + 120_000),
  q: Q,
  profile: 'us-dod',
  marking: 'CUI',
  deployment: 'Northern Command',
  preparedBy: { username: 'r.okafor', role: GuardianRole.Manager },
  all: false,
  realms: [office(ROWS)],
  others: ['field', 'lab'],
  endpoints: ENDPOINTS,
  certificates: CERTIFICATES,
  ...over,
});

const finding = (report: ReturnType<typeof readinessReport>, id: string) =>
  report.findings.find((f) => f.id === id)!;

describe('readinessReport', () => {
  it('carries its record’s id and time, the profile, the marking, and who prepared it', () => {
    const report = readinessReport(input());

    expect(report).toMatchObject({
      format: 'guardian-readiness-report/1',
      id: '7c1e2a90-4b6d-4f1e-9d2a-1f0c5e8b3a17',
      generatedAt: '2026-09-23T05:48:00.000Z',
      asOf: '2026-09-23T04:46:00.000Z',
      profile: { id: 'us-dod', name: 'US DoD' },
      marking: 'CUI',
      deployment: 'Northern Command',
      preparedBy: { username: 'r.okafor', role: GuardianRole.Manager },
      period: {
        from: '2026-09-16T05:46:00.000Z',
        to: '2026-09-23T05:46:00.000Z',
      },
    });
  });

  it('says, for the classical finding, that a tunnel which cannot be upgraded moves to VeilNet', () => {
    const pq07 = FINDINGS.find((f) => f.id === 'PQ-07')!;
    expect(pq07.remediation).toContain(
      'Where the protocol cannot be upgraded (WireGuard), move the tunnel to VeilNet.',
    );
  });

  it('has a finding of its own for encryption the observer cannot read, to check by hand', () => {
    expect(FINDINGS.find((f) => f.codes.includes('unreadable'))).toMatchObject({
      id: 'PQ-13',
      title: 'Encryption the observer cannot read',
      severity: 'informational',
      on: 'pairs',
      due: null,
    });
  });

  it('numbers each finding by its code, worst first, each code in exactly one', () => {
    const codes = FINDINGS.flatMap((f) => f.codes);
    expect(new Set(codes).size).toBe(codes.length);
    // Every verdict a pair can have is in a finding, or its pairs would leave
    // the report: all but quantum-safe and no cryptography, which hold none.
    const safe = ['pqc', 'hybrid', 'pqc-signature', 'none'];
    expect(
      [...Object.keys(REASONS), 'legacy-tls'].filter(
        (c) => !safe.includes(c) && !codes.includes(c as never),
      ),
    ).toEqual([]);

    const report = readinessReport(input());
    expect(report.findings.map((f) => [f.id, f.severity])).toEqual([
      ['PQ-02', 'critical'],
      ['PQ-03', 'critical'],
      ['PQ-07', 'high'],
      ['PQ-08', 'high'],
      ['PQ-09', 'medium'],
      ['PQ-11', 'medium'],
      ['PQ-12', 'informational'],
    ]);
    expect(finding(report, 'PQ-03')).toMatchObject({
      title: 'RSA key transport',
      count: 1,
      due: 'now',
    });
    expect(finding(report, 'PQ-03').examples).toEqual([
      expect.objectContaining({
        service: 'syslog:6514',
        application: 'rsyslogd',
        appProtocol: 'syslog',
        riskCode: 'rsa-key-transport',
        seenBy: ['alpha'],
        why: expect.stringContaining("server's RSA key") as string,
      }),
    ]);
  });

  it('replaces a WireGuard tunnel under PQ-07, and gives encryption it cannot read PQ-13, each with its example', () => {
    const report = readinessReport(
      input({
        realms: [
          field([
            classical({
              server: 'vpn.partner.example.net',
              serverPort: 51820,
              transport: 'udp',
              protocol: 'wireguard',
              application: 'wireguard-go',
              tlsVersion: null,
              cipher: null,
              lagging: 'client',
            }),
            row({
              server: 'sql',
              serverPort: 1433,
              protocol: null,
              application: 'sqlcmd',
              keyExchange: 'unknown',
              group: null,
              standing: null,
              tlsVersion: null,
              cipher: null,
              evidence: { 'network.protocol.name': 'mssql' },
            }),
          ]),
        ],
        others: [],
      }),
    );
    expect(finding(report, 'PQ-07')).toMatchObject({
      pairs: 1,
      who: { replace: 1 },
    });
    expect(report.steps.filter((s) => s.realm === 'field')).toEqual([
      expect.objectContaining({
        kind: 'replace',
        subject: 'vpn.partner.example.net:51820',
        findings: ['PQ-07'],
        due: expect.objectContaining({ key: 'key-establishment' }) as object,
      }),
    ]);
    expect(finding(report, 'PQ-13')).toMatchObject({ pairs: 1, who: {} });
    expect(finding(report, 'PQ-13').examples).toEqual([
      expect.objectContaining({
        service: 'sql:1433',
        appProtocol: 'mssql',
        riskCode: 'unreadable',
        keyExchange: 'unknown',
      }),
    ]);
  });

  it('puts every old version under PQ-02, whatever its label', () => {
    const report = readinessReport(input());
    expect(finding(report, 'PQ-02')).toMatchObject({ count: 3, pairs: 3 });
    expect(
      finding(report, 'PQ-02')
        .examples.map((e) => e.tlsVersion)
        .sort(),
    ).toEqual(['DTLS 1.0', 'SSLv3', 'TLS 1.0']);
  });

  it('finds below CNSA 2.0 only under that policy, and dates it by CNSA 2.0', () => {
    expect(finding(readinessReport(input()), 'PQ-10')).toBeUndefined();

    const report = readinessReport(input({ q: { ...Q, policy: 'cnsa' } }));
    expect(finding(report, 'PQ-10')).toMatchObject({
      severity: 'medium',
      count: 3,
      due: expect.objectContaining({ key: 'cnsa', text: '2033' }) as object,
    });
    expect(report.other).toEqual({ policy: 'nist', pairs: 3 });
  });

  it('counts a failing endpoint the flows already found once, at PQ-07, and names it at PQ-08', () => {
    const report = readinessReport(input());
    const pq08 = finding(report, 'PQ-08');

    expect(pq08).toMatchObject({
      guardianWide: true,
      endpoints: 2,
      count: 1,
      who: { server: 1 },
      seeAlso: ['PQ-07'],
    });
    expect(
      pq08.affected.endpoints.map((e) => [`${e.host}:${e.port}`, e.alsoIn]),
    ).toEqual([
      ['intranet.office.example.gov:443', 'PQ-07'],
      ['vpn.example.gov:8443', null],
    ]);
    // The intranet's own step is the flows', and vpn's its own.
    const intranet = report.steps.find(
      (s) => s.subject === 'intranet.office.example.gov:443',
    )!;
    expect(intranet.findings).toEqual(['PQ-07', 'PQ-08']);
    expect(
      report.steps.find((s) => s.subject === 'vpn.example.gov:8443'),
    ).toMatchObject({ realm: null, kind: 'upgrade', who: 'server' });
  });

  it('finds classical signatures on live certificates and on endpoints that hold', () => {
    const pq11 = finding(readinessReport(input()), 'PQ-11');
    expect(pq11).toMatchObject({
      guardianWide: true,
      certificates: 2,
      endpoints: 1,
      count: 3,
      who: { issuer: 2, server: 1 },
    });
    expect(pq11.affected.endpoints.map((e) => e.host)).toEqual([
      'old.example.gov',
    ]);
  });

  it('counts pairs as the inventory does: the same summary, each tier its findings', () => {
    const report = readinessReport(input());
    const view = inventoryView(office(ROWS).scope, Q);
    const pairsAt = (severity: string) =>
      report.findings
        .filter((f) => f.severity === severity)
        .reduce((n, f) => n + f.pairs, 0);

    expect(report.summary).toEqual(view.summary);
    expect(report.scope.coverage).toEqual(view.coverage);
    expect(pairsAt('critical')).toBe(view.summary.critical);
    expect(pairsAt('high')).toBe(view.summary.high);
    expect(pairsAt('medium')).toBe(view.summary.medium);
    expect(pairsAt('informational')).toBe(view.summary.unassessed);
  });

  it('control: rates each severity as its pairs, which the summary counts, plus guardian’s own endpoints and certificates', () => {
    const report = readinessReport(input());
    const at = (severity: Severity, wide: boolean) =>
      report.findings
        .filter((f) => f.severity === severity && f.guardianWide === wide)
        .reduce((n, f) => n + f.count, 0);
    const tier = {
      critical: report.summary.critical,
      high: report.summary.high,
      medium: report.summary.medium,
      informational: report.summary.unassessed,
    };
    for (const s of ['critical', 'high', 'medium', 'informational'] as const) {
      expect(at(s, false)).toBe(tier[s]);
      expect(report.posture.open[s]).toBe(tier[s] + at(s, true));
    }
    // A guardian-wide finding counts its endpoints and certificates, not its pairs.
    for (const f of report.findings.filter((f) => f.guardianWide)) {
      expect(f.pairs).toBe(0);
      expect(f.count).toBe(
        f.certificates + f.affected.endpoints.filter((e) => !e.alsoIn).length,
      );
    }
    expect(at('high', true) + at('medium', true)).toBeGreaterThan(0);
  });

  it('takes the plan’s steps as they are, then guardian’s own, each dated', () => {
    const report = readinessReport(input());
    const plan = planView(office(ROWS).scope, Q, 'us-dod');
    const flows = report.steps.filter((s) => s.realm === 'office');

    expect(
      flows.map(({ kind, who, subject, worst, phase, flows: n, pairs }) => ({
        kind,
        who,
        subject,
        worst,
        phase,
        flows: n,
        pairs,
      })),
    ).toEqual(
      plan.steps.map(
        ({ kind, who, subject, worst, phase, flows: n, pairs }) => ({
          kind,
          who,
          subject,
          worst,
          phase,
          flows: n,
          pairs,
        }),
      ),
    );
    expect(report.steps.map((s) => s.id)).toEqual(
      report.steps.map((_, i) => `S-${String(i + 1).padStart(2, '0')}`),
    );
    expect(report.steps[0]).toMatchObject({ phase: 'now', due: 'now' });
    const last = report.steps.at(-1)!;
    expect(last).toMatchObject({
      kind: 'reissue',
      who: 'issuer',
      subject: '2 certificates and 1 endpoint',
      findings: ['PQ-11'],
      due: expect.objectContaining({ key: 'signatures' }) as object,
    });
    // An old TLS server is due by TLS 1.3's date, a newer one by key establishment's.
    const vpn = report.steps.find((s) => s.subject === 'vpn.example.gov:8443')!;
    expect(vpn.due).toMatchObject({ key: 'tls-1.3' });
    expect(
      report.steps.find((s) => s.subject === 'python3')!.due,
    ).toMatchObject({ key: 'key-establishment' });
  });

  it('states its posture as the worst open finding and the quantum-safe share, nothing invented', () => {
    const report = readinessReport(input());
    expect(report.posture).toEqual({
      level: 'critical',
      open: { critical: 4, high: 3, medium: 4, informational: 1 },
      cryptographic: 11,
      safe: 3,
    });

    const clear = readinessReport(
      input({ realms: [office([row()])], endpoints: [], certificates: [] }),
    );
    expect(clear.posture.level).toBe('clear');
    expect(clear.findings).toEqual([]);
  });

  it('says what it left out, and why', () => {
    const report = readinessReport(input());
    expect(report.scope.exclusions.map((e) => e.what)).toEqual([
      'charlie',
      'delta',
      '1 pair with no cryptographic protocol',
      'Realms field, lab',
      'gone.example.gov:443, unreachable at its last probe',
    ]);
    expect(report.scope.exclusions[0].why).toBe(
      'Commissioned without the observer, and no flow records arrived from it in the reporting period.',
    );
    expect(report.scope.exclusions[1].why).toBe(
      'Commissioned to observe, but no flow records have arrived yet.',
    );
    expect(report.scope.exclusions.slice(2).map((e) => e.why)).toEqual([
      'No cryptographic protocol, so there is no key exchange to assess. Each is listed in the CBOM and the CSV.',
      'Outside the selected scope: this report covers one realm.',
      'No handshake completed, so there was nothing to assess.',
    ]);
  });

  it('says a manager’s report leaves out the endpoints and certificates others made (S16)', () => {
    const report = readinessReport(input({ madeByOnly: true }));
    expect(report.scope.exclusions).toContainEqual({
      what: 'TLS endpoints and certificates other people made',
      why: 'Not yours: this report lists only the TLS endpoints and certificates you made.',
    });
    expect(
      readinessReport(input()).scope.exclusions.map((e) => e.what),
    ).not.toContain('TLS endpoints and certificates other people made');
  });

  it('reads several realms as one, each finding naming its realms, the files one per realm', () => {
    const report = readinessReport(
      input({
        all: true,
        others: [],
        realms: [office(ROWS), field([classical({ flows: 2 })])],
      }),
    );
    const pq07 = finding(report, 'PQ-07');

    expect(pq07.realms).toEqual(['office', 'field']);
    expect(pq07.pairs).toBe(3);
    expect(report.summary.pairs).toBe(ROWS.length + 1);
    expect(report.scope.coverage.machines).toBe(5);
    expect(report.steps.filter((s) => s.realm === 'field')).toHaveLength(1);
    expect(report.appendix.files).toEqual({
      cbom: 'pqc-all-realms-2026-09-23-cbom.json',
      csv: [
        'pqc-office-2026-09-23-inventory.csv',
        'pqc-field-2026-09-23-inventory.csv',
      ],
    });
    expect(report.appendix.nodes.map((n) => `${n.realm}/${n.name}`)).toEqual([
      'office/alpha',
      'office/bravo',
      'office/charlie',
      'office/delta',
      'field/foxtrot',
    ]);
  });

  it('states what each severity is acted on by as the soonest due of the findings it rates', () => {
    const due = (r: ReturnType<typeof readinessReport>) => ({
      critical: r.actBy.critical,
      high: r.actBy.high === 'now' ? 'now' : r.actBy.high?.key,
      medium: r.actBy.medium === 'now' ? 'now' : r.actBy.medium?.key,
    });

    // Medium rates a post-quantum exchange not NIST's (key establishment,
    // 2030) before a classical signature (2031): the sooner is its date.
    expect(due(readinessReport(input()))).toEqual({
      critical: 'now',
      high: 'key-establishment',
      medium: 'key-establishment',
    });
    // CNSA 2.0's 2033 is not the soonest either.
    expect(
      due(readinessReport(input({ q: { ...Q, policy: 'cnsa' } }))),
    ).toEqual({
      critical: 'now',
      high: 'key-establishment',
      medium: 'key-establishment',
    });
  });

  it('names what holds, and the profile’s controls first', () => {
    const report = readinessReport(input());
    expect(report.holding).toEqual({
      overlaySafe: 1,
      groups: [{ group: 'X25519MLKEM768', pairs: 3 }],
      endpoints: { holding: 2, probed: 4 },
      certificates: { pqc: 1, live: 3 },
    });
    expect(report.compliance[0]).toMatchObject({ framework: 'nist-800-53' });
    expect(
      readinessReport(input({ profile: 'au-ism' })).compliance[0],
    ).toMatchObject({ framework: 'ism' });
    expect(
      report.compliance.every((c) =>
        c.evidence.every((e) =>
          [
            'cbom',
            'tls-probes',
            'certificate-inventory',
            'monitoring-coverage',
          ].includes(e),
        ),
      ),
    ).toBe(true);
  });

  it('ignores null serverName when matching classical endpoints against classical servers', () => {
    const report = readinessReport(
      input({
        realms: [
          office([
            ...ROWS,
            classical({ server: 'null', serverPort: 443, flows: 1 }),
          ]),
        ],
        endpoints: [
          endpoint({
            host: 'standalone.example.gov',
            port: 443,
            serverName: null,
            outcome: 'fails',
            report: {
              version: 'TLS 1.3',
              group: 'x25519',
              groupClass: 'classical',
              signatureClass: 'classical',
            },
          }),
        ],
      }),
    );

    const pq08 = finding(report, 'PQ-08');
    const ep = pq08.affected.endpoints.find(
      (e) => e.host === 'standalone.example.gov',
    );
    expect(ep?.alsoIn).toBeNull();
    expect(
      report.steps.find((s) => s.subject === 'standalone.example.gov:443'),
    ).toBeDefined();
  });
});
