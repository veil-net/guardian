import { type INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { requestPipe } from '../common/dto';
import { REQUIRED_ROLES_KEY } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import {
  AllRealmsInventoryController,
  InventoryController,
} from './inventory.controller';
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

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryController, AllRealmsInventoryController],
      providers: [
        { provide: InventoryService, useValue: inventory },
        { provide: ReportService, useValue: reports },
        {
          provide: RealmAccessService,
          useValue: {
            assertGlobalAccess: jest.fn(),
            assertAllRealms: jest.fn(),
            assertRealmAccess: jest.fn(),
            allowedRealmIds: jest.fn().mockResolvedValue(null),
            isServiceAccount: jest.fn().mockReturnValue(false),
            isScopedManager: jest.fn().mockResolvedValue(false),
          },
        },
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
    ]) {
      const res = await supertest(app.getHttpServer())
        .get(base + path)
        .set('x-roles', GuardianRole.User);
      expect(res.status).toBe(403);
    }
    for (const path of ['/inventory/report', '/inventory/cbom']) {
      await supertest(app.getHttpServer())
        .get(path)
        .set('x-roles', GuardianRole.User)
        .expect(403);
    }
    expect(
      [...Object.values(inventory), reports.report].some(
        (f) => f.mock.calls.length,
      ),
    ).toBe(false);

    const roles = (method: keyof InventoryController) =>
      Reflect.getMetadata(
        REQUIRED_ROLES_KEY,
        Object.getOwnPropertyDescriptor(InventoryController.prototype, method)!
          .value as object,
      ) as GuardianRole[];
    for (const method of [
      'view',
      'machines',
      'plan',
      'service',
      'cbom',
      'csv',
      'report',
    ] as const) {
      expect(roles(method)).toEqual([
        GuardianRole.Auditor,
        GuardianRole.Manager,
      ]);
    }
    expect(
      Reflect.getMetadata(
        REQUIRED_ROLES_KEY,
        Object.getOwnPropertyDescriptor(
          AllRealmsInventoryController.prototype,
          'report',
        )!.value as object,
      ),
    ).toEqual([GuardianRole.Auditor, GuardianRole.Manager]);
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
      { includeGlobal: true },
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
    );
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
});
