import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { AccountsService } from '../../accounts/accounts.service';
import {
  EXTERNAL_AUDITOR,
  GuardianRole,
  type PrincipalRole,
} from '../../auth/roles';
import { RolesGuard } from '../../auth/roles.guard';
import { DRIZZLE } from '../../database/database.module';
import {
  auditMembers,
  auditRequestComments,
  auditRequests,
  audits,
  type AuditMemberRow,
  type AuditRequestRow,
  type AuditRow,
} from '../../database/schema';
import { CATALOGUE, type EvidenceItem } from '../catalogue';
import { EvidenceService } from '../evidence/evidence.service';
import { PackService } from '../evidence/pack.service';
import { SigningService } from '../evidence/signing.service';
import {
  AnswerDto,
  CommentDto,
  CreateAuditDto,
  RaiseDto,
  WorkspaceController,
} from './workspace.controller';
import {
  WorkspaceService,
  type AuditDetail,
  type AuditSummary,
} from './workspace.service';

/** Whoever asks: with `guardian-external-auditor` alone, the outside auditor `e.marsh`. */
const SOMEONE = 'someone';
const SOC2 = '5f1c0a2e-0000-4000-8000-00000000c001';
const CPS230 = '5f1c0a2e-0000-4000-8000-00000000c002';
const ISO = '5f1c0a2e-0000-4000-8000-00000000c003';
const NOBODY = '00000000-0000-4000-8000-000000000000';

const audit = (
  id: string,
  name: string,
  frameworks: string[],
  createdAt: string,
  closedAt: string | null = null,
): AuditRow => ({
  id,
  name,
  frameworks,
  periodFrom: new Date('2026-01-01T00:00:00Z'),
  periodTo: new Date('2027-01-01T00:00:00Z'),
  status: closedAt ? 'closed' : 'open',
  createdBySubject: 'admin-a',
  createdByUsername: 'r.okafor',
  createdAt: new Date(createdAt),
  closedBySubject: closedAt ? 'admin-a' : null,
  closedByUsername: closedAt ? 'r.okafor' : null,
  closedAt: closedAt ? new Date(closedAt) : null,
});

let n = 0;
const member = (
  auditId: string,
  subject: string,
  username: string,
  addedAt: string,
  removedAt: string | null = null,
): AuditMemberRow => ({
  id: `m-${++n}`,
  auditId,
  subject,
  username,
  addedBySubject: 'admin-a',
  addedByUsername: 'r.okafor',
  addedAt: new Date(addedAt),
  removedBySubject: removedAt ? 'admin-a' : null,
  removedByUsername: removedAt ? 'r.okafor' : null,
  removedAt: removedAt ? new Date(removedAt) : null,
});

const request = (
  auditId: string,
  status: AuditRequestRow['status'],
  raisedAt: string,
): AuditRequestRow => ({
  id: `r-${++n}`,
  auditId,
  title: `A ${status} request`,
  body: 'Asked.',
  raisedBySubject: SOMEONE,
  raisedByUsername: 'e.marsh',
  raisedAt: new Date(raisedAt),
  status,
  answer: status === 'open' ? null : 'Answered.',
  evidence: [],
  answeredBySubject: status === 'open' ? null : 'manager-a',
  answeredByUsername: status === 'open' ? null : 'm.hale',
  answeredAt: status === 'open' ? null : new Date(raisedAt),
  decidedBySubject: null,
  decidedByUsername: null,
  decidedAt: null,
});

/**
 * SOC 2's audit, open: the outside auditor admitted after one removed, its
 * requests open, answered and accepted. CPS 230's, open, the outside auditor
 * admitted, one request rejected. ISO 27001's, closed, the outside auditor
 * removed from it and someone else admitted, nothing raised. Newest first.
 */
