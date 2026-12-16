import {
  ForbiddenException,
  type INestApplication,
  NotFoundException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { requestPipe } from '../common/dto';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import {
  AllRealmsInventoryController,
  InventoryController,
} from './inventory.controller';
import { AgentPlanService } from './agent-plan.service';
import { InventoryService } from './inventory.service';
import { ReportService } from './report.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';

/**
 * The routes over HTTP, with the real `RolesGuard` and the API's global
 * validation, in front of a stand-in service: the principal is whoever the
 * `x-roles` header says, as `JwtAuthGuard` would have put it there.
 */
describe('InventoryController', () => {
  let app: INestApplication<App>;
  const inventory = {
    inventory: jest.fn().mockResolvedValue({ services: [] }),
    machines: jest.fn().mockResolvedValue([]),
    plan: jest.fn().mockResolvedValue({ steps: [] }),
    service: jest.fn(),
    cbom: jest.fn().mockResolvedValue({
      realm: { id: REALM, name: 'Field Office / East' },
      bom: { bomFormat: 'CycloneDX', specVersion: '1.6' },
    }),
    csv: jest.fn().mockResolvedValue({
      realm: { id: REALM, name: 'Office' },
      csv: 'System,Service\r\n',
    }),
  };
  const reports = {
    report: jest.fn().mockResolvedValue({ id: 'r-1' }),
  };
  const agentPlans = {
    plan: jest.fn().mockResolvedValue(null),
    publishPlan: jest.fn().mockResolvedValue({ id: 'p-1' }),
    narrative: jest.fn().mockResolvedValue(null),
    publishNarrative: jest.fn().mockResolvedValue({ id: 'n-1' }),
  };
  const realmAccess = {
    assertGlobalAccess: jest.fn(),
    assertAllRealms: jest.fn(),
    assertRealmAccess: jest.fn(),
    allowedRealmIds: jest.fn().mockResolvedValue(null),
    isServiceAccount: jest.fn().mockReturnValue(false),
    isScopedManager: jest.fn().mockResolvedValue(false),
    isAdmin: jest.fn((u: { roles: string[] }) =>
      u.roles.includes(GuardianRole.Admin),
    ),
    isAuditorOnly: jest.fn(
      (u: { roles: string[] }) =>
        u.roles.includes(GuardianRole.Auditor) &&
        !u.roles.includes(GuardianRole.Manager),
    ),
    readsEveryone: jest.fn(
      (u: { roles: string[] }) =>
        u.roles.includes(GuardianRole.Admin) ||
        u.roles.includes(GuardianRole.Auditor),
    ),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryController, AllRealmsInventoryController],
      providers: [
        { provide: InventoryService, useValue: inventory },
        { provide: ReportService, useValue: reports },
        { provide: AgentPlanService, useValue: agentPlans },
        { provide: RealmAccessService, useValue: realmAccess },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = module.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const roles = String(req.headers['x-roles'] ?? '')
        .split(',')
        .filter(Boolean);
      Object.assign(req, {
        user: { subject: 'someone', username: 'r.okafor', roles },
      });
      next();
    });
    // As main.ts has it.
    app.useGlobalPipes(requestPipe());
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const auditor = (url: string) =>
    supertest(app.getHttpServer())
      .get(url)
      .set('x-roles', `${GuardianRole.Auditor},${GuardianRole.User}`);
  const base = `/realms/${REALM}/inventory`;

  it('is every route at auditor and above, and 403 to a user', async () => {
    for (const path of [
      '',
      '/machines',
      '/plan',
      `/services/${'a'.repeat(32)}`,
      '/cbom',
      '/csv',
      '/report',
      '/plan/agent',
      '/report/narrative',
    ]) {
      const res = await supertest(app.getHttpServer())
        .get(base + path)
        .set('x-roles', GuardianRole.User);
      expect(res.status).toBe(403);
    }
    for (const path of [
      '/inventory/report',
      '/inventory/cbom',
      '/inventory/report/narrative',
    ]) {
      await supertest(app.getHttpServer())
        .get(path)
        .set('x-roles', GuardianRole.User)
        .expect(403);
    }
    expect(
      [
        ...Object.values(inventory),
        reports.report,
        ...Object.values(agentPlans),
      ].some((f) => f.mock.calls.length),
    ).toBe(false);

    const perms = (method: keyof InventoryController) =>
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(InventoryController.prototype, method)!
          .value as object,
      ) as string[];
    for (const method of [
      'view',
      'machines',
      'plan',
      'service',
      'cbom',
      'csv',
      'report',
      'agentPlan',
      'narrative',
    ] as const) {
      expect(perms(method)).toEqual(['inventory:read']);
    }
    for (const method of ['publishAgentPlan', 'publishNarrative'] as const) {
      expect(perms(method)).toEqual(['inventory:write']);
    }
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(
          AllRealmsInventoryController.prototype,
          'report',
        )!.value as object,
      ),
    ).toEqual(['inventory:read']);
  });

  it('reads a realm’s report over the inventory’s query, as who asked and in their highest role', async () => {
    const res = await supertest(app.getHttpServer())
      .get(`${base}/report?window=30d&source=all`)
      .set('x-roles', `${GuardianRole.Manager},${GuardianRole.Auditor}`)
      .expect(200);

    expect(res.body).toEqual({ id: 'r-1' });
    expect(reports.report).toHaveBeenCalledWith(
      REALM,
      { window: '30d', source: 'all', policy: 'nist' },
      expect.objectContaining({ subject: 'someone', username: 'r.okafor' }),
      GuardianRole.Manager,
      // A manager who is an auditor too reads everyone's (S15).
      { includeGlobal: true, pki: 'all', narrative: true },
    );

    await auditor(`${base}/report?policy=fips`).expect(400);
    await auditor('/realms/not-a-uuid/inventory/report').expect(400);
    expect(reports.report).toHaveBeenCalledTimes(1);
  });

  it('reads every realm’s report at /inventory/report', async () => {
    await auditor('/inventory/report?policy=cnsa').expect(200);
    expect(reports.report).toHaveBeenCalledWith(
      null,
      { window: '7d', source: 'interfaces', policy: 'cnsa' },
      expect.objectContaining({ subject: 'someone' }),
      GuardianRole.Auditor,
      { pki: 'all', narrative: true },
    );
  });

  it('lists a manager only the TLS endpoints and certificates they made, in every realm’s report too', async () => {
    await supertest(app.getHttpServer())
      .get('/inventory/report')
      .set('x-roles', GuardianRole.Manager)
      .expect(200);
    expect(reports.report).toHaveBeenLastCalledWith(
      null,
      expect.anything(),
      expect.anything(),
      GuardianRole.Manager,
      { pki: { madeBy: 'someone' }, narrative: true },
    );
  });

  it('lists everyone’s TLS endpoints and certificates to a scoped manager who is an auditor too, beside their realms alone (R2E-5)', async () => {
    realmAccess.isScopedManager.mockResolvedValueOnce(true);
    await supertest(app.getHttpServer())
      .get(`${base}/report`)
      .set('x-roles', `${GuardianRole.Manager},${GuardianRole.Auditor}`)
      .expect(200);
    expect(reports.report).toHaveBeenLastCalledWith(
      REALM,
      expect.anything(),
      expect.anything(),
      GuardianRole.Manager,
      { includeGlobal: false, pki: 'all', narrative: true },
    );
    // A service account bound to some realms reads neither.
    realmAccess.isServiceAccount.mockReturnValue(true);
    await auditor(`${base}/report`).expect(200);
    realmAccess.isServiceAccount.mockReturnValue(false);
    expect(reports.report).toHaveBeenLastCalledWith(
      REALM,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      { includeGlobal: false, pki: 'none', narrative: true },
    );
  });

  it('reads either report without the AI agent’s sections with narrative=none, and refuses another value', async () => {
    await auditor(`${base}/report?window=24h&narrative=none`).expect(200);
    expect(reports.report).toHaveBeenLastCalledWith(
      REALM,
      { window: '24h', source: 'interfaces', policy: 'nist' },
      expect.objectContaining({ subject: 'someone' }),
      GuardianRole.Auditor,
      { includeGlobal: true, pki: 'all', narrative: false },
    );
    await auditor('/inventory/report?narrative=none').expect(200);
    expect(reports.report).toHaveBeenLastCalledWith(
      null,
      { window: '7d', source: 'interfaces', policy: 'nist' },
      expect.objectContaining({ subject: 'someone' }),
      GuardianRole.Auditor,
      { pki: 'all', narrative: false },
    );

    await auditor(`${base}/report?narrative=all`).expect(400);
    await auditor('/inventory/report?narrative=').expect(400);
    // The other inventory routes take no such choice.
    await auditor(`${base}?narrative=none`).expect(400);
    expect(reports.report).toHaveBeenCalledTimes(2);
  });

  it('defaults to a week of the host’s interfaces under NIST', async () => {
    await auditor(base).expect(200);
    expect(inventory.inventory).toHaveBeenCalledWith(REALM, {
      window: '7d',
      source: 'interfaces',
      policy: 'nist',
    });

    await auditor(`${base}?window=90d&source=all&policy=cnsa`).expect(200);
    expect(inventory.inventory).toHaveBeenLastCalledWith(REALM, {
      window: '90d',
      source: 'all',
      policy: 'cnsa',
    });
  });

  it('refuses a window, source or policy it does not offer, and a realm that is not an id', async () => {
    for (const query of [
      '?window=1y',
      '?source=everything',
      '?policy=fips',
      '?other=1',
    ]) {
      await auditor(base + query).expect(400);
    }
    await auditor('/realms/not-a-uuid/inventory').expect(400);
    expect(inventory.inventory).not.toHaveBeenCalled();
  });

  it('plans over the same scope as the inventory, its query checked the same way', async () => {
    await auditor(`${base}/plan?window=30d&source=all&policy=cnsa`).expect(200);
    expect(inventory.plan).toHaveBeenCalledWith(REALM, {
      window: '30d',
      source: 'all',
      policy: 'cnsa',
    });

    await auditor(`${base}/plan?policy=fips`).expect(400);
    expect(inventory.plan).toHaveBeenCalledTimes(1);
  });

  it('answers a service, or 404 for one not in scope', async () => {
    inventory.service.mockResolvedValueOnce({ id: 'a'.repeat(32) });
    await auditor(`${base}/services/${'a'.repeat(32)}?window=24h`).expect(200);
    expect(inventory.service).toHaveBeenCalledWith(REALM, 'a'.repeat(32), {
      window: '24h',
      source: 'interfaces',
      policy: 'nist',
    });

    inventory.service.mockRejectedValueOnce(
      new NotFoundException('Service not found'),
    );
    await auditor(`${base}/services/nope`).expect(404);
  });

  it('hands the CBOM over as a CycloneDX attachment', async () => {
    const res = await auditor(`${base}/cbom?source=all`).expect(200);

    expect(res.headers['content-type']).toBe('application/vnd.cyclonedx+json');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="pqc-field-office-east-\d{4}-\d{2}-\d{2}-cbom\.json"$/,
    );
    expect(JSON.parse(res.text)).toEqual({
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
    });
  });

  it('hands the CSV over as a text/csv attachment', async () => {
    const res = await auditor(`${base}/csv`).expect(200);

    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="pqc-office-\d{4}-\d{2}-\d{2}-inventory\.csv"$/,
    );
    expect(res.text).toBe('System,Service\r\n');
  });

  const plan = {
    basedOn: '2026-12-08T06:00:00Z',
    summary: 'Fix the file share first.',
    steps: [
      {
        key: 'server|files:443',
        order: 1,
        reason: 'Exposed now.',
        guidance: 'Release 4.2 adds X25519MLKEM768.',
        sources: ['https://vendor.example/4.2'],
      },
    ],
  };
  const put = (url: string, body: object, roles: string) =>
    supertest(app.getHttpServer()).put(url).set('x-roles', roles).send(body);

  it('reads the agent’s plan and report sections where the inventory is read, null with none', async () => {
    const res = await auditor(`${base}/plan/agent`).expect(200);
    expect(res.body).toEqual({ plan: null });
    expect(agentPlans.plan).toHaveBeenCalledWith(REALM);
    expect(
      (await auditor(`${base}/report/narrative`).expect(200)).body,
    ).toEqual({ narrative: null });
    expect(
      (await auditor('/inventory/report/narrative').expect(200)).body,
    ).toEqual({ narrative: null });
    expect(agentPlans.narrative.mock.calls).toEqual([[REALM], [null]]);
  });

  it('publishes only with inventory:write, which an auditor and a manager lack', async () => {
    for (const roles of [GuardianRole.Auditor, GuardianRole.Manager]) {
      await put(`${base}/plan/agent`, plan, roles).expect(403);
      await put('/inventory/report/narrative', plan, roles).expect(403);
    }
    expect(agentPlans.publishPlan).not.toHaveBeenCalled();
    await put(`${base}/plan/agent`, plan, GuardianRole.Admin).expect(200);
    expect(agentPlans.publishPlan).toHaveBeenCalledWith(
      REALM,
      expect.objectContaining({ username: 'r.okafor' }),
      expect.objectContaining({ summary: 'Fix the file share first.' }),
    );
  });

  const narrative = {
    basedOn: plan.basedOn,
    summary: 'Readiness rose.',
    changes: 'Hybrid groups on the gateways.',
    risks: 'The file share.',
    recommendations: 'Upgrade it.',
  };

  it('publishes for a realm only where the account operates it, and every realm’s only with every realm', async () => {
    await put(`${base}/plan/agent`, plan, GuardianRole.Admin).expect(200);
    await put(`${base}/report/narrative`, narrative, GuardianRole.Admin).expect(
      200,
    );
    expect(realmAccess.assertRealmAccess.mock.calls).toEqual([
      [REALM, expect.objectContaining({ subject: 'someone' }), 'operator'],
      [REALM, expect.objectContaining({ subject: 'someone' }), 'operator'],
    ]);
    expect(agentPlans.publishNarrative).toHaveBeenCalledWith(
      REALM,
      expect.objectContaining({ subject: 'someone' }),
      expect.objectContaining({ summary: 'Readiness rose.' }),
    );

    await put(
      '/inventory/report/narrative',
      narrative,
      GuardianRole.Admin,
    ).expect(200);
    expect(realmAccess.assertAllRealms).toHaveBeenCalledTimes(1);
    expect(agentPlans.publishNarrative).toHaveBeenLastCalledWith(
      null,
      expect.objectContaining({ subject: 'someone' }),
      expect.objectContaining({ summary: 'Readiness rose.' }),
    );
  });

  it('publishes nothing the realm check or the every-realm check refuses', async () => {
    realmAccess.assertRealmAccess.mockRejectedValueOnce(
      new NotFoundException('Realm not found.'),
    );
    await put(`${base}/plan/agent`, plan, GuardianRole.Admin).expect(404);
    realmAccess.assertRealmAccess.mockRejectedValueOnce(
      new ForbiddenException('Operator access on this sub-realm is required.'),
    );
    await put(`${base}/report/narrative`, narrative, GuardianRole.Admin).expect(
      403,
    );
    // A service account scoped to chosen realms writes no every-realm sections.
    realmAccess.assertAllRealms.mockRejectedValueOnce(
      new ForbiddenException(
        'Cross-realm inventory requires access to all realms.',
      ),
    );
    await put(
      '/inventory/report/narrative',
      narrative,
      GuardianRole.Admin,
    ).expect(403);
    expect(agentPlans.publishPlan).not.toHaveBeenCalled();
    expect(agentPlans.publishNarrative).not.toHaveBeenCalled();
  });

  it('refuses a plan with no steps, a step with no key, a source that is not https, or a day that is not one', async () => {
    const step = plan.steps[0];
    for (const body of [
      { ...plan, steps: [] },
      { ...plan, steps: [{ ...step, key: undefined }] },
      { ...plan, steps: [{ ...step, sources: ['http://vendor.example'] }] },
      { ...plan, steps: [{ ...step, targetDate: '28 Feb 2027' }] },
      { ...plan, steps: [{ ...step, order: 0 }] },
      { ...plan, basedOn: 'last week' },
    ]) {
      await put(`${base}/plan/agent`, body, GuardianRole.Admin).expect(400);
    }
    await put(
      `${base}/report/narrative`,
      { basedOn: plan.basedOn, summary: 'Only a summary.' },
      GuardianRole.Admin,
    ).expect(400);
    expect(agentPlans.publishPlan).not.toHaveBeenCalled();
    expect(agentPlans.publishNarrative).not.toHaveBeenCalled();
  });
});
