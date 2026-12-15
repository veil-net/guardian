import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { EndpointsService, judged } from './pki.endpoints';
import {
  CertToolRefused,
  type CertTool,
  type Probed,
  type ProbedLeaf,
} from './pki.tool';

/**
 * A round of probes, against a database that counts what it is asked: the
 * roots a served chain is verified against are read once for the round, not
 * once an endpoint, and every endpoint is probed against them.
 */
describe('a round of probes', () => {
  it('reads the roots once for every endpoint it probes', async () => {
    const ids = ['e-1', 'e-2', 'e-3'];
    const rowOf = (id: string) => ({
      id,
      host: `${id}.office.example.gov`,
      port: 443,
      serverName: '',
      servedSerial: null,
      outcome: null,
      report: null,
      origin: 'operator',
      addedAt: new Date('2030-01-01T00:00:00Z'),
      probedAt: null,
    });
    let rootReads = 0;
    const read = (rows: unknown[]) => ({
      where: () => ({
        orderBy: () => Promise.resolve(rows),
        then: (resolve: (rows: unknown[]) => void) => resolve(rows),
      }),
      orderBy: () => Promise.resolve(rows),
      then: (resolve: (rows: unknown[]) => void) => resolve(rows),
    });
    let asked = 0;
    const db = {
      select: (fields?: object) => ({
        from: (table: unknown) => {
          if (table === schema.certAuthorities) {
            rootReads += 1;
            return read([{ rootPem: 'ROOT' }]);
          }
          // The round's ids, then each endpoint's row by its id, in turn.
          if (fields) return read(ids.map((id) => ({ id })));
          return read([rowOf(ids[asked++ % ids.length])]);
        },
      }),
      update: () => ({
        set: () => ({
          where: () => ({ returning: () => Promise.resolve([rowOf('e-1')]) }),
        }),
      }),
      insert: () => ({ values: () => Promise.resolve() }),
    } as unknown as Database;
    const probe = jest.fn<Promise<never>, [string[]]>(() =>
      Promise.reject(new CertToolRefused('nothing answered')),
    );
    const tool = {
      unavailable: () => Promise.resolve(null),
      probe,
    } as unknown as CertTool;

    await new EndpointsService(db, tool).probeAll();

    expect(rootReads).toBe(1);
    // Each endpoint probed, each against the round's roots.
    expect(probe.mock.calls.map(([args]) => args[0]).sort()).toEqual(
      ids.map((id) => `${id}.office.example.gov:443`),
    );
    for (const [args] of probe.mock.calls)
      expect(args.slice(-2)).toEqual(['--ca', 'roots.pem']);
  });
});

/**
 * Whose endpoint each entry of the record is about, kept on the entry: a
 * manager's view of it reads that, not whoever watches the address now.
 */
describe('what the record says of an endpoint (R2D-1)', () => {
  const row = {
    id: 'e-1',
    host: 'intranet.office.example.gov',
    port: 443,
    serverName: '',
    addedBySubject: 'sub-mgr',
  };
  const ADMIN = { subject: 'sub-admin', username: 'root', sourceAddr: null };

  it('names who watched it, whoever removed it', async () => {
    const written: Record<string, unknown>[] = [];
    const db = {
      delete: () => ({
        where: () => ({ returning: () => Promise.resolve([row]) }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          written.push(v);
          return Promise.resolve();
        },
      }),
    } as unknown as Database;
    await new EndpointsService(db, {} as CertTool).unwatch('e-1', ADMIN);
    expect(written).toEqual([
      expect.objectContaining({
        action: 'endpoint-removed',
        actorSubject: 'sub-admin',
        details: {
          host: 'intranet.office.example.gov',
          port: 443,
          watchedBy: 'sub-mgr',
        },
      }),
    ]);
  });

  it('tells an admin only that the address is already watched (R2D-4)', async () => {
    const db = {
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({ returning: () => Promise.resolve([]) }),
        }),
      }),
      select: () => ({
        from: () => ({ where: () => Promise.resolve([{ by: 'sub-mgr' }]) }),
      }),
    } as unknown as Database;
    const svc = new EndpointsService(db, {} as CertTool);
    const dto = { host: row.host, port: 443 };
    await expect(svc.watch(dto, ADMIN, null)).rejects.toThrow(
      /^intranet\.office\.example\.gov:443 is already watched\.$/,
    );
    await expect(
      svc.watch(dto, { ...ADMIN, subject: 'sub-other' }, 'sub-other'),
    ).rejects.toThrow(/already watched by someone else/);
  });
});

/**
 * What a probe's answer keeps, without a server: `judged` alone, over answers
 * written as conflux writes them. pki.tool.spec.ts probes a real one.
 */
