import { Logger } from '@nestjs/common';
import { PassThrough, type Readable } from 'node:stream';

import type { Database } from '../database/database.module';
import { csvLine } from './files';
import type { Cursor } from './paging';

/** A transaction, as `Database.transaction` hands it to its callback. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Rows read per round trip while a file is written. */
export const EXPORT_BATCH = 1000;

/** What one exported record needs: how to read a batch, and how to write a row. */
export interface CsvExport<R extends { at: Date; id: string }> {
  header: string[];
  /** Up to `limit` rows, newest first, after `after` when it is given. */
  read(tx: Transaction, after: Cursor | undefined, limit: number): Promise<R[]>;
  cells(row: R): (string | number | null | undefined)[];
}

class Abandoned extends Error {}

/** A client that stopped taking the file: see `DRAIN_MS`. */
class Stalled extends Error {}

/**
 * How long a write waits for the client to take what it was sent. A minute,
 * well inside Postgres's `idle_in_transaction_session_timeout` (five): past it
 * the download is cut and the transaction ended here, so the connection goes
 * back to the pool rather than being ended under it by the server.
 */
export const DRAIN_MS = 60_000;

const logger = new Logger('CsvExport');

/**
 * A record as CSV, written as it is read, however long the period.
 *
 * The whole file is read in **one `REPEATABLE READ READ ONLY` transaction**:
 * every batch sees the same snapshot, so a row written while the file is being
 * made can neither appear twice nor push another out of it. Batches carry on
 * by cursor, never by offset.
 *
 * Writes wait for the client to drain what it was sent, for at most
 * `DRAIN_MS`. A client that goes away abandons the transaction rather than
 * leaving it open; one that stops reading for that long has its download cut
 * and the transaction ended; and a read that fails part way destroys the
 * stream. Either of the last two fails the download rather than ending it as
 * if it were whole.
 */
export function streamCsv<R extends { at: Date; id: string }>(
  db: Database,
  spec: CsvExport<R>,
  { batch = EXPORT_BATCH, drainMs = DRAIN_MS } = {},
): Readable {
  const out = new PassThrough();
  let closed = false;
  out.on('close', () => {
    closed = true;
  });

  const write = async (chunk: string): Promise<void> => {
    if (closed || out.destroyed) throw new Abandoned();
    if (out.write(chunk)) return;
    const drained = await new Promise<boolean>((resolve) => {
      const finish = (taken: boolean) => {
        clearTimeout(deadline);
        out.off('drain', onDrain);
        out.off('close', onDrain);
        resolve(taken);
      };
      const onDrain = () => finish(true);
      const deadline = setTimeout(() => finish(false), drainMs);
      out.once('drain', onDrain);
      out.once('close', onDrain);
    });
    if (closed) throw new Abandoned();
    if (!drained) {
      throw new Stalled(
        `the client took nothing for ${drainMs / 1000} s, so the download was cut`,
      );
    }
  };

  db.transaction(
    async (tx) => {
      let headerWritten = false;
      let after: Cursor | undefined;
      for (;;) {
        const rows = await spec.read(tx, after, batch);
        if (!headerWritten) {
          await write(csvLine(spec.header));
          headerWritten = true;
        }
        for (const row of rows) await write(csvLine(spec.cells(row)));
        const last = rows[rows.length - 1];
        if (rows.length < batch || !last) break;
        after = { at: last.at, id: last.id };
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  ).then(
    () => out.end(),
    (error: unknown) => {
      if (error instanceof Abandoned) return;
      if (error instanceof Stalled)
        logger.warn(`An export stopped: ${error.message}`);
      else logger.error(`An export failed part way: ${String(error)}`);
      out.destroy(error as Error);
    },
  );

  return out;
}
