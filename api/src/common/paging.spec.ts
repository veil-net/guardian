import { BadRequestException } from '@nestjs/common';
import { and } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { accountEvents } from '../database/schema';
import {
  DEFAULT_PAGE,
  decodeCursor,
  encodeCursor,
  rangeWhere,
  toPage,
  toRange,
} from './paging';

const ID = '0b6c1a5e-0000-4000-8000-0000000000aa';
const dialect = new PgDialect();

describe('paging', () => {
  describe('cursors', () => {
    it('round-trips the last row exactly, to the millisecond', () => {
      const at = new Date('2026-11-07T10:15:30.123Z');
      const back = decodeCursor(encodeCursor({ at, id: ID }));
      expect(back.at.toISOString()).toBe('2026-11-07T10:15:30.123Z');
      expect(back.id).toBe(ID);
    });

    it('refuses anything this API did not give out', () => {
      const valid = encodeCursor({
        at: new Date('2026-11-07T10:15:30.123Z'),
        id: ID,
      });
      const alphabet =
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      const lastIdx = alphabet.indexOf(valid[valid.length - 1]);
      // Flip unused low bit on 61-byte cursor (4 trailing padding bits) so decoding matches UTF-8 identically.
      const nonZeroTrailing = valid.slice(0, -1) + alphabet[lastIdx ^ 1];
      const bad = [
        'not-base64!',
        `${valid}==`,
        nonZeroTrailing,
        Buffer.from('2026-11-07T10:15:30.123Z').toString('base64url'),
        Buffer.from(`2026-11-07T10:15:30.123Z|not-a-uuid`).toString(
          'base64url',
        ),
        Buffer.from(`2026-11-07|${ID}`).toString('base64url'),
        Buffer.from(`2026-11-07T10:15:30.123Z|${ID}|x`).toString('base64url'),
      ];
      for (const value of bad) {
        expect(() => decodeCursor(value)).toThrow(BadRequestException);
      }
    });
  });

  describe('ranges', () => {
    it('defaults the page size and leaves an open range open', () => {
      expect(toRange({})).toEqual({
        from: undefined,
        to: undefined,
        limit: DEFAULT_PAGE,
        cursor: undefined,
      });
    });

    it('refuses a period that runs backwards, or is empty', () => {
      expect(() =>
        toRange({ from: '2026-11-02T00:00:00Z', to: '2026-11-01T00:00:00Z' }),
      ).toThrow(BadRequestException);
      expect(() =>
        toRange({ from: '2026-11-01T00:00:00Z', to: '2026-11-01T00:00:00Z' }),
      ).toThrow(BadRequestException);
    });

    it('puts from (inclusive), to (exclusive) and the cursor on (at, id)', () => {
      const range = toRange({
        from: '2026-07-01T00:00:00Z',
        to: '2027-07-01T00:00:00Z',
        cursor: encodeCursor({
          at: new Date('2026-11-07T10:15:30.123Z'),
          id: ID,
        }),
      });
      const query = dialect.sqlToQuery(
        and(...rangeWhere(accountEvents.at, accountEvents.id, range))!,
      );
      expect(query.sql).toContain('"account_events"."at" >= $1');
      expect(query.sql).toContain('"account_events"."at" < $2');
      expect(query.sql).toContain(
        '("account_events"."at", "account_events"."id") < ($3::timestamptz, $4::uuid)',
      );
      expect(query.params.slice(2)).toEqual(['2026-11-07T10:15:30.123Z', ID]);
    });

    it('puts nothing on an open range', () => {
      expect(rangeWhere(accountEvents.at, accountEvents.id, {})).toEqual([]);
    });
  });

  describe('pages', () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `0b6c1a5e-0000-4000-8000-${String(i).padStart(12, '0')}`,
        // Every row in the same millisecond: the id alone tells them apart.
        at: new Date('2026-11-07T10:15:30.123Z'),
      }));

    it('keeps the extra row back and points the next page at the last kept', () => {
      const read = rows(4);
      const page = toPage(read, 3, (r) => r.id);
      expect(page.items).toEqual(read.slice(0, 3).map((r) => r.id));
      expect(decodeCursor(page.next!)).toEqual({
        at: read[2].at,
        id: read[2].id,
      });
    });

    it('has no next page when the read came up short', () => {
      expect(toPage(rows(3), 3, (r) => r.id).next).toBeNull();
      expect(toPage([], 3, (r: { id: string; at: Date }) => r.id)).toEqual({
        items: [],
        next: null,
      });
    });
  });
});
