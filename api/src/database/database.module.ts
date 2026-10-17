import {
  Global,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// Imported as a value, not `import type`. Nest reads constructor parameter
// types from emitted metadata; a type-only import erases to Object and DI
// then fails to resolve the dependency at runtime.
import { ModuleRef } from '@nestjs/core';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import * as schema from './schema';

export const PG_POOL = Symbol('PG_POOL');
export const DRIZZLE = Symbol('DRIZZLE');

/** The database handle every service is given. */
export type Database = NodePgDatabase<typeof schema>;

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
 * PostgreSQL connection pool and the Drizzle handle over it.
 *
 * TLS is configured explicitly rather than left to the connection string.
 * node-postgres does not apply `sslmode=verify-full` semantics from the DSN the
 * way libpq does, so relying on it would produce a connection that looks
 * verified and is not -- exactly the failure mode SC-8 exists to prevent.
 *
 * The pool is still exported alongside Drizzle. The address allocator and the
 * callout's token lookup are Postgres `inet`/`cidr` work that no ORM models, so
 * they are written as SQL and run through Drizzle's `sql` template -- but a
 * transaction that has to hold a row lock across several statements wants a
 * dedicated client, and that comes from the pool.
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
        const pool = new Pool({
          connectionString: url,
          ssl,
          max: 50,
          idleTimeoutMillis: 0,
          connectionTimeoutMillis: 5_000,
        });

        pool.on('error', (err) => {
          logger.error(`Idle client error: ${err.message}`);
        });

        return pool;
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
export class DatabaseModule implements OnModuleInit, OnModuleDestroy {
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

  /** Drains the pool on shutdown so in-flight queries finish cleanly. */
  async onModuleDestroy() {
    const pool = this.moduleRef.get<Pool>(PG_POOL, { strict: false });
    await pool?.end();
  }
}
