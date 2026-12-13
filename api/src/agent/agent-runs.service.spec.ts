import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { encodeCursor } from '../common/paging';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { DEFAULT_CADENCE, type Agent } from './agent-account.service';
import type { AgentAccountService } from './agent-account.service';
import { AgentRunsService } from './agent-runs.service';
import { arrayRow, pgStandIn } from '../testing/pg-stand-in';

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
const AUDITOR: GuardianPrincipal = {
  subject: 'ada-sub',
  username: 'ada',
  roles: [GuardianRole.Auditor],
};
/** A service account that is no one's agent: a SOC tool's. */
const SOC: GuardianPrincipal = {
  ...HUNTER,
  subject: 'service-account-guardian-sa-soc',
  serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000cc',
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
    ownerSubject: 'root-sub',
    subject: HUNTER.subject,
    accountName: 'guardian-sa-ai-agent',
    ...over,
  };
  return arrayRow(schema.agentRuns, row);
}

/**
 * Check-ins against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement and answers the rows a spec names for the first
 * statement each pattern matches.
 */
describe('AgentRunsService', () => {
  let readable: string[] | null;

  const { client, statements, answers, reset } = pgStandIn();
  const readableRealmIds = jest.fn(() => Promise.resolve(readable));
  const realmAccess = { readableRealmIds } as unknown as RealmAccessService;
  /** Root's agent is HUNTER; Alice's has the hunt on a 30-minute cadence. */
  const agentOf = (
    ownerSubject: string,
    cadence = DEFAULT_CADENCE.hunt,
  ): Agent => ({
    ownerSubject,
    ownerName: ownerSubject.replace(/-sub$/, ''),
    account: null,
    blockNodes: false,
    redirectUris: [],
    tasks: {
      hunt: { enabled: true, cadenceMinutes: cadence },
      'quantum-safety': {
        enabled: false,
        cadenceMinutes: DEFAULT_CADENCE['quantum-safety'],
      },
    },
  });
  let people: Agent[];
  const agents = {
    find: jest.fn((owner: string) =>
      Promise.resolve(people.find((a) => a.ownerSubject === owner) ?? null),
    ),
    findByServiceAccount: jest.fn((id: string) =>
      Promise.resolve(
        id === HUNTER.serviceAccountId
          ? (people.find((a) => a.ownerSubject === 'root-sub') ?? null)
          : null,
      ),
    ),
    all: jest.fn(() => Promise.resolve(people)),
  };
  const service = () =>
    new AgentRunsService(
      drizzle({ client, schema } as never) as unknown as Database,
      realmAccess,
      agents as unknown as AgentAccountService,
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
    reset();
    readable = null;
    readableRealmIds.mockClear();
    people = [agentOf('root-sub'), agentOf('alice-sub', 30)];
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  describe('check-in', () => {
    it('records a run of the task, with the agent’s owner and the account that ran it', async () => {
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
          'root-sub',
          HUNTER.subject,
          'guardian-sa-ai-agent',
        ]),
      );
    });

    it('is an agent’s, for a task its account holds', async () => {
      await expect(service().checkIn(MANAGER, CHECK_IN)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service().checkIn(SOC, CHECK_IN)).rejects.toThrow(
        /no one's agent/,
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
      expect(inserts('agent_runs')).toEqual([]);
    });

    it('refuses a realm the account may not see, without asking which realms exist', async () => {
      readable = [REALM];
      await expect(
        service().checkIn(HUNTER, { ...CHECK_IN, realms: [REALM, OTHER] }),
      ).rejects.toThrow(`Realm ${OTHER} is not one this account may see.`);
      expect(statements).toEqual([]);
    });

    it('refuses a realm that does not exist, for an account that sees every realm', async () => {
      answers.push([/from "realms"/, [[REALM]]]);
      await expect(
        service().checkIn(HUNTER, { ...CHECK_IN, realms: [REALM, OTHER] }),
      ).rejects.toThrow(`Realm ${OTHER} is not one this account may see.`);
      expect(inserts('agent_runs')).toEqual([]);
    });
  });

  describe('runs', () => {
    it('lists a task’s runs of the caller’s own agent newest first, marking a gap over twice its cadence', async () => {
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW), runRow(NOW - 60 * MINUTE), runRow(NOW - 200 * MINUTE)],
      ]);
      const page = await service().runs(MANAGER, { task: 'hunt', limit: 2 });
      // Alice's cadence is 30 minutes: exactly twice it (an hour) is not a
      // gap; the 140 minutes before the second run is.
      expect(page.items.map((r) => [r.at, r.gapBefore])).toEqual([
        [iso(NOW), false],
        [iso(NOW - 60 * MINUTE), true],
      ]);
      expect(page.next).toBe(
        encodeCursor({ at: new Date(NOW - 60 * MINUTE), id: RUN }),
      );
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.text).toMatch(/"agent_runs"."owner_subject" = \$1/);
      expect(select.values[0]).toBe('alice-sub');
    });

    it('lets only a reader of every service account name another person’s agent', async () => {
      await service().runs(AUDITOR, { task: 'hunt', owner: 'alice-sub' });
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.values[0]).toBe('alice-sub');
      await expect(
        service().runs(MANAGER, { task: 'hunt', owner: 'root-sub' }),
      ).rejects.toThrow(/service-accounts:read/);
      await expect(
        service().runs(HUNTER, { task: 'hunt', owner: 'alice-sub' }),
      ).rejects.toThrow(/only its own/);
      await expect(service().runs(SOC, { task: 'hunt' })).rejects.toThrow(
        /no one's agent/,
      );
    });

    it('carries on from the page before, and refuses a cursor it never gave', async () => {
      const next = encodeCursor({ at: new Date(NOW - 60 * MINUTE), id: RUN });
      await service().runs(MANAGER, { task: 'hunt', cursor: next });
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.text).toMatch(
        /\("agent_runs"."at", "agent_runs"."id"\) < \(\$\d+::timestamptz, \$\d+::uuid\)/,
      );
      expect(select.values).toEqual(
        expect.arrayContaining([iso(NOW - 60 * MINUTE), RUN]),
      );

      statements.length = 0;
      const forged = Buffer.from(
        JSON.stringify(['2026-12-13T00:00:00.000Z', 'x']),
      ).toString('base64url');
      await expect(
        service().runs(MANAGER, { task: 'hunt', cursor: forged }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service().runs(MANAGER, {
          task: 'hunt',
          cursor: encodeCursor({ at: new Date(NOW), id: 'x' }),
        }),
      ).rejects.toThrow(BadRequestException);
      expect(statements).toEqual([]);
    });

    it('reads a period, newest first', async () => {
      await service().runs(MANAGER, {
        task: 'hunt',
        from: iso(NOW - 24 * 60 * MINUTE),
        to: iso(NOW),
      });
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.text).toMatch(/"agent_runs"."at" >= \$\d+/);
      expect(select.text).toMatch(/"agent_runs"."at" < \$\d+/);
      expect(select.text).toMatch(
        /order by "agent_runs"."at" desc, "agent_runs"."id" desc/,
      );
    });

    it('is empty for a person with no agent', async () => {
      await expect(service().runs(AUDITOR, { task: 'hunt' })).resolves.toEqual({
        items: [],
        next: null,
      });
      expect(statements).toEqual([]);
    });

    it('shows a scoped reader only runs that covered one of its realms, and only those of its realms', async () => {
      readable = [REALM];
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW, { realmIds: [REALM, OTHER] })],
      ]);
      const page = await service().runs(MANAGER, { task: 'hunt' });
      const select = statements.find((s) => /from "agent_runs"/.test(s.text))!;
      expect(select.text).toMatch(/"agent_runs"."realm_ids" && \$\d+/);
      expect(page.items[0].realms).toEqual([REALM]);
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
      ).resolves.toMatchObject({ items: [] });
    });
  });

  /** Active realms as `realms` holds them: id and when each was made. */
  const activeRealms = (...rows: [string, number][]) =>
    answers.push([
      /from "realms"/,
      rows.map(([id, at]) => [id, new Date(at).toISOString()]),
    ]);
  /** Each realm's newest check-in, as the per-realm query answers it. */
  const perRealm = (...rows: [string, number, number?][]) =>
    answers.push([
      /group by r\.realm_id/i,
      rows.map(([realm, at, to]) => ({
        realm,
        last_at: at,
        last_to: to ?? at - 30_000,
        last_id: RUN,
      })),
    ]);
  const LONG_AGO = NOW - 365 * 24 * 60 * MINUTE;
  /** Root's agent, an account of these realms. */
  const scopedTo = (realmIds: string[]) => {
    people[0] = {
      ...people[0],
      account: {
        realmScope: 'specific',
        realmIds,
      } as unknown as Agent['account'],
    };
  };

  describe('last check-in', () => {
    it('starts a run of every realm where the realm furthest behind stopped', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm(
        [REALM, NOW - 10 * MINUTE],
        [OTHER, NOW - 70 * MINUTE, NOW - 70 * MINUTE],
      );
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 70 * MINUTE, { realmIds: [OTHER] })],
      ]);
      const last = await service().last(HUNTER, 'hunt');
      expect(last).toMatchObject({ to: iso(NOW - 70 * MINUTE) });
      const query = statements.find((s) => /group by/i.test(s.text))!;
      expect(query.text).toMatch(/order by run.range_to desc/i);
      expect(query.values).toEqual(
        expect.arrayContaining(['root-sub', 'hunt', [REALM, OTHER]]),
      );
    });

    it('is none while a realm the agent sees was never covered', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([REALM, NOW - 10 * MINUTE]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toBeNull();
    });

    it('reads one realm’s own when a run is of that realm alone', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([OTHER, NOW - 70 * MINUTE, NOW - 70 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 70 * MINUTE, { realmIds: [OTHER] })],
      ]);
      await expect(
        service().last(HUNTER, 'hunt', undefined, OTHER),
      ).resolves.toMatchObject({
        to: iso(NOW - 70 * MINUTE),
        realms: [OTHER],
      });
      const query = statements.find((s) => /group by/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));
      await expect(
        service().last(
          MANAGER,
          'hunt',
          undefined,
          '0b6c1a5e-0000-4000-8000-0000000000cc',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('counts the agent’s own realms, not every realm its reader sees', async () => {
      scopedTo([OTHER]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([OTHER, NOW - 10 * MINUTE]);
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      await expect(service().last(ADMIN, 'hunt')).resolves.toMatchObject({
        to: iso(NOW - 10 * MINUTE),
      });
      const query = statements.find((s) => /group by/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));
    });
  });

  describe('state', () => {
    it('is overdue by the realm furthest behind, not by the newest check-in', async () => {
      // Alice's hunt is every 30 minutes; realm OTHER was last hunted 5 hours ago.
      people[1] = {
        ...people[1],
        account: {
          realmScope: 'specific',
          realmIds: [REALM, OTHER],
        } as unknown as Agent['account'],
      };
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([REALM, NOW - 10 * MINUTE], [OTHER, NOW - 300 * MINUTE]);
      const [hunt] = await service().state(ADMIN, 'alice-sub');
      expect(hunt).toMatchObject({
        state: 'overdue',
        dueBy: iso(NOW - 240 * MINUTE),
        behind: OTHER,
        lastCheckIn: { at: iso(NOW - 10 * MINUTE) },
      });
    });

    it('gives a realm never hunted twice the cadence from when it was made', async () => {
      people[1] = {
        ...people[1],
        account: {
          realmScope: 'specific',
          realmIds: [REALM, OTHER],
        } as unknown as Agent['account'],
      };
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      activeRealms([REALM, LONG_AGO], [OTHER, NOW - 20 * MINUTE]);
      perRealm([REALM, NOW - 10 * MINUTE]);
      const [hunt] = await service().state(ADMIN, 'alice-sub');
      expect(hunt).toMatchObject({
        state: 'on-time',
        dueBy: iso(NOW + 40 * MINUTE),
        behind: OTHER,
      });

      // Made long ago and never hunted: overdue at once.
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([REALM, NOW - 10 * MINUTE]);
      const [again] = await service().state(ADMIN, 'alice-sub');
      expect(again).toMatchObject({ state: 'overdue', behind: OTHER });
    });

    it('never calls a task that is off overdue', async () => {
      people = [
        {
          ...agentOf('alice-sub', 30),
          tasks: {
            hunt: { enabled: false, cadenceMinutes: 30 },
            'quantum-safety': {
              enabled: false,
              cadenceMinutes: DEFAULT_CADENCE['quantum-safety'],
            },
          },
        },
      ];
      answers.push([/from "agent_runs"/, [runRow(NOW - 300 * MINUTE)]]);
      const [hunt] = await service().state(ADMIN, 'alice-sub');
      expect(hunt).toMatchObject({
        enabled: false,
        state: 'on-time',
        dueBy: null,
      });
      expect(hunt.lastCheckIn).not.toBeNull();
    });

    it('is overdue once the agent’s last check-in is older than twice its cadence', async () => {
      answers.push(
        [/from "agent_runs"/, [runRow(NOW - 61 * MINUTE)]],
        [/from "agent_runs"/, []],
      );
      const [hunt, quantum] = await service().state(ADMIN, 'alice-sub');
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
      const [hunt] = await service().state(ADMIN);
      expect(hunt).toMatchObject({ cadenceMinutes: 60, state: 'on-time' });
    });

    it('is each agent’s own: one overdue says nothing of another', async () => {
      answers.push(
        [/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]],
        [/from "agent_runs"/, []],
        [/from "agent_runs"/, [runRow(NOW - 300 * MINUTE)]],
        [/from "agent_runs"/, []],
      );
      const [root, alice] = await service().everyone(ADMIN);
      expect([root.owner, root.tasks[0].state]).toEqual([
        'root-sub',
        'on-time',
      ]);
      expect([alice.owner, alice.tasks[0].state]).toEqual([
        'alice-sub',
        'overdue',
      ]);
      const owners = statements
        .filter((s) => /from "agent_runs"/.test(s.text))
        .map((s) => s.values[0]);
      expect(owners).toEqual([
        'root-sub',
        'root-sub',
        'alice-sub',
        'alice-sub',
      ]);
      await expect(service().everyone(MANAGER)).rejects.toThrow(
        /service-accounts:read/,
      );
    });

    it('works out the caller’s realms once for every agent', async () => {
      readable = [REALM];
      await service().everyone(ADMIN);
      expect(readableRealmIds).toHaveBeenCalledTimes(1);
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
