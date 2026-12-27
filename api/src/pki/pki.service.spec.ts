import { BadRequestException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { AnchorBinary } from '../anchor/anchor.binary';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { certificatesCsv } from './pki.controller';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { IssueDto, WatchEndpointDto, type CertificateView } from './pki.dto';
import { EndpointsService } from './pki.endpoints';
import {
  algorithmOf,
  commonNameOf,
  crlDue,
  csrOverrideArgs,
  endpointEventSeen,
  escapeDn,
  EXPIRING_MS,
  issuerName,
  PkiService,
  slugOf,
  statusOf,
  typedName,
  watchable,
} from './pki.service';
import type { CertTool } from './pki.tool';
import { pgStandIn } from '../testing/pg-stand-in';

/**
 * What a revocation answers: the certificate as the table lists it, read
 * alone rather than picked out of every certificate.
 */
describe('a revocation’s answer', () => {
  it('reads the one certificate, its issuer, successor and endpoints', async () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const row = {
      serial: '0a',
      authorityId: 'ca-1',
      commonName: 'intranet.office.example.gov',
      subject: 'CN=intranet.office.example.gov',
      names: ['intranet.office.example.gov'],
      profile: 'server',
      keyAlgorithm: 'ML-DSA-65',
      keyClass: 'pqc',
      signature: 'ML-DSA-65',
      authentication: 'pqc',
      notBefore: at,
      notAfter: new Date('2031-01-01T00:00:00Z'),
      revokedAt: at,
      revocationReason: 'superseded',
      keyOrigin: 'request',
      issuedAt: at,
      issuedBySubject: 'sub-mgr',
      issuedByUsername: 'mo',
      replaces: null,
      pem: '',
    };
    const endpoint = {
      id: 'e-1',
      host: 'intranet.office.example.gov',
      port: 443,
      serverName: '',
      servedSerial: '0a',
    };
    // The row as revoke first reads it, then as it reads it back.
    const reads = [{ ...row, revokedAt: null, revocationReason: null }, row];
    const db = {
      select: (fields?: object) => ({
        from: (table: unknown) => ({
          where: () => {
            const rows =
              table === schema.certificates
                ? fields
                  ? [{ serial: '0b' }]
                  : [reads.shift() ?? row]
                : table === schema.certAuthorities
                  ? [{ id: 'ca-1', name: 'Lab', intermediate: true }]
                  : [endpoint];
            const result = Promise.resolve(rows);
            return Object.assign(result, {
              orderBy: () => ({ limit: () => result }),
            });
          },
        }),
      }),
    } as unknown as Database;
    const pki = new PkiService(
      db,
      {} as SealService,
      {} as CertTool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
    jest
      .spyOn(
        pki as unknown as { withAuthority: () => Promise<void> },
        'withAuthority',
      )
      .mockResolvedValue(undefined);
    const every = jest.spyOn(pki, 'certificates');

    const view = await pki.revoke('0a', 'superseded', {
      subject: 'sub-admin',
      username: 'ada',
      sourceAddr: null,
    });

    expect(every).not.toHaveBeenCalled();
    expect(view).toMatchObject({
      serial: '0a',
      issuer: 'Lab Issuing CA',
      status: 'revoked',
      replacedBy: '0b',
      servedOn: [
        {
          id: 'e-1',
          host: 'intranet.office.example.gov',
          port: 443,
          serverName: null,
        },
      ],
    });
  });
});

/**
 * A manager's certificate shows only what they made: the endpoints they
 * watch serving it, a successor they issued, and of its record nothing
 * another person's endpoint said.
 */
describe('a certificate, as its manager sees it (S13)', () => {
  it('leaves out another person’s endpoint and successor', async () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const row = {
      serial: '0a',
      authorityId: 'ca-1',
      commonName: 'intranet.office.example.gov',
      subject: 'CN=intranet.office.example.gov',
      names: ['intranet.office.example.gov'],
      profile: 'server',
      keyAlgorithm: 'ML-DSA-65',
      keyClass: 'pqc',
      signature: 'ML-DSA-65',
      authentication: 'pqc',
      notBefore: at,
      notAfter: new Date('2031-01-01T00:00:00Z'),
      revokedAt: at,
      revocationReason: 'superseded',
      keyOrigin: 'request',
      issuedAt: at,
      issuedBySubject: 'sub-mgr',
      issuedByUsername: 'mo',
      replaces: null,
      pem: '',
    };
    const endpoint = (id: string, by: string) => ({
      id,
      host: `${id}.example.gov`,
      port: 443,
      serverName: '',
      servedSerial: '0a',
      addedBySubject: by,
    });
    const reads = [{ ...row, revokedAt: null, revocationReason: null }, row];
    const dialect = new PgDialect();
    const allEndpoints = [
      endpoint('mine', 'sub-mgr'),
      endpoint('theirs', 'sub-admin'),
    ];
    const allSuccessors = [{ serial: '0b', by: 'sub-admin' }];
    const db = {
      select: (fields?: object) => ({
        from: (table: unknown) => ({
          where: (cond: Parameters<typeof dialect.sqlToQuery>[0]) => {
            const params = dialect.sqlToQuery(cond).params;
            const rows =
              table === schema.certificates
                ? fields
                  ? allSuccessors.filter((s) =>
                      params.length > 1 ? params.includes(s.by) : true,
                    )
                  : [reads.shift() ?? row]
                : table === schema.certAuthorities
                  ? [{ id: 'ca-1', name: 'Lab', intermediate: true }]
                  : allEndpoints.filter((e) =>
                      params.length > 1
                        ? params.includes(e.addedBySubject)
                        : true,
                    );
            const result = Promise.resolve(rows);
            return Object.assign(result, {
              orderBy: () => ({ limit: () => result }),
            });
          },
        }),
      }),
    } as unknown as Database;
    const pki = new PkiService(
      db,
      {} as SealService,
      {} as CertTool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
    jest
      .spyOn(
        pki as unknown as { withAuthority: () => Promise<void> },
        'withAuthority',
      )
      .mockResolvedValue(undefined);
    const actor = { subject: 'sub-mgr', username: 'mo', sourceAddr: null };
    const view = await pki.revoke('0a', 'superseded', actor, 'sub-mgr');
    expect(view.replacedBy).toBeNull();
    expect(view.servedOn.map((e) => e.id)).toEqual(['mine']);
  });

  it('keeps of its record only what their own endpoints said', () => {
    const probe = (watchedBy: string, actorSubject: string | null = null) => ({
      action: 'served' as const,
      actorSubject,
      details: { host: 'intranet.example.gov', port: 443, watchedBy },
    });
    expect(endpointEventSeen(probe('sub-mgr'), 'sub-mgr')).toBe(true);
    // The same address, watched by someone else at the time (R2D-1).
    expect(endpointEventSeen(probe('sub-admin'), 'sub-mgr')).toBe(false);
    expect(
      endpointEventSeen(
        { action: 'revoked', actorSubject: 'sub-admin', details: {} },
        'sub-mgr',
      ),
    ).toBe(true);
    expect(endpointEventSeen(probe('sub-admin'), null)).toBe(true);
  });
});

/**
 * The daily lists and the probes run on timers, which nothing awaits: a look
 * that fails -- the database restarting -- is logged and tried at the next,
 * never left a rejection nothing handles, which ends the process.
 */
describe('the certificate service’s timers, against a database that fails', () => {
  // Jest fails a test that leaves a rejection unhandled, as Node ends a
  // process that does.
  beforeEach(() => jest.useFakeTimers());

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** Every read fails when it is awaited, with or without a `where`. */
  const down = () => {
    const failed = () =>
      Promise.reject(new Error('the database is restarting'));
    const read = {
      where: failed,
      then: (resolve: () => void, reject: (e: unknown) => void) =>
        failed().then(resolve, reject),
    };
    return { select: () => ({ from: () => read }) } as unknown as Database;
  };
  const tool = {
    unavailable: () => Promise.resolve(null),
  } as unknown as CertTool;

  it('logs a look for the lists or the endpoints due that failed', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const db = down();
    const endpoints = new EndpointsService(db, tool);
    const pki = new PkiService(
      db,
      {} as SealService,
      tool,
      {} as ConfigService,
      {} as AnchorBinary,
      endpoints,
    );

    pki.onApplicationBootstrap();
    endpoints.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    await pki.onApplicationShutdown();
    await endpoints.onApplicationShutdown();
    jest.useRealTimers();
    await new Promise((resolve) => setImmediate(resolve));

    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/revocation lists due.*the database is restarting/),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/endpoints due.*the database is restarting/),
    );
  });
});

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

