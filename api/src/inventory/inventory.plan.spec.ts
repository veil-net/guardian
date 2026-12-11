import type { Profile } from '../config/profiles';
import type { InventoryFlowRow } from '../database/schema';
import type { InventoryQuery, ServiceRow } from './inventory.dto';
import { comparisonOf, planOf, planView } from './inventory.plan';
import type { Scope } from './inventory.view';

const NOW = Date.UTC(2026, 10, 2, 12);
const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const A = '6f1c2a5e-0000-4000-8000-000000000001';

let ids = 0;

/** A pair as `serviceRows` answers it: a classical TLS 1.3 pair the server holds back, unless told otherwise. */
const pair = (over: Partial<ServiceRow>): ServiceRow => ({
  id: `pair-${(ids += 1)}`,
  server: 'intranet.office.example.gov',
  port: 443,
  transport: 'tcp',
  protocol: 'tls',
  tlsVersion: 'TLS 1.3',
  application: 'curl',
  appProtocol: null,
  source: 'interfaces',
  risk: 'high',
  riskCode: 'classical',
  riskReason: 'Classical key exchange: harvest now, decrypt later',
  keyExchange: 'classical',
  group: 'x25519',
  blocker: 'server',
  serverReady: false,
  machines: 1,
  flows: 1,
  firstSeen: '2026-09-02T08:00:00.000Z',
  lastSeen: '2026-11-02T11:00:00.000Z',
  ...over,
});

const safe = (over: Partial<ServiceRow>) =>
  pair({
    risk: 'safe',
    keyExchange: 'hybrid',
    group: 'X25519MLKEM768',
    blocker: null,
    ...over,
  });

/**
 * The fixture fleet's office, as the console's plan drew it (app/e2e/plan.spec.ts):
 * fifteen pairs at critical or high risk, four of them exposed now, nine
 * servers to change and six applications; and the pairs no change names.
 */
const OFFICE: ServiceRow[] = [
  pair({
    server: '10.20.0.9',
    port: 6514,
    tlsVersion: 'TLS 1.2',
    application: 'rsyslogd',
    group: 'rsa',
    risk: 'critical',
    machines: 2,
    flows: 564,
  }),
  pair({
    server: 'ldap.office.example.gov',
    port: 636,
    tlsVersion: 'TLS 1.2',
    application: 'sssd_be',
    group: 'rsa',
    risk: 'critical',
    machines: 4,
    flows: 256,
  }),
  pair({
    server: '10.20.0.31',
    port: 631,
    tlsVersion: 'TLS 1.1',
    application: 'ipps',
    group: 'secp256r1',
    risk: 'critical',
    machines: 4,
    flows: 56,
  }),
  pair({
    server: '10.20.0.40',
    tlsVersion: 'TLS 1.0',
    application: 'firefox',
    group: 'rsa',
    risk: 'critical',
    flows: 3,
  }),
  pair({
    server: '10.20.0.12',
    port: 5432,
    application: 'psql',
    appProtocol: 'postgres',
    machines: 2,
    flows: 53,
  }),
  pair({ application: 'curl', machines: 4, flows: 32 }),
  pair({
    server: 'nexus.office.example.gov',
    port: 8443,
    application: 'java',
    machines: 3,
    flows: 21,
  }),
  pair({
    server: 'mail.example.gov',
    tlsVersion: 'TLS 1.2',
    application: 'thunderbird',
    machines: 3,
    flows: 37,
  }),
  pair({ server: '10.20.0.32', application: 'firefox', flows: 7 }),
  pair({
    server: '10.20.0.30',
    port: 10051,
    application: 'zabbix_agent2',
    blocker: 'client',
    machines: 2,
    flows: 2876,
  }),
  pair({
    server: 'api.snapcraft.io',
    application: 'snapd',
    blocker: 'client',
    machines: 4,
    flows: 88,
  }),
  pair({
    server: 'registry.npmjs.org',
    application: 'node',
    blocker: 'client',
    serverReady: true,
    machines: 2,
    flows: 62,
  }),
  pair({
    server: 'files.pythonhosted.org',
    application: 'python3.11',
    blocker: 'client',
    serverReady: true,
    machines: 2,
    flows: 12,
  }),
  pair({
    server: '198.51.100.7',
    port: 500,
    transport: 'udp',
    protocol: 'ikev2',
    tlsVersion: null,
    application: 'charon',
    group: 'ecp256',
    blocker: 'client',
    flows: 24,
  }),
  pair({
    server: 'vpn.partner.example.net',
    port: 1194,
    transport: 'udp',
    protocol: 'openvpn',
    application: 'openvpn',
    group: 'secp384r1',
    blocker: 'client',
    flows: 96,
  }),
  // Not at critical or high risk: no change names them.
  pair({
    server: 'pkg.office.example.gov',
    port: 80,
    protocol: null,
    tlsVersion: null,
    application: 'apt',
    keyExchange: 'none',
    group: null,
    risk: 'none',
    blocker: null,
    flows: 16,
  }),
  pair({
    server: '10.20.0.50',
    port: 22,
    protocol: 'ssh',
    tlsVersion: null,
    application: 'ssh',
    keyExchange: 'hybrid',
    group: 'sntrup761x25519-sha512',
    risk: 'medium',
    blocker: null,
    flows: 4,
  }),
  pair({
    server: 'login.microsoftonline.com',
    application: 'firefox',
    keyExchange: 'resumed',
    group: null,
    risk: 'unassessed',
    blocker: null,
    flows: 5,
  }),
  safe({ server: 'registry.npmjs.org', application: 'curl', flows: 4 }),
  safe({ server: 'files.pythonhosted.org', application: 'uv', flows: 5 }),
];

