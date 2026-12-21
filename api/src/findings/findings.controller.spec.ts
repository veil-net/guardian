import {
  ForbiddenException,
  type INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { RealmService } from '../realm/realm.service';
import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';
import { principalFromHeaders } from '../testing/principal-header';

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
    list: jest.fn().mockResolvedValue({ items: [], next: null }),
    get: jest.fn().mockResolvedValue({ id: FINDING }),
    report: jest.fn().mockResolvedValue({ id: FINDING, outcome: 'created' }),
    update: jest.fn().mockResolvedValue({ id: FINDING }),
    setStatus: jest.fn().mockResolvedValue({ id: FINDING }),
    actionDone: jest.fn().mockResolvedValue({ id: FINDING }),
    summary: jest.fn().mockResolvedValue({ days: 30 }),
  };
  /** A caller whose `x-access` says `viewer` may read the realm, not operate it. */
  const access = {
    assertRealmAccess: jest.fn(
      (realmId: string, user: { access?: string }, level: string) =>
        realmId === OTHER
          ? Promise.reject(new NotFoundException('Realm not found.'))
          : user.access === 'viewer' && level === 'operator'
            ? Promise.reject(new ForbiddenException('Viewer access only.'))
            : Promise.resolve(),
    ),
  };
  const realms = { findActive: jest.fn().mockResolvedValue({ id: REALM }) };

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
    app.use(principalFromHeaders);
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
    // A probe summary's or a refusal's id is no flow record's: a finding
    // cites those by saving the query.
    for (const id of ['probe:7', 'refusal:7']) {
      await agent('findings:write')
        .post(base)
        .send({ ...REPORT, records: [id] })
        .expect(400);
    }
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
    // The reader's zone, by its IANA name, and nothing else.
    for (const tz of ['Mars/Olympus', 'Europe/London;drop', '%2B05:00']) {
      await as(GuardianRole.Auditor)
        .get(`/findings/summary?tz=${tz}`)
        .expect(400);
    }
    await as(GuardianRole.Auditor)
      .get('/findings/summary?tz=Europe/London')
      .expect(200);
    expect(service.summary).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ tz: 'Europe/London' }),
    );
    await as(GuardianRole.User).get('/findings/summary').expect(200);
  });

  it('holds each route to its level of the realm: a viewer reads, an operator decides', async () => {
    const viewer = (req: supertest.Test) =>
      req.set('x-roles', GuardianRole.Manager).set('x-access', 'viewer');
    const levelOf = () => access.assertRealmAccess.mock.calls.at(-1)?.[2];

    await viewer(http().get(`${base}/${FINDING}`)).expect(200);
    expect(levelOf()).toBe('viewer');
    await viewer(http().post(`${base}/${FINDING}/status`))
      .send({ status: 'not-a-threat' })
      .expect(403);
    expect(levelOf()).toBe('operator');
    await viewer(http().post(`${base}/${FINDING}/actions/0/done`)).expect(403);
    expect(levelOf()).toBe('operator');
    expect(service.setStatus).not.toHaveBeenCalled();
    expect(service.actionDone).not.toHaveBeenCalled();
  });

  it('looks the realm up only for a report, which needs it to exist; the finding’s own read answers 404 for the rest', async () => {
    await as(GuardianRole.Auditor).get(`${base}/${FINDING}`).expect(200);
    await as(GuardianRole.Manager)
      .post(`${base}/${FINDING}/status`)
      .send({ status: 'acknowledged' })
      .expect(200);
    expect(realms.findActive).not.toHaveBeenCalled();
    await agent('findings:write').post(base).send(REPORT).expect(201);
    expect(realms.findActive).toHaveBeenCalledWith(REALM);
  });

  it('refuses each field of a report, an update, a decision and a list out of bounds', async () => {
    const report = (over: Record<string, unknown>) =>
      agent('findings:write')
        .post(base)
        .send({ ...REPORT, ...over });
    for (const over of [
      { key: 'has space' },
      { key: 'k'.repeat(201) },
      { nodes: Array.from({ length: 51 }, () => NODE) },
      { nodes: ['web1'] },
      { actions: [{ kind: 'shut_down', node: NODE, reason: 'x' }] },
      { actions: [{ kind: 'block_node', node: 'web1', reason: 'x' }] },
      { actions: [{ kind: 'block_node', node: NODE, reason: '   ' }] },
      {
        actions: [
          {
            kind: 'block_node',
            node: NODE,
            reason: 'x',
            done: { by: 'agent', at: '2026-12-13T00:00:00Z' },
          },
        ],
      },
      { queries: [{ tool: 'drop_table', arguments: {} }] },
      { queries: [{ tool: 'search_flow_records', arguments: 'all' }] },
      {
        queries: Array.from({ length: 21 }, () => ({
          tool: 'search_flow_records',
          arguments: {},
        })),
      },
      {
        queries: [
          {
            tool: 'search_flow_records',
            arguments: {},
            label: 'x'.repeat(201),
          },
        ],
      },
      { firstSeen: 'yesterday' },
    ]) {
      await report(over).expect(400);
    }
    expect(service.report).not.toHaveBeenCalled();

    await agent('findings:write')
      .post(`${base}/${FINDING}/updates`)
      .send({ severity: 'urgent' })
      .expect(400);
    await as(GuardianRole.Manager)
      .post(`${base}/${FINDING}/status`)
      .send({ status: 'ignored' })
      .expect(400);
    expect(service.update).not.toHaveBeenCalled();
    expect(service.setStatus).not.toHaveBeenCalled();

    for (const query of [
      'limit=0',
      'limit=201',
      'cursor=not%20a%20cursor',
      'severity=urgent',
      'category=phishing',
      'node=web1',
      'realm=everywhere',
    ]) {
      await as(GuardianRole.Auditor).get(`/findings?${query}`).expect(400);
    }
    expect(service.list).not.toHaveBeenCalled();
    await as(GuardianRole.Auditor)
      .get(
        `/findings?limit=200&severity=high,critical&category=scanning&node=${NODE}&realm=${REALM}`,
      )
      .expect(200);
    expect(service.list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        limit: 200,
        severity: ['high', 'critical'],
        category: ['scanning'],
        node: NODE,
        realm: REALM,
      }),
    );
  });

  it('lets a user read findings, which the service holds to their own nodes', async () => {
    await as(GuardianRole.User).get('/findings').expect(200);
    await as(GuardianRole.User).get(`${base}/${FINDING}`).expect(200);
    expect(service.list).toHaveBeenCalled();
    expect(service.get).toHaveBeenCalled();
  });

  it('answers 404 for a realm outside the caller’s scope', async () => {
    await as(GuardianRole.Manager)
      .get(`/realms/${OTHER}/findings/${FINDING}`)
      .expect(404);
    expect(service.get).not.toHaveBeenCalled();
  });
});
