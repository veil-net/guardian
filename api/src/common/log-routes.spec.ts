import {
  type INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { Readable } from 'node:stream';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { AccountsController } from '../accounts/accounts.controller';
import { AccountsService } from '../accounts/accounts.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { ConfluxNodeRenewalsController } from '../conflux-node/conflux-node.renewals.controller';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { EndpointsService } from '../pki/pki.endpoints';
import { PkiController } from '../pki/pki.controller';
import { PkiService } from '../pki/pki.service';
import { RealmService } from '../realm/realm.service';
import { ControlEventsService } from '../realm-control/control-events.service';
import { RealmControlController } from '../realm-control/realm-control.controller';
import { RealmControlService } from '../realm-control/realm-control.service';
import { decodeCursor, encodeCursor } from './paging';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const ROW = '0b6c1a5e-0000-4000-8000-0000000000bb';
const page = { items: [], next: null };
const csv = () =>
  Readable.from(['at,actor\r\n', '2026-11-07T00:00:00.000Z,rhea\r\n']);

/**
 * Every record's paged route and its CSV, over HTTP, with the real
 * `RolesGuard` and the API's global validation in front of stand-in services.
 */
describe('the paged records', () => {
  let app: INestApplication<App>;
  const accounts = {
    events: jest.fn().mockResolvedValue(page),
    eventsCsv: jest.fn(csv),
  };
  const pki = {
    events: jest.fn().mockResolvedValue(page),
    eventsCsv: jest.fn(csv),
  };
  const events = { list: jest.fn().mockResolvedValue(page), csv: jest.fn(csv) };
  const realms = {
    findOne: jest.fn().mockResolvedValue({ id: REALM, name: 'Field Office' }),
  };
  const nodes = {
    realmRenewalHistory: jest.fn().mockResolvedValue(page),
    realmRenewalsCsv: jest.fn(() =>
      Promise.resolve({ realmName: 'Field Office', stream: csv() }),
    ),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        AccountsController,
        PkiController,
        RealmControlController,
        ConfluxNodeRenewalsController,
      ],
      providers: [
        { provide: AccountsService, useValue: accounts },
        { provide: PkiService, useValue: pki },
        { provide: EndpointsService, useValue: {} },
        { provide: ControlEventsService, useValue: events },
        { provide: RealmControlService, useValue: {} },
        { provide: RealmService, useValue: realms },
        { provide: ConfluxNodeService, useValue: nodes },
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

  const as = (roles: GuardianRole[]) => (url: string) =>
    supertest(app.getHttpServer()).get(url).set('x-roles', roles.join(','));
  const auditor = as([GuardianRole.Auditor, GuardianRole.User]);
  const user = as([GuardianRole.User]);

  const paged = [
    '/accounts/events',
    '/pki/events',
    `/realms/${REALM}/control-events`,
    `/realms/${REALM}/renewals/history`,
  ];
  const files = [
    '/accounts/events.csv',
    '/pki/events.csv',
    `/realms/${REALM}/control-events.csv`,
    `/realms/${REALM}/renewals/history.csv`,
  ];

  it('is every record at auditor and above, and 403 to a user', async () => {
    for (const url of [...paged, ...files]) {
      await user(url).expect(403);
      await auditor(url).expect(200);
    }
  });

  it('answers a page as { items, next }', async () => {
    for (const url of paged) {
      const res = await auditor(url).expect(200);
      expect(res.body).toEqual(page);
    }
  });

  it('hands the range, the size and the cursor on, checked', async () => {
    const cursor = encodeCursor({
      at: new Date('2026-11-07T10:15:30.123Z'),
      id: ROW,
    });
    await auditor(
      `/accounts/events?from=2026-07-01T00:00:00Z&to=2027-07-01T00:00:00Z&limit=250&cursor=${cursor}`,
    ).expect(200);
    expect(accounts.events).toHaveBeenCalledWith({
      from: new Date('2026-07-01T00:00:00Z'),
      to: new Date('2027-07-01T00:00:00Z'),
      limit: 250,
      cursor: decodeCursor(cursor),
    });
  });

  it('refuses what is not a range', async () => {
    for (const query of [
      'from=yesterday',
      'from=2026-11-02T00:00:00Z&to=2026-11-01T00:00:00Z',
      'limit=0',
      'limit=1001',
      'cursor=bm90LWEtY3Vyc29y',
      'page=2',
    ]) {
      for (const url of paged) await auditor(`${url}?${query}`).expect(400);
    }
  });

  it('is 404 for a realm that is not there, before anything is read', async () => {
    realms.findOne.mockRejectedValueOnce(
      new NotFoundException('no such realm'),
    );
    await auditor(`/realms/${REALM}/control-events.csv`).expect(404);
    expect(events.csv).not.toHaveBeenCalled();
  });

  it('streams each file as CSV to save, named for what and when', async () => {
    const res = await auditor(
      '/pki/events.csv?from=2026-07-01T00:00:00Z&to=2027-07-01T00:00:00Z',
    ).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="certificate-events-2026-07-01-to-2027-07-01.csv"',
    );
    expect(res.text).toBe('at,actor\r\n2026-11-07T00:00:00.000Z,rhea\r\n');

    const renewals = await auditor(
      `/realms/${REALM}/renewals/history.csv?from=2026-07-01T00:00:00Z`,
    ).expect(200);
    expect(renewals.headers['content-disposition']).toMatch(
      /^attachment; filename="renewals-field-office-2026-07-01-to-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
  });
});
