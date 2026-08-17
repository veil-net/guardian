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
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { runMigrations } from './migrations';

export const PG_POOL = Symbol('PG_POOL');

/**
 * PostgreSQL connection pool.
 *
 * TLS is configured explicitly rather than left to the connection string.
 * node-postgres does not apply `sslmode=verify-full` semantics from the DSN the
 * way libpq does, so relying on it would produce a connection that looks
 * verified and is not -- exactly the failure mode SC-8 exists to prevent.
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

        const pool = new Pool({
          connectionString: url,
          ssl,
          max: 10,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        });

        pool.on('error', (err) => {
          logger.error(`Idle client error: ${err.message}`);
        });

        return pool;
      },
    },
  ],
  exports: [PG_POOL],
})
export class DatabaseModule implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly moduleRef: ModuleRef) {}

  /**
   * Brings the schema up to date before anything can serve a request.
   *
   * Failing here fails the boot, which is the intent: an API answering with
   * 500s because a table is missing is harder to diagnose than one that never
   * came up.
   */
  async onModuleInit() {
    const pool = this.moduleRef.get<Pool>(PG_POOL, { strict: false });
    await runMigrations(pool);
  }

  /** Drains the pool on shutdown so in-flight queries finish cleanly. */
  async onModuleDestroy() {
    const pool = this.moduleRef.get<Pool>(PG_POOL, { strict: false });
    await pool?.end();
  }
}
