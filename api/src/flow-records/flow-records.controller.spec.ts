import { type INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { RealmService } from '../realm/realm.service';
import { FlowQueryService } from './flow-query.service';
import { FlowRecordsController } from './flow-records.controller';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';

/**
 * The routes over HTTP, with the real `RolesGuard` and the API's validation,
 * in front of a stand-in query service: the principal is whoever the
 * `x-roles` header says, as `JwtAuthGuard` would have put it there.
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
  const realms = { findOne: jest.fn().mockResolvedValue({ id: REALM }) };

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
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const roles = String(req.headers['x-roles'] ?? '')
        .split(',')
        .filter(Boolean);
      Object.assign(req, { user: { subject: 'someone', roles } });
      next();
    });
    app.useGlobalPipes(requestPipe());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const as = (role: string) => {
    const agent = supertest(app.getHttpServer());
    return {
      post: (path: string) => agent.post(path).set('x-roles', role),
      get: (path: string) => agent.get(path).set('x-roles', role),
    };
  };
  const base = `/realms/${REALM}/flow-records`;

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
    expect(access.assertRealmAccess).toHaveBeenCalledWith(
      REALM,
      expect.anything(),
      'viewer',
    );
  });

  it('refuses a user, who sees no flow records', async () => {
    await as(GuardianRole.User).post(`${base}/search`).send({}).expect(403);
    await as(GuardianRole.User).get(`${base}/coverage`).expect(403);
    expect(queries.search).not.toHaveBeenCalled();
  });

  it('answers another realm’s records as no realm at all', async () => {
    await as(GuardianRole.Manager)
      .post(`/realms/${OTHER}/flow-records/search`)
      .send({})
      .expect(404);
    expect(queries.search).not.toHaveBeenCalled();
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
      { nodes: ['not-a-uuid'] },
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
    await as(GuardianRole.Admin).get(`${base}/not-a-number`).expect(400);
    expect(queries.search).not.toHaveBeenCalled();
    expect(queries.summarize).not.toHaveBeenCalled();
    expect(queries.compare).not.toHaveBeenCalled();
  });
});
