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
/** The last runs of REALM and of OTHER, each its own. */
const RUN_REALM = '5d1c2a5e-0000-4000-8000-0000000000aa';
const RUN_OTHER = '5d1c2a5e-0000-4000-8000-0000000000bb';
const THIRD = '0b6c1a5e-0000-4000-8000-0000000000cc';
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
const USER: GuardianPrincipal = {
  subject: 'una-sub',
  username: 'una',
  roles: [GuardianRole.User],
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
  /** Which accounts the caller sees on Service accounts: every one unless a spec bounds it, as a manager's. */
  let bound:
    | ((sa: {
        scopes: readonly string[];
        agentOwner?: string | null;
      }) => boolean)
    | null;
  /** The realms an owner runs a node in, for an agent bounded to them. */
  const realmsOfNodesOwnedBy = jest.fn<Promise<string[]>, [string, boolean?]>(
    () => Promise.resolve([]),
  );
  const realmAccess = {
    readableRealmIds,
    serviceAccountBound: jest.fn(() => Promise.resolve(bound)),
    realmsOfNodesOwnedBy,
  } as unknown as RealmAccessService;
  /** Root's agent is HUNTER; Alice's has the hunt on a 30-minute cadence. */
  const agentOf = (
    ownerSubject: string,
    cadence = DEFAULT_CADENCE.hunt,
  ): Agent => ({
    ownerSubject,
    ownerName: ownerSubject.replace(/-sub$/, ''),
    account: {
      id: `sa-${ownerSubject}`,
      subject: `service-account-agent-${ownerSubject}`,
      name: `agent-${ownerSubject.replace(/-sub$/, '')}`,
      clientId: `guardian-sa-agent-${ownerSubject.replace(/-sub$/, '')}`,
      realmScope: 'all',
      realmIds: [],
      scopes: ['findings:write', 'flow-records:read'],
      enabled: true,
      revoked: false,
    } as unknown as Agent['account'],
    blockNodes: false,
    admin: { withheld: [], granted: [] },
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
    bound = null;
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
      // A manager names only their own agent.
      bound = () => false;
      await expect(
        service().runs(MANAGER, { task: 'hunt', owner: 'root-sub' }),
      ).rejects.toThrow('A manager reads only their own agent.');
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

  /** Active realms as `realms` holds them: id, when each was made, and who made it. */
  const activeRealms = (...rows: [string, number, (string | null)?][]) =>
    answers.push([
      /from "realms"/,
      rows.map(([id, at, createdBy = null]) => [
        id,
        new Date(at).toISOString(),
        createdBy,
      ]),
    ]);
  /**
   * Each realm's last check-in, as the per-realm query answers it: where its
   * latest span ended, the newest run naming it and when that was checked in
   * (where the span ended, unless given).
   */
  const perRealm = (...rows: [string, number, string?, number?][]) =>
    answers.push([
      /from unnest/i,
      rows.map(([realm, to, id, at]) => ({
        realm,
        last_to: to,
        last_at: at ?? to,
        last_id: id ?? (realm === OTHER ? RUN_OTHER : RUN_REALM),
      })),
    ]);
  /** The by-id selects of a run `last` sent. */
  const byId = () =>
    statements.filter((s) =>
      /from "agent_runs" where "agent_runs"."id"/.test(s.text),
    );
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
      perRealm([REALM, NOW - 10 * MINUTE], [OTHER, NOW - 70 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 70 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toEqual({
        task: 'hunt',
        from: iso(NOW - 70 * MINUTE),
        behind: OTHER,
        run: expect.objectContaining({
          id: RUN_OTHER,
          to: iso(NOW - 70 * MINUTE),
        }) as unknown,
      });
      // The run of the realm furthest behind, not of the newest.
      expect(byId().map((s) => s.values[0])).toEqual([RUN_OTHER]);
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.values).toEqual(
        expect.arrayContaining(['root-sub', 'hunt', [REALM, OTHER]]),
      );
    });

    it('reads each realm’s last check-in by walking its runs newest first, not by gathering every run kept', async () => {
      readable = [REALM];
      activeRealms([REALM, LONG_AGO]);
      perRealm([REALM, NOW - 10 * MINUTE]);
      await service().last(HUNTER, 'hunt');
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.text).not.toMatch(/group by|array_agg/i);
      // The newest run naming the realm, then those checked in since its span ended.
      expect(query.text).toMatch(
        /order by run\.at desc, run\.id desc\s+limit 1/i,
      );
      expect(query.text).toMatch(
        /run\.at >= newest\.range_to - interval '300000 milliseconds'/i,
      );
      expect(query.text).toMatch(
        /order by run\.range_to desc, run\.at desc, run\.id desc\s+limit 1/i,
      );
    });

    it('keeps every named realm’s span while another was never named, starting that one a cadence back', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      // REALM stopped five hours ago; OTHER was never named. Hourly by default.
      perRealm([REALM, NOW - 300 * MINUTE]);
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toEqual({
        task: 'hunt',
        from: iso(NOW - 300 * MINUTE),
        behind: OTHER,
        run: null,
      });
      // A realm never named has no run to read.
      expect(byId()).toEqual([]);

      // REALM stopped ten minutes ago: the new realm's hour is the earliest.
      perRealm([REALM, NOW - 10 * MINUTE]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toMatchObject({
        from: iso(NOW - 60 * MINUTE),
        behind: OTHER,
        run: null,
      });
    });

    it('starts a realm never named one of the task’s own cadence back, not an hour', async () => {
      people[1] = agentOf('alice-sub', 24 * 60);
      activeRealms([REALM, LONG_AGO]);
      await expect(service().last(ADMIN, 'hunt', 'alice-sub')).resolves.toEqual(
        {
          task: 'hunt',
          from: iso(NOW - 24 * 60 * MINUTE),
          behind: REALM,
          run: null,
        },
      );
    });

    it('names the realm never named first, the one made first, as furthest behind', async () => {
      readable = [REALM, OTHER, THIRD];
      activeRealms(
        [REALM, LONG_AGO],
        [OTHER, NOW - 20 * MINUTE],
        [THIRD, NOW - 30 * MINUTE],
      );
      perRealm([REALM, NOW - 300 * MINUTE]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toMatchObject({
        from: iso(NOW - 300 * MINUTE),
        behind: THIRD,
        run: null,
      });
    });

    it('reads one realm’s own when a run is of that realm alone', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([OTHER, NOW - 70 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 70 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(
        service().last(HUNTER, 'hunt', undefined, OTHER),
      ).resolves.toMatchObject({
        from: iso(NOW - 70 * MINUTE),
        behind: OTHER,
        run: { to: iso(NOW - 70 * MINUTE), realms: [OTHER] },
      });
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));

      // A realm never named starts a cadence back.
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      await expect(
        service().last(HUNTER, 'hunt', undefined, REALM),
      ).resolves.toEqual({
        task: 'hunt',
        from: iso(NOW - 60 * MINUTE),
        behind: REALM,
        run: null,
      });
      await expect(
        service().last(MANAGER, 'hunt', undefined, THIRD),
      ).rejects.toThrow(ForbiddenException);
    });

    it('counts the agent’s own realms, not every realm its reader sees', async () => {
      scopedTo([OTHER]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm([OTHER, NOW - 10 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 10 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(service().last(ADMIN, 'hunt')).resolves.toMatchObject({
        from: iso(NOW - 10 * MINUTE),
        behind: OTHER,
      });
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));
    });

    it('counts for an agent bounded to its owner’s nodes only the realms they run in (S17)', async () => {
      people[0] = {
        ...people[0],
        account: {
          realmScope: 'owned-nodes',
          realmIds: [],
        } as unknown as Agent['account'],
      };
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      realmsOfNodesOwnedBy.mockResolvedValueOnce([OTHER]);
      perRealm([OTHER, NOW - 10 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 10 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(service().last(ADMIN, 'hunt')).resolves.toMatchObject({
        behind: OTHER,
      });
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));
      // Where its owner runs a node: one they only had once is no realm of its.
      expect(realmsOfNodesOwnedBy).toHaveBeenCalledWith(
        people[0].ownerSubject,
        true,
      );
    });

    it('counts for an own-created agent only the realms that account created', async () => {
      people[0] = {
        ...people[0],
        account: {
          subject: HUNTER.subject,
          realmScope: 'own-created',
          realmIds: [],
        } as unknown as Agent['account'],
      };
      activeRealms(
        [REALM, LONG_AGO, 'other-subject'],
        [OTHER, LONG_AGO, HUNTER.subject],
      );
      perRealm([OTHER, NOW - 10 * MINUTE]);
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 10 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(service().last(ADMIN, 'hunt')).resolves.toMatchObject({
        behind: OTHER,
      });
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      expect(query.values).toEqual(expect.arrayContaining([[OTHER]]));
    });

    it('is none with no agent, or no realm it covers that the caller sees', async () => {
      await expect(service().last(AUDITOR, 'hunt')).resolves.toBeNull();
      scopedTo([OTHER]);
      readable = [REALM];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toBeNull();
      expect(statements.some((s) => /from unnest/i.test(s.text))).toBe(false);
    });

    it('names the realm checked in longest ago as furthest behind, starting where the earliest span ended', async () => {
      readable = [REALM, OTHER];
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      // REALM was checked in ten minutes ago with a span that ended five
      // hours ago (an inventory with nothing newer); OTHER an hour ago.
      perRealm(
        [REALM, NOW - 300 * MINUTE, RUN_REALM, NOW - 10 * MINUTE],
        [OTHER, NOW - 70 * MINUTE, RUN_OTHER, NOW - 60 * MINUTE],
      );
      answers.push([
        /from "agent_runs"/,
        [runRow(NOW - 60 * MINUTE, { id: RUN_OTHER, realmIds: [OTHER] })],
      ]);
      await expect(service().last(HUNTER, 'hunt')).resolves.toMatchObject({
        from: iso(NOW - 300 * MINUTE),
        behind: OTHER,
        run: { id: RUN_OTHER },
      });
      expect(byId().map((s) => s.values[0])).toEqual([RUN_OTHER]);
      const query = statements.find((s) => /from unnest/i.test(s.text))!;
      // The last check-in is the newest run naming the realm; the span's end
      // is the latest of those checked in since.
      expect(query.text).toMatch(/newest\.id::text as last_id/i);
      expect(query.text).toMatch(/newest\.at\) \* 1000\)::float8 as last_at/i);
    });

    it('names the same realm furthest behind as the overdue state', async () => {
      for (const named of [
        [
          [REALM, NOW - 10 * MINUTE],
          [OTHER, NOW - 70 * MINUTE],
        ],
        [[REALM, NOW - 10 * MINUTE]],
      ] as [string, number][][]) {
        activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
        perRealm(...named);
        const last = await service().last(ADMIN, 'hunt');
        answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
        activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
        perRealm(...named);
        const [hunt] = await service().state(ADMIN);
        expect(last?.behind).toBe(OTHER);
        expect(hunt.behind).toBe(OTHER);
      }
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

    it('stays overdue by a realm long behind while a new realm, never hunted, is furthest behind', async () => {
      people[1] = {
        ...people[1],
        account: {
          realmScope: 'specific',
          realmIds: [REALM, OTHER],
        } as unknown as Agent['account'],
      };
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      activeRealms([REALM, LONG_AGO], [OTHER, NOW - 20 * MINUTE]);
      perRealm([REALM, NOW - 300 * MINUTE]);
      const [hunt] = await service().state(ADMIN, 'alice-sub');
      expect(hunt).toMatchObject({
        state: 'overdue',
        dueBy: iso(NOW - 240 * MINUTE),
        behind: OTHER,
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

    it('is on time while each realm is checked in on cadence, however long ago its span ended', async () => {
      // A plan checks in with its span ending at the inventory's newest
      // record: three cadences (of 30 minutes) before it checked in.
      people[1] = {
        ...people[1],
        account: {
          realmScope: 'specific',
          realmIds: [REALM, OTHER],
        } as unknown as Agent['account'],
      };
      answers.push([/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]]);
      activeRealms([REALM, LONG_AGO], [OTHER, LONG_AGO]);
      perRealm(
        [REALM, NOW - 100 * MINUTE, RUN_REALM, NOW - 10 * MINUTE],
        [OTHER, NOW - 200 * MINUTE, RUN_OTHER, NOW - 20 * MINUTE],
      );
      const [hunt] = await service().state(ADMIN, 'alice-sub');
      expect(hunt).toMatchObject({
        state: 'on-time',
        dueBy: iso(NOW + 40 * MINUTE),
        behind: OTHER,
      });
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
      // `everyone()` evaluates agents in parallel, so both agents' first task
      // (`hunt`) query runs before either agent's second task (`quantum-safety`).
      answers.push(
        [/from "agent_runs"/, [runRow(NOW - 10 * MINUTE)]],
        [/from "agent_runs"/, [runRow(NOW - 300 * MINUTE)]],
        [/from "agent_runs"/, []],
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
      expect(owners.sort()).toEqual([
        'alice-sub',
        'alice-sub',
        'root-sub',
        'root-sub',
      ]);
      await expect(service().everyone(USER)).rejects.toThrow(
        /service-accounts:read/,
      );
    });

    it('shows a manager only their own agent, asking whose each is', async () => {
      const within = {
        id: 'sa-in',
        realmScope: 'specific',
        realmIds: [REALM],
        scopes: ['nodes:read'],
      };
      people = [
        agentOf('root-sub'),
        agentOf('alice-sub', 30),
        { ...agentOf('bob-sub'), account: within as never },
      ];
      // As `RealmAccessService.serviceAccountBound` answers: another
      // person's agent is its owner's or an admin's.
      bound = (sa) => (sa.agentOwner ?? 'alice-sub') === 'alice-sub';
      const seen = await service().everyone(MANAGER);
      expect(seen.map((a) => a.owner)).toEqual(['alice-sub']);
      for (const owner of ['bob-sub', 'root-sub']) {
        await expect(service().state(MANAGER, owner)).rejects.toThrow(
          'A manager reads only their own agent.',
        );
      }
    });

    it('works out the caller’s realms once for every agent', async () => {
      readable = [REALM];
      await service().everyone(ADMIN);
      expect(readableRealmIds).toHaveBeenCalledTimes(1);
    });

    it('reports a revoked agent (account === null) as disabled, not blocking, not overdue, and with last() === null', async () => {
      people = [
        {
          ...agentOf('alice-sub', 30),
          account: null,
          blockNodes: true,
        },
      ];
      answers.push(
        [/from "realms"/, [[REALM, new Date(NOW - 300 * MINUTE), null]]],
        [/from "agent_runs"/, [runRow(NOW - 300 * MINUTE)]],
        [/from "agent_runs"/, []],
      );

      await expect(
        service().last(ADMIN, 'hunt', 'alice-sub'),
      ).resolves.toBeNull();

      reset();
      answers.push(
        [/from "realms"/, [[REALM, new Date(NOW - 300 * MINUTE), null]]],
        [/from "agent_runs"/, [runRow(NOW - 300 * MINUTE)]],
        [/from "agent_runs"/, []],
      );
      const [summary] = await service().everyone(ADMIN);
      expect(summary.account).toBeNull();
      expect(summary.blockNodes).toBe(false);
      expect(summary.tasks[0]).toMatchObject({
        task: 'hunt',
        enabled: false,
        state: 'on-time',
        dueBy: null,
        behind: null,
      });
      expect(summary.tasks[0].lastCheckIn).not.toBeNull();
      expect(
        statements.filter((s) => /from "realms"/.test(s.text)),
      ).toHaveLength(0);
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
