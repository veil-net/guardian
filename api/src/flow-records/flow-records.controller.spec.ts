import { type INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { RealmService } from '../realm/realm.service';
import {
  FlowQueryService,
  QueriesInFlightExceeded,
  QueryRateExceeded,
} from './flow-query.service';
import { FlowRecordsController } from './flow-records.controller';
import { principalFromHeaders } from '../testing/principal-header';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';
const MISSING = '0b6c1a5e-0000-4000-8000-0000000000cc';

/**
 * The routes over HTTP, with the real `RolesGuard` and the API's validation,
 * in front of a stand-in query service: the principal is whoever the
 * `x-roles` (a person) or `x-scopes` (the agent's service account) header
 * says, as `principalFromHeaders` reads it.
 */
describe('FlowRecordsController', () => {
  let app: INestApplication<App>;
  const queries = {
    search: jest.fn().mockResolvedValue({ records: [], next: null }),
    summarize: jest.fn().mockResolvedValue({ groups: [] }),
    compare: jest.fn().mockResolvedValue({ groups: [] }),
    get: jest.fn().mockResolvedValue({ id: '1' }),
    coverage: jest.fn().mockResolvedValue({ nodes: [] }),
  };
  const access = {
    // A realm outside the caller's scope is not there, as on every route.
    assertRealmAccess: jest.fn((realmId: string) =>
      realmId === OTHER
        ? Promise.reject(new NotFoundException('Realm not found.'))
        : Promise.resolve(),
    ),
  };
  // A realm that is not there at all: the only 404 for whoever sees every realm.
  const realms = {
    findOne: jest.fn((realmId: string) =>
      realmId === MISSING
        ? Promise.reject(new NotFoundException('Realm not found.'))
        : Promise.resolve({ id: realmId }),
    ),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FlowRecordsController],
      providers: [
        { provide: FlowQueryService, useValue: queries },
        { provide: RealmAccessService, useValue: access },
        { provide: RealmService, useValue: realms },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = module.createNestApplication();
    app.use(principalFromHeaders);
    app.useGlobalPipes(requestPipe());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const as = (role: string, header = 'x-roles') => {
    const agent = supertest(app.getHttpServer());
    return {
      post: (path: string) => agent.post(path).set(header, role),
      get: (path: string) => agent.get(path).set(header, role),
    };
  };
  const service = (scopes: string) => as(scopes, 'x-scopes');
  const base = `/realms/${REALM}/flow-records`;
  const COMPARE = {
    baselineFrom: '2026-12-06T00:00:00Z',
    baselineTo: '2026-12-13T00:00:00Z',
    groupBy: ['process', 'serverName'],
  };

  /** Every route of a realm's store, as a caller would ask it. */
  const routes = (
    who: ReturnType<typeof as>,
    realmId: string,
  ): Promise<{ status: number }>[] => {
    const at = `/realms/${realmId}/flow-records`;
    return [
      who.post(`${at}/search`).send({}),
      who.post(`${at}/summarize`).send({ groupBy: ['process'] }),
      who.post(`${at}/compare`).send(COMPARE),
      who.get(`${at}/42`),
      who.get(`${at}/coverage`),
    ].map((r) => r.then((res) => res));
  };

  it('serves search, summarize, compare, a record and coverage to an auditor, a manager and an admin', async () => {
    for (const role of [
      GuardianRole.Auditor,
      GuardianRole.Manager,
      GuardianRole.Admin,
    ]) {
      await as(role)
        .post(`${base}/search`)
        .send({ process: ['sshd'] })
        .expect(200);
      await as(role)
        .post(`${base}/summarize`)
        .send({ groupBy: ['process'] })
        .expect(200);
      await as(role)
        .post(`${base}/compare`)
        .send({
          baselineFrom: '2026-12-06T00:00:00Z',
          baselineTo: '2026-12-13T00:00:00Z',
          groupBy: ['process', 'serverName'],
        })
        .expect(200);
      await as(role).get(`${base}/42`).expect(200);
      await as(role).get(`${base}/coverage`).expect(200);
    }
    expect(queries.search).toHaveBeenCalledWith(
      REALM,
      expect.objectContaining({ subject: 'someone' }),
      expect.objectContaining({ process: ['sshd'] }),
    );
    expect(queries.get).toHaveBeenCalledWith(REALM, expect.anything(), 42);
    // Every route checks the realm is the caller's, as a viewer.
    expect(access.assertRealmAccess).toHaveBeenCalledTimes(15);
    for (const call of access.assertRealmAccess.mock.calls as unknown[][]) {
      expect(call).toEqual([REALM, expect.anything(), 'viewer']);
    }
  });

  it('serves a service account granted flow-records:read, and refuses one with telemetry alone', async () => {
    for (const res of await Promise.all(
      routes(service('flow-records:read'), REALM),
    )) {
      expect(res.status).toBe(200);
    }
    for (const res of await Promise.all(
      routes(service('telemetry:read'), REALM),
    )) {
      expect(res.status).toBe(403);
    }
  });

  it('lets a user query, the store holding them to their own nodes', async () => {
    await as(GuardianRole.User).post(`${base}/search`).send({}).expect(200);
    await as(GuardianRole.User).get(`${base}/coverage`).expect(200);
    expect(queries.search).toHaveBeenCalled();
  });

  it('answers another realm’s records, and a realm that is not there, as no realm at all, on every route', async () => {
    for (const realmId of [OTHER, MISSING]) {
      for (const res of await Promise.all(
        routes(as(GuardianRole.Admin), realmId),
      )) {
        expect(res.status).toBe(404);
      }
    }
    for (const query of Object.values(queries)) {
      expect(query).not.toHaveBeenCalled();
    }
  });

  it('says when a service account may query again, in the header a client backs off by', async () => {
    queries.search.mockRejectedValueOnce(new QueryRateExceeded(17));
    const refused = await service('flow-records:read')
      .post(`${base}/search`)
      .send({})
      .expect(429);
    expect(refused.headers['retry-after']).toBe('17');
    expect(JSON.stringify(refused.body)).toMatch(/60 queries a minute/);

    queries.summarize.mockRejectedValueOnce(
      new QueriesInFlightExceeded('account'),
    );
    const busy = await service('flow-records:read')
      .post(`${base}/summarize`)
      .send({ groupBy: ['process'] })
      .expect(429);
    expect(busy.headers['retry-after']).toBe('1');
    expect(JSON.stringify(busy.body)).toMatch(/4 flow queries at once/);
  });

  it('refuses a filter it does not know, and a value it cannot take, before querying', async () => {
    for (const body of [
      { processes: ['sshd'] },
      { clientAddress: '10.0.0.0/33' },
      { serverAddress: 'example.com' },
      { ports: [70_000] },
      { limit: 501 },
      { fields: ['password'] },
      { from: 'yesterday' },
      // ISO 8601 that no `Date` reads, and a zone Postgres's inet does not.
      { from: '2026-W50' },
      { to: '2026-347' },
      { from: '20261213T100000Z' },
      { clientAddress: 'fe80::1%eth0' },
      // Past a bigint.
      { minBytes: 1e300 },
      { minBytes: 9_223_372_036_854_775_808 },
      { nodes: ['not-a-uuid'] },
      // The realm is the path's: a query names none.
      { realmId: REALM },
    ]) {
      await as(GuardianRole.Admin)
        .post(`${base}/search`)
        .send(body)
        .expect(400);
    }
    for (const body of [
      { groupBy: [] },
      { groupBy: ['process', 'unit', 'user', 'peer'] },
      { groupBy: ['process'], bucket: '2h' },
      // Null is no bucket, and no default stands in for it.
      { groupBy: ['time'], bucket: null },
    ]) {
      await as(GuardianRole.Admin)
        .post(`${base}/summarize`)
        .send(body)
        .expect(400);
    }
    // A comparison groups by no time bucket: it asks what is new, not when.
    await as(GuardianRole.Admin)
      .post(`${base}/compare`)
      .send({
        baselineFrom: '2026-12-06T00:00:00Z',
        baselineTo: '2026-12-13T00:00:00Z',
        groupBy: ['time'],
      })
      .expect(400);
    await as(GuardianRole.Admin)
      .post(`${base}/compare`)
      .send({ ...COMPARE, baselineFrom: '2026-W49-1' })
      .expect(400);
    await as(GuardianRole.Admin).get(`${base}/not-a-number`).expect(400);
    // Past a bigint, and no record's.
    await as(GuardianRole.Admin)
      .get(`${base}/99999999999999999999`)
      .expect(400);
    await as(GuardianRole.Admin).get(`${base}/0`).expect(400);
    // A probe summary's or a refusal's id, as a kind search answers it, is no
    // flow record's.
    for (const id of ['probe:7', 'refusal:7']) {
      const res = await as(GuardianRole.Admin).get(`${base}/${id}`).expect(400);
      expect((res.body as { message: string }).message).toMatch(
        /^A flow record id is a whole number/,
      );
    }
    expect(queries.get).not.toHaveBeenCalled();
    expect(queries.search).not.toHaveBeenCalled();
    expect(queries.summarize).not.toHaveBeenCalled();
    expect(queries.compare).not.toHaveBeenCalled();
  });
});
