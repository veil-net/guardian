import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { encodeCursor } from '../common/paging';
import { AgentController } from './agent.controller';
import { AgentAccountService } from './agent-account.service';
import { AgentRunsService } from './agent-runs.service';
import { principalFromHeaders } from '../testing/principal-header';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';

/**
 * The routes over HTTP, with the real `RolesGuard` and the API's validation,
 * in front of a stand-in service: the principal is whoever the `x-roles` and
 * `x-scopes` headers say, as `JwtAuthGuard` would have put it there.
 */
describe('AgentController', () => {
  let app: INestApplication<App>;
  const runs = {
    checkIn: jest.fn().mockResolvedValue({ id: 'r1' }),
    runs: jest.fn().mockResolvedValue({ items: [], next: null }),
    last: jest.fn().mockResolvedValue(null),
    state: jest.fn().mockResolvedValue([]),
    everyone: jest.fn().mockResolvedValue([]),
  };

  const account = {
    view: jest.fn().mockResolvedValue({ account: null }),
    turnOn: jest.fn().mockResolvedValue({ account: null }),
    turnOff: jest.fn().mockResolvedValue({ account: null }),
    setBlock: jest.fn().mockResolvedValue({ account: null }),
    rotate: jest.fn().mockResolvedValue({ clientSecret: 'x' }),
    setCadence: jest.fn().mockResolvedValue({ task: 'hunt' }),
    setRedirects: jest.fn().mockResolvedValue([]),
    change: jest.fn().mockResolvedValue({ account: null }),
    revoke: jest.fn().mockResolvedValue({ account: null }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AgentController],
      providers: [
        { provide: AgentRunsService, useValue: runs },
        { provide: AgentAccountService, useValue: account },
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
  const CHECK_IN = {
    task: 'hunt',
    from: '2026-12-13T11:00:00Z',
    to: '2026-12-13T12:00:00Z',
    realms: [REALM],
    recordsExamined: 12000,
    findingsWritten: 1,
    summary: 'One port scan from web1.',
  };

  it('takes a check-in from an agent holding either task’s privilege', async () => {
    for (const scopes of ['findings:write', 'inventory:write']) {
      await http()
        .post('/agent/check-ins')
        .set('x-scopes', scopes)
        .send(CHECK_IN)
        .expect(201);
    }
    await http()
      .post('/agent/check-ins')
      .set('x-scopes', 'findings:read')
      .send(CHECK_IN)
      .expect(403);
    await http()
      .post('/agent/check-ins')
      .set('x-scopes', 'findings:write')
      .send({ ...CHECK_IN, summary: '' })
      .expect(400);
    expect(runs.checkIn).toHaveBeenCalledTimes(2);
  });

  it('reads runs, the last and each task’s state to an auditor and a manager, and a user their own agent’s tasks', async () => {
    for (const role of [GuardianRole.Auditor, GuardianRole.Manager]) {
      await http()
        .get('/agent/runs?task=hunt&limit=10')
        .set('x-roles', role)
        .expect(200);
      await http()
        .get('/agent/runs/last?task=quantum-safety')
        .set('x-roles', role)
        .expect(200);
      await http().get('/agent/tasks').set('x-roles', role).expect(200);
    }
    expect(runs.runs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ task: 'hunt', limit: 10 }),
    );
    // A user's agent hunts on their own nodes (Q8 A): they read its runs too.
    await http()
      .get('/agent/tasks')
      .set('x-roles', GuardianRole.User)
      .expect(200);
    await http()
      .get('/agent/runs?task=nap')
      .set('x-roles', GuardianRole.Admin)
      .expect(400);
  });

  it('lets an auditor or an admin name another person’s agent, and list every agent', async () => {
    await http()
      .get('/agent/tasks?owner=alice-sub')
      .set('x-roles', GuardianRole.Auditor)
      .expect(200);
    expect(runs.state).toHaveBeenCalledWith(expect.anything(), 'alice-sub');
    await http()
      .get('/agent/runs/last?task=hunt&owner=alice-sub')
      .set('x-roles', GuardianRole.Admin)
      .expect(200);
    expect(runs.last).toHaveBeenCalledWith(
      expect.anything(),
      'hunt',
      'alice-sub',
      undefined,
    );
    // A manager's list is those of the accounts they manage (AgentRunsService).
    for (const role of [
      GuardianRole.Auditor,
      GuardianRole.Admin,
      GuardianRole.Manager,
    ]) {
      await http().get('/agents').set('x-roles', role).expect(200);
    }
    await http().get('/agents').set('x-roles', GuardianRole.User).expect(403);
  });

  it('lets a person set their own agent’s cadence, within bounds', async () => {
    for (const role of [GuardianRole.Admin, GuardianRole.Manager]) {
      await http()
        .put('/agent/tasks/hunt')
        .set('x-roles', role)
        .send({ cadenceMinutes: 15 })
        .expect(200);
    }
    expect(account.setCadence).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'someone' }),
      'hunt',
      15,
      expect.objectContaining({ subject: 'someone' }),
    );
    await http()
      .put('/agent/tasks/hunt')
      .set('x-roles', GuardianRole.Auditor)
      .send({ cadenceMinutes: 15 })
      .expect(403);
    await http()
      .put('/agent/tasks/hunt')
      .set('x-roles', GuardianRole.Admin)
      .send({ cadenceMinutes: 2 })
      .expect(400);
    await http()
      .put('/agent/tasks/nap')
      .set('x-roles', GuardianRole.Admin)
      .send({ cadenceMinutes: 15 })
      .expect(400);
  });

  it('lets an admin or a manager turn their own agent’s tasks on and off, switch blocking, set return addresses and rotate its secret', async () => {
    for (const role of [GuardianRole.Admin, GuardianRole.Manager]) {
      const as = (r: supertest.Test) => r.set('x-roles', role);
      await as(http().post('/agent/tasks/hunt/on'))
        .send({ name: 'agent-root', realmScope: 'all', blockNodes: false })
        .expect(200);
      await as(http().post('/agent/tasks/quantum-safety/off')).expect(200);
      await as(http().put('/agent/account/block'))
        .send({ blockNodes: true })
        .expect(200);
      await as(http().put('/agent/account/redirects'))
        .send({ redirectUris: ['http://localhost:33418/callback'] })
        .expect(200);
      await as(http().post('/agent/account/rotate')).expect(200);
      await as(http().get('/agent/account')).expect(200);
    }
    expect(account.turnOn).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'someone' }),
      'hunt',
      expect.objectContaining({ name: 'agent-root', realmScope: 'all' }),
      expect.objectContaining({ subject: 'someone' }),
    );
    expect(account.setRedirects).toHaveBeenCalledWith(
      expect.anything(),
      ['http://localhost:33418/callback'],
      expect.objectContaining({ subject: 'someone' }),
    );
    await http()
      .post('/agent/tasks/hunt/on')
      .set('x-roles', GuardianRole.Admin)
      .send({ realmScope: 'own-created' })
      .expect(400);
    await http()
      .put('/agent/account/redirects')
      .set('x-roles', GuardianRole.Admin)
      .send({ redirectUris: 'https://claude.ai/api/mcp/auth_callback' })
      .expect(400);

    // An auditor reads, and has no agent of their own to change.
    await http()
      .post('/agent/tasks/hunt/on')
      .set('x-roles', GuardianRole.Auditor)
      .send({})
      .expect(403);
    await http()
      .get('/agent/account')
      .set('x-roles', GuardianRole.Auditor)
      .expect(200);
    // A user has an agent of their own, bounded to their nodes, and manages
    // its account as its owner.
    await http()
      .get('/agent/account')
      .set('x-roles', GuardianRole.User)
      .expect(200);
    await http()
      .patch('/agent/account')
      .set('x-roles', GuardianRole.User)
      .send({ scopes: ['findings:write'] })
      .expect(200);
    await http()
      .delete('/agent/account')
      .set('x-roles', GuardianRole.User)
      .expect(200);
    expect(account.change).toHaveBeenCalledTimes(1);
    expect(account.revoke).toHaveBeenCalledTimes(1);
    account.change.mockClear();
    account.revoke.mockClear();
    // The agent cannot widen itself, change its own schedule or return
    // addresses, nor read its account here: each body is one that would pass.
    for (const [method, path, body] of [
      ['post', '/agent/tasks/hunt/on', {}],
      ['post', '/agent/tasks/hunt/off', {}],
      ['put', '/agent/tasks/hunt', { cadenceMinutes: 15 }],
      ['put', '/agent/account/block', { blockNodes: true }],
      [
        'put',
        '/agent/account/redirects',
        { redirectUris: ['https://attacker.example/cb'] },
      ],
      ['post', '/agent/account/rotate', {}],
      ['get', '/agent/account', {}],
      ['patch', '/agent/account', { scopes: ['findings:write'] }],
      ['delete', '/agent/account', {}],
    ] as const) {
      await http()
        [method](path)
        .set(
          'x-scopes',
          'findings:write,inventory:write,service-accounts:write',
        )
        .send(body)
        .expect(403);
    }
    expect(account.change).not.toHaveBeenCalled();
    expect(account.revoke).not.toHaveBeenCalled();
    expect(account.turnOff).toHaveBeenCalledTimes(2);
    expect(account.setRedirects).toHaveBeenCalledTimes(2);
  });

  it('lets the agent read its own runs, where the next starts and its tasks, as the MCP server does', async () => {
    const agent = (r: supertest.Test) => r.set('x-scopes', 'findings:write');
    await agent(http().get('/agent/runs?task=hunt')).expect(200);
    await agent(http().get(`/agent/runs/last?task=hunt&realm=${REALM}`)).expect(
      200,
    );
    await agent(http().get('/agent/tasks')).expect(200);
    expect(runs.last).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'service' }),
      'hunt',
      undefined,
      REALM,
    );
    await agent(http().get('/agent/runs/last?task=hunt&realm=nope')).expect(
      400,
    );
  });

  it('reads a realm named in capitals as the realm it is', async () => {
    await http()
      .get(`/agent/runs/last?task=hunt&realm=${REALM.toUpperCase()}`)
      .set('x-scopes', 'findings:write')
      .expect(200);
    expect(runs.last).toHaveBeenCalledWith(
      expect.anything(),
      'hunt',
      undefined,
      REALM,
    );
  });

  it('pages runs as every log: a period, a limit and the cursor a page gave', async () => {
    await http()
      .get(
        '/agent/runs?task=hunt&from=2026-12-12T00:00:00.000Z&to=2026-12-13T00:00:00.000Z&limit=500',
      )
      .set('x-roles', GuardianRole.Admin)
      .expect(200);
    expect(runs.runs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        task: 'hunt',
        from: '2026-12-12T00:00:00.000Z',
        limit: 500,
      }),
    );
    const cursor = encodeCursor({
      at: new Date('2026-12-12T12:00:00.000Z'),
      id: '5d1c2a5e-0000-4000-8000-000000000001',
    });
    await http()
      .get(`/agent/runs?task=hunt&cursor=${cursor}`)
      .set('x-roles', GuardianRole.Admin)
      .expect(200);
    expect(runs.runs).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ task: 'hunt', cursor }),
    );
    await http()
      .get('/agent/runs?task=hunt&cursor=not%20a%20cursor')
      .set('x-roles', GuardianRole.Admin)
      .expect(400);
    await http()
      .get('/agent/runs?task=hunt&limit=1001')
      .set('x-roles', GuardianRole.Admin)
      .expect(400);
  });

  it('refuses realms named twice, or an empty list of them', async () => {
    for (const realmIds of [[REALM, REALM], []]) {
      await http()
        .post('/agent/tasks/hunt/on')
        .set('x-roles', GuardianRole.Admin)
        .send({ realmScope: 'specific', realmIds })
        .expect(400);
    }
    expect(account.turnOn).not.toHaveBeenCalled();
  });
});
