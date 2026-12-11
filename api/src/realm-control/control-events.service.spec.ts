import { drizzle } from 'drizzle-orm/node-postgres';

import { decodeCursor, encodeCursor } from '../common/paging';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import {
  ControlEventsService,
  REALM_CONTROL_CSV,
} from './control-events.service';

const OFFICE = '0b6c1a5e-0000-4000-8000-0000000000aa';
const FIELD = '0b6c1a5e-0000-4000-8000-0000000000bb';
const E1 = '7c1d2a5e-0000-4000-8000-000000000001';
const E2 = '7c1d2a5e-0000-4000-8000-000000000002';
const E3 = '7c1d2a5e-0000-4000-8000-000000000003';

/** A row of the merged read as Postgres hands it to Drizzle: the selection's columns in order. */
const event = (id: string, realmId: string, realm: string, at: string) => [
  id,
  at,
  'sub-1',
  'rhea',
  realmId,
  null,
  'blocked',
  'done',
  { reason: 'lost' },
  null,
  '10.0.0.9',
  realm,
];

/**
 * The record across realms against Drizzle's own SQL, through a stand-in for
 * `pg` that records each statement and answers it, as the renewals' spec
 * does: what is checked is what Postgres would be sent, and what the service
 * makes of its answer.
 */
describe('the control record across realms', () => {
  let statements: { text: string; values: unknown[] }[];
  let rows: unknown[][];

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      return Promise.resolve({ rows });
    }),
  };
  const service = () =>
    new ControlEventsService(
      drizzle({ client, schema } as never) as unknown as Database,
    );

  beforeEach(() => {
    statements = [];
    rows = [];
  });

  it('reads each realm through its own index, a page and one more, and merges them newest first', async () => {
    await service().listAll({ limit: 2 });

    const [{ text, values }] = statements;
    // Every realm, archived ones' too: no status is asked of them.
    expect(text).toMatch(
      /^select .* from "realms" cross join lateral \(select .* from "control_events" where "control_events"\."realm_id" = "realms"\."id" order by "control_events"\."at" desc, "control_events"\."id" desc limit \$1\) "recent" order by "recent"\."at" desc, "recent"\."id" desc limit \$2$/,
    );
    expect(text).not.toContain('"status"');
    expect(values).toEqual([3, 3]);
  });

  it('carries on from the cursor in every realm’s read, by the record’s own (at, id)', async () => {
    const cursor = decodeCursor(
      encodeCursor({ at: new Date('2026-11-07T10:15:30.123Z'), id: E2 }),
    );
    await service().listAll({
      from: new Date('2026-11-01T00:00:00Z'),
      limit: 100,
      cursor,
    });

    const [{ text, values }] = statements;
    expect(text).toMatch(
      /where \("control_events"\."realm_id" = "realms"\."id" and "control_events"\."at" >= \$1 and \("control_events"\."at", "control_events"\."id"\) < \(\$2::timestamptz, \$3::uuid\)\) order by/,
    );
    expect(values).toEqual([
      '2026-11-01T00:00:00.000Z',
      '2026-11-07T10:15:30.123Z',
      E2,
      101,
      101,
    ]);
  });

  it('answers each action with its realm, and a cursor naming the page’s last row', async () => {
    rows = [
      event(E3, FIELD, 'field', '2026-11-08 12:00:00.000+00'),
      event(E2, OFFICE, 'office', '2026-11-08 11:00:00.000+00'),
      event(E1, FIELD, 'field', '2026-11-08 10:00:00.000+00'),
    ];

    const page = await service().listAll({ limit: 2 });

    expect(page.items).toEqual([
      {
        realmId: FIELD,
        id: E3,
        at: '2026-11-08T12:00:00.000Z',
        actor: 'rhea',
        nodeId: null,
        action: 'blocked',
        outcome: 'done',
        details: { reason: 'lost' },
        message: null,
        sourceAddr: '10.0.0.9',
      },
      expect.objectContaining({ realmId: OFFICE, id: E2 }),
    ]);
    expect(decodeCursor(page.next!)).toEqual({
      at: new Date('2026-11-08T11:00:00.000Z'),
      id: E2,
    });

    rows = rows.slice(0, 2);
    expect((await service().listAll({ limit: 2 })).next).toBeNull();
  });

  it('writes the realm by name in its file, beside the columns a realm’s own has', () => {
    expect(REALM_CONTROL_CSV.header).toEqual([
      'at',
      'realm',
      'actor',
      'node_id',
      'action',
      'outcome',
      'details',
      'message',
      'source_addr',
    ]);
    expect(
      REALM_CONTROL_CSV.cells({
        id: E1,
        at: new Date('2026-11-08T10:00:00.000Z'),
        actorSubject: 'sub-1',
        actorUsername: null,
        realmId: OFFICE,
        nodeId: null,
        action: 'credential-issued',
        outcome: 'refused',
        details: { powers: ['block'] },
        message: 'the console acts',
        sourceAddr: null,
        realm: 'office',
      }),
    ).toEqual([
      '2026-11-08T10:00:00.000Z',
      'office',
      'sub-1',
      null,
      'credential-issued',
      'refused',
      '{"powers":["block"]}',
      'the console acts',
      null,
    ]);
  });
});

/** A realm's record, and one node's alone in it, against Drizzle's own SQL. */
describe('a realm’s control record', () => {
  const NODE = '4e0d7a5e-0000-4000-8000-0000000000cc';
  let statements: { text: string; values: unknown[] }[];

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      return Promise.resolve({ rows: [] });
    }),
  };
  const service = () =>
    new ControlEventsService(
      drizzle({ client, schema } as never) as unknown as Database,
    );

  beforeEach(() => {
    statements = [];
  });

  it('reads every node’s, a page and one more, newest first', async () => {
    await service().list(OFFICE, { limit: 200 });

    const [{ text, values }] = statements;
    expect(text).toMatch(
      /where "control_events"\."realm_id" = \$1 order by "control_events"\."at" desc, "control_events"\."id" desc limit \$2$/,
    );
    expect(values).toEqual([OFFICE, 201]);
  });

  it('reads one node’s alone when asked, in the same order', async () => {
    await service().list(OFFICE, { limit: 200 }, NODE);

    const [{ text, values }] = statements;
    expect(text).toMatch(
      /where \("control_events"\."realm_id" = \$1 and "control_events"\."node_id" = \$2\) order by "control_events"\."at" desc, "control_events"\."id" desc limit \$3$/,
    );
    expect(values).toEqual([OFFICE, NODE, 201]);
  });
});
