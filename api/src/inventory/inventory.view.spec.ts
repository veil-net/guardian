import type { InventoryFlowRow } from '../database/schema';
import type { InventoryQuery } from './inventory.dto';
import {
  inventoryView,
  machinesView,
  MAX_CHANGES,
  MAX_SERVICES,
  pairId,
  serviceDetail,
  type CoverageScope,
} from './inventory.view';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 2, 12);
const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const A = '6f1c2a5e-0000-4000-8000-000000000001';
const B = '6f1c2a5e-0000-4000-8000-000000000002';
const C = '6f1c2a5e-0000-4000-8000-000000000003';
const Q: InventoryQuery = {
  window: '7d',
  source: 'interfaces',
  policy: 'nist',
};

let ids = 0;

/** A hybrid curl → api.example.com:443 row, seen an hour ago, unless told otherwise. */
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
  evidence: {
    'tls.key_share_groups': ['X25519MLKEM768', 'x25519'],
    'tls.supported_groups': ['X25519MLKEM768', 'x25519'],
  },
  firstSeen: new Date(NOW - 2 * 3_600_000),
  lastSeen: new Date(NOW - 3_600_000),
  ...over,
});

/** x25519 because the client offered nothing post-quantum. */
const classical = (over: Partial<InventoryFlowRow> = {}) =>
  row({
    keyExchange: 'classical',
    group: 'x25519',
    standing: null,
    lagging: 'client',
    clientOfferedPq: false,
    evidence: { 'tls.supported_groups': ['x25519'] },
    ...over,
  });

const scope = (
  rows: InventoryFlowRow[],
  over: Partial<CoverageScope> = {},
): CoverageScope => ({
  nodes: [
    { id: A, name: 'alpha', realmId: REALM, flows: true },
    { id: B, name: 'bravo', realmId: REALM, flows: true },
    { id: C, name: 'charlie', realmId: REALM, flows: false },
  ],
  rows,
  lastRecord: new Map(
    rows.map((r) => [r.nodeId, r.lastSeen] as [string, Date]),
  ),
  now: NOW,
  since: NOW - 7 * DAY,
  ...over,
});