describe('planOf', () => {
  const plan = planOf(OFFICE);
  const step = (subject: string) =>
    plan.steps.find((s) => s.subject === subject)!;

  it('is one change per server and per application, for every pair at critical or high risk', () => {
    expect(plan.atRisk).toBe(15);
    expect(plan.steps).toHaveLength(15);
    expect(plan.flows).toBe(
      564 +
        256 +
        56 +
        3 +
        53 +
        32 +
        21 +
        37 +
        7 +
        2876 +
        88 +
        62 +
        12 +
        24 +
        96,
    );
    expect(plan.steps.filter((s) => s.who === 'server')).toHaveLength(9);
    expect(plan.steps.filter((s) => s.who === 'client')).toHaveLength(6);
    // What carries no cryptography, or is post-quantum already, is not a change.
    for (const subject of [
      'pkg.office.example.gov:80',
      '10.20.0.50:22',
      'login.microsoftonline.com:443',
      'curl',
      'uv',
    ])
      expect(plan.steps.some((s) => s.subject === subject)).toBe(false);
  });

  it('puts what is exposed now first, then each phase by the flows its change fixes', () => {
    expect(plan.steps.slice(0, 4).map((s) => s.phase)).toEqual([
      'now',
      'now',
      'now',
      'now',
    ]);
    expect(plan.steps.slice(0, 4).map((s) => s.subject)).toEqual([
      '10.20.0.9:6514',
      'ldap.office.example.gov:636',
      '10.20.0.31:631',
      '10.20.0.40:443',
    ]);
    expect(
      plan.steps
        .slice(4)
        .every((s) => s.phase === 'later' && s.worst === 'high'),
    ).toBe(true);
    const later = plan.steps.slice(4).map((s) => s.flows);
    expect([...later].sort((a, b) => b - a)).toEqual(later);
    expect(plan.steps[4].subject).toBe('zabbix_agent2');
  });

  it('names what each change is', () => {
    // RSA key transport, and TLS older than 1.3: an upgrade.
    expect(step('10.20.0.9:6514').kind).toBe('upgrade');
    expect(step('10.20.0.31:631').kind).toBe('upgrade');
    expect(step('mail.example.gov:443').kind).toBe('upgrade');
    // TLS 1.3 with a classical group: a hybrid group on the server.
    expect(step('10.20.0.12:5432')).toMatchObject({
      kind: 'hybrid',
      who: 'server',
      machines: 2,
      flows: 53,
    });
    // The client holds it back: update the application.
    expect(step('charon')).toMatchObject({ kind: 'client', who: 'client' });
  });

  it('marks a client change whose server already agrees post-quantum as a quick win', () => {
    expect(step('node').quickWin).toBe(true);
    expect(step('python3.11').quickWin).toBe(true);
    expect(step('zabbix_agent2').quickWin).toBe(false);
    expect(step('10.20.0.12:5432').quickWin).toBe(false);
  });

  it('carries each pair’s id and what its line says of it', () => {
    const psql = OFFICE[4];
    expect(step('10.20.0.12:5432').pairs).toEqual([
      {
        id: psql.id,
        server: '10.20.0.12',
        port: 5432,
        transport: 'tcp',
        protocol: 'tls',
        tlsVersion: 'TLS 1.3',
        application: 'psql',
        appProtocol: 'postgres',
        keyExchange: 'classical',
        group: 'x25519',
        serverReady: false,
      },
    ]);
  });

  it('gathers every application on one server, and one application on every server, into one change', () => {
    const { steps } = planOf([
      pair({
        server: 'mail.example.gov',
        application: 'thunderbird',
        machines: 3,
        flows: 20,
      }),
      pair({
        server: 'mail.example.gov',
        application: 'evolution',
        machines: 1,
        flows: 5,
        risk: 'critical',
        tlsVersion: 'TLS 1.0',
      }),
      pair({
        server: 'a.example',
        application: 'snapd',
        blocker: 'client',
        machines: 2,
        flows: 4,
      }),
      pair({
        server: 'b.example',
        application: 'snapd',
        blocker: 'client',
        machines: 4,
        flows: 3,
      }),
    ]);

    expect(steps).toHaveLength(2);
    // Critical, on any one of its pairs: exposed now, whatever its flows.
    expect(steps[0]).toMatchObject({
      key: 'server|mail.example.gov:443',
      worst: 'critical',
      phase: 'now',
      kind: 'upgrade',
      flows: 25,
      machines: 3,
    });
    expect(steps[0].pairs.map((p) => p.application)).toEqual([
      'thunderbird',
      'evolution',
    ]);
    expect(steps[1]).toMatchObject({
      key: 'client|snapd',
      flows: 7,
      machines: 4,
    });
  });

  it('says undetermined for a pair with no blocker, and names an application it could not identify', () => {
    const { steps } = planOf([
      pair({ blocker: null, flows: 2 }),
      pair({
        server: 'x.example',
        application: null,
        blocker: 'client',
        flows: 2,
      }),
    ]);

    expect(steps.map((s) => [s.who, s.kind, s.subject])).toEqual([
      ['client', 'client', 'an unidentified application'],
      ['unclear', 'unclear', 'intranet.office.example.gov:443'],
    ]);
  });

  it('replaces a WireGuard tunnel, by its server, never as a quick win', () => {
    const { steps } = planOf([
      pair({
        server: 'vpn.partner.example.net',
        port: 51820,
        transport: 'udp',
        protocol: 'wireguard',
        tlsVersion: null,
        application: 'wireguard-go',
        group: 'x25519',
        blocker: 'replace',
        serverReady: false,
        flows: 7,
      }),
    ]);

    expect(steps).toMatchObject([
      {
        who: 'replace',
        kind: 'replace',
        subject: 'vpn.partner.example.net:51820',
        quickWin: false,
        flows: 7,
      },
    ]);
  });

  it('answers no steps for an inventory with nothing at risk', () => {
    expect(planOf([safe({}), pair({ risk: 'medium', blocker: null })])).toEqual(
      { steps: [], atRisk: 0, flows: 0 },
    );
  });
});

