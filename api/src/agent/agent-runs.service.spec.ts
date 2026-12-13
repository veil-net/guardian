import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { AgentRunsService } from './agent-runs.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const OTHER = '0b6c1a5e-0000-4000-8000-0000000000bb';
const RUN = '5d1c2a5e-0000-4000-8000-000000000001';
const HUNTER: GuardianPrincipal = {
  subject: 'service-account-guardian-sa-ai-agent',
  username: 'guardian-sa-ai-agent',
  roles: [],
  kind: 'service',
  serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000aa',
  scopes: ['findings:write', 'flow-records:read'],
  realmScope: 'all',
};
const MANAGER: GuardianPrincipal = {
  subject: 'alice-sub',
  username: 'alice',
  roles: [GuardianRole.Manager],
};
const ADMIN: GuardianPrincipal = {
  subject: 'root-sub',
  username: 'root',
  roles: [GuardianRole.Admin],
};
const NOW = Date.UTC(2026, 11, 13, 12);
const MINUTE = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A run as `pg` hands it in array mode, in the table's column order. */
function runRow(at: number, over: Partial<schema.AgentRunRow> = {}): unknown[] {
  const row: schema.AgentRunRow = {
    id: RUN,
    task: 'hunt',
    at: new Date(at),
    rangeFrom: new Date(at - 60 * MINUTE),
    rangeTo: new Date(at),
    realmIds: [REALM],
    recordsExamined: 12_000,
    findingsWritten: 1,
    summary: 'One port scan from web1.',
    subject: HUNTER.subject,
    accountName: 'guardian-sa-ai-agent',
    ...over,
  };
  return Object.keys(getTableColumns(schema.agentRuns)).map(
    (k) => row[k as keyof schema.AgentRunRow],
  );
}

/**
 * Check-ins against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement and answers the rows a spec names for the first
 * statement each pattern matches.
 */
