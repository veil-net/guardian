import type { Transaction } from '../common/csv';
import { pgErrorCode, type Database } from './database.module';

/**
 * Whether the database refused a statement for what a row holds -- SQLSTATE
 * class 22, a data exception (a sum past a bigint), or 23, an integrity
 * constraint -- which it would refuse again however often it was sent.
 * Anything else is the database unable to take a statement at all: a
 * connection lost or refused (08), resources short (53), an operator's
 * shutdown (57P0x), a connection ended under a query, which carries no code.
 */
export function refusedRow(error: unknown): boolean {
  return /^2[23]/.test(pgErrorCode(error) ?? '');
}

/** How a batch's rows are written: the statement, its size, and what a refused row is told. */
export interface Slices<R> {
  /** Rows a statement takes at most. */
  perStatement: number;
  /** One statement for the rows. */
  statement: (db: Pick<Database, 'insert'>, rows: R[]) => Promise<unknown>;
  /** Says a row was dropped, and why. */
  dropped: (row: R, error: unknown) => void;
}

/**
 * A batch's rows, in one statement where they fit and in one transaction of
 * several where they do not, so a database lost after the first leaves none
 * of it written. Answers how many rows the database refused for what they
 * hold.
 *
 * A statement refused for what a row holds (`refusedRow`) is written again
 * row by row, each under a savepoint, and a row the database refuses is
 * dropped: it would be refused again however often the collector sent it, and
 * must not cost the batch every other row. Anything else -- the database down,
 * restarting or out of connections -- fails the batch with none of it
 * written, which the caller answers 503 and the collector sends again.
 */
export async function writeInSlices<R>(
  db: Database,
  rows: R[],
  how: Slices<R>,
): Promise<number> {
  if (rows.length === 0) return 0;
  if (rows.length <= how.perStatement) return slice(db, db, rows, how);
  return db.transaction((tx) => writeInSlicesInTx(tx, rows, how));
}

/**
 * Writes a batch's rows inside an existing transaction (`tx`), slicing by
 * `how.perStatement` under savepoints with row-by-row savepoint fallback for
 * refused rows (`refusedRow`). Answers how many rows were refused.
 */
export async function writeInSlicesInTx<R>(
  tx: Transaction,
  rows: R[],
  how: Slices<R>,
): Promise<number> {
  if (rows.length === 0) return 0;
  let refused = 0;
  for (let i = 0; i < rows.length; i += how.perStatement) {
    refused += await slice(
      undefined,
      tx,
      rows.slice(i, i + how.perStatement),
      how,
    );
  }
  return refused;
}

/**
 * One statement. `pool` is the pool unless the caller already holds a
 * transaction (`writeInSlicesInTx`), in which case `pool` is `undefined`.
 * `db` is that pool or transaction; inside a transaction the statement runs
 * under a savepoint because a refusal would otherwise abort it.
 */
async function slice<R>(
  pool: Database | undefined,
  db: Database | Transaction,
  rows: R[],
  how: Slices<R>,
): Promise<number> {
  const onPool = pool !== undefined && db === pool;
  try {
    await (onPool
      ? how.statement(db, rows)
      : db.transaction((one) => how.statement(one, rows)));
    return 0;
  } catch (error) {
    if (!refusedRow(error)) throw error;
    if (rows.length === 1) {
      how.dropped(rows[0], error);
      return 1;
    }
  }
  // Row by row, each under a savepoint, in a transaction of their own, or in
  // the batch's: it already holds them all or none.
  const each = async (tx: Transaction) => {
    let refused = 0;
    for (const row of rows) {
      try {
        await tx.transaction((one) => how.statement(one, [row]));
      } catch (error) {
        if (!refusedRow(error)) throw error;
        how.dropped(row, error);
        refused += 1;
      }
    }
    return refused;
  };
  return onPool ? pool.transaction(each) : each(db as Transaction);
}