describe('comparisonOf', () => {
  it('is the pairs quantum-safe under NIST and not under CNSA 2.0, by group, most first', () => {
    const nist = [
      safe({ id: 'a', group: 'mlkem768x25519-sha256', keyExchange: 'hybrid' }),
      safe({ id: 'b' }),
      safe({ id: 'c' }),
      safe({ id: 'd', group: 'SecP384r1MLKEM1024' }),
      safe({ id: 'e', group: null, keyExchange: 'pqc' }),
      pair({ id: 'f' }),
    ];
    const cnsa = [
      ...nist.slice(0, 3).map((s) => ({ ...s, risk: 'medium' as const })),
      nist[3],
      { ...nist[4], risk: 'medium' as const },
      nist[5],
    ];

    expect(comparisonOf(nist, cnsa, 'cnsa')).toEqual({
      policy: 'cnsa',
      pairs: 4,
      groups: [
        { group: 'X25519MLKEM768', keyExchange: 'hybrid', pairs: 2 },
        { group: 'mlkem768x25519-sha256', keyExchange: 'hybrid', pairs: 1 },
        { group: null, keyExchange: 'pqc', pairs: 1 },
      ],
    });
  });
});

describe('planView', () => {
  let rowIds = 0;
  /** A row as the table holds it: a hybrid curl → api.example.com:443, seen an hour ago, unless told otherwise. */
  const row = (over: Partial<InventoryFlowRow> = {}): InventoryFlowRow => ({
    id: `row-${(rowIds += 1)}`,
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
  const scope = (rows: InventoryFlowRow[]): Scope => ({
    nodes: [{ id: A, name: 'alpha', realmId: REALM, flows: true }],
    rows,
    now: NOW,
    since: NOW - 7 * 86_400_000,
  });
  const rows = [
    row(),
    row({
      server: 'files.pythonhosted.org',
      application: 'python3.11',
      keyExchange: 'classical',
      group: 'x25519',
      standing: null,
      lagging: 'client',
      clientOfferedPq: false,
      flows: 9,
    }),
    // Seen on the overlay: outside a plan of the host's interfaces.
    row({
      source: 'overlay',
      server: '10.30.0.1',
      application: 'ssh',
      keyExchange: 'classical',
      group: 'x25519',
      standing: null,
      lagging: 'server',
    }),
  ];
  const Q: InventoryQuery = {
    window: '7d',
    source: 'interfaces',
    policy: 'nist',
  };

  it('plans the query’s pairs, and compares them under the other policy', () => {
    const view = planView(scope(rows), Q, 'us-dod');

    expect(view).toMatchObject({
      window: '7d',
      source: 'interfaces',
      policy: 'nist',
      atRisk: 1,
      flows: 9,
    });
    expect(view.steps.map((s) => s.subject)).toEqual(['python3.11']);
    expect(view.other).toEqual({
      policy: 'cnsa',
      pairs: 1,
      groups: [{ group: 'X25519MLKEM768', keyExchange: 'hybrid', pairs: 1 }],
    });

    expect(
      planView(scope(rows), { ...Q, source: 'all' }, 'us-dod').steps,
    ).toHaveLength(2);
  });

  it('is dated by the profile, and under CNSA 2.0 by CNSA 2.0 too', () => {
    const dates = (profile: Profile, policy: InventoryQuery['policy']) =>
      planView(scope(rows), { ...Q, policy }, profile).deadlines.map(
        (d) => `${d.at} ${d.label}`,
      );
    expect(dates('us-dod', 'nist')).toEqual([
      '2030-01-02 TLS 1.3 required',
      '2030-12-31 Post-quantum key establishment',
      '2031-12-31 Post-quantum signatures',
      '2035-12-31 Migration complete',
    ]);
    expect(dates('us-dod', 'cnsa')).toContain(
      '2033-12-31 CNSA 2.0 alone in servers and cloud services',
    );
    expect(dates('au-ism', 'nist')).toEqual([
      '2030-12-31 Traditional asymmetric cryptography no longer used',
    ]);
    expect(dates('uk-mod', 'cnsa')).toEqual([
      '2028-12-31 Discovery done and a migration plan',
      '2031-12-31 Highest-priority migrations done',
      '2035-12-31 Migration complete',
    ]);
  });

  it('compares the same pairs either way round: under CNSA 2.0, what NIST would let pass', () => {
    const view = planView(scope(rows), { ...Q, policy: 'cnsa' }, 'us-dod');

    // ML-KEM-768 is Medium under CNSA 2.0: at risk, and still no change on the plan.
    expect(view.steps.map((s) => s.subject)).toEqual(['python3.11']);
    expect(view.other).toEqual({
      policy: 'nist',
      pairs: 1,
      groups: [{ group: 'X25519MLKEM768', keyExchange: 'hybrid', pairs: 1 }],
    });
  });
});