describe('AgentRunsService', () => {
  let statements: { text: string; values: unknown[] }[];
  let answers: [RegExp, unknown[][]][];
  let readable: string[] | null;

  const client = {
    query: jest.fn(
      (config: { text: string } | string, values: unknown[] = []) => {
        const text = typeof config === 'string' ? config : config.text;
        statements.push({ text, values });
        const at = answers.findIndex(([re]) => re.test(text));
        const rows = at >= 0 ? answers.splice(at, 1)[0][1] : [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    ),
  };
  const realmAccess = {
    readableRealmIds: jest.fn(() => Promise.resolve(readable)),
  } as unknown as RealmAccessService;
  const service = () =>
    new AgentRunsService(
      drizzle({ client, schema } as never) as unknown as Database,
      realmAccess,
    );
  const inserts = (table: string) =>
    statements.filter((s) => s.text.startsWith(`insert into "${table}"`));

  const CHECK_IN = {
    task: 'hunt' as const,
    from: iso(NOW - 60 * MINUTE),
    to: iso(NOW),
    realms: [REALM],
    recordsExamined: 12_000,
    findingsWritten: 1,
    summary: 'One port scan from web1.',
  };

  beforeEach(() => {
    statements = [];
    answers = [];
    readable = null;
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  describe('check-in', () => {
    it('records a run of the task, with the account that ran it', async () => {
      answers.push(
        [/from "realms"/, [[REALM]]],
        [/^insert into "agent_runs"/, [runRow(NOW)]],
      );
      await expect(service().checkIn(HUNTER, CHECK_IN)).resolves.toMatchObject({
        id: RUN,
        task: 'hunt',
        recordsExamined: 12_000,
      });
      const [insert] = inserts('agent_runs');
      expect(insert.values).toEqual(
        expect.arrayContaining([
          'hunt',
          12_000,
          1,
          'One port scan from web1.',
          HUNTER.subject,
          'guardian-sa-ai-agent',
        ]),
      );
    });

    it('is the agent’s, for a task its account holds', async () => {
      await expect(service().checkIn(MANAGER, CHECK_IN)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        service().checkIn(HUNTER, { ...CHECK_IN, task: 'quantum-safety' }),
      ).rejects.toThrow(/inventory:write/);
      expect(statements).toEqual([]);
    });

    it('refuses a range that ends before it starts, or in the future', async () => {
      await expect(
        service().checkIn(HUNTER, { ...CHECK_IN, from: iso(NOW + MINUTE) }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service().checkIn(HUNTER, {
          ...CHECK_IN,
          to: iso(NOW + 10 * MINUTE),
        }),
      ).rejects.toThrow(/future/);
    });

    it('refuses a realm the account may not see', async () => {
      readable = [REALM];
      answers.push([/from "realms"/, [[REALM], [OTHER]]]);
      await expect(
        service().checkIn(HUNTER, { ...CHECK_IN, realms: [REALM, OTHER] }),
      ).rejects.toThrow(`Realm ${OTHER} is not one this account may see.`);
      expect(inserts('agent_runs')).toEqual([]);
    });
  });

  describe('runs', () => {
    it('lists a task’s runs newest first, marking a gap over twice the cadence', async () => {
      answers.push(
        [/from "agent_tasks"/, []],
        [
          /from "agent_runs"/,
          [runRow(NOW), runRow(NOW - 60 * MINUTE), runRow(NOW - 200 * MINUTE)],
        ],
      );
      const page = await service().runs(MANAGER, { task: 'hunt', limit: 2 });
      expect(page.runs.map((r) => [r.at, r.gapBefore])).toEqual([
        [iso(NOW), false],
        [iso(NOW - 60 * MINUTE), true],
      ]);
      expect(page.next).not.toBeNull();
    });

    it('shows a scoped reader only runs that covered one of its realms', async () => {
      readable = [REALM];
      await service().runs(MANAGER, { task: 'hunt' });
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.text).toMatch(/"agent_runs"."realm_ids" && \$\d+/);
    });

    it('lets a reader of findings see the hunt and a reader of the inventory the quantum-safety task', async () => {
      const AUDITOR_ONLY_INVENTORY: GuardianPrincipal = {
        ...HUNTER,
        scopes: ['inventory:read'],
      };
      await expect(
        service().runs(AUDITOR_ONLY_INVENTORY, { task: 'hunt' }),
      ).rejects.toThrow(/findings:read/);
      await expect(
        service().runs(AUDITOR_ONLY_INVENTORY, { task: 'quantum-safety' }),
      ).resolves.toEqual({ runs: [], next: null });
    });
  });

  describe('state', () => {
    it('is overdue once the last check-in is older than twice the cadence', async () => {
      answers.push(
        [/from "agent_tasks"/, [['hunt', true, 30, new Date(NOW), 'root-sub']]],
        [/from "agent_runs"/, [runRow(NOW - 61 * MINUTE)]],
        [/from "agent_runs"/, []],
      );
      const [hunt, quantum] = await service().state(ADMIN);
      expect(hunt).toMatchObject({
        task: 'hunt',
        enabled: true,
        cadenceMinutes: 30,
        state: 'overdue',
        dueBy: iso(NOW - 1 * MINUTE),
      });
      // Never checked in, on its default weekly cadence.
      expect(quantum).toMatchObject({
        task: 'quantum-safety',
        enabled: false,
        cadenceMinutes: 7 * 24 * 60,
        state: 'never',
        lastCheckIn: null,
      });
    });

    it('is on time within twice the cadence, hourly by default for the hunt', async () => {
      answers.push([/from "agent_runs"/, [runRow(NOW - 119 * MINUTE)]]);
      const [hunt] = await service().state(MANAGER);
      expect(hunt).toMatchObject({ cadenceMinutes: 60, state: 'on-time' });
    });

    it('lets an admin set a task’s cadence', async () => {
      await service().setCadence(ADMIN, 'hunt', 15);
      const [upsert] = inserts('agent_tasks');
      expect(upsert.text).toMatch(/on conflict \("task"\) do update/);
      expect(upsert.values).toEqual(
        expect.arrayContaining(['hunt', 15, 'root-sub']),
      );
    });
  });

  it('deletes runs a year old', async () => {
    await service().prune();
    const del = statements.find((s) =>
      s.text.startsWith('delete from "agent_runs"'),
    )!;
    expect(del.values).toEqual([iso(NOW - 365 * 86_400_000)]);
  });
});
