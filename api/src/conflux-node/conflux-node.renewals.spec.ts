import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/node-postgres';

import type { AnchorClient } from '../anchor/anchor.client';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { RENEWAL_COUNT_CAP } from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

const REALM = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE_A = '6f1c2a5e-0000-4000-8000-000000000001';
const NODE_B = '6f1c2a5e-0000-4000-8000-000000000002';
const NOW = new Date('2026-11-08T12:30:00.000Z');

/** A `node_renewals` row as Postgres hands it to Drizzle: columns in table order. */
const renewal = (
  id: string,
  nodeId: string,
  at: string,
  outcome: 'renewed' | 'refused',
  reason: string | null = null,
) => [id, nodeId, REALM, at, outcome, reason, '192.0.2.7', 'anchor1abc'];

/**
 * A realm's renewal record against Drizzle's own SQL, through a stand-in for
 * `pg` that records each statement and answers it: what is checked is what
 * Postgres would be sent, and what the service makes of its answer.
 */
describe('a realm’s renewal record', () => {
  let statements: { text: string; values: unknown[] }[];
  let answers: (text: string) => unknown[][];

  const client = {
    query: jest.fn((config: { text: string }, values: unknown[] = []) => {
      statements.push({ text: config.text, values });
      return Promise.resolve({ rows: answers(config.text) });
    }),
  };
  const realms = { findOne: jest.fn(() => Promise.resolve({ id: REALM })) };

  const service = () =>
    new ConfluxNodeService(
      drizzle({ client, schema } as never) as unknown as Database,
      {} as AnchorClient,
      realms as unknown as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

  const statement = (match: (text: string) => boolean) => {
    const found = statements.find((s) => match(s.text));
    if (!found) throw new Error('no such statement was sent');
    return found;
  };
  const isHours = (text: string) => text.includes('count(*) filter');
  const isLatest = (text: string) =>
    text.includes('cross join lateral') && text.includes('"last"');
  const isCounts = (text: string) =>
    text.includes('cross join lateral') && text.includes('"tally"');

  beforeEach(() => {
    statements = [];
    answers = () => [];
    jest.clearAllMocks();
  });

  describe('the last day at a glance', () => {
    it('counts each hour in Postgres, over the realm and the day', async () => {
      await service().realmRenewals(REALM, NOW);

      const { text, values } = statement(isHours);
      expect(text).toContain(
        `count(*) filter (where "outcome" = 'renewed')::int`,
      );
      expect(text).toContain(
        `count(*) filter (where "outcome" = 'refused')::int`,
      );
      expect(text).toMatch(
        /where \("node_renewals"\."realm_id" = \$\d+ and "node_renewals"\."at" >= \$\d+\) group by 1$/,
      );
      expect(values).toContain(REALM);
      expect(values).toContain('2026-11-07T12:30:00.000Z');
    });

    it('answers all twenty-four hours, oldest first, an hour Postgres had nothing for as nought', async () => {
      answers = (text) =>
        isHours(text)
          ? [
              [0, 3, 0],
              [23, 40, 2],
            ]
          : [];

      const { hours } = await service().realmRenewals(REALM, NOW);

      expect(hours).toHaveLength(24);
      expect(hours[0]).toEqual({
        at: '2026-11-07T12:30:00.000Z',
        renewed: 3,
        refused: 0,
      });
      expect(hours[1]).toEqual({
        at: '2026-11-07T13:30:00.000Z',
        renewed: 0,
        refused: 0,
      });
      expect(hours[23]).toEqual({
        at: '2026-11-08T11:30:00.000Z',
        renewed: 40,
        refused: 2,
      });
    });

    it('reads each node’s latest attempt through one lateral read a node, newest first', async () => {
      answers = (text) =>
        isLatest(text)
          ? [
              renewal(
                'e1',
                NODE_B,
                '2026-11-08 12:29:00.000+00',
                'refused',
                'node is revoked',
              ),
              renewal('e2', NODE_A, '2026-11-08 09:00:00.000+00', 'renewed'),
            ]
          : [];

      const { latest } = await service().realmRenewals(REALM, NOW);

      const { text } = statement(isLatest);
      expect(text).toMatch(
        /cross join lateral \(select .* from "node_renewals" where "node_renewals"\."node_id" = "nodes"\."id" order by "node_renewals"\."at" desc, "node_renewals"\."id" desc limit \$\d+\) "last" where "nodes"\."realm_id" = \$\d+ order by "last"\."at" desc, "last"\."id" desc$/,
      );
      expect(latest).toEqual([
        {
          id: 'e1',
          nodeId: NODE_B,
          at: '2026-11-08T12:29:00.000Z',
          outcome: 'refused',
          reason: 'node is revoked',
          sourceAddr: '192.0.2.7',
          presentedAnchorId: 'anchor1abc',
        },
        expect.objectContaining({ id: 'e2', nodeId: NODE_A }),
      ]);
    });

    it('counts each node’s attempts through one lateral read a node, no further than the cap', async () => {
      answers = (text) =>
        isCounts(text)
          ? [
              [NODE_A, 3],
              [NODE_B, 1000],
              ['6f1c2a5e-0000-4000-8000-000000000003', 0],
            ]
          : [];

      const { counts } = await service().realmRenewals(REALM, NOW);

      const { text, values } = statement(isCounts);
      // count(*) over a capped read of the node's own index entries: one row a
      // node, so a node with none is counted 0 rather than left out.
      expect(text).toMatch(
        /cross join lateral \(select count\(\*\)::int as "n" from \(select "id" from "node_renewals" where "node_renewals"\."node_id" = "nodes"\."id" limit \$\d+\) "recent"\) "tally" where "nodes"\."realm_id" = \$\d+$/,
      );
      expect(values).toEqual([RENEWAL_COUNT_CAP, REALM]);
      expect(counts).toEqual({
        [NODE_A]: 3,
        [NODE_B]: 1000,
        '6f1c2a5e-0000-4000-8000-000000000003': 0,
      });
    });

    it('names the day’s latest refusal, or none', async () => {
      const refusal = (text: string) =>
        !isHours(text) &&
        !isLatest(text) &&
        !isCounts(text) &&
        text.includes('limit');
      answers = (text) =>
        refusal(text)
          ? [
              renewal(
                'e3',
                NODE_B,
                '2026-11-08 12:00:00.000+00',
                'refused',
                'renewal secret did not match',
              ),
            ]
          : [];

      const summary = await service().realmRenewals(REALM, NOW);

      const { text, values } = statement(refusal);
      expect(text).toMatch(
        /where \(\("node_renewals"\."realm_id" = \$\d+ and "node_renewals"\."at" >= \$\d+\) and "node_renewals"\."outcome" = \$\d+\) order by "node_renewals"\."at" desc, "node_renewals"\."id" desc limit \$\d+$/,
      );
      expect(values).toContain('refused');
      expect(summary.lastRefusal).toMatchObject({
        id: 'e3',
        reason: 'renewal secret did not match',
      });

      answers = () => [];
      expect((await service().realmRenewals(REALM, NOW)).lastRefusal).toBe(
        null,
      );
    });

    it('is the realm’s 404 when there is no such realm', async () => {
      realms.findOne.mockRejectedValueOnce(new Error('Realm not found'));
      await expect(service().realmRenewals(REALM, NOW)).rejects.toThrow(
        'Realm not found',
      );
    });
  });

  describe('the record over a period', () => {
    it('reads one node’s alone when asked, a page and one more', async () => {
      await service().realmRenewalHistory(REALM, { limit: 2 }, NODE_A);

      const [{ text, values }] = statements;
      expect(text).toMatch(
        /where \("node_renewals"\."realm_id" = \$1 and "node_renewals"\."node_id" = \$2\) order by "node_renewals"\."at" desc, "node_renewals"\."id" desc limit \$3$/,
      );
      expect(values).toEqual([REALM, NODE_A, 3]);
    });

    it('reads every node’s when no node is named', async () => {
      await service().realmRenewalHistory(REALM, { limit: 100 });

      const [{ text, values }] = statements;
      expect(text).not.toContain('"node_id" =');
      expect(values).toEqual([REALM, 101]);
    });
  });
});
