import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { FIELDS } from '../flow-records/flow-query.dto';
import type { ReportFindingDto } from './findings.dto';
import { FindingsService } from './findings.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE = '6f1c2a5e-0000-4000-8000-000000000001';
const STRANGER = '6f1c2a5e-0000-4000-8000-000000000002';
const FINDING = '7a1c2a5e-0000-4000-8000-0000000000f1';
const AGENT: GuardianPrincipal = {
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
const AUDITOR: GuardianPrincipal = {
  subject: 'bob-sub',
  username: 'bob',
  roles: [GuardianRole.Auditor],
};
const NOW = Date.UTC(2026, 11, 13, 12);
const DAY = 86_400_000;

/** A finding row as `pg` hands it in array mode, in the table's column order. */
function findingRow(over: Partial<schema.FindingRow> = {}): unknown[] {
  const row: schema.FindingRow = {
    id: FINDING,
    realmId: REALM,
    key: 'scan-from-web1',
    title: 'Port scan from web1',
    summary: 'web1 reached 400 ports on db1 in a minute.',
    severity: 'high',
    category: 'scanning',
    confidence: 'medium',
    status: 'open',
    statusBy: 'agent',
    nodeIds: [NODE],
    actions: [],
    queries: [],
    reportedBy: 'guardian-sa-ai-agent',
    previousId: null,
    firstSeen: new Date(NOW - DAY),
    lastSeen: new Date(NOW - DAY / 2),
    createdAt: new Date(NOW - DAY),
    updatedAt: new Date(NOW - DAY / 2),
    acknowledgedAt: null,
    ...over,
  };
  return Object.keys(getTableColumns(schema.findings)).map(
    (k) => row[k as keyof schema.FindingRow],
  );
}

/** A flow record as `recordsById` selects it: every field, then the node's name. */
function recordRow(id: number): unknown[] {
  const fields: Record<string, unknown> = {
    id,
    nodeId: NODE,
    startTime: new Date(NOW - 2 * 3_600_000),
    endTime: new Date(NOW - 3_600_000),
    process: 'nmap',
  };
  return [...FIELDS.map((f) => fields[f] ?? null), 'web1'];
}

/**
 * The findings against Drizzle's own SQL, through a stand-in for `pg` that
 * records each statement and answers the rows a spec names for the first
 * statement each pattern matches.
 */
describe('FindingsService', () => {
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
    new FindingsService(
      drizzle({ client, schema } as never) as unknown as Database,
      realmAccess,
    );
  const writes = (table: string) =>
    statements.filter((s) =>
      new RegExp(`^(insert into|update|delete from) "${table}"`).test(s.text),
    );
  const events = () => writes('finding_events').map((s) => s.values);

  const REPORT: ReportFindingDto = {
    key: 'scan-from-web1',
    title: 'Port scan from web1',
    summary: 'web1 reached 400 ports on db1 in a minute.',
    severity: 'high',
    category: 'scanning',
    confidence: 'medium',
    nodes: [NODE],
    records: [41, 42],
    actions: [{ kind: 'block_node', node: NODE, reason: 'It is scanning.' }],
  };

  /** What a report of REPORT reads before it writes. */
  const realmHas = (latest: unknown[] | null, evidence = 0) => {
    answers.push(
      [/from "nodes"/, [[NODE]]],
      [/from "flow_records"/, [recordRow(41), recordRow(42)]],
      [/from "findings" where .*"key"/, latest ? [latest] : []],
      [/count\(\*\).*"finding_evidence"/, [[evidence]]],
      [/^insert into "findings"/, [[FINDING]]],
    );
  };

  beforeEach(() => {
    statements = [];
    answers = [];
    readable = null;
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  describe('report', () => {
    it('is an agent’s: a person is refused before anything is read', async () => {
      await expect(service().report(REALM, MANAGER, REPORT)).rejects.toThrow(
        ForbiddenException,
      );
      expect(statements).toEqual([]);
    });

    it('refuses a finding with no evidence', async () => {
      const bare = { ...REPORT, records: [] };
      await expect(service().report(REALM, AGENT, bare)).rejects.toThrow(
        /at least one flow record or saved query/,
      );
      expect(statements).toEqual([]);
    });

    it('refuses an action about a node the finding is not about', async () => {
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          actions: [{ kind: 'block_node', node: STRANGER, reason: 'x' }],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(statements).toEqual([]);
    });

    it('refuses a node that is not the realm’s', async () => {
      answers.push([/from "nodes"/, []]);
      await expect(service().report(REALM, AGENT, REPORT)).rejects.toThrow(
        `Node ${NODE} is not one of this realm's`,
      );
      expect(writes('findings')).toEqual([]);
    });

    it('refuses a record the realm’s store does not hold, and says why', async () => {
      answers.push(
        [/from "nodes"/, [[NODE]]],
        [/from "flow_records"/, [recordRow(41)]],
      );
      await expect(service().report(REALM, AGENT, REPORT)).rejects.toThrow(
        /No flow record 42 in this realm: it may have passed the store's retention/,
      );
      expect(writes('findings')).toEqual([]);
    });

    it('opens a finding, copies each record whole, and logs who reported it', async () => {
      realmHas(null);
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'created',
        status: 'open',
      });
      // One report of a key at a time.
      expect(statements.some((s) => /pg_advisory_xact_lock/.test(s.text))).toBe(
        true,
      );
      const [insert] = writes('findings');
      expect(insert.values).toEqual(
        expect.arrayContaining([
          REALM,
          'scan-from-web1',
          'high',
          'guardian-sa-ai-agent',
          JSON.stringify([
            {
              kind: 'block_node',
              nodeId: NODE,
              reason: 'It is scanning.',
              done: null,
            },
          ]),
        ]),
      );
      const [evidence] = writes('finding_evidence');
      expect(evidence.values).toEqual(
        expect.arrayContaining([FINDING, 41, 42]),
      );
      expect(
        evidence.values.some(
          (v) => typeof v === 'string' && v.includes('"process":"nmap"'),
        ),
      ).toBe(true);
      expect(events()).toEqual([
        expect.arrayContaining([
          FINDING,
          'agent',
          AGENT.subject,
          'guardian-sa-ai-agent',
          'reported',
        ]),
      ]);
    });

    it('suggesting a block blocks nothing: the store of findings is all it writes', async () => {
      realmHas(null);
      await service().report(REALM, AGENT, REPORT);
      for (const s of statements) {
        if (/^(insert|update|delete)/.test(s.text)) {
          expect(s.text).toMatch(/^(insert into|update) "finding/);
        }
      }
    });

    it('adds to an open finding with its key, raising its severity', async () => {
      realmHas([FINDING, 'open', 'medium', [], []]);
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'added',
        status: 'open',
      });
      expect(writes('findings').map((s) => s.text.slice(0, 16))).toEqual([
        'update "findings',
      ]);
      expect(writes('findings')[0].values).toContain('high');
      expect(events()[0]).toContain('added');
    });

    it('after Not a threat, records a report as seen again and leaves its status', async () => {
      realmHas([FINDING, 'not-a-threat', 'high', [], []]);
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'seen-again',
        status: 'not-a-threat',
      });
      expect(writes('findings')[0].text).not.toMatch(/"status"/);
      expect(events()[0]).toContain('seen-again');
    });

    it('after Not a threat, reopens it for a more severe report', async () => {
      realmHas([FINDING, 'not-a-threat', 'low', [], []]);
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'reopened',
        status: 'open',
      });
      expect(writes('findings')[0].values).toEqual(
        expect.arrayContaining(['open', 'agent', 'high']),
      );
      expect(events()[0]).toContain('reopened');
    });

    it('after Resolved, opens a new finding linked to the old one', async () => {
      const OLD = '7a1c2a5e-0000-4000-8000-0000000000f0';
      realmHas([OLD, 'resolved', 'high', [], []]);
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'created',
        status: 'open',
      });
      expect(writes('findings')[0].values).toContain(OLD);
    });

    it('holds a finding to its most records', async () => {
      realmHas([FINDING, 'open', 'high', [], []], 999);
      await expect(service().report(REALM, AGENT, REPORT)).rejects.toThrow(
        /at most 1000 flow records/,
      );
      expect(writes('finding_evidence')).toEqual([]);
    });
  });

  describe('update', () => {
    it('closes a finding the agent judges benign', async () => {
      answers.push([/from "findings" where/, [findingRow()]]);
      await expect(
        service().update(REALM, AGENT, FINDING, {
          close: true,
          note: 'A scheduled backup.',
        }),
      ).resolves.toMatchObject({ id: FINDING, status: 'not-a-threat' });
      expect(writes('findings')[0].values).toEqual(
        expect.arrayContaining(['not-a-threat', 'agent']),
      );
      expect(events()[0]).toEqual(expect.arrayContaining(['agent', 'status']));
    });

    it('leaves a status a person set as they set it', async () => {
      answers.push([
        /from "findings" where/,
        [findingRow({ status: 'acknowledged', statusBy: 'person' })],
      ]);
      await expect(
        service().update(REALM, AGENT, FINDING, { close: true }),
      ).rejects.toThrow(ConflictException);
      expect(writes('findings')).toEqual([]);
    });

    it('lowers severity and adds a note, on the timeline', async () => {
      answers.push([/from "findings" where/, [findingRow()]]);
      await service().update(REALM, AGENT, FINDING, {
        severity: 'low',
        note: 'Only one host answered.',
      });
      expect(writes('findings')[0].values).toContain('low');
      const [event] = events();
      expect(event).toContain('updated');
      expect(
        event.some(
          (v) => typeof v === 'string' && v.includes('Only one host answered.'),
        ),
      ).toBe(true);
    });

    it('is the realm’s finding or none', async () => {
      await expect(
        service().update(REALM, AGENT, FINDING, { note: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('is an agent’s', async () => {
      await expect(
        service().update(REALM, MANAGER, FINDING, { note: 'x' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('a person’s decision', () => {
    it('acknowledges, once, and logs who', async () => {
      answers.push([/from "findings" where/, [findingRow()]]);
      await expect(
        service().setStatus(REALM, MANAGER, FINDING, {
          status: 'acknowledged',
        }),
      ).resolves.toMatchObject({ status: 'acknowledged' });
      const [update] = writes('findings');
      expect(update.text).toMatch(/coalesce\("findings"."acknowledged_at"/);
      expect(update.values).toEqual(
        expect.arrayContaining(['acknowledged', 'person']),
      );
      expect(events()[0]).toEqual(
        expect.arrayContaining(['person', 'alice-sub', 'alice', 'status']),
      );
    });

    it('is a person’s: the agent closes through an update', async () => {
      await expect(
        service().setStatus(REALM, AGENT, FINDING, { status: 'resolved' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('ticks a suggested step done, with who and when', async () => {
      answers.push([
        /from "findings" where/,
        [
          findingRow({
            actions: [
              { kind: 'inspect_host', nodeId: NODE, reason: 'r', done: null },
            ],
          }),
        ],
      ]);
      await service().actionDone(REALM, MANAGER, FINDING, 0);
      const [update] = writes('findings');
      expect(
        update.values.some(
          (v) =>
            typeof v === 'string' &&
            v.includes(
              `"done":{"by":"alice","at":"${new Date(NOW).toISOString()}"}`,
            ),
        ),
      ).toBe(true);
      expect(events()[0]).toContain('action-done');
    });

    it('refuses a step the finding does not suggest', async () => {
      answers.push([/from "findings" where/, [findingRow()]]);
      await expect(
        service().actionDone(REALM, MANAGER, FINDING, 3),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('reading', () => {
    it('lists only the caller’s realms', async () => {
      readable = [];
      await expect(service().list(MANAGER, {})).resolves.toEqual({
        findings: [],
        next: null,
      });
      expect(statements).toEqual([]);

      readable = [REALM];
      await service().list(MANAGER, { status: ['open'] });
      const [select] = statements;
      expect(select.text).toMatch(/"findings"."realm_id" in \(\$\d+\)/);
      expect(select.values).toEqual(expect.arrayContaining([REALM, 'open']));
    });

    it('shows evidence rows only to one who may read the flow store', async () => {
      const AGENT_NO_RECORDS: GuardianPrincipal = {
        ...AGENT,
        scopes: ['findings:read'],
      };
      answers.push(
        [/from "findings" where/, [findingRow()]],
        [/count\(\*\).*"finding_evidence"/, [[2]]],
      );
      const seen = await service().get(REALM, AGENT_NO_RECORDS, FINDING);
      expect(seen.evidence).toBeNull();
      expect(seen.evidenceCount).toBe(2);
      expect(statements.some((s) => /select .*"record"/.test(s.text))).toBe(
        false,
      );

      answers.push(
        [/from "findings" where/, [findingRow()]],
        [/count\(\*\).*"finding_evidence"/, [[1]]],
        [
          /from "finding_evidence"/,
          [[41, { id: '41', process: 'nmap' }, new Date(NOW)]],
        ],
      );
      const auditor = await service().get(REALM, AUDITOR, FINDING);
      expect(auditor.evidence).toEqual([
        {
          recordId: 41,
          record: { id: '41', process: 'nmap' },
          addedAt: new Date(NOW).toISOString(),
        },
      ]);
    });
  });

  describe('summary', () => {
    const FROM = new Date(NOW - 2 * DAY).toISOString();

    it('counts the open findings by severity and category, and each day’s by severity', async () => {
      readable = [REALM];
      answers.push(
        [
          /group by "findings"."severity", "findings"."category"/,
          [
            ['critical', 'scanning', 1],
            ['high', 'scanning', 2],
            ['medium', 'exfiltration', 1],
          ],
        ],
        [
          /floor\(extract\(epoch/,
          [
            [0, 'high', 1],
            [2, 'critical', 1],
            [2, 'medium', 3],
          ],
        ],
        [/count\(\*\) filter/, [[5, 2]]],
        [/percentile_cont/, [[38.5]]],
      );
      const s = await service().summary(MANAGER, { from: FROM, days: 3 });
      expect(s).toEqual({
        from: FROM,
        days: 3,
        open: { critical: 1, high: 2, medium: 1, low: 0, info: 0 },
        openByCategory: { scanning: 3, exfiltration: 1 },
        perDay: [
          { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
          { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
          { critical: 1, high: 0, medium: 3, low: 0, info: 0 },
        ],
        newLastWeek: 5,
        closedByAgentLastWeek: 2,
        acknowledgeMedianMinutes: 38.5,
      });
      const open = statements[0];
      expect(open.text).toMatch(/"findings"."realm_id" in \(\$\d+\)/);
      expect(open.values).toEqual(
        expect.arrayContaining([REALM, 'open', 'acknowledged']),
      );
      expect(statements[1].values).toEqual(expect.arrayContaining([FROM]));
      expect(statements[1].text).toMatch(/group by 1, "findings"."severity"/);
    });

    it('starts at the day the window opens, and reads nothing for one with no realm', async () => {
      readable = [];
      const s = await service().summary(MANAGER, {});
      expect(statements).toEqual([]);
      expect(s.days).toBe(30);
      expect(s.from).toBe(new Date(Date.UTC(2026, 10, 14)).toISOString());
      expect(s.perDay).toHaveLength(30);
      expect(s.acknowledgeMedianMinutes).toBeNull();

      readable = [REALM];
      await expect(
        service().summary(MANAGER, { realm: STRANGER }),
      ).resolves.toMatchObject({ newLastWeek: 0 });
      expect(statements).toEqual([]);
    });
  });

  describe('retention', () => {
    it('deletes findings a year after their last change, and evidence after 90 days', async () => {
      await service().prune();
      const [findings] = writes('findings');
      const [evidence] = writes('finding_evidence');
      expect(findings.text).toMatch(/"updated_at" < \$1/);
      expect(findings.values).toEqual([
        new Date(NOW - 365 * DAY).toISOString(),
      ]);
      expect(evidence.text).toMatch(/"added_at" < \$1/);
      expect(evidence.values).toEqual([new Date(NOW - 90 * DAY).toISOString()]);
    });
  });
});