/**
 * Whether the caller may renew or revoke a certificate, judged as the writer (R2D-3): either signs
 * with its authority's key, which is its maker's, so a manager may only for a
 * certificate of an authority they made; an admin for any.
 */
describe('a certificate’s renew and revoke, as its writer may', () => {
  const at = new Date('2030-01-01T00:00:00Z');
  const cert = (serial: string, authorityId: string, by = 'sub-mgr') => ({
    serial,
    authorityId,
    commonName: `${serial}.example.gov`,
    subject: `CN=${serial}.example.gov`,
    names: [],
    profile: 'server',
    notBefore: at,
    notAfter: new Date('2031-01-01T00:00:00Z'),
    revokedAt: null,
    issuedAt: at,
    issuedBySubject: by,
    replaces: null,
  });
  const pki = () =>
    new PkiService(
      {
        select: () => ({
          from: (table: unknown) => {
            const rows =
              table === schema.certificates
                ? [
                    cert('0a', 'ca-mine'),
                    cert('0b', 'ca-theirs'),
                    cert('0c', 'ca-mine', 'sub-other'),
                  ]
                : table === schema.certAuthorities
                  ? [
                      {
                        id: 'ca-mine',
                        name: 'Mine',
                        intermediate: true,
                        by: 'sub-mgr',
                      },
                      {
                        id: 'ca-theirs',
                        name: 'Theirs',
                        intermediate: true,
                        by: 'sub-admin',
                      },
                    ]
                  : [];
            const done = Promise.resolve(rows);
            return Object.assign(done, {
              where: () =>
                Object.assign(Promise.resolve(rows), { orderBy: () => done }),
            });
          },
        }),
      } as unknown as Database,
      {} as SealService,
      {} as CertTool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );

  it('says a manager may change only one of an authority they made, and an admin any', async () => {
    const mine = await pki().certificates('sub-mgr');
    expect(
      mine.filter((c) => c.serial !== '0c').map((c) => [c.serial, c.mayChange]),
    ).toEqual([
      ['0a', true],
      ['0b', false],
    ]);
    const all = await pki().certificates(null);
    expect(all.every((c) => c.mayChange)).toBe(true);
  });

  it('says a manager who reads everyone’s, an auditor too, may change only what they issued from an authority they made (B-1)', async () => {
    const all = await pki().certificates(null, 'sub-mgr');
    expect(all.map((c) => [c.serial, c.mayChange])).toEqual([
      ['0a', true],
      ['0b', false],
      ['0c', false],
    ]);
  });
});

