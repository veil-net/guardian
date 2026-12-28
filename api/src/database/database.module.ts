import {
  Global,
  Logger,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// Imported as a value, not `import type`. Nest reads constructor parameter
// types from emitted metadata; a type-only import erases to Object and DI
// then fails to resolve the dependency at runtime.
import { ModuleRef } from '@nestjs/core';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

import type { Transaction } from '../common/csv';
import * as schema from './schema';

export const PG_POOL = Symbol('PG_POOL');
export const DRIZZLE = Symbol('DRIZZLE');

/** The database handle every service is given. */
export type Database = NodePgDatabase<typeof schema>;

/** SQLSTATE codes guardian answers by name. */
export const UNIQUE_VIOLATION = '23505';
export const INVALID_TEXT_REPRESENTATION = '22P02';

/**
 * A database error's SQLSTATE: the driver's own, or, where Drizzle wrapped it,
 * its cause's. Undefined for a connection ended under a query, which carries
 * none.
 */
export function pgErrorCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };

  return e?.code ?? e?.cause?.code;
}

/**
 * Whether `table`'s row `id` is open, held so until the caller's transaction
 * ends (`FOR SHARE`): a close that landed since the caller read it is seen
 * here, and one that lands while the write is made waits for it, since
 * closing takes the row for update. An audit's and an access review's.
 */
export async function heldOpen(
  tx: Pick<Transaction, 'select'>,
  table: PgTable & { id: PgColumn; status: PgColumn },
  id: string,
): Promise<boolean> {
  const [open] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, id), eq(table.status, 'open')))
    .for('share');

  return !!open;
}

/**
 * Holds `key` until the caller's transaction ends (`pg_advisory_xact_lock`
 * on its hash), for what no one row stands for: a second transaction asking
 * for the same key waits for the first, then sees what it wrote. The one
 * advisory lock the API takes -- an account's (`account:<subject>`), between
 * its deletion and a node handed to it, and the audit tests' record, between
 * two runs at once.
 */
export async function lockUntilCommit(
  tx: Pick<Transaction, 'execute'>,
  key: string,
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

/**
 * Where the committed migration SQL lives, relative to the compiled output.
 *
 * `dist/database/` at run time and `src/database/` under ts-jest, so the
 * folder is two levels up from either. Resolved rather than configured because
 * a path that can be set is a path that can be set wrong, and a migrator
 * pointed at an empty directory reports success having done nothing.
 */
const MIGRATIONS_FOLDER = join(__dirname, '..', '..', 'drizzle');

/**
 * Gives every connection the pool opens an `error` listener of its own, for
 * as long as it lives, and logs what it hears.
 *
 * pg-pool listens on a client only while it sits idle: it takes its listener
 * off when it hands the client out, and puts it back at release. A connection
 * that fails while it is out -- Postgres ending a transaction left idle past
 * `idle_in_transaction_session_timeout`, or restarting -- with no query running
 * on it emits `error` to nobody, which Node throws, and the API goes down. With
 * this the failure is logged; the query that next uses the client fails, and
 * pg-pool drops a broken client at its release rather than lending it again.
 *
 * The pool's own `error` listener stays, because pg-pool re-emits an idle
 * client's failure on the pool and would throw without one; it says nothing,
 * since the client's listener has already said it.
 */
export function guardPool(pool: Pool, logger: Pick<Logger, 'error'>): Pool {
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      logger.error(`A database connection failed: ${err.message}`);
    });
  });
  pool.on('error', () => undefined);

  return pool;
}

/**
 * PostgreSQL connection pool and the Drizzle handle over it.
 *
 * TLS is configured explicitly rather than left to the connection string.
 * node-postgres does not apply `sslmode=verify-full` semantics from the DSN the
 * way libpq does, so relying on it would produce a connection that looks
 * verified and is not -- exactly the failure mode SC-8 exists to prevent.
 *
 * The pool is exported alongside Drizzle for the readiness probe, which asks
 * Postgres itself (`SELECT 1`) rather than through the ORM.
 */
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const logger = new Logger('DatabasePool');
        const url = config.getOrThrow<string>('database.url');
        const caPath = config.get<string>('database.caPath');

        let ssl: { ca: string; rejectUnauthorized: true } | undefined;
        if (caPath) {
          ssl = {
            ca: readFileSync(caPath, 'utf8'),
            rejectUnauthorized: true,
          };
        } else {
          // Loud, because a control plane silently talking plaintext to its
          // identity-adjacent database is a finding, not a warning.
          logger.error(
            'No CA configured (NODE_EXTRA_CA_CERTS unset); database TLS will not be verified',
          );
        }

        // Fifty, and kept open: a client closed after idling pays a TLS
        // handshake and a SCRAM exchange at the next burst, and ten queued
        // everything past ten statements at once. Postgres takes 200
        // connections, Keycloak's pool up to 100 of them.
        return guardPool(
          new Pool({
            connectionString: url,
            ssl,
            max: 50,
            idleTimeoutMillis: 0,
            connectionTimeoutMillis: 5_000,
          }),
          logger,
        );
      },
    },
    {
      provide: DRIZZLE,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Database => drizzle(pool, { schema }),
    },
  ],
  exports: [PG_POOL, DRIZZLE],
})
export class DatabaseModule implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseModule.name);

  constructor(private readonly moduleRef: ModuleRef) {}

  /**
   * Applies the committed migrations before anything can serve a request.
   *
   * Drizzle records what it has applied in its own table and applies every
   * later file in one transaction. It takes no lock, which is safe because this
   * stack runs one API (compliance gap 13). Failing here fails the boot, which
   * is the intent: an API
   * answering 500s because a table is missing is harder to diagnose than one
   * that never came up.
   *
   * **What runs is the SQL in `drizzle/`, not this schema file.** The generator
   * produced it, a reviewer read it, and it is what ships -- which is also why
   * a missing folder is fatal rather than a warning. An image built without it
   * would start, migrate nothing, and fail on the first query.
   */
  async onModuleInit() {
    if (!existsSync(MIGRATIONS_FOLDER)) {
      throw new Error(
        `No migrations at ${MIGRATIONS_FOLDER}. The drizzle/ folder has to be copied into the image beside dist/ -- see api/Dockerfile.`,
      );
    }

    const db = this.moduleRef.get<Database>(DRIZZLE, { strict: false });
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    this.logger.log('Schema is up to date');
  }

  /**
   * Drains the pool on application shutdown — after every module's
   * `onModuleDestroy` hook and HTTP `dispose()` have completed — so in-flight
   * requests and background turns finish cleanly before the pool closes.
   */
  async onApplicationShutdown() {
    const pool = this.moduleRef.get<Pool>(PG_POOL, { strict: false });
    await pool?.end();
  }
}
