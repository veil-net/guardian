import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { EndpointView } from '../../pki/pki.dto';
import { CATALOGUE } from '../catalogue';
import { EvidenceService } from './evidence.service';

describe('the evidence registry', () => {
  const none = {} as never;
  const registry = (configured: boolean) =>
    new EvidenceService(
      none,
      none,
      { configured } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      new ConfigService({}),
    );
  const service = registry(true);

  it('makes every item the catalogue names', () => {
    const items = service.items();
    expect(items.map((i) => i.id)).toEqual(CATALOGUE.evidence.map((e) => e.id));
    expect(items.every((i) => i.available)).toBe(true);
    // Keycloak's two records only once the guardian-audit client is set up.
    expect(
      registry(false)
        .items()
        .filter((i) => !i.available)
        .map((i) => i.id),
    ).toEqual(['sign-ins', 'keycloak-changes']);
    const producers = Object.keys(
      (service as unknown as { producers: object }).producers,
    ).sort();
    expect(producers).toEqual(CATALOGUE.evidence.map((e) => e.id).sort());
  });

  it("lists Keycloak's accounts once for every item of a pack that reads them", async () => {
    const person = {
      id: 'sub-1',
      username: 'k.lowe',
      firstName: 'Kai',
      lastName: 'Lowe',
      email: null,
      role: 'guardian-admin',
      enabled: true,
      pending: [],
      federated: false,
      protected: null,
      createdAt: null,
      lastSignInAt: null,
      lockedOut: null,
    };
    const list = jest.fn(() =>
      Promise.resolve({ mode: 'standalone', accounts: [person] }),
    );
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ groupBy: () => Promise.resolve([]) }),
        }),
      }),
    };
    const evidence = new EvidenceService(
      db as never,
      { list } as never,
      { configured: true } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      new ConfigService({}),
    );

    const reads = {};
    for (const id of ['people-roles', 'privileged-accounts']) {
      const { files } = await evidence.produce(id, { realmIds: [] }, reads);
      expect((files[0].body as Buffer).toString()).toContain('k.lowe');
    }
    expect(list).toHaveBeenCalledTimes(1);

    // An item made on its own lists them for itself.
    await evidence.produce('people-roles', { realmIds: [] });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('refuses an item there is no such thing as', async () => {
    await expect(
      service.produce('nothing', { realmIds: ['r'] }),
    ).rejects.toThrow('Evidence item nothing not found.');
  });

  it('refuses, as no such item, a name every object answers to', async () => {
    for (const id of [
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]) {
      await expect(service.produce(id, { realmIds: [] })).rejects.toThrow(
        NotFoundException,
      );
    }
  });

  it('says the profile and the marking every readiness report carries in the platform configuration', async () => {
    const platform = new EvidenceService(
      none,
      none,
      { configured: true } as never,
      none,
      none,
      none,
      none,
      { view: () => ({ channel: 'dev-latest' }) } as never,
      none,
      new ConfigService({
        guardian: {
          profile: 'uk-mod',
          reportMarking: 'OFFICIAL-SENSITIVE',
          consoleControl: true,
          nodeCredentialDays: 90,
          delegationDays: 180,
          apiUrl: 'https://guardian.example.gov',
        },
        accounts: { mode: 'standalone' },
      }),
    );

    const { files } = await platform.produce('platform-configuration', {
      realmIds: [],
    });
    expect(
      JSON.parse((files[0].body as Buffer).toString('utf8')),
    ).toMatchObject({
      profile: 'uk-mod',
      reportMarking: 'OFFICIAL-SENSITIVE',
    });
  });

  it('dates the certificate each endpoint served in the probes file, whoever issued it', async () => {
    const base = {
      serverName: null,
      origin: 'operator',
      addedAt: '2026-11-01T00:00:00.000Z',
      addedBy: 'mgr',
      served: null,
    } as const;
    const endpoints: EndpointView[] = [
      {
        ...base,
        id: 'a',
        host: 'guardian.test',
        port: 443,
        probedAt: '2026-11-10T06:00:00.000Z',
        outcome: 'holds',
        report: {
          version: 'TLS 1.3',
          cipher: 'TLS_AES_128_GCM_SHA256',
          group: 'X25519MLKEM768',
          groupClass: 'hybrid',
          signature: 'ECDSA P-256',
          chainValid: false,
          leafIssuer: 'CN=Guardian Internal CA,O=Guardian',
          leafNotBefore: '2026-11-01T00:00:00Z',
          leafNotAfter: '2027-02-01T00:00:00Z',
        },
      },
      {
        ...base,
        id: 'b',
        host: 'old.example.gov',
        port: 443,
        probedAt: '2026-11-10T06:00:00.000Z',
        outcome: 'holds',
        // Probed by a conflux before 1.1.0: no leaf to date.
        report: { version: 'TLS 1.3', groupClass: 'hybrid', chainValid: false },
      },
      {
        ...base,
        id: 'c',
        host: 'gone.example.gov',
        port: 8443,
        probedAt: '2026-11-10T06:00:00.000Z',
        outcome: 'unreachable',
        report: { problem: 'connection refused' },
      },
    ];
    const probes = new EvidenceService(
      none,
      none,
      { configured: true } as never,
      none,
      none,
      { list: () => Promise.resolve(endpoints) } as never,
      none,
      none,
      none,
      new ConfigService({}),
    );

    const { files } = await probes.produce('tls-probes', { realmIds: [] });
    const [header, ...rows] = (files[0].body as Buffer)
      .toString('utf8')
      .trimEnd()
      .split('\r\n')
      .map(cellsOf);
    expect(header.slice(-4)).toEqual([
      'served_serial',
      'leaf_issuer',
      'leaf_not_before',
      'leaf_not_after',
    ]);
    const cell = (row: string[], name: string) => row[header.indexOf(name)];
    expect(rows).toHaveLength(3);
    expect(cell(rows[0], 'leaf_issuer')).toBe(
      'CN=Guardian Internal CA,O=Guardian',
    );
    expect(cell(rows[0], 'leaf_not_before')).toBe('2026-11-01T00:00:00Z');
    expect(cell(rows[0], 'leaf_not_after')).toBe('2027-02-01T00:00:00Z');
    for (const row of rows.slice(1)) {
      expect(cell(row, 'leaf_issuer')).toBe('');
      expect(cell(row, 'leaf_not_after')).toBe('');
    }
  });

  /** An item's one file, as its header and its rows of cells. */
  const csvOf = async (evidence: EvidenceService, item: string) => {
    const { files } = await evidence.produce(item, { realmIds: [] });
    const [header, ...rows] = (files[0].body as Buffer)
      .toString('utf8')
      .trimEnd()
      .split('\r\n')
      .map(cellsOf);
    return {
      header,
      cell: (row: number, name: string) => rows[row][header.indexOf(name)],
    };
  };

  it('says what each node is in the node inventory, a phone beside a computer', async () => {
    const node = {
      name: 'gateway-2',
      role: 'member',
      kind: 'machine',
      status: 'active',
      address: '10.20.0.7',
      anchorId: 'anchor-a',
      ownerSubject: 'sub-mo',
      ownerUsername: 'mo',
      issuedBy: null,
      issuedAt: new Date('2026-11-01T00:00:00Z'),
      notAfter: new Date('2027-02-01T00:00:00Z'),
      lastRenewedAt: null,
      revokedBy: null,
      revokedAt: null,
    };
    const listed = [
      { node, realm: 'office' },
      { node: { ...node, name: 'phone-ana', kind: 'phone' }, realm: 'office' },
    ];
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({ orderBy: () => Promise.resolve(listed) }),
          }),
        }),
      }),
    };
    const evidence = new EvidenceService(
      db as never,
      none,
      { configured: true } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      new ConfigService({}),
    );

    const { header, cell } = await csvOf(evidence, 'machine-inventory');

    expect(header.slice(0, 5)).toEqual([
      'realm',
      'node',
      'role',
      'kind',
      'status',
    ]);
    // Each cell under its own heading: a column added to one and not the
    // other would shift every cell after it.
    expect([cell(0, 'node'), cell(0, 'kind'), cell(0, 'status')]).toEqual([
      'gateway-2',
      'machine',
      'active',
    ]);
    expect([cell(1, 'node'), cell(1, 'kind'), cell(1, 'anchor_id')]).toEqual([
      'phone-ana',
      'phone',
      'anchor-a',
    ]);
  });

  it('says in the coverage file which nodes export telemetry at all, and which observe', async () => {
    const machine = {
      nodeId: 'a',
      name: 'gateway-2',
      realmId: 'r',
      exports: true,
      flows: false,
      state: 'not-observing',
      lastRecordAt: null,
      records: 0,
      safePct: null,
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => Promise.resolve([{ id: 'r', name: 'field' }]),
          }),
        }),
      }),
    };
    const evidence = new EvidenceService(
      db as never,
      none,
      { configured: true } as never,
      {
        // A computer that observes nothing still sends its metrics; a phone
        // commissioned without the block sends nothing.
        machines: () =>
          Promise.resolve([
            machine,
            { ...machine, nodeId: 'b', name: 'phone-ana', exports: false },
          ]),
      } as never,
      none,
      none,
      none,
      none,
      none,
      new ConfigService({}),
    );

    const { header, cell } = await csvOf(evidence, 'monitoring-coverage');

    expect(header).toEqual([
      'realm',
      'node',
      'telemetry_export',
      'flows_on',
      'state',
      'last_record_at',
      'records_7d',
    ]);
    expect(
      [0, 1].map((row) => [
        cell(row, 'node'),
        cell(row, 'telemetry_export'),
        cell(row, 'flows_on'),
        cell(row, 'state'),
      ]),
    ).toEqual([
      ['gateway-2', 'true', 'false', 'not-observing'],
      ['phone-ana', 'false', 'false', 'not-observing'],
    ]);
  });
});

/** One CSV line's cells: a quoted cell may hold commas, as an issuer's DN does. */
function cellsOf(line: string): string[] {
  const cells: string[] = [];
  for (const m of line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)) {
    const raw = m[1];
    cells.push(
      raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw,
    );
    if (m[2] === '') break;
  }
  return cells;
}
