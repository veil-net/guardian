import type { Readable } from 'node:stream';

import type { Database } from '../database/database.module';
import { streamCsv, type CsvExport, type Transaction } from './csv';
import type { Cursor } from './paging';

interface Row {
  id: string;
  at: Date;
  note: string;
}

/** Newest first; groups of ten share a millisecond, so the id has to break ties. */
function seed(n: number): Row[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `0b6c1a5e-0000-4000-8000-${String(n - i).padStart(12, '0')}`,
    at: new Date(Date.UTC(2026, 10, 7, 10, 0, 0, Math.floor((n - i) / 10))),
    note: i === 0 ? '=cmd|"x"' : `row ${i}`,
  }));
}

/** What `(at, id) < cursor` returns, in memory. */
function after(rows: Row[], cursor: Cursor | undefined, limit: number): Row[] {
  const from = cursor
    ? rows.findIndex(
        (r) =>
          r.at.getTime() < cursor.at.getTime() ||
          (r.at.getTime() === cursor.at.getTime() && r.id < cursor.id),
      )
    : 0;
  return from < 0 ? [] : rows.slice(from, from + limit);
}

/** Drizzle's transaction as the export sees it: committed when the callback ends, rolled back when it throws. */
function fakeDb() {
  const calls: unknown[] = [];
  const ended: ('committed' | 'rolled back')[] = [];
  const db = {
    transaction: jest.fn(
      async (fn: (tx: Transaction) => Promise<void>, config: unknown) => {
        calls.push(config);
        try {
          await fn({} as Transaction);
          ended.push('committed');
        } catch (error) {
          ended.push('rolled back');
          throw error;
        }
      },
    ),
  };
  return { db: db as unknown as Database, calls, ended };
}

async function text(stream: Readable): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += String(chunk);
  return out;
}

describe('streamCsv', () => {
  const spec = (rows: Row[], read = jest.fn(after)): CsvExport<Row> => ({
    header: ['at', 'note'],
    read: (_tx, cursor, limit) => Promise.resolve(read(rows, cursor, limit)),
    cells: (r) => [r.at.toISOString(), r.note],
  });

  it('writes every row of a long period once, in order, in one snapshot', async () => {
    const rows = seed(10_001);
    const { db, calls } = fakeDb();

    const out = await text(streamCsv(db, spec(rows), { batch: 1000 }));
    const lines = out.split('\r\n');

    expect(lines[0]).toBe('at,note');
    expect(lines.at(-1)).toBe('');
    expect(lines).toHaveLength(10_001 + 2);
    expect(lines[1]).toBe(`${rows[0].at.toISOString()},"'=cmd|""x"""`);
    expect(lines[10_001]).toBe(`${rows[10_000].at.toISOString()},row 10000`);
    expect(calls).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    ]);
  });

  it('stops reading when the client goes away', async () => {
    const rows = seed(50_000);
    const read = jest.fn(after);
    const { db } = fakeDb();

    const stream = streamCsv(db, spec(rows, read), { batch: 100 });
    await new Promise<void>((resolve) => stream.once('data', () => resolve()));
    stream.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(read.mock.calls.length).toBeLessThan(500);
  });

  it('fails the download, never ends it as if whole, when a read fails part way', async () => {
    const rows = seed(500);
    let n = 0;
    const read = jest.fn((r: Row[], c: Cursor | undefined, l: number) => {
      if (++n === 3) throw new Error('connection lost');
      return after(r, c, l);
    });
    const { db } = fakeDb();

    await expect(
      text(streamCsv(db, spec(rows, read), { batch: 100 })),
    ).rejects.toThrow('connection lost');
  });

  it('cuts the download and ends the transaction when the client stops reading', async () => {
    const rows = seed(50_000);
    const read = jest.fn(after);
    const { db, ended } = fakeDb();

    // Nobody reads: the first batch fills the buffer, and the write waits.
    const stream = streamCsv(db, spec(rows, read), {
      batch: 1000,
      drainMs: 50,
    });
    const failed = await new Promise<Error>((resolve) =>
      stream.once('error', resolve),
    );

    expect(failed.message).toMatch(/the client took nothing for 0.05 s/);
    expect(stream.destroyed).toBe(true);
    expect(ended).toEqual(['rolled back']);
    // A buffer's worth, not the fifty batches of the period.
    expect(read.mock.calls.length).toBeLessThan(5);
  });

  it('waits on a client that pauses for less than that', async () => {
    const rows = seed(5_000);
    const { db, ended } = fakeDb();

    const stream = streamCsv(db, spec(rows), { batch: 1000, drainMs: 500 });
    let out = '';
    // A tenth of a second's pause, with the whole period still to come.
    stream.once('data', () => {
      stream.pause();
      setTimeout(() => stream.resume(), 100);
    });
    stream.on('data', (chunk) => (out += String(chunk)));
    await new Promise((resolve) => stream.once('end', resolve));

    expect(out.split('\r\n')).toHaveLength(5_000 + 2);
    expect(ended).toEqual(['committed']);
  });
});