/**
 * A manager's record (R2D-2): what they did, what their authorities and the
 * certificates they issued saw, and what the endpoints they watched said,
 * read from each entry rather than from whoever watches the address now.
 */
describe('a manager’s record of certificates', () => {
  const pg = pgStandIn();
  const pki = () =>
    new PkiService(
      drizzle({ client: pg.client, schema } as never) as unknown as Database,
      {} as SealService,
      {} as CertTool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
  const range = {
    from: new Date('2030-01-01T00:00:00Z'),
    to: new Date('2030-01-02T00:00:00Z'),
    limit: 50,
  };
  beforeEach(() => pg.reset());

  it('reads an endpoint’s entries by who watched it then (R2D-1)', async () => {
    await pki().events(range, 'sub-mgr');
    const [read] = pg.statements;
    expect(read.text).toMatch(/"pki_events"."details"->>'watchedBy' = \$\d+/);
    expect(read.text).not.toMatch(/"cert_endpoints"/);
    expect(read.text).toMatch(/"pki_events"."actor_subject" = \$\d+/);
    expect(read.text).toMatch(
      /"cert_authorities"."created_by_subject" = \$\d+/,
    );
    expect(read.text).toMatch(/"certificates"."issued_by_subject" = \$\d+/);
    expect(read.values.filter((v) => v === 'sub-mgr')).toHaveLength(4);
  });

  it('reads everyone’s for an admin or an auditor', async () => {
    await pki().events(range, null);
    const [read] = pg.statements;
    expect(read.text).not.toMatch(
      /watchedBy|created_by_subject|issued_by_subject/,
    );
  });
});

describe('csrOverrideArgs', () => {
  it('omits --subject and --san when unchanged from the CSR, preserving OID subjects and non-DNS/IP SANs', () => {
    const csr = {
      subject: 'CN=app.example.gov,1.2.840.113549.1.9.1=ops@example.gov',
      dnsNames: ['app.example.gov'],
      ipAddresses: ['10.0.0.5'],
    };
    expect(
      csrOverrideArgs(
        { subject: csr.subject, commonName: 'app.example.gov' },
        csr,
        ['DNS:app.example.gov', 'IP:10.0.0.5'],
      ),
    ).toEqual([]);
  });

  it('emits --subject and --san when overridden relative to the CSR', () => {
    const csr = {
      subject: 'CN=old.example.gov',
      dnsNames: ['old.example.gov'],
      ipAddresses: [],
    };
    expect(
      csrOverrideArgs({ commonName: 'new.example.gov' }, csr, [
        'DNS:new.example.gov',
      ]),
    ).toEqual([
      '--subject',
      'CN=new.example.gov',
      '--san',
      'DNS:new.example.gov',
    ]);
    expect(
      csrOverrideArgs({ subject: 'CN=override.example.gov,O=Ops' }, csr, [
        'DNS:old.example.gov',
      ]),
    ).toEqual(['--subject', 'CN=override.example.gov,O=Ops']);
  });

  it('refuses names: [] when the CSR carries SANs, while accepting names: [] on a CSR with no SANs', () => {
    const csrWithSans = {
      subject: 'CN=app.example.gov',
      dnsNames: ['app.example.gov'],
      ipAddresses: [],
    };
    expect(() => csrOverrideArgs({}, csrWithSans, [])).toThrow(
      new BadRequestException(
        'Cannot clear a certificate request’s subject alternative names; provide at least one name or omit names.',
      ),
    );

    const csrWithoutSans = {
      subject: 'CN=client-1',
      dnsNames: [],
      ipAddresses: [],
    };
    expect(csrOverrideArgs({}, csrWithoutSans, [])).toEqual([]);
  });
});

describe('PKI regressions: replacedBy, republishDue stopping, slug retry, and DTO validation', () => {
  it('picks the newest issuedAt for replacedBy in certificates() even when an earlier replacement has a later notAfter', async () => {
    const authId = '11111111-1111-4111-8111-111111111111';
    const baseCert = {
      authorityId: authId,
      commonName: 'svc.example.gov',
      subject: 'CN=svc.example.gov',
      names: ['svc.example.gov'],
      profile: 'server' as const,
      keyAlgorithm: 'ML-DSA-65',
      keyClass: 'pqc' as const,
      signature: 'ML-DSA-65',
      authentication: 'pqc' as const,
      notBefore: new Date('2026-01-01T00:00:00Z'),
      revokedAt: null,
      revocationReason: null,
      keyOrigin: 'generated' as const,
      issuedBySubject: 'sub-1',
      issuedByUsername: 'alice',
      pem: 'PEM',
    };
    // Returned ordered by notAfter asc (matching SQL):
    // - original expires 2026-06-01
    // - NEWER replacement (issued May 1) has shorter lifetime -> expires 2026-07-01 (comes BEFORE older replacement!)
    // - OLDER replacement (issued Apr 1) has longer lifetime -> expires 2026-09-01 (comes LAST!)
    const certRows = [
      {
        ...baseCert,
        serial: '01',
        replaces: null,
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        notAfter: new Date('2026-06-01T00:00:00Z'),
      },
      {
        ...baseCert,
        serial: '03-newer',
        replaces: '01',
        issuedAt: new Date('2026-05-01T00:00:00Z'),
        notAfter: new Date('2026-07-01T00:00:00Z'),
      },
      {
        ...baseCert,
        serial: '02-older',
        replaces: '01',
        issuedAt: new Date('2026-04-01T00:00:00Z'),
        notAfter: new Date('2026-09-01T00:00:00Z'),
      },
    ];
    let selectIdx = 0;
    const db = {
      select: () => ({
        from: () => {
          const idx = ++selectIdx;
          if (idx === 1) {
            return {
              where: () => ({
                orderBy: () => Promise.resolve(certRows),
              }),
            };
          }
          if (idx === 2) {
            return Promise.resolve([
              {
                id: authId,
                name: 'Ops',
                intermediate: false,
                by: 'sub-1',
              },
            ]);
          }
          return { where: () => Promise.resolve([]) };
        },
      }),
    } as unknown as Database;

    const svc = new PkiService(
      db,
      {} as SealService,
      {} as CertTool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
    const list = await svc.certificates();
    expect(list.find((c) => c.serial === '01')?.replacedBy).toBe('03-newer');
  });

  it('stops republishDue() loop immediately when onApplicationShutdown sets stopping', async () => {
    const past = new Date(Date.now() - 86_400_000);
    const dueRows = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'CA One',
        crlPublishedAt: past,
        crlNextUpdate: past,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'CA Two',
        crlPublishedAt: past,
        crlNextUpdate: past,
      },
    ];
    const db = {
      select: () => ({
        from: () => Promise.resolve(dueRows),
      }),
    } as unknown as Database;
    const tool = {
      unavailable: jest.fn(() => Promise.resolve(null)),
    } as unknown as CertTool;
    const svc = new PkiService(
      db,
      {} as SealService,
      tool,
      {} as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
    const published: string[] = [];
    jest.spyOn(svc, 'publishCrl').mockImplementation(async (id: string) => {
      published.push(id);
      await svc.onApplicationShutdown();
      return {} as never;
    });

    await svc.republishDue();
    expect(published).toEqual(['11111111-1111-4111-8111-111111111111']);
  });

  it('retries freeSlug on cert_authorities_slug_unique 23505 instead of failing with duplicate name', async () => {
    const takenSlugs = new Set<string>();
    let insertAttempt = 0;
    const fakeRow = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Ops CA',
      slug: 'ops-ca-2',
      organization: null,
      purpose: null,
      intermediate: false,
      leafDays: 90,
      crlDays: 7,
      tiers: [],
      crlNumber: 1,
      crlPublishedAt: new Date(),
      crlNextUpdate: new Date(Date.now() + 7 * 86_400_000),
      createdAt: new Date(),
      createdBySubject: 'sub-1',
      createdByUsername: 'alice',
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        insertAttempt++;
        const tx = {
          insert: () => ({
            values: (vals: { slug?: string }) => ({
              returning: () => {
                if (insertAttempt === 1) {
                  takenSlugs.add(vals.slug ?? 'ops-ca');
                  const pgErr = Object.assign(new Error('duplicate slug'), {
                    code: '23505',
                    constraint: 'cert_authorities_slug_unique',
                  });
                  return Promise.reject(pgErr);
                }
                return Promise.resolve([{ ...fakeRow, slug: vals.slug }]);
              },
            }),
          }),
        };
        return fn(tx);
      },
    } as unknown as Database;

    const svc = new PkiService(
      db,
      {
        seal: () => ({ v: 1, iv: 'a', tag: 'b', ct: 'c' }),
      } as unknown as SealService,
      {
        unavailable: () => Promise.resolve(null),
        run: jest.fn().mockResolvedValue(''),
      } as unknown as CertTool,
      {
        getOrThrow: () => 'https://guardian.example',
      } as unknown as ConfigService,
      {} as AnchorBinary,
      {} as EndpointsService,
    );
    jest
      .spyOn(
        svc as unknown as { freeSlug: (n: string) => Promise<string> },
        'freeSlug',
      )
      .mockImplementation(() =>
        Promise.resolve(takenSlugs.has('ops-ca') ? 'ops-ca-2' : 'ops-ca'),
      );
    jest
      .spyOn(
        svc as unknown as {
          refusals: (
            _m: unknown,
            fn: () => Promise<unknown>,
          ) => Promise<unknown>;
        },
        'refusals',
      )
      .mockResolvedValue({
        files: {
          rootPem: 'ROOT',
          rootKey: 'KEY',
          intermediatePem: null,
          intermediateKey: null,
          settings: '{}',
          indexJson: '[]',
          crlPem: 'CRL',
          rootCrlPem: null,
        },
        tiers: [],
        crl: {
          number: 1,
          publishedAt: new Date(),
          nextUpdate: new Date(Date.now() + 7 * 86_400_000),
        },
      });
    jest
      .spyOn(
        svc as unknown as { authorityView: (r: unknown) => unknown },
        'authorityView',
      )
      .mockImplementation((r) => r);

    const view = (await svc.createAuthority(
      { name: 'Ops CA', intermediate: false, leafDays: 90, crlDays: 7 },
      { subject: 'sub-1', username: 'alice', sourceAddr: null },
    )) as unknown as { slug: string };
    expect(insertAttempt).toBe(2);
    expect(view.slug).toBe('ops-ca-2');
  });

  it('accepts empty IssueDto.names for client and CN server issuance and validates IP literals via isIP (rejecting ports, zone IDs, and malformed IPs)', async () => {
    const baseIssue = {
      authorityId: '11111111-1111-4111-8111-111111111111',
      algorithm: 'ml-dsa-65',
      passphrase: 'long-enough-passphrase',
      commonName: 'svc.example.gov',
      profile: 'server',
    };

    // names: [] must be accepted for client certs and server certs relying on CN
    const emptyServerNames = plainToInstance(IssueDto, {
      ...baseIssue,
      names: [],
    });
    expect(await validate(emptyServerNames)).toHaveLength(0);

    const emptyClientNames = plainToInstance(IssueDto, {
      ...baseIssue,
      commonName: 'alice@example.gov',
      profile: 'client',
      names: [],
    });
    expect(await validate(emptyClientNames)).toHaveLength(0);

    // Malformed IPs / ports / zone IDs must be rejected on IssueDto.names and WatchEndpointDto
    for (const bad of [
      '1.2.3.4:443',
      ':::',
      'fe80::1%eth0',
      '999.999.999.999',
      '1.2.3',
    ]) {
      const badIssue = plainToInstance(IssueDto, {
        ...baseIssue,
        names: [bad],
      });
      expect((await validate(badIssue)).length).toBeGreaterThan(0);

      const badHost = plainToInstance(WatchEndpointDto, {
        host: bad,
        port: 443,
      });
      expect((await validate(badHost)).length).toBeGreaterThan(0);

      const badSni = plainToInstance(WatchEndpointDto, {
        host: 'example.gov',
        port: 443,
        serverName: bad,
      });
      expect((await validate(badSni)).length).toBeGreaterThan(0);
    }

    // Valid DNS, wildcard DNS (IssueDto only), IPv4, IPv6 must pass
    const validIssue = plainToInstance(IssueDto, {
      ...baseIssue,
      names: ['svc.example.gov', '*.example.gov', '192.0.2.1', '2001:db8::1'],
    });
    expect(await validate(validIssue)).toHaveLength(0);

    for (const good of ['svc.example.gov', '192.0.2.1', '2001:db8::1']) {
      const ok = plainToInstance(WatchEndpointDto, { host: good, port: 443 });
      expect(await validate(ok)).toHaveLength(0);
    }
  });
});