describe('inventoryView', () => {
  it('is one service pair across the machines that saw it, at its worst row’s risk', () => {
    const view = inventoryView(
      scope([row({ nodeId: A }), classical({ nodeId: B, flows: 2 })]),
      Q,
    );

    expect(view.total).toBe(1);
    expect(view.services).toEqual([
      {
        id: pairId(row()),
        server: 'api.example.com',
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
        blocker: 'client',
        // The server agreed hybrid with the same client elsewhere.
        serverReady: true,
        machines: 2,
        flows: 5,
        firstSeen: new Date(NOW - 2 * 3_600_000).toISOString(),
        lastSeen: new Date(NOW - 3_600_000).toISOString(),
      },
    ]);
  });

  it('keeps a pair’s id across windows, policies and machines', () => {
    expect(pairId(row({ nodeId: A }))).toBe(
      pairId(classical({ nodeId: B, tlsVersion: 'TLS 1.2' })),
    );
    expect(pairId(row())).not.toBe(pairId(row({ application: 'wget' })));
    expect(pairId(row())).not.toBe(pairId(row({ source: 'overlay' })));
    expect(pairId(row())).toMatch(/^[0-9a-f]{32}$/);
  });

  it('blames the server where a client was refused, before a client that offered nothing', () => {
    const [service] = inventoryView(
      scope([
        classical({ nodeId: A }),
        classical({
          nodeId: B,
          lagging: 'server',
          clientOfferedPq: true,
          evidence: { 'tls.key_share_groups': ['X25519MLKEM768'] },
        }),
      ]),
      Q,
    ).services;

    expect(service).toMatchObject({ blocker: 'server', serverReady: false });
  });

  it('reads a server-blocked pair from the row that shows the server refusing', () => {
    const refused = classical({
      nodeId: B,
      group: 'secp256r1',
      lagging: 'server',
      clientOfferedPq: true,
      evidence: { 'tls.key_share_groups': ['X25519MLKEM768'] },
      lastSeen: new Date(NOW - 5 * 3_600_000),
    });
    const rows = [classical({ nodeId: A }), refused];
    const detail = serviceDetail(scope(rows), Q, pairId(refused))!;

    expect(detail).toMatchObject({ blocker: 'server', group: 'secp256r1' });
    expect(detail.why).toBe(
      'The client offered ML-KEM-768, but the server chose secp256r1, which is quantum-vulnerable. The server must change.',
    );
  });

  it('says a WireGuard tunnel must be replaced, and counts it apart', () => {
    const tunnel = (over: Partial<InventoryFlowRow>) =>
      classical({
        server: 'vpn.partner.example.net',
        serverPort: 51820,
        transport: 'udp',
        protocol: 'wireguard',
        application: 'wireguard-go',
        tlsVersion: null,
        cipher: null,
        evidence: {},
        ...over,
      });
    const view = inventoryView(
      scope([
        tunnel({ lagging: 'client' }),
        tunnel({ nodeId: B, lagging: 'unknown' }),
        classical(),
      ]),
      Q,
    );

    expect(
      view.services.map((s) => [s.protocol, s.risk, s.blocker, s.serverReady]),
    ).toEqual(
      expect.arrayContaining([
        ['wireguard', 'high', 'replace', false],
        ['tls', 'high', 'client', false],
      ]),
    );
    expect(view.summary).toMatchObject({
      blockedByServer: 0,
      blockedByClient: 1,
      blockedByProtocol: 1,
      blockedUnclear: 0,
    });
  });

  it('names the application protocol anchor named, from the evidence every row keeps', () => {
    const view = inventoryView(
      scope([
        classical({
          server: '10.20.0.12',
          serverPort: 5432,
          application: 'psql',
          evidence: { 'network.protocol.name': 'postgres' },
        }),
        classical(),
      ]),
      Q,
    );

    expect(
      view.services.map((s) => [s.server, s.protocol, s.appProtocol]),
    ).toEqual(
      expect.arrayContaining([
        ['10.20.0.12', 'tls', 'postgres'],
        ['api.example.com', 'tls', null],
      ]),
    );
  });

  it('is server-ready only where the server was safe with another application or machine', () => {
    const ready = (rows: InventoryFlowRow[]) =>
      inventoryView(scope(rows), Q).services.find(
        (s) => s.application === 'curl',
      )!.serverReady;

    // Never seen safe: no.
    expect(ready([classical()])).toBe(false);
    // Safe with another application on the same machine: yes.
    expect(ready([classical(), row({ application: 'firefox' })])).toBe(true);
    // Safe with the same application on another machine: yes.
    expect(ready([classical({ nodeId: A }), row({ nodeId: B })])).toBe(true);
    // Safe on another port is another server: no.
    expect(
      ready([classical(), row({ application: 'x', serverPort: 8443 })]),
    ).toBe(false);
  });

  it('is Not assessed only when no row of the pair was', () => {
    const resumed = row({
      keyExchange: 'resumed',
      group: null,
      standing: null,
    });
    expect(inventoryView(scope([row(), resumed]), Q).services[0].risk).toBe(
      'safe',
    );
    expect(inventoryView(scope([resumed]), Q).services[0]).toMatchObject({
      risk: 'unassessed',
      riskReason: 'Resumed session: no key exchange observed',
      blocker: null,
    });
  });

  it('reads policy on every request: CNSA 2.0 wants ML-KEM-1024', () => {
    const rows = [row(), row({ server: 'b', group: 'SecP384r1MLKEM1024' })];
    expect(
      inventoryView(scope(rows), { ...Q, policy: 'cnsa' }).summary,
    ).toMatchObject({ safe: 1, medium: 1 });
    expect(inventoryView(scope(rows), Q).summary).toMatchObject({
      safe: 2,
      medium: 0,
    });
  });

  it('lists worst risk first, then the most recently seen, and counts every pair', () => {
    const rows = [
      row({ server: 'safe-old', lastSeen: new Date(NOW - 5 * 3_600_000) }),
      classical({
        server: 'high-old',
        lastSeen: new Date(NOW - 4 * 3_600_000),
      }),
      classical({ server: 'high-new' }),
      row({
        server: 'plain',
        keyExchange: 'none',
        protocol: null,
        group: null,
      }),
      row({ server: 'resumed', keyExchange: 'resumed', group: null }),
      row({ server: 'sntrup', standing: 'non-nist', group: 'sntrup761' }),
    ];
    const view = inventoryView(scope(rows), Q);

    // No cryptography last: there is nothing in it to change.
    expect(view.services.map((s) => s.server)).toEqual([
      'high-new',
      'high-old',
      'sntrup',
      'resumed',
      'safe-old',
      'plain',
    ]);
    expect(view.summary).toEqual({
      pairs: 6,
      safe: 1,
      critical: 0,
      high: 2,
      medium: 1,
      unassessed: 1,
      none: 1,
      blockedByServer: 0,
      blockedByClient: 2,
      blockedByProtocol: 0,
      blockedUnclear: 0,
      serverReady: 0,
    });
  });

  it(`cuts the list at ${MAX_SERVICES} and says how many there were`, () => {
    const rows = Array.from({ length: MAX_SERVICES + 5 }, (_, i) =>
      row({ server: `s${i}.example.com` }),
    );
    const view = inventoryView(scope(rows), Q);

    expect(view.services).toHaveLength(MAX_SERVICES);
    expect(view.total).toBe(MAX_SERVICES + 5);
    expect(view.summary.pairs).toBe(MAX_SERVICES + 5);
  });

  it('counts the quickest fixes over every pair, not the ones listed', () => {
    // Each server safe with firefox, classical with curl: a client-blocked pair
    // on a ready server, more of them than a page lists.
    const rows = Array.from({ length: MAX_SERVICES + 5 }, (_, i) => [
      classical({ server: `s${i}.example.com` }),
      row({ server: `s${i}.example.com`, application: 'firefox' }),
    ]).flat();
    const view = inventoryView(scope(rows), Q);

    expect(view.services.filter((s) => s.serverReady)).toHaveLength(
      MAX_SERVICES,
    );
    expect(view.summary.blockedByClient).toBe(MAX_SERVICES + 5);
    expect(view.summary.serverReady).toBe(MAX_SERVICES + 5);
    expect(view.summary.blockedUnclear).toBe(0);
  });

  it('reads one source, or both', () => {
    const rows = [
      row(),
      row({ source: 'overlay', server: 'fd00::1', peer: 'anchorpeer' }),
    ];
    const of = (source: InventoryQuery['source']) =>
      inventoryView(scope(rows), { ...Q, source }).services.map(
        (s) => s.source,
      );

    expect(of('interfaces')).toEqual(['interfaces']);
    expect(of('overlay')).toEqual(['overlay']);
    expect(of('all').sort()).toEqual(['interfaces', 'overlay']);
  });

  it('says which machines observe, report and when, whatever the source', () => {
    const rows = [row({ nodeId: A, source: 'overlay' })];
    const last = new Date(NOW - 30 * DAY);
    const view = inventoryView(
      scope(rows, {
        lastRecord: new Map([
          [A, rows[0].lastSeen],
          [B, last],
        ]),
      }),
      Q,
    );

    expect(view.coverage).toEqual({
      machines: 3,
      observing: 2,
      reporting: 1,
      lastRecordAt: rows[0].lastSeen.toISOString(),
    });
    // Nothing of the interfaces: nothing assessed, not "0 at risk".
    expect(view.summary.pairs).toBe(0);
    expect(view.services).toEqual([]);
  });

  it('has no last record for a realm that never reported', () => {
    const view = inventoryView(scope([], { lastRecord: new Map() }), Q);
    expect(view.coverage).toEqual({
      machines: 3,
      observing: 2,
      reporting: 0,
      lastRecordAt: null,
    });
    expect(view.trend).toHaveLength(8);
    expect(view.trend.every((d) => d.pairs === 0 && d.safe === 0)).toBe(true);
  });

  describe('changes', () => {
    const hours = (n: number) => new Date(NOW - n * 3_600_000);

    it('says a pair became quantum-safe, dated when that was first seen', () => {
      const { changes } = inventoryView(
        scope([
          classical({ firstSeen: hours(72), lastSeen: hours(48) }),
          row({ firstSeen: hours(47), lastSeen: hours(1) }),
        ]),
        Q,
      );

      expect(changes.becameSafe).toEqual([
        {
          id: pairId(row()),
          server: 'api.example.com',
          port: 443,
          application: 'curl',
          at: hours(47).toISOString(),
        },
      ]);
      expect(changes.regressed).toEqual([]);
    });

    it('says a pair regressed: a possible downgrade', () => {
      const { changes } = inventoryView(
        scope([
          row({ firstSeen: hours(72), lastSeen: hours(48) }),
          classical({ firstSeen: hours(47), lastSeen: hours(1) }),
        ]),
        Q,
      );

      expect(changes.regressed.map((c) => c.at)).toEqual([
        hours(47).toISOString(),
      ]);
      expect(changes.becameSafe).toEqual([]);
    });

    it('takes neither from rows of other machines seen alongside', () => {
      const { changes } = inventoryView(
        scope([
          row({ nodeId: A, firstSeen: hours(72), lastSeen: hours(1) }),
          classical({ nodeId: B, firstSeen: hours(70), lastSeen: hours(2) }),
        ]),
        Q,
      );

      expect(changes.becameSafe).toEqual([]);
      expect(changes.regressed).toEqual([]);
    });

    it('lists a pair quiet for over a day as no longer observed, never as fixed', () => {
      const { changes } = inventoryView(
        scope([
          classical({
            server: 'gone',
            firstSeen: hours(80),
            lastSeen: hours(30),
          }),
          classical({ server: 'here' }),
        ]),
        Q,
      );

      expect(changes.noLongerObserved).toEqual([
        expect.objectContaining({
          server: 'gone',
          at: hours(30).toISOString(),
        }),
      ]);
      expect(changes.becameSafe).toEqual([]);
    });

    it(`keeps the newest ${MAX_CHANGES} of each`, () => {
      const rows = Array.from({ length: 30 }, (_, i) =>
        row({
          server: `s${i}`,
          firstSeen: hours(100 + i),
          lastSeen: hours(25 + i),
        }),
      );
      const quiet = inventoryView(scope(rows), Q).changes.noLongerObserved;

      expect(quiet).toHaveLength(MAX_CHANGES);
      expect(quiet[0].server).toBe('s0');
    });
  });

  it('draws the trend a day at a time: pairs seen, and of them quantum-safe', () => {
    const day = (n: number) => new Date(Date.UTC(2026, 10, 2 - n, 6));
    const { trend } = inventoryView(
      scope([
        // Classical until two days ago, hybrid since: at risk on its last
        // classical day, safe after.
        classical({ firstSeen: day(6), lastSeen: day(2) }),
        row({ firstSeen: day(2), lastSeen: day(0) }),
        row({ server: 'other', firstSeen: day(1), lastSeen: day(1) }),
        // No cryptography: never in the share, on any day.
        row({
          server: 'plain',
          keyExchange: 'none',
          protocol: null,
          group: null,
          firstSeen: day(6),
          lastSeen: day(0),
        }),
      ]),
      Q,
    );

    expect(trend.map((d) => d.day)).toEqual([
      '2026-10-26',
      '2026-10-27',
      '2026-10-28',
      '2026-10-29',
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
    expect(trend.map((d) => [d.pairs, d.safe])).toEqual([
      [0, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [1, 0],
      [2, 2],
      [1, 1],
    ]);
  });
});

describe('serviceDetail', () => {
  it('says why, shows the evidence, and lists who saw it', () => {
    const rows = [
      row({ nodeId: A, flows: 4, bytesToServer: 10, bytesToClient: 20 }),
      classical({
        nodeId: B,
        flows: 1,
        lagging: 'server',
        clientOfferedPq: true,
        evidence: { 'tls.key_share_groups': ['X25519MLKEM768', 'x25519'] },
        bytesToServer: 1,
        bytesToClient: 2,
        lastSeen: new Date(NOW - 60_000),
      }),
    ];
    const detail = serviceDetail(scope(rows), Q, pairId(rows[0]))!;

    expect(detail).toMatchObject({
      risk: 'high',
      blocker: 'server',
      why: 'The client offered ML-KEM-768, but the server chose x25519, which is quantum-vulnerable. The server must change.',
      evidence: { 'tls.key_share_groups': ['X25519MLKEM768', 'x25519'] },
      acceptsClassical: true,
      bytesToServer: 11,
      bytesToClient: 22,
      flows: 5,
    });
    expect(detail.machines).toEqual([
      {
        nodeId: B,
        name: 'bravo',
        realmId: REALM,
        flows: 1,
        lastSeen: new Date(NOW - 60_000).toISOString(),
        peer: null,
      },
      {
        nodeId: A,
        name: 'alpha',
        realmId: REALM,
        flows: 4,
        lastSeen: new Date(NOW - 3_600_000).toISOString(),
        peer: null,
      },
    ]);
  });

  it('names the peer of an overlay pair', () => {
    const r = row({ source: 'overlay', server: 'fd00::2', peer: 'anchorpeer' });
    expect(serviceDetail(scope([r]), Q, pairId(r))!.machines[0].peer).toBe(
      'anchorpeer',
    );
  });

  it('says whether the server accepts classical, with any client', () => {
    const accepts = (rows: InventoryFlowRow[]) =>
      serviceDetail(scope(rows), Q, pairId(rows[0]))!.acceptsClassical;

    expect(accepts([row()])).toBe(false);
    expect(accepts([row(), classical({ application: 'wget' })])).toBe(true);
    expect(
      accepts([row({ keyExchange: 'resumed', group: null, standing: null })]),
    ).toBeNull();
  });

  it('is nothing for an id not in scope', () => {
    expect(serviceDetail(scope([row()]), Q, 'f'.repeat(32))).toBeNull();
  });
});

describe('machinesView', () => {
  it('says which machines observe, which are silent, and how ready each is', () => {
    const rows = [
      row({ nodeId: A, flows: 2 }),
      classical({ nodeId: A, server: 'b', flows: 1 }),
      row({ nodeId: A, server: 'c', flows: 1 }),
    ];
    const last = new Date(NOW - 20 * DAY);
    const view = machinesView(
      scope(rows, {
        lastRecord: new Map([
          [A, rows[0].lastSeen],
          [B, last],
        ]),
      }),
      Q,
    );

    expect(view).toEqual([
      {
        nodeId: A,
        name: 'alpha',
        realmId: REALM,
        flows: true,
        state: 'observing',
        lastRecordAt: rows[0].lastSeen.toISOString(),
        records: 4,
        // Two of three, rounded down.
        safePct: 66,
      },
      {
        nodeId: B,
        name: 'bravo',
        realmId: REALM,
        flows: true,
        state: 'silent',
        lastRecordAt: last.toISOString(),
        records: 0,
        safePct: null,
      },
      {
        nodeId: C,
        name: 'charlie',
        realmId: REALM,
        flows: false,
        state: 'not-observing',
        lastRecordAt: null,
        records: 0,
        safePct: null,
      },
    ]);
  });

  it('takes what arrived over what was commissioned', () => {
    const [, , charlie] = machinesView(scope([row({ nodeId: C })]), Q);
    expect(charlie).toMatchObject({ flows: false, state: 'observing' });
  });

  it('is 100 only when every pair is safe', () => {
    const rows = [
      ...Array.from({ length: 999 }, (_, i) => row({ server: `s${i}` })),
      classical({ server: 'last' }),
    ];
    expect(machinesView(scope(rows), Q)[0].safePct).toBe(99);
  });

  it('excludes unencrypted pairs (risk none) from the safePct denominator', () => {
    const plain = (server: string) =>
      row({
        server,
        protocol: 'plaintext',
        keyExchange: 'none',
        group: null,
        standing: null,
        tlsVersion: null,
        cipher: null,
        clientOfferedPq: false,
        authentication: 'none',
      });
    // Only plaintext pairs: no cryptographic pairs to assess -> null.
    expect(machinesView(scope([plain('http-1')]), Q)[0].safePct).toBeNull();
    // One safe cryptographic pair alongside a plaintext pair -> 100%.
    expect(
      machinesView(scope([row({ server: 'tls-1' }), plain('http-1')]), Q)[0]
        .safePct,
    ).toBe(100);
  });
});
