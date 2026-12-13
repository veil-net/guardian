/**
 * A stand-in for `pg` under Drizzle's own SQL: it records each statement and
 * answers the rows a spec names for the first statement each pattern matches,
 * so a spec reads what the service sent without a database.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
import { getTableColumns } from 'drizzle-orm';

export interface Statement {
  text: string;
  values: unknown[];
}

/**
 * The rows for the first statement whose text matches, given as they are or
 * worked out when that statement arrives. Each answer is used once.
 */
export type Answer = [RegExp, unknown[] | (() => unknown[])];

export function pgStandIn() {
  const statements: Statement[] = [];
  const answers: Answer[] = [];
  const pg = {
    statements,
    answers,
    /** A statement matching this fails, as if the database went away. */
    failing: null as RegExp | null,
    client: {
      query: jest.fn(
        (config: { text: string } | string, values: unknown[] = []) => {
          const text = typeof config === 'string' ? config : config.text;
          statements.push({ text, values });
          if (pg.failing?.test(text)) {
            return Promise.reject(new Error('db down'));
          }
          const at = answers.findIndex(([re]) => re.test(text));
          const found = at >= 0 ? answers.splice(at, 1)[0][1] : [];
          const rows = typeof found === 'function' ? found() : found;
          return Promise.resolve({ rows, rowCount: rows.length });
        },
      ),
    },
    /** Forgets every statement and answer, and fails nothing. */
    reset: () => {
      statements.length = 0;
      answers.length = 0;
      pg.failing = null;
    },
  };
  return pg;
}

/** A row as `pg` hands it in array mode, in the table's column order. */
export function arrayRow<T extends object>(
  table: Parameters<typeof getTableColumns>[0],
  row: T,
): unknown[] {
  return Object.keys(getTableColumns(table)).map(
    (k) => (row as Record<string, unknown>)[k],
  );
}