const AUDITS = [
  audit(
    ISO,
    'ISO 27001 surveillance',
    ['iso27001'],
    '2026-11-01T10:00:00Z',
    '2026-11-05T10:00:00Z',
  ),
  audit(CPS230, 'CPS 230 review', ['cps230'], '2026-10-25T09:00:00Z'),
  audit(SOC2, 'SOC 2 Type II', ['soc2'], '2026-10-20T09:00:00Z'),
];
const MEMBERS = [
  member(
    SOC2,
    'k-lowe',
    'k.lowe',
    '2026-10-20T09:05:00Z',
    '2026-10-24T15:00:00Z',
  ),
  member(SOC2, SOMEONE, 'e.marsh', '2026-10-20T09:06:00Z'),
  member(SOC2, 'j-ade', 'j.ade', '2026-10-21T09:00:00Z'),
  member(CPS230, SOMEONE, 'e.marsh', '2026-10-25T09:05:00Z'),
  member(
    ISO,
    SOMEONE,
    'e.marsh',
    '2026-11-01T10:05:00Z',
    '2026-11-02T10:00:00Z',
  ),
  member(ISO, 'p-ng', 'p.ng', '2026-11-01T10:06:00Z'),
];
const REQUESTS = [
  request(SOC2, 'accepted', '2026-10-21T08:00:00Z'),
  request(SOC2, 'answered', '2026-10-23T08:00:00Z'),
  request(SOC2, 'open', '2026-10-28T08:00:00Z'),
  request(SOC2, 'open', '2026-10-29T08:00:00Z'),
  request(CPS230, 'rejected', '2026-10-26T08:00:00Z'),
];

/**
 * The workspace's tables as the service reads them, each query answered as
 * Postgres would: the grouped ones counted here, each listing the audits it
 * was asked about (`tallied`), so a test can see whose were counted. Reads are
 * drizzle's own builder, so a subquery renders as it would against Postgres.
 */
function workspaceDb() {
  const dialect = new PgDialect();
  const builder = new QueryBuilder();
  const tallied: string[][] = [];
  const answer = (
    table: unknown,
    fields: Record<string, unknown> | undefined,
    { sql, params: p }: { sql: string; params: unknown[] },
  ): unknown[] => {
    const shape = Object.keys(fields ?? {})
      .sort()
      .join(',');
    // The audits the asker is a current member of, its subject the last
    // parameter: every one, or the one named first.
    if (table === audits && sql.includes('exists')) {
      const subject = p[p.length - 1];
      const mine = AUDITS.filter((a) =>
        MEMBERS.some(
          (m) => m.auditId === a.id && m.subject === subject && !m.removedAt,
        ),
      );
      return p.length > 1 ? mine.filter((a) => a.id === p[0]) : mine;
    }
    if (table === audits)
      return p.length ? AUDITS.filter((a) => p.includes(a.id)) : AUDITS;
    if (table === auditMembers && shape === 'admitted,audit,removed') {
      tallied.push(p as string[]);
      return (p as string[]).flatMap((audit) => {
        const rows = MEMBERS.filter((m) => m.auditId === audit);
        if (!rows.length) return [];
        const admitted = rows
          .filter((m) => !m.removedAt)
          .sort((a, b) => a.addedAt.getTime() - b.addedAt.getTime())
          .map((m) => m.username);
        return [{ audit, admitted, removed: rows.length - admitted.length }];
      });
    }
    // Whether the asker is a member of this audit now.
    if (table === auditMembers && shape === 'id')
      return MEMBERS.filter(
        (m) => m.auditId === p[0] && m.subject === p[1] && !m.removedAt,
      ).map((m) => ({ id: m.id }));
    // An audit's members, for its detail.
    if (table === auditMembers)
      return MEMBERS.filter((m) => m.auditId === p[0]);
    if (table === auditRequests && shape === 'audit,n,status') {
      tallied.push(p as string[]);
      const counted = new Map<string, number>();
      for (const r of REQUESTS.filter((r) => p.includes(r.auditId))) {
        const key = `${r.auditId} ${r.status}`;
        counted.set(key, (counted.get(key) ?? 0) + 1);
      }
      return [...counted].map(([key, n]) => {
        const [audit, status] = key.split(' ');
        return { audit, status, n };
      });
    }
    if (table === auditRequests)
      return REQUESTS.filter((r) => r.auditId === p[0]);
    if (table === auditRequestComments) return [];
    throw new Error(`No answer for a read of ${shape || 'whole rows'}.`);
  };
  const db = {
    select: (fields?: Record<string, never>) => ({
      from: (table: never) => {
        const query = (fields ? builder.select(fields) : builder.select()).from(
          table,
        );
        return Object.assign(query, {
          then: <T>(resolve: (rows: unknown[]) => T, reject: () => T) =>
            Promise.resolve()
              .then(() =>
                answer(table, fields, dialect.sqlToQuery(query.getSQL())),
              )
              .then(resolve, reject),
        });
      },
    }),
  };
  return { db, tallied };
}

