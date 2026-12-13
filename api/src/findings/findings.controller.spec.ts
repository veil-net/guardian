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
import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';
const NODE = '6f1c2a5e-0000-4000-8000-000000000001';
const FINDING = '7a1c2a5e-0000-4000-8000-0000000000f1';

/**
 * The routes over HTTP, with the real `RolesGuard` and the API's validation,
 * in front of a stand-in service: the principal is whoever the `x-roles` and
 * `x-scopes` headers say, as `JwtAuthGuard` would have put it there.
 */
describe('FindingsController', () => {
  let app: INestApplication<App>;
  const service = {
    list: jest.fn().mockResolvedValue({ findings: [], next: null }),
    get: jest.fn().mockResolvedValue({ id: FINDING }),
    report: jest.fn().mockResolvedValue({ id: FINDING, outcome: 'created' }),
    update: jest.fn().mockResolvedValue({ id: FINDING }),
    setStatus: jest.fn().mockResolvedValue({ id: FINDING }),
    actionDone: jest.fn().mockResolvedValue({ id: FINDING }),
    summary: jest.fn().mockResolvedValue({ days: 30 }),
  };
  const access = {
    assertRealmAccess: jest.fn((realmId: string) =>
      realmId === OTHER
        ? Promise.reject(new NotFoundException('Realm not found.'))
        : Promise.resolve(),
    ),
  };
  const realms = { findOne: jest.fn().mockResolvedValue({ id: REALM }) };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FindingsController],
      providers: [
        { provide: FindingsService, useValue: service },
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
      const scopes = req.headers['x-scopes'];
      Object.assign(req, {
        user:
          scopes === undefined
            ? { subject: 'someone', roles }
            : {
                subject: 'service-account-guardian-sa-ai-agent',
                roles: ['guardian-service-account'],
                kind: 'service',
                scopes: String(scopes).split(','),
                realmScope: 'all',
              },
      });
      next();
    });
    app.useGlobalPipes(requestPipe());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => supertest(app.getHttpServer());
  const as = (role: string) => ({
    post: (path: string) => http().post(path).set('x-roles', role),
    get: (path: string) => http().get(path).set('x-roles', role),
  });
  const agent = (scopes: string) => ({
    post: (path: string) => http().post(path).set('x-scopes', scopes),
    get: (path: string) => http().get(path).set('x-scopes', scopes),
  });
  const base = `/realms/${REALM}/findings`;
  const REPORT = {
    key: 'scan-from-web1',
    title: 'Port scan from web1',
    summary: 'web1 reached 400 ports on db1 in a minute.',
    severity: 'high',
    category: 'scanning',
    confidence: 'medium',
    nodes: [NODE],
    records: ['41', 42],
    actions: [{ kind: 'block_node', node: NODE, reason: 'It is scanning.' }],
  };

  it('takes an agent’s report and update with findings:write, record ids as a search gives them', async () => {
    await agent('findings:write').post(base).send(REPORT).expect(201);
    expect(service.report).toHaveBeenCalledWith(
      REALM,
      expect.objectContaining({ kind: 'service' }),
      expect.objectContaining({ records: [41, 42], severity: 'high' }),
    );
    await agent('findings:write')
      .post(`${base}/${FINDING}/updates`)
      .send({ close: true, note: 'A scheduled backup.' })
      .expect(200);
    expect(access.assertRealmAccess).toHaveBeenCalledWith(
      REALM,
      expect.anything(),
      'operator',
    );
  });

  it('refuses an agent without findings:write, and a report out of bounds', async () => {
    await agent('findings:read').post(base).send(REPORT).expect(403);
    await agent('findings:write')
      .post(base)
      .send({ ...REPORT, severity: 'urgent' })
      .expect(400);
    await agent('findings:write')
      .post(base)
      .send({ ...REPORT, summary: 'x'.repeat(4001) })
      .expect(400);
    await agent('findings:write')
      .post(base)
      .send({
        ...REPORT,
        records: Array.from({ length: 201 }, (_, i) => i + 1),
      })
      .expect(400);
    await agent('findings:write')
      .post(base)
      .send({ ...REPORT, act: 'now' })
      .expect(400);
    expect(service.report).not.toHaveBeenCalled();
  });

  it('lets a manager and an admin decide, as operators of the realm', async () => {
    for (const role of [GuardianRole.Manager, GuardianRole.Admin]) {
      await as(role)
        .post(`${base}/${FINDING}/status`)
        .send({ status: 'acknowledged' })
        .expect(200);
      await as(role).post(`${base}/${FINDING}/actions/0/done`).expect(200);
    }
    expect(service.actionDone).toHaveBeenCalledWith(
      REALM,
      expect.anything(),
      FINDING,
      0,
    );
  });

  it('lets an auditor read findings but decide nothing', async () => {
    await as(GuardianRole.Auditor)
      .get('/findings?status=open,acknowledged')
      .expect(200);
    expect(service.list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: ['open', 'acknowledged'] }),
    );
    await as(GuardianRole.Auditor).get(`${base}/${FINDING}`).expect(200);
    await as(GuardianRole.Auditor)
      .post(`${base}/${FINDING}/status`)
      .send({ status: 'resolved' })
      .expect(403);
  });

  it('sums findings for one who reads them, the window bounded', async () => {
    await as(GuardianRole.Auditor)
      .get('/findings/summary?days=7&from=2026-12-07T00:00:00.000Z')
      .expect(200);
    expect(service.summary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ days: 7, from: '2026-12-07T00:00:00.000Z' }),
    );
    await as(GuardianRole.Auditor).get('/findings/summary?days=91').expect(400);
    await as(GuardianRole.User).get('/findings/summary').expect(403);
  });

  it('shows a user no findings', async () => {
    await as(GuardianRole.User).get('/findings').expect(403);
    await as(GuardianRole.User).get(`${base}/${FINDING}`).expect(403);
    expect(service.list).not.toHaveBeenCalled();
  });

  it('answers 404 for a realm outside the caller’s scope', async () => {
    await as(GuardianRole.Manager)
      .get(`/realms/${OTHER}/findings/${FINDING}`)
      .expect(404);
    expect(service.get).not.toHaveBeenCalled();
  });
});
