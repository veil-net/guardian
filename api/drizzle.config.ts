import type { Config } from 'drizzle-kit';

/**
 * drizzle-kit configuration -- generation only.
 *
 * `pnpm db:generate` reads src/database/schema.ts and writes SQL into
 * ./drizzle. It needs no database to do that, which matters: schema changes
 * have to be producible on an air-gapped build host, and a generator that
 * wanted a live connection would make the migration an artifact of whatever
 * database happened to be reachable.
 *
 * There is deliberately no `push` and no credentials here. Migrations are
 * applied by the API at boot, against the database its own DSN names, from the
 * committed SQL -- so what runs in production is the file that was reviewed,
 * not whatever a developer's tool decided to do about a drift it noticed.
 */
export default {
  schema: './src/database/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
} satisfies Config;