/**
 * The workspace's reads over HTTP: the real `RolesGuard`, validation and
 * service, in front of its tables as `workspaceDb` holds them. The principal
 * is whoever the `x-roles` header says, as `JwtAuthGuard` would have put it
 * there.
 */
describe('WorkspaceController', () => {
  let app: INestApplication<App>;
  const { db, tallied } = workspaceDb();
  const evidence = {
    items: () =>
      CATALOGUE.evidence.map((e) => ({
        ...e,
        available: e.id !== 'sign-ins',
      })),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WorkspaceController],
      providers: [
        WorkspaceService,
        { provide: DRIZZLE, useValue: db },
        { provide: AccountsService, useValue: {} },
        { provide: EvidenceService, useValue: evidence },
        { provide: PackService, useValue: {} },
        { provide: SigningService, useValue: {} },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = module.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const roles = String(req.headers['x-roles'] ?? '')
        .split(',')
        .filter(Boolean);
      Object.assign(req, { user: { subject: SOMEONE, roles } });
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
  beforeEach(() => {
    tallied.length = 0;
  });

  const as = (roles: PrincipalRole[]) => (url: string) =>
    supertest(app.getHttpServer()).get(url).set('x-roles', roles.join(','));
  const auditor = as([GuardianRole.Auditor, GuardianRole.User]);
  const outsider = as([EXTERNAL_AUDITOR]);
  const user = as([GuardianRole.User]);
  /** A read's answer, as the route types it. */
  const read = async <T>(test: supertest.Test) =>
    (await test.expect(200)).body as T;

  it('reads to auditors and above and to an admitted outside auditor, and is 403 to a user', async () => {
    for (const url of [
      '/audit/audits',
      `/audit/audits/${SOC2}`,
      `/audit/audits/${SOC2}/evidence`,
    ]) {
      await user(url).expect(403);
      await auditor(url).expect(200);
      await outsider(url).expect(200);
    }
  });

  it('lists every audit to an auditor, each with who is admitted, how many were removed, and its requests by status', async () => {
    const listed = await read<AuditSummary[]>(auditor('/audit/audits'));
    expect(listed).toEqual([
      expect.objectContaining({
        id: ISO,
        status: 'closed',
        admitted: ['p.ng'],
        removed: 1,
        requestCounts: { open: 0, answered: 0, accepted: 0, rejected: 0 },
      }),
      expect.objectContaining({
        id: CPS230,
        admitted: ['e.marsh'],
        removed: 0,
        requestCounts: { open: 0, answered: 0, accepted: 0, rejected: 1 },
      }),
      expect.objectContaining({
        id: SOC2,
        admitted: ['e.marsh', 'j.ade'],
        removed: 1,
        requestCounts: { open: 2, answered: 1, accepted: 1, rejected: 0 },
      }),
    ]);
    // The audit, and its tallies: never the detail's rows.
    expect(Object.keys(listed[0]).sort()).toEqual([
      'admitted',
      'closedAt',
      'closedBy',
      'createdAt',
      'createdBy',
      'frameworks',
      'id',
      'name',
      'period',
      'removed',
      'requestCounts',
      'status',
    ]);
    // Two counts for the whole list, not a read an audit.
    expect(tallied).toEqual([
      [ISO, CPS230, SOC2],
      [ISO, CPS230, SOC2],
    ]);
  });

  it("lists to an outside auditor only the audits it is in now, counted from those alone, and no more than each one's detail shows it", async () => {
    const listed = await read<AuditSummary[]>(outsider('/audit/audits'));
    expect(listed.map((a) => a.id)).toEqual([CPS230, SOC2]);
    expect(tallied).toEqual([
      [CPS230, SOC2],
      [CPS230, SOC2],
    ]);
    // An audit it was removed from, or never in, is not found.
    await outsider(`/audit/audits/${ISO}`).expect(404);
    await outsider(`/audit/audits/${NOBODY}`).expect(404);

    const soc2 = listed.find((a) => a.id === SOC2)!;
    const { members, requests } = await read<AuditDetail>(
      outsider(`/audit/audits/${SOC2}`),
    );
    expect(soc2.admitted).toEqual(
      members.filter((m) => !m.removedAt).map((m) => m.username),
    );
    expect(soc2.removed).toBe(members.filter((m) => m.removedAt).length);
    for (const [status, count] of Object.entries(soc2.requestCounts))
      expect(requests.filter((r) => r.status === status)).toHaveLength(count);
  });

  it("names an audit's evidence items, only those its frameworks call on, and nothing of how the deployment is set up", async () => {
    const items = await read<EvidenceItem[]>(
      outsider(`/audit/audits/${CPS230}/evidence`),
    );
    expect(items.map((e) => e.id)).toEqual([
      'machine-inventory',
      'credential-renewals',
      'network-control-changes',
      'monitoring-coverage',
      'known-gaps',
    ]);
    expect(items[0]).toEqual({
      id: 'machine-inventory',
      name: 'Node inventory',
      kind: 'snapshot',
      description: CATALOGUE.evidence.find((e) => e.id === 'machine-inventory')!
        .description,
    });
    // Another audit's frameworks call on who signed in.
    const iso = await read<EvidenceItem[]>(
      auditor(`/audit/audits/${ISO}/evidence`),
    );
    expect(iso.map((e) => e.id)).toContain('sign-ins');
    // An outside auditor reads nothing of an audit it is not in.
    await outsider(`/audit/audits/${ISO}/evidence`).expect(404);
    await outsider('/audit/audits/not-an-id/evidence').expect(400);
  });
});

/**
 * What an audit's text fields hold: what was typed, without the spaces around
 * it, and nothing at all refused as empty rather than kept as ''.
 */
describe("an audit's text, as the pipe takes it", () => {
  const audit = {
    frameworks: ['soc2'],
    from: '2026-01-01T00:00:00Z',
    to: '2027-01-01T00:00:00Z',
  };
  const cases: [string, string, new () => object, object][] = [
    ['an audit', 'name', CreateAuditDto, audit],
    ['a request', 'title', RaiseDto, { body: 'Show them.' }],
    ['a request', 'body', RaiseDto, { title: 'Logs' }],
    ['a comment', 'body', CommentDto, {}],
    ['an answer', 'answer', AnswerDto, { evidence: [] }],
  ];

  it.each(cases)(
    "%s's %s is trimmed before it is checked",
    async (_what, field, dto, rest) => {
      const padded = plainToInstance(dto, {
        ...rest,
        [field]: '  Q3 access  ',
      });
      expect(await validate(padded)).toEqual([]);
      expect((padded as Record<string, unknown>)[field]).toBe('Q3 access');

      const blank = plainToInstance(dto, { ...rest, [field]: ' \n\t ' });
      expect((await validate(blank)).map((e) => e.property)).toEqual([field]);
    },
  );
});
