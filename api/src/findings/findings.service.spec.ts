import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { encodeCursor } from '../common/paging';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import { FIELDS } from '../flow-records/flow-query.dto';
import type { ReportFindingDto } from './findings.dto';
import { FindingsService } from './findings.service';
import { arrayRow, pgStandIn } from '../testing/pg-stand-in';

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
/** The agent's account without `flow-records:read`: it reads findings, not the records they cite. */
const AGENT_NO_RECORDS: GuardianPrincipal = {
  ...AGENT,
  scopes: ['findings:read'],
};
/** A person whose role is user alone: they read the findings on their own nodes. */
const USER: GuardianPrincipal = {
  subject: 'carol-sub',
  username: 'carol',
  roles: [GuardianRole.User],
};
/** A finding about the caller's own nodes alone, and about one at least. */
const OWNED_ONLY =
  /cardinality\("findings"\."node_ids"\) > 0 and "findings"\."node_ids" <@ array\(select "nodes"\."id" from "nodes" where "nodes"\."owner_subject" = \$\d+\)/;
/** A finding a person's own agent reported, kept on the finding. */
const REPORTED_FOR = /"findings"."reported_for" = \$\d+/;
const DEFAULT_LIMIT = 50;
const NOW = Date.UTC(2026, 11, 13, 12);
const DAY = 86_400_000;
/** A saved query's window: the hour before NOW. */
const W = {
  from: new Date(NOW - 3_600_000).toISOString(),
  to: new Date(NOW).toISOString(),
};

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
    reportedFor: null,
    previousId: null,
    firstSeen: new Date(NOW - DAY),
    lastSeen: new Date(NOW - DAY / 2),
    createdAt: new Date(NOW - DAY),
    updatedAt: new Date(NOW - DAY / 2),
    acknowledgedAt: null,
    ...over,
  };
  return arrayRow(schema.findings, row);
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
  let readable: string[] | null;

  const pg = pgStandIn();
  const { client, statements, answers, reset } = pg;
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

  /** The finding a key names, as the report's locked select reads it. */
  const keyed = (
    status: schema.FindingStatus,
    severity: schema.FindingSeverity,
    over: {
      id?: string;
      nodeIds?: string[];
      actions?: schema.SuggestedAction[];
      queries?: schema.SavedQuery[];
    } = {},
  ): unknown[] => [
    over.id ?? FINDING,
    status,
    severity,
    over.nodeIds ?? [NODE],
    over.actions ?? [],
    over.queries ?? [],
  ];

  /** What a report of REPORT reads before it writes: `held` of its records the finding already has. */
  const realmHas = (latest: unknown[] | null, evidence = 0, held = 0) => {
    answers.push(
      [/from "nodes"/, [[NODE]]],
      [/from "flow_records"/, [recordRow(41), recordRow(42)]],
      [/from "findings" where .*"key"/, latest ? [latest] : []],
      [/count\(\*\).*"finding_evidence"/, [[evidence, held]]],
      [/^insert into "findings"/, [[FINDING]]],
    );
  };
  const keyedSelect = () =>
    statements.find((s) => /from "findings" where .*"key"/.test(s.text))!;
  /** The JSON of a statement's values, to look for what it carried. */
  const carried = (values: unknown[]) =>
    values.filter((v): v is string => typeof v === 'string').join('\n');

  beforeEach(() => {
    reset();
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
      realmHas(null);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          actions: [{ kind: 'block_node', node: STRANGER, reason: 'x' }],
        }),
      ).rejects.toThrow(
        `A suggested block_node names node ${STRANGER}, which is not among this finding's nodes`,
      );
      expect(writes('findings')).toEqual([]);
    });

    it('takes an action about a node the finding already has, though this report names none', async () => {
      realmHas(keyed('open', 'high', { nodeIds: [NODE] }));
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          nodes: [],
          actions: [{ kind: 'inspect_host', node: NODE, reason: 'Look.' }],
        }),
      ).resolves.toMatchObject({ outcome: 'added' });
    });

    it('refuses a block, unblock or revoke that names no node', async () => {
      for (const kind of [
        'block_node',
        'unblock_node',
        'revoke_node',
      ] as const) {
        await expect(
          service().report(REALM, AGENT, {
            ...REPORT,
            actions: [{ kind, reason: 'It is scanning.' }],
          }),
        ).rejects.toThrow(`A suggested ${kind} needs the node it is about`);
      }
      expect(statements).toEqual([]);
    });

    it('refuses a saved query its tool would not run again, and says why', async () => {
      const query = (args: Record<string, unknown>) => ({
        ...REPORT,
        records: [],
        queries: [{ tool: 'search_flow_records' as const, arguments: args }],
      });
      // As the MCP tool was called, with the realm in its arguments.
      await expect(
        service().report(
          REALM,
          AGENT,
          query({ realmId: REALM, process: ['nc'] }),
        ),
      ).rejects.toThrow(
        /Saved query 1 \(search_flow_records\).*realmId should not exist/,
      );
      await expect(
        service().report(REALM, AGENT, query({ process: 'python3' })),
      ).rejects.toThrow(/process must be an array/);
      // A rerun shows the window the agent cited, so the query names it.
      await expect(
        service().report(REALM, AGENT, query({ process: ['nc'] })),
      ).rejects.toThrow(
        /Saved query 1 \(search_flow_records\) needs from and to/,
      );
      await expect(
        service().report(
          REALM,
          AGENT,
          query({ from: new Date(NOW - 8 * DAY).toISOString(), to: W.to }),
        ),
      ).rejects.toThrow(/spans at most 7 days/);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          queries: [
            {
              tool: 'summarize_flow_records',
              arguments: { from: '2026-12-13T10:00:00.000Z' },
            },
          ],
        }),
      ).rejects.toThrow(/Saved query 1 \(summarize_flow_records\).*groupBy/);
      // A refusal search takes a refusal's filters, not a flow's.
      await expect(
        service().report(
          REALM,
          AGENT,
          query({ kind: 'refusals', process: ['nc'], ...W }),
        ),
      ).rejects.toThrow(/a refusals query takes no `process` filter/);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          queries: [
            {
              tool: 'summarize_flow_records',
              arguments: { kind: 'probes', groupBy: ['stage'], ...W },
            },
          ],
        }),
      ).rejects.toThrow(/a probes query groups by no `stage`/);
      // A flows query is held to flows' filters too: a probe's is refused, not dropped.
      await expect(
        service().report(REALM, AGENT, query({ direction: 'outbound', ...W })),
      ).rejects.toThrow(/a flows query takes no `direction` filter/);
      expect(statements).toEqual([]);

      // A refusal summary sorted by its own size, and a probe search, are saved.
      realmHas(null);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          queries: [
            {
              tool: 'summarize_flow_records',
              arguments: {
                kind: 'refusals',
                groupBy: ['stage'],
                sort: 'refusals',
                ...W,
              },
            },
            {
              tool: 'search_flow_records',
              arguments: { kind: 'probes', direction: 'outbound', ...W },
            },
          ],
        }),
      ).resolves.toMatchObject({ outcome: 'created' });

      realmHas(null);
      await expect(
        service().report(
          REALM,
          AGENT,
          query({
            from: '2026-12-13T10:00:00.000Z',
            to: '2026-12-13T11:00:00.000Z',
            process: ['nc'],
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'created' });
    });

    it('refuses a span that ends before it starts, or in the future', async () => {
      realmHas(null);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          firstSeen: new Date(NOW).toISOString(),
          lastSeen: new Date(NOW - DAY).toISOString(),
        }),
      ).rejects.toThrow(/after it was last seen/);
      realmHas(null);
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          lastSeen: '2099-01-01T00:00:00.000Z',
        }),
      ).rejects.toThrow(/in the future/);
      expect(writes('findings')).toEqual([]);
    });

    it('reads the realm’s nodes, records and keyed finding alone, the finding locked against a person’s change', async () => {
      realmHas(keyed('open', 'high'));
      await service().report(REALM, AGENT, REPORT);
      for (const table of ['nodes', 'flow_records']) {
        const read = statements.find((s) =>
          new RegExp(`from "${table}"`).test(s.text),
        )!;
        expect(read.text).toMatch(
          new RegExp(`"${table}"."realm_id" = \\$\\d+`),
        );
        expect(read.values).toContain(REALM);
      }
      const select = keyedSelect();
      expect(select.text).toMatch(/"findings"."realm_id" = \$\d+/);
      expect(select.values).toEqual(
        expect.arrayContaining([REALM, 'scan-from-web1']),
      );
      expect(select.text).toMatch(/ for update$/);
      // An open finding of the key first, should a person have opened an
      // older one again after a later one followed it.
      expect(select.text).toMatch(
        /order by "findings"."status" in \('open', 'acknowledged'\) desc, "findings"."created_at" desc/,
      );
    });

    it('holds a person’s agent bounded to their nodes to those nodes, their records and their findings', async () => {
      const BOUND: GuardianPrincipal = {
        ...AGENT,
        realmScope: 'owned-nodes',
        nodeOwner: USER.subject,
      };
      await expect(
        service().report(REALM, BOUND, { ...REPORT, nodes: [], actions: [] }),
      ).rejects.toThrow(BadRequestException);
      expect(statements).toEqual([]);

      realmHas(null);
      await service().report(REALM, BOUND, REPORT);
      const read = (table: RegExp) =>
        statements.find((st) => table.test(st.text))!;
      for (const select of [
        read(/from "nodes"/),
        read(/from "flow_records"/),
        keyedSelect(),
      ]) {
        expect(select.text).toMatch(/"owner_subject" = \$\d+/);
        expect(select.values).toContain(USER.subject);
      }
      expect(keyedSelect().text).toMatch(OWNED_ONLY);

      statements.length = 0;
      await expect(
        service().update(REALM, BOUND, FINDING, { note: 'x' }),
      ).rejects.toThrow(NotFoundException);
      expect(read(/from "findings"/).text).toMatch(OWNED_ONLY);
      // Only one its owner's agent reported: never another agent's about
      // its owner (S12), whichever account their agent is now (R2E-3).
      expect(read(/from "findings"/).text).toMatch(REPORTED_FOR);
      expect(read(/from "findings"/).text).not.toMatch(/finding_events/);
    });

    it('adds a bound agent’s report only to a finding its owner’s agent reported (S12, R2E-3)', async () => {
      const BOUND: GuardianPrincipal = {
        ...AGENT,
        realmScope: 'owned-nodes',
        nodeOwner: USER.subject,
      };
      realmHas(null);
      await service().report(REALM, BOUND, REPORT);
      // Kept on the finding, not on its timeline: a pruned "reported" entry
      // or an agent made again leaves it theirs.
      expect(keyedSelect().text).toMatch(REPORTED_FOR);
      expect(keyedSelect().text).not.toMatch(/finding_events/);
      expect(keyedSelect().values).toContain(USER.subject);
      const [made] = writes('findings');
      expect(made.text).toMatch(/"reported_for"/);
      expect(made.values).toContain(USER.subject);
    });

    it('never adds an unbounded agent’s report to one a person’s agent reported (R2E-3)', async () => {
      realmHas(null);
      await service().report(REALM, AGENT, REPORT);
      expect(keyedSelect().text).toMatch(/"findings"."reported_for" is null/);
      const [made] = writes('findings');
      expect(made.text).toMatch(/"reported_for"/);
      expect(made.values).not.toContain(USER.subject);
    });

    it('keeps what each report said on the timeline', async () => {
      realmHas(null);
      await service().report(REALM, AGENT, REPORT);
      realmHas(keyed('not-a-threat', 'high'));
      await service().report(REALM, AGENT, {
        ...REPORT,
        summary: 'web1 scanned db1 again.',
        confidence: 'high',
      });
      const [reported, seen] = events();
      expect(reported).toContain('reported');
      for (const said of [
        '"title":"Port scan from web1"',
        '"summary":"web1 reached 400 ports on db1 in a minute."',
        '"category":"scanning"',
        '"confidence":"medium"',
      ]) {
        expect(carried(reported)).toContain(said);
      }
      expect(seen).toContain('seen-again');
      expect(carried(seen)).toContain('"summary":"web1 scanned db1 again."');
      expect(carried(seen)).toContain('"confidence":"high"');
    });

    it('stamps each timeline entry when it is written, not when its transaction began', async () => {
      realmHas(null);
      await service().report(REALM, AGENT, REPORT);
      expect(writes('finding_events')[0].text).toMatch(/clock_timestamp\(\)/);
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
      realmHas(keyed('open', 'medium'));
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
      // The timeline says what it was raised from, as a change of severity.
      expect(carried(events()[0])).toContain(
        '"severity":{"from":"medium","to":"high"}',
      );
    });

    it('logs a repeat report’s own severity when it raises nothing', async () => {
      realmHas(keyed('open', 'critical'));
      await service().report(REALM, AGENT, REPORT);
      expect(carried(events()[0])).toContain('"severity":"high"');
      expect(carried(events()[0])).not.toContain('"from"');
    });

    it('after Not a threat, records a report as seen again and leaves its status', async () => {
      realmHas(keyed('not-a-threat', 'high'));
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'seen-again',
        status: 'not-a-threat',
      });
      // Only its span moves: its text, severity, steps, queries and place
      // in the list stay as the person left them.
      const [update] = writes('findings');
      for (const column of [
        'status',
        'title',
        'summary',
        'severity',
        'actions',
        'queries',
        'node_ids',
        'updated_at',
      ]) {
        expect(update.text).not.toMatch(new RegExp(`"${column}"`));
      }
      expect(update.text).toMatch(/"last_seen" = greatest/);
      expect(writes('finding_evidence')[0].values).toEqual(
        expect.arrayContaining([FINDING, 41, 42]),
      );
      expect(events()[0]).toContain('seen-again');
    });

    it('after Not a threat, reopens it for a more severe report', async () => {
      realmHas(keyed('not-a-threat', 'low'));
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'reopened',
        status: 'open',
      });
      expect(writes('findings')[0].values).toEqual(
        expect.arrayContaining(['open', 'agent', 'high']),
      );
      expect(events()[0]).toContain('reopened');
      expect(carried(events()[0])).toContain(
        '"severity":{"from":"low","to":"high"}',
      );
    });

    it('after Resolved, opens a new finding linked to the old one', async () => {
      const OLD = '7a1c2a5e-0000-4000-8000-0000000000f0';
      realmHas(keyed('resolved', 'high', { id: OLD }));
      await expect(service().report(REALM, AGENT, REPORT)).resolves.toEqual({
        id: FINDING,
        outcome: 'created',
        status: 'open',
      });
      expect(writes('findings')[0].values).toContain(OLD);
    });

    it('holds a finding to its most records, counting only those it does not hold yet', async () => {
      realmHas(keyed('open', 'high'), 199);
      await expect(service().report(REALM, AGENT, REPORT)).rejects.toThrow(
        /at most 200 flow records, and this one has 199/,
      );
      expect(writes('finding_evidence')).toEqual([]);

      // Both records cited again: nothing to add, so nothing refused.
      statements.length = 0;
      realmHas(keyed('open', 'high'), 200, 2);
      await expect(
        service().report(REALM, AGENT, REPORT),
      ).resolves.toMatchObject({ outcome: 'added' });
      const count = statements.find((s) =>
        /count\(\*\).*"finding_evidence"/.test(s.text),
      )!;
      expect(count.text).toMatch(
        /filter \(where "finding_evidence"."record_id" in/,
      );
      expect(count.values).toEqual(expect.arrayContaining([41, 42, FINDING]));
    });

    it('holds a finding to its most saved queries, a query it holds again not counted', async () => {
      const held = Array.from({ length: 50 }, (_, i) => ({
        tool: 'search_flow_records' as const,
        arguments: { ...W, process: [`p${i}`] },
        label: null,
      }));
      realmHas(keyed('open', 'high', { queries: held }));
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          queries: [
            {
              tool: 'search_flow_records',
              arguments: { ...W, process: ['new'] },
            },
          ],
        }),
      ).rejects.toThrow(/at most 50 saved queries/);

      realmHas(keyed('open', 'high', { queries: held }));
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          queries: [
            {
              tool: 'search_flow_records',
              arguments: { process: ['p7'], ...W },
            },
          ],
        }),
      ).resolves.toMatchObject({ outcome: 'added' });
    });
  });

  describe('suggested steps', () => {
    it('holds a finding to its most suggested steps, a step it holds again not counted', async () => {
      const held: schema.SuggestedAction[] = Array.from(
        { length: 20 },
        (_, i) => ({
          kind: 'other',
          nodeId: null,
          reason: `Step ${i}`,
          done: null,
        }),
      );
      realmHas(keyed('open', 'high', { actions: held }));
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          actions: [{ kind: 'other', reason: 'One more' }],
        }),
      ).rejects.toThrow(
        'A finding holds at most 20 suggested steps, and this one has 20',
      );
      expect(writes('findings')).toEqual([]);

      realmHas(keyed('open', 'high', { actions: held }));
      await expect(
        service().report(REALM, AGENT, {
          ...REPORT,
          actions: [{ kind: 'other', reason: 'Step 3' }],
        }),
      ).resolves.toMatchObject({ outcome: 'added' });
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

    it('is the realm’s finding or none, read locked', async () => {
      await expect(
        service().update(REALM, AGENT, FINDING, { note: 'x' }),
      ).rejects.toThrow(NotFoundException);
      const select = statements.find((st) => /from "findings"/.test(st.text))!;
      expect(select.text).toMatch(
        /"findings"."id" = \$\d+ and "findings"."realm_id" = \$\d+/,
      );
      expect(select.text).toMatch(/ for update$/);
      expect(select.values).toEqual(expect.arrayContaining([FINDING, REALM]));
    });

    it('copies the records it cites, and moves first and last seen to them', async () => {
      answers.push(
        [/from "findings" where/, [findingRow()]],
        [/from "flow_records"/, [recordRow(41)]],
        [/count\(\*\).*"finding_evidence"/, [[3, 0]]],
      );
      await service().update(REALM, AGENT, FINDING, { records: [41] });
      const [update] = writes('findings');
      expect(update.text).toMatch(
        /"first_seen" = least\("findings"."first_seen"/,
      );
      expect(update.text).toMatch(
        /"last_seen" = greatest\("findings"."last_seen"/,
      );
      expect(update.values).toEqual(
        expect.arrayContaining([
          new Date(NOW - 2 * 3_600_000),
          new Date(NOW - 3_600_000),
        ]),
      );
      expect(writes('finding_evidence')[0].values).toEqual(
        expect.arrayContaining([FINDING, 41]),
      );
      const read = statements.find((s) => /from "flow_records"/.test(s.text))!;
      expect(read.values).toContain(REALM);
    });

    it('leaves the severity of a finding a person marked not a threat as they decided it', async () => {
      answers.push([
        /from "findings" where/,
        [findingRow({ status: 'not-a-threat', statusBy: 'person' })],
      ]);
      await expect(
        service().update(REALM, AGENT, FINDING, { severity: 'info' }),
      ).rejects.toThrow(ConflictException);
      expect(writes('findings')).toEqual([]);

      answers.push([
        /from "findings" where/,
        [findingRow({ status: 'acknowledged', statusBy: 'person' })],
      ]);
      await expect(
        service().update(REALM, AGENT, FINDING, { severity: 'info' }),
      ).resolves.toMatchObject({ severity: 'info' });
    });

    it('refuses a saved query its tool would not run again', async () => {
      await expect(
        service().update(REALM, AGENT, FINDING, {
          queries: [
            {
              tool: 'compare_flow_windows',
              arguments: { groupBy: ['process'], realmId: REALM },
            },
          ],
        }),
      ).rejects.toThrow(/Saved query 1 \(compare_flow_windows\)/);
      expect(statements).toEqual([]);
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

    it('keeps a person’s note when the status they choose is the one it has', async () => {
      answers.push([
        /from "findings" where/,
        [findingRow({ status: 'acknowledged', statusBy: 'person' })],
      ]);
      await expect(
        service().setStatus(REALM, MANAGER, FINDING, {
          status: 'acknowledged',
          note: 'Owner contacted, waiting.',
        }),
      ).resolves.toEqual({ id: FINDING, status: 'acknowledged' });
      expect(writes('findings')).toEqual([]);
      const [event] = events();
      expect(event).toEqual(expect.arrayContaining(['person', 'status']));
      expect(carried(event)).toContain('"note":"Owner contacted, waiting."');
      expect(carried(event)).toContain('"from":"acknowledged"');

      // Without a note, the same decision again writes nothing.
      statements.length = 0;
      answers.push([
        /from "findings" where/,
        [findingRow({ status: 'acknowledged', statusBy: 'person' })],
      ]);
      await service().setStatus(REALM, MANAGER, FINDING, {
        status: 'acknowledged',
      });
      expect(writes('findings')).toEqual([]);
      expect(events()).toEqual([]);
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

    it('leaves a step already done as it is, and is a person’s', async () => {
      const done = { by: 'bob', at: new Date(NOW - DAY).toISOString() };
      answers.push([
        /from "findings" where/,
        [
          findingRow({
            actions: [
              { kind: 'inspect_host', nodeId: NODE, reason: 'r', done },
            ],
          }),
        ],
      ]);
      await expect(
        service().actionDone(REALM, MANAGER, FINDING, 0),
      ).resolves.toMatchObject({
        actions: [expect.objectContaining({ done })],
      });
      expect(writes('findings')).toEqual([]);
      expect(events()).toEqual([]);

      statements.length = 0;
      await expect(
        service().actionDone(REALM, AGENT, FINDING, 0),
      ).rejects.toThrow(ForbiddenException);
      expect(statements).toEqual([]);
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
        items: [],
        next: null,
      });
      expect(statements).toEqual([]);

      readable = [REALM];
      await service().list(MANAGER, { status: ['open'] });
      const [select] = statements;
      expect(select.text).toMatch(/"findings"."realm_id" in \(\$\d+\)/);
      expect(select.values).toEqual(expect.arrayContaining([REALM, 'open']));
    });

    it('lists, sums and reads for a user only the findings about their own nodes', async () => {
      readable = [REALM];
      await service().list(USER, {});
      await service().summary(USER, {});
      await expect(service().get(REALM, USER, FINDING)).rejects.toThrow(
        NotFoundException,
      );
      const reads = statements.filter((s) => /from "findings"/.test(s.text));
      expect(reads.length).toBeGreaterThanOrEqual(3);
      for (const { text, values } of reads) {
        expect(text).toMatch(OWNED_ONLY);
        expect(values).toContain('carol-sub');
      }
      // The list counts only the evidence their own nodes recorded (S12).
      expect(reads[0].text).toMatch(
        /count\(\*\).*"finding_evidence"."record"->>'nodeId'/,
      );

      statements.length = 0;
      await service().list(MANAGER, {});
      expect(statements[0].text).not.toMatch(/owner_subject/);
    });

    it('pages newest change first, and carries on from the row a page ended at', async () => {
      readable = [REALM];
      const SECOND = '7a1c2a5e-0000-4000-8000-0000000000f2';
      const at = new Date(NOW - DAY / 2);
      answers.push([
        /from "findings"/,
        [
          [...findingRow({ updatedAt: at }), 3],
          [...findingRow({ id: SECOND, updatedAt: at }), 0],
        ],
      ]);
      const page = await service().list(MANAGER, { limit: 1 });
      expect(page.items.map((f) => [f.id, f.evidenceCount])).toEqual([
        [FINDING, 3],
      ]);
      expect(page.next).toBe(encodeCursor({ at, id: FINDING }));
      // Each finding's own records: a single-table select names its columns
      // bare, so the count names the finding it is for in full.
      expect(statements[0].text).toMatch(
        /\(select count\(\*\) from "finding_evidence" where "finding_evidence"."finding_id" = "findings"."id"\)/,
      );
      expect(statements[0].text).toMatch(
        /order by "findings"."updated_at" desc, "findings"."id" desc limit \$\d+/,
      );
      expect(statements[0].values).toContain(2);

      statements.length = 0;
      await service().list(MANAGER, { limit: 1, cursor: page.next! });
      const [next] = statements;
      expect(next.text).toMatch(
        /\("findings"."updated_at", "findings"."id"\) < \(\$\d+::timestamptz, \$\d+::uuid\)/,
      );
      expect(next.values).toEqual(
        expect.arrayContaining([at.toISOString(), FINDING]),
      );
    });

    it('refuses a cursor no page gave, before reading anything', async () => {
      readable = [REALM];
      const forged = Buffer.from(
        JSON.stringify(['2026-12-01T00:00:00.000Z', 'x']),
      ).toString('base64url');
      for (const cursor of [
        forged,
        encodeCursor({ at: new Date(NOW), id: 'x' }),
      ]) {
        await expect(service().list(MANAGER, { cursor })).rejects.toThrow(
          BadRequestException,
        );
      }
      expect(statements).toEqual([]);
    });

    it('leaves archived realms out of the list unless it names the realm', async () => {
      await service().list(AUDITOR, {});
      expect(statements[0].text).toMatch(
        /"findings"."realm_id" in \(select "realms"."id" from "realms" where "realms"."status" = \$\d+\)/,
      );
      expect(statements[0].values).toContain('active');

      statements.length = 0;
      await service().list(AUDITOR, { realm: REALM });
      expect(statements[0].text).not.toMatch(/"realms"/);
    });

    it('narrows by realm, severity, category and node, and reads nothing of a realm not the caller’s', async () => {
      readable = [REALM];
      await service().list(MANAGER, {
        realm: REALM,
        severity: ['high', 'critical'],
        category: ['scanning'],
        node: NODE,
      });
      const [select] = statements;
      expect(select.text).toMatch(/"findings"."realm_id" = \$\d+/);
      expect(select.text).toMatch(/"findings"."severity" in \(\$\d+, \$\d+\)/);
      expect(select.text).toMatch(/"findings"."category" in \(\$\d+\)/);
      expect(select.text).toMatch(/"findings"."node_ids" @> \$\d+/);
      expect(select.values).toEqual(
        expect.arrayContaining([REALM, 'high', 'critical', 'scanning']),
      );
      expect(carried(select.values)).toContain(NODE);
      expect(select.values).toContain(DEFAULT_LIMIT + 1);

      statements.length = 0;
      await expect(
        service().list(MANAGER, { realm: STRANGER }),
      ).resolves.toEqual({ items: [], next: null });
      expect(statements).toEqual([]);
    });

    it('reads a finding’s latest timeline entries, oldest of them first, and says how many it has', async () => {
      const entry = (i: number) => [
        new Date(NOW - i * 1000),
        'agent',
        'guardian-sa-ai-agent',
        'seen-again',
        { records: i },
      ];
      answers.push(
        [/from "findings" where/, [findingRow()]],
        [/count\(\*\).*"finding_evidence"/, [[0]]],
        [
          /from "finding_events"/,
          Array.from({ length: 500 }, (_, i) => entry(i)),
        ],
        [/count\(\*\).*"finding_events"/, [[812]]],
      );
      const seen = await service().get(REALM, AGENT_NO_RECORDS, FINDING);
      const read = statements.find((s) =>
        /^select .* from "finding_events"/.test(s.text),
      )!;
      expect(read.text).toMatch(
        /order by "finding_events"."at" desc, "finding_events"."id" desc limit \$\d+/,
      );
      expect(read.values).toEqual(expect.arrayContaining([FINDING, 500]));
      expect(seen.timeline).toHaveLength(500);
      expect(seen.timeline[0].details).toEqual({ records: 499 });
      expect(seen.timelineTotal).toBe(812);
    });

    it('shows a user only the evidence their own nodes recorded', async () => {
      answers.push(
        [/from "findings" where/, [findingRow()]],
        [/from "finding_events"/, []],
      );
      await service().get(REALM, USER, FINDING);
      const evidence = statements.find((s) =>
        /from "finding_evidence"/.test(s.text),
      )!;
      expect(evidence.text).toMatch(
        /\("finding_evidence"\."record"->>'nodeId'\)::uuid in \(select "nodes"\."id" from "nodes" where "nodes"\."owner_subject" = \$\d+\)/,
      );
      expect(evidence.values).toContain('carol-sub');
    });

    it('shows evidence rows only to one who may read the flow store', async () => {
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

      statements.length = 0;
      answers.push(
        [/from "findings" where/, [findingRow()]],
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
      // The rows read are the count: no second statement counts them.
      expect(auditor.evidenceCount).toBe(1);
      expect(
        statements.filter((s) => /"finding_evidence"/.test(s.text)),
      ).toHaveLength(1);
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
          /width_bucket/,
          [
            [0, 'high', 1],
            [2, 'critical', 1],
            [2, 'medium', 3],
          ],
        ],
        [/^select count\(\*\) from "findings"/, [[5]]],
        [/count\(distinct "finding_events"."finding_id"\)/, [[2]]],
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
      const find = (re: RegExp) => statements.find((st) => re.test(st.text))!;
      const open = find(
        /group by "findings"."severity", "findings"."category"/,
      );
      expect(open.text).toMatch(/"findings"."realm_id" in \(\$\d+\)/);
      expect(open.values).toEqual(
        expect.arrayContaining([REALM, 'open', 'acknowledged']),
      );
      // Without a zone, each day is 24 hours from `from`.
      const perDay = find(/width_bucket/);
      expect(perDay.values).toContainEqual([
        FROM,
        new Date(NOW - DAY).toISOString(),
        new Date(NOW).toISOString(),
      ]);
      expect(perDay.text).toMatch(/group by 1, "findings"."severity"/);
    });

    it('leaves archived realms out of the open figures unless it names the realm', async () => {
      await service().summary(AUDITOR, {});
      const open = () =>
        statements.find((st) =>
          /group by "findings"."severity", "findings"."category"/.test(st.text),
        )!;
      expect(open().text).toMatch(
        /"findings"."realm_id" in \(select "realms"."id" from "realms" where "realms"."status" = \$\d+\)/,
      );
      expect(open().values).toContain('active');

      statements.length = 0;
      await service().summary(AUDITOR, { realm: REALM });
      expect(open().text).not.toMatch(/"realms"/);
    });

    it('buckets days in the reader’s zone, across a daylight-saving change', async () => {
      readable = [REALM];
      const from = '2026-03-01T05:00:00.000Z';
      answers.push([/width_bucket/, [[8, 'high', 1]]]);
      const s = await service().summary(MANAGER, {
        from,
        days: 30,
        tz: 'America/New_York',
      });
      const find = (re: RegExp) => statements.find((st) => re.test(st.text))!;
      const perDay = find(/width_bucket/);
      // Each day's start worked out here, so the zone's name never reaches
      // Postgres: the 8th starts at 05:00Z, the 9th, after the change, at 04:00Z.
      expect(perDay.text).toMatch(
        /width_bucket\((?:"findings".)?"created_at", \$\d+::timestamptz\[\]\) - 1/,
      );
      const starts = perDay.values.find(Array.isArray) as string[];
      expect(starts).toHaveLength(30);
      expect(starts.slice(0, 1)).toEqual([from]);
      expect(starts.slice(7, 9)).toEqual([
        '2026-03-08T05:00:00.000Z',
        '2026-03-09T04:00:00.000Z',
      ]);
      expect(perDay.values).toEqual(
        expect.arrayContaining([from, '2026-03-31T04:00:00.000Z']),
      );
      expect(s.perDay[8].high).toBe(1);
      expect(find(/^select count\(\*\) from "findings"/).values).toEqual(
        expect.arrayContaining(['2026-03-24T04:00:00.000Z']),
      );

      // With no `from`, the window starts at the zone's midnight.
      const tokyo = await service().summary(MANAGER, {
        days: 30,
        tz: 'Asia/Tokyo',
      });
      expect(tokyo.from).toBe('2026-11-13T15:00:00.000Z');
    });

    it('sends no zone name to Postgres, so a name its tzdata lacks is no 500', async () => {
      readable = [REALM];
      // Node's ICU knows SystemV/AST4; the tzdata Postgres reads dropped it in 2020b.
      await service().summary(MANAGER, { days: 7, tz: 'SystemV/AST4' });
      expect(statements.length).toBeGreaterThan(0);
      for (const st of statements) {
        expect(st.text).not.toMatch(/time zone/);
        expect(carried(st.values)).not.toContain('SystemV');
      }
    });

    it('counts the week its chart’s last seven days draw: new by when opened, closed by when the agent closed them', async () => {
      readable = [REALM];
      // Ten days from 10 days ago: the week is the last seven buckets.
      const from = new Date(NOW - 9 * DAY);
      const weekStart = new Date(from.getTime() + 3 * DAY).toISOString();
      const until = new Date(from.getTime() + 10 * DAY).toISOString();
      await service().summary(MANAGER, { from: from.toISOString(), days: 10 });
      const find = (re: RegExp) => statements.find((st) => re.test(st.text))!;

      const opened = find(/^select count\(\*\) from "findings"/);
      expect(opened.text).toMatch(
        /"findings"."created_at" >= \$\d+ and "findings"."created_at" < \$\d+/,
      );
      expect(opened.values).toEqual(
        expect.arrayContaining([REALM, weekStart, until]),
      );

      // A close is counted by its own entry on the timeline, never by the
      // finding's last change, which a later report or note moves.
      const closed = find(/count\(distinct "finding_events"."finding_id"\)/);
      expect(closed.text).not.toMatch(/"updated_at"/);
      expect(closed.text).toMatch(/"findings"."realm_id" in \(\$\d+\)/);
      expect(closed.text).toMatch(/"finding_events"."details"->>'to'/);
      expect(closed.values).toEqual(
        expect.arrayContaining([
          REALM,
          'status',
          'agent',
          'not-a-threat',
          weekStart,
          until,
        ]),
      );
      expect(closed.text).toMatch(/"findings"."status_by" = \$\d+/);

      const ack = find(/percentile_cont/);
      expect(ack.values).toEqual(
        expect.arrayContaining([REALM, new Date(NOW - 30 * DAY).toISOString()]),
      );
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
    it('deletes findings a year after their last change or timeline entry, timeline entries a year after they were written, and evidence after 90 days', async () => {
      await service().prune();
      const [findings] = writes('findings');
      const [evidence] = writes('finding_evidence');
      const [events] = writes('finding_events');
      // A finding a person marked not a threat a year ago that the agent still
      // sees (seen again, which leaves its last change alone) is kept.
      expect(findings.text).toMatch(
        /"findings"."updated_at" < \$1 and not exists \(select .* from "finding_events" where \("finding_events"."finding_id" = "findings"."id" and "finding_events"."at" >= \$2\)\)/,
      );
      expect(findings.values).toEqual([
        new Date(NOW - 365 * DAY).toISOString(),
        new Date(NOW - 365 * DAY).toISOString(),
      ]);
      expect(evidence.text).toMatch(/"added_at" < \$1/);
      expect(evidence.values).toEqual([new Date(NOW - 90 * DAY).toISOString()]);
      expect(events.text).toMatch(/"at" < \$1/);
      expect(events.values).toEqual([new Date(NOW - 365 * DAY).toISOString()]);
    });

    it('runs and counts each step, whatever another step does', async () => {
      answers.push(
        [/^delete from "findings"/, [[], []]],
        [/^delete from "finding_events"/, [[], [], []]],
      );
      pg.failing = /^delete from "finding_evidence"/;
      await expect(service().prune()).resolves.toEqual({
        findings: 2,
        evidence: 0,
        events: 3,
      });
    });
  });
});
