import { type INestApplication, NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { PassThrough, Readable } from 'node:stream';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { requestPipe } from './dto';
import { AccountsController } from '../accounts/accounts.controller';
import { AccountsService } from '../accounts/accounts.service';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { ConfluxNodeRenewalsController } from '../conflux-node/conflux-node.renewals.controller';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { EndpointsService } from '../pki/pki.endpoints';
import { PkiController } from '../pki/pki.controller';
import { PkiService } from '../pki/pki.service';
import { RealmService } from '../realm/realm.service';
import { ControlEventsController } from '../realm-control/control-events.controller';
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
  const events = {
    list: jest.fn().mockResolvedValue(page),
    csv: jest.fn(csv),
    listAll: jest.fn().mockResolvedValue(page),
    csvAll: jest.fn(csv),
  };
  const realms = {
    findOne: jest.fn().mockResolvedValue({ id: REALM, name: 'Field Office' }),
  };
  const summary = { hours: [], lastRefusal: null, latest: [], counts: {} };
  const nodes = {
    realmRenewals: jest.fn().mockResolvedValue(summary),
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
        ControlEventsController,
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
        {
          provide: RealmAccessService,
          useValue: {
            assertGlobalAccess: jest.fn(),
            assertAllRealms: jest.fn(),
            assertRealmAccess: jest.fn(),
            allowedRealmIds: jest.fn().mockResolvedValue(null),
            isServiceAccount: jest.fn().mockReturnValue(false),
            isRealmMember: jest.fn().mockReturnValue(false),
            // Every record here is read whole: an auditor's, or an admin's.
            isAdmin: (u: { roles: string[] }) =>
              u.roles.includes(GuardianRole.Admin),
            isAuditorOnly: (u: { roles: string[] }) =>
              u.roles.includes(GuardianRole.Auditor),
            readsEveryone: (u: { roles: string[] }) =>
              u.roles.includes(GuardianRole.Admin) ||
              u.roles.includes(GuardianRole.Auditor),
            readableRealmIds: jest.fn().mockResolvedValue(null),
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
      Object.assign(req, { user: { subject: 'someone', roles } });
      next();
    });
    app.useGlobalPipes(requestPipe());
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
    '/control-events',
    `/realms/${REALM}/renewals/history`,
  ];
  const files = [
    '/accounts/events.csv',
    '/pki/events.csv',
    `/realms/${REALM}/control-events.csv`,
    '/control-events.csv',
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
    // An auditor's record is everyone's: no scope (null).
    expect(accounts.events).toHaveBeenCalledWith(
      {
        from: new Date('2026-07-01T00:00:00Z'),
        to: new Date('2027-07-01T00:00:00Z'),
        limit: 250,
        cursor: decodeCursor(cursor),
      },
      null,
    );
  });

  it('reads every realm’s control record at once, the range and the cursor handed on', async () => {
    const cursor = encodeCursor({
      at: new Date('2026-11-07T10:15:30.123Z'),
      id: ROW,
    });
    await auditor(`/control-events?limit=5&cursor=${cursor}`).expect(200);
    expect(events.listAll).toHaveBeenCalledWith(
      {
        from: undefined,
        to: undefined,
        limit: 5,
        cursor: decodeCursor(cursor),
      },
      null,
    );

    const file = await auditor(
      '/control-events.csv?from=2026-07-01T00:00:00Z&to=2027-07-01T00:00:00Z',
    ).expect(200);
    expect(file.headers['content-disposition']).toBe(
      'attachment; filename="control-events-2026-07-01-to-2027-07-01.csv"',
    );
    expect(events.csvAll).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date('2026-07-01T00:00:00Z'),
        to: new Date('2027-07-01T00:00:00Z'),
      }),
      null,
    );
    // No realm is named, so none is looked up: an archived one's actions are read too.
    expect(realms.findOne).not.toHaveBeenCalled();
  });

  it('answers a realm’s last day of renewals as one object, at auditor and above', async () => {
    await user(`/realms/${REALM}/renewals`).expect(403);
    const res = await auditor(`/realms/${REALM}/renewals`).expect(200);
    expect(res.body).toEqual(summary);
    expect(nodes.realmRenewals).toHaveBeenCalledWith(REALM);
  });

  it('reads one node’s renewals when asked by id, and refuses anything else', async () => {
    await auditor(`/realms/${REALM}/renewals/history?node=${ROW}`).expect(200);
    expect(nodes.realmRenewalHistory).toHaveBeenCalledWith(
      REALM,
      { from: undefined, to: undefined, limit: 100, cursor: undefined },
      ROW,
    );
    await auditor(`/realms/${REALM}/renewals/history.csv?node=${ROW}`).expect(
      200,
    );
    expect(nodes.realmRenewalsCsv).toHaveBeenCalledWith(
      REALM,
      expect.anything(),
      ROW,
    );

    for (const node of ['..', 'not-a-node', '']) {
      await auditor(`/realms/${REALM}/renewals/history?node=${node}`).expect(
        400,
      );
      await auditor(
        `/realms/${REALM}/renewals/history.csv?node=${node}`,
      ).expect(400);
    }
  });

  it('reads one node’s control actions when asked by id, and refuses anything else', async () => {
    await auditor(`/realms/${REALM}/control-events?node=${ROW}`).expect(200);
    expect(events.list).toHaveBeenCalledWith(
      REALM,
      { from: undefined, to: undefined, limit: 100, cursor: undefined },
      ROW,
    );

    for (const node of ['..', 'not-a-node', '']) {
      await auditor(`/realms/${REALM}/control-events?node=${node}`).expect(400);
    }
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

  it('answers 503 with none of the file’s headers when it fails before its first byte', async () => {
    accounts.eventsCsv.mockImplementationOnce(() => {
      const stream = new PassThrough();
      setImmediate(() => stream.destroy(new Error('the database is down')));
      return stream;
    });

    const res = await auditor('/accounts/events.csv').expect(503);
    expect(res.headers['content-disposition']).toBeUndefined();
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body).toMatchObject({
      statusCode: 503,
      message: 'The file could not be read. Try again shortly.',
    });
  });

  it('cuts a file that fails part way, never ending it as if whole', async () => {
    accounts.eventsCsv.mockImplementationOnce(() => {
      const stream = new PassThrough();
      stream.write('at,actor\r\n');
      setTimeout(() => stream.destroy(new Error('connection lost')), 20);
      return stream;
    });

    await expect(auditor('/accounts/events.csv')).rejects.toThrow();
  });
});
