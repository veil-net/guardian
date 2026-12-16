import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { Readable } from 'node:stream';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { requestPipe } from '../common/dto';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { AccountsService } from '../accounts/accounts.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

const page = { items: [], next: null };
const csv = () => Promise.resolve(Readable.from(['at,type\r\n']));

/** The audit routes over HTTP, with the real `RolesGuard` and validation. */
describe('the audit routes', () => {
  let app: INestApplication<App>;
  const audit = {
    records: jest.fn().mockResolvedValue({ configured: true }),
    signIns: jest.fn().mockResolvedValue(page),
    signInsCsv: jest.fn(csv),
    keycloakChanges: jest.fn().mockResolvedValue(page),
    keycloakChangesCsv: jest.fn(csv),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AuditController],
      providers: [
        { provide: AuditService, useValue: audit },
        {
          provide: RealmAccessService,
          useValue: {
            assertGlobalAccess: jest.fn(),
            assertAllRealms: jest.fn(),
            assertStackReader: jest.fn(),
            assertRealmAccess: jest.fn(),
            allowedRealmIds: jest.fn().mockResolvedValue(null),
            isServiceAccount: jest.fn().mockReturnValue(false),
            isRealmMember: jest.fn().mockReturnValue(false),
            readsEveryone: jest.fn(
              (u: { roles: string[] }) =>
                u.roles.includes(GuardianRole.Admin) ||
                u.roles.includes(GuardianRole.Auditor),
            ),
            // An admin who owns a node in the manager's realm is among the
            // owners, and is no user of theirs.
            managedPeople: jest
              .fn()
              .mockResolvedValue(['u-theirs', 'admin-owner']),
          },
        },
        {
          provide: AccountsService,
          useValue: {
            usersAmong: jest.fn((ids: string[]) =>
              Promise.resolve(new Set(ids.filter((i) => i !== 'admin-owner'))),
            ),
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

  const routes = [
    '/audit/keycloak',
    '/audit/sign-ins',
    '/audit/sign-ins.csv',
    '/audit/keycloak-changes',
    '/audit/keycloak-changes.csv',
  ];

  it('is a manager’s, auditor’s and admin’s, and 403 to a user', async () => {
    const manager = as([GuardianRole.Manager, GuardianRole.User]);
    for (const url of routes) {
      await user(url).expect(403);
      await auditor(url).expect(200);
      await manager(url).expect(200);
    }
  });

  it('is read whole by whoever reads the Audit product, a manager of some realms too', async () => {
    const realmAccess = app.get<{
      assertStackReader: jest.Mock;
      assertAllRealms: jest.Mock;
    }>(RealmAccessService);
    await auditor('/audit/sign-ins').expect(200);
    expect(realmAccess.assertStackReader).toHaveBeenCalled();
    expect(realmAccess.assertAllRealms).not.toHaveBeenCalled();
  });

  it("filters sign-ins by one of Keycloak's types, and refuses anything else", async () => {
    await auditor('/audit/sign-ins?type=LOGIN_ERROR&limit=5').expect(200);
    expect(audit.signIns).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 5 }),
      { type: 'LOGIN_ERROR' },
    );
    await auditor('/audit/sign-ins?type=login;drop').expect(400);
    await auditor('/audit/keycloak-changes?type=LOGIN').expect(400);
  });

  it("filters sign-ins, and their CSV, to one person's by Keycloak id, and refuses anything else", async () => {
    const sub = '2b0f6a3e-58c1-4d2a-9f43-7c1e8d5a6b90';
    await auditor(`/audit/sign-ins?user=${sub}&type=LOGIN_ERROR`).expect(200);
    expect(audit.signIns).toHaveBeenCalledWith(expect.anything(), {
      type: 'LOGIN_ERROR',
      user: sub,
    });
    await auditor(`/audit/sign-ins.csv?user=${sub}`).expect(200);
    expect(audit.signInsCsv).toHaveBeenCalledWith(expect.anything(), {
      user: sub,
    });
    await auditor('/audit/sign-ins?user=bob').expect(400);
    await auditor('/audit/sign-ins.csv?user=bob').expect(400);
    await auditor(`/audit/keycloak-changes?user=${sub}`).expect(400);
    expect(audit.signIns).toHaveBeenCalledTimes(1);
  });

  it('shows a manager the sign-ins of the users in their realms and their own alone, no other role’s (S14, R2E-1)', async () => {
    const manager = as([GuardianRole.Manager, GuardianRole.User]);
    await manager('/audit/sign-ins').expect(200);
    expect(audit.signIns).toHaveBeenLastCalledWith(expect.anything(), {
      users: ['u-theirs', 'someone'],
    });
    await manager('/audit/sign-ins.csv').expect(200);
    expect(audit.signInsCsv).toHaveBeenLastCalledWith(expect.anything(), {
      users: ['u-theirs', 'someone'],
    });
    await auditor('/audit/sign-ins').expect(200);
    expect(audit.signIns).toHaveBeenLastCalledWith(expect.anything(), {});
  });

  it('names each file for what and when', async () => {
    const res = await auditor(
      '/audit/sign-ins.csv?from=2026-07-01T00:00:00Z&to=2027-07-01T00:00:00Z',
    ).expect(200);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="sign-ins-2026-07-01-to-2027-07-01.csv"',
    );
  });
});
