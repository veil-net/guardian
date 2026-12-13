import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { AgentController } from './agent.controller';
import { AgentAccountService } from './agent-account.service';
import { AgentRunsService } from './agent-runs.service';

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
    runs: jest.fn().mockResolvedValue({ runs: [], next: null }),
    last: jest.fn().mockResolvedValue(null),
    state: jest.fn().mockResolvedValue([]),
    setCadence: jest.fn().mockResolvedValue({ task: 'hunt' }),
  };

  const account = {
    view: jest.fn().mockResolvedValue({ account: null }),
    turnOn: jest.fn().mockResolvedValue({ account: null }),
    turnOff: jest.fn().mockResolvedValue({ account: null }),
    setBlock: jest.fn().mockResolvedValue({ account: null }),
    rotate: jest.fn().mockResolvedValue({ clientSecret: 'x' }),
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

  it('reads runs, the last and each task’s state to an auditor and a manager, not a user', async () => {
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
    await http()
      .get('/agent/tasks')
      .set('x-roles', GuardianRole.User)
      .expect(403);
    await http()
      .get('/agent/runs?task=nap')
      .set('x-roles', GuardianRole.Admin)
      .expect(400);
  });

  it('lets an admin alone set a task’s cadence, within bounds', async () => {
    await http()
      .put('/agent/tasks/hunt')
      .set('x-roles', GuardianRole.Admin)
      .send({ cadenceMinutes: 15 })
      .expect(200);
    expect(runs.setCadence).toHaveBeenCalledWith(expect.anything(), 'hunt', 15);
    await http()
      .put('/agent/tasks/hunt')
      .set('x-roles', GuardianRole.Manager)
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

  it('lets an admin alone turn tasks on and off, switch blocking and rotate the secret', async () => {
    const admin = (r: supertest.Test) => r.set('x-roles', GuardianRole.Admin);
    await admin(http().post('/agent/tasks/hunt/on'))
      .send({ name: 'ai-agent', realmScope: 'all', blockNodes: false })
      .expect(200);
    expect(account.turnOn).toHaveBeenCalledWith(
      'hunt',
      expect.objectContaining({ name: 'ai-agent', realmScope: 'all' }),
      expect.objectContaining({ subject: 'someone' }),
    );
    await admin(http().post('/agent/tasks/quantum-safety/off')).expect(200);
    await admin(http().put('/agent/account/block'))
      .send({ blockNodes: true })
      .expect(200);
    await admin(http().post('/agent/account/rotate')).expect(200);
    await admin(http().post('/agent/tasks/hunt/on'))
      .send({ realmScope: 'own-created' })
      .expect(400);

    for (const role of [GuardianRole.Manager, GuardianRole.Auditor]) {
      await http()
        .post('/agent/tasks/hunt/on')
        .set('x-roles', role)
        .send({})
        .expect(403);
    }
    // The agent cannot widen itself.
    await http()
      .post('/agent/tasks/hunt/on')
      .set('x-scopes', 'findings:write')
      .send({})
      .expect(403);
    await http()
      .get('/agent/account')
      .set('x-roles', GuardianRole.Auditor)
      .expect(200);
    await http()
      .get('/agent/account')
      .set('x-roles', GuardianRole.Manager)
      .expect(403);
  });
});
