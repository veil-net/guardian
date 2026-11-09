import {
  type INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { REQUIRED_ROLES_KEY } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';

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

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [
        { provide: InventoryService, useValue: inventory },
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
    // As main.ts has it.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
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
    ]) {
      const res = await supertest(app.getHttpServer())
        .get(base + path)
        .set('x-roles', GuardianRole.User);
      expect(res.status).toBe(403);
    }
    expect(Object.values(inventory).some((f) => f.mock.calls.length)).toBe(
      false,
    );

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
    ] as const) {
      expect(roles(method)).toEqual([GuardianRole.Auditor]);
    }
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