describe('a probe, judged', () => {
  const leaf: ProbedLeaf = {
    subject: 'CN=intranet.office.example.gov',
    issuer: 'CN=Northern Command Issuing CA,O=Example',
    serial: '5E:0B:1D:9A:44:C2:73:08:AA:19:E4:60:3F:7D:21:B6',
    notBefore: '2026-10-08T09:07:00Z',
    notAfter: '2026-12-07T09:12:00Z',
  };

  const probed = (over: Partial<Probed> = {}): Probed => ({
    address: 'intranet.office.example.gov:443',
    peer: '10.20.0.40:443',
    serverName: 'intranet.office.example.gov',
    version: 'TLS 1.3',
    cipher: 'TLS_AES_128_GCM_SHA256',
    group: 'X25519MLKEM768',
    groupClass: 'hybrid',
    signature: 'ML-DSA-65',
    signatureExact: true,
    signatureClass: 'pqc',
    chain: {
      valid: true,
      authentication: 'pqc',
      purpose: 'server',
      name: 'intranet.office.example.gov',
      at: '2026-11-09T09:42:00Z',
      chain: [
        {
          subject: leaf.subject,
          serial: leaf.serial,
          key: { algorithm: 'ML-DSA-65', class: 'pqc' },
          signature: 'ML-DSA-65',
          signatureClass: 'pqc',
          notAfter: leaf.notAfter,
        },
      ],
    },
    presentedClass: 'pqc',
    leaf,
    ...over,
  });

  const dated = {
    leafNotBefore: leaf.notBefore,
    leafNotAfter: leaf.notAfter,
    leafIssuer: leaf.issuer,
  };

  it('dates and names the leaf of a chain that verified, and names the certificate from here', () => {
    const { outcome, report } = judged(probed(), true);
    expect(outcome).toBe('holds');
    expect(report).toMatchObject({
      chainValid: true,
      authentication: 'pqc',
      leafSerial: leaf.serial,
      ...dated,
    });
  });

  it('dates and names the leaf of a chain that did not verify, and names no certificate from here', () => {
    const other: ProbedLeaf = {
      ...leaf,
      issuer: 'CN=Example Public RSA CA 2024,O=Example Trust Services,C=US',
    };
    const { outcome, report } = judged(
      probed({
        signature: 'RSA 2048',
        signatureClass: 'classical',
        presentedClass: 'classical',
        chain: {
          valid: false,
          problem: 'x509: certificate signed by unknown authority',
          purpose: 'server',
          at: '2026-11-09T09:42:00Z',
        },
        leaf: other,
      }),
      true,
    );
    expect(outcome).toBe('holds');
    expect(report.chainValid).toBe(false);
    expect(report.leafSerial).toBeUndefined();
    expect(report.authentication).toBeUndefined();
    expect(report).toMatchObject({
      leafNotBefore: other.notBefore,
      leafNotAfter: other.notAfter,
      leafIssuer: 'CN=Example Public RSA CA 2024,O=Example Trust Services,C=US',
    });
  });

  it('keeps no serial of a chain the system’s roots vouch for, only here’s, but dates it', () => {
    // With no authority here, no chain is one of this guardian's, whatever conflux checked it against.
    const { report } = judged(probed(), false);
    expect(report.chainValid).toBe(false);
    expect(report.leafSerial).toBeUndefined();
    expect(report).toMatchObject(dated);
  });

  it('dates the leaf of an endpoint that fails the requirement too', () => {
    const { outcome, report } = judged(
      probed({ group: 'P-384', groupClass: 'classical' }),
      true,
    );
    expect(outcome).toBe('fails');
    expect(report).toMatchObject({
      problem: 'classical key exchange: P-384',
      ...dated,
    });
  });

  it('dates nothing when conflux reported no leaf, as one before 1.1.0 does', () => {
    const old = probed();
    delete old.leaf;
    const { outcome, report } = judged(old, true);
    expect(outcome).toBe('holds');
    expect(report.leafSerial).toBe(leaf.serial);
    for (const field of ['leafNotBefore', 'leafNotAfter', 'leafIssuer'])
      expect(report).not.toHaveProperty(field);
  });

  it('keeps only why, for a handshake that never completed', () => {
    const { outcome, report } = judged(
      new CertToolRefused(
        'intranet.office.example.gov:443: dial tcp 10.20.0.40:443: connect: connection refused',
      ),
      true,
    );
    expect(outcome).toBe('unreachable');
    expect(report).toEqual({
      problem: 'dial tcp 10.20.0.40:443: connect: connection refused',
    });
  });
});
