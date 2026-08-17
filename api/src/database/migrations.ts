import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

/**
 * Schema bootstrap, run once at boot.
 *
 * Deliberately not a migration framework. The API owns a small, additive schema
 * and pulling in a runner would add a dependency, a CLI step to the deployment
 * runbook, and a second place the schema is described. What is here instead is
 * an ordered list of statements that must each be safe to re-run, recorded in a
 * table so an applied one is never applied twice.
 *
 * **Statements are append-only and never edited.** Editing one changes what a
 * fresh database gets without changing what an existing one has, which is the
 * one failure mode this design has to rule out -- correct a mistake by adding a
 * statement that fixes it.
 *
 * The whole set runs in one transaction: a partial schema is harder to reason
 * about than none, and the API refuses to serve if this fails.
 */

interface Migration {
  /** Stable, unique, never reused. Ordering is by this value. */
  id: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    id: '0001-conflux-credentials',
    sql: `
      CREATE TABLE conflux_credentials (
        id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
        name         text        NOT NULL,
        description  text        NOT NULL DEFAULT '',

        -- SHA-256 of the secret half of the token, never the secret itself.
        --
        -- Hashed rather than encrypted, because nothing needs to reproduce a
        -- token: one is minted into the issue response and that is the only
        -- copy that will ever exist. A hash cannot be unwrapped by whoever
        -- reads this table, and there is no key to manage. Plain SHA-256 is
        -- sufficient without a KDF -- the input is 256 bits of CSPRNG output,
        -- so there is no dictionary to run against it.
        token_hash   bytea       NOT NULL,

        status       text        NOT NULL DEFAULT 'active'
                                 CHECK (status IN ('active', 'revoked')),

        -- Keycloak subjects, not usernames: stable across a rename, which is
        -- what an audit record needs.
        issued_by    text        NOT NULL,
        issued_at    timestamptz NOT NULL DEFAULT now(),
        revoked_by   text,
        revoked_at   timestamptz,

        -- Last time the callout admitted a connection with this credential.
        -- Sampled rather than authoritative: it is written on admission, so a
        -- client that stays connected does not refresh it until its user JWT
        -- expires and it comes back through.
        last_admitted_at timestamptz,

        CONSTRAINT conflux_credentials_revocation_consistent
          CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
      );

      -- Unique among *active* credentials only. A revoked name is freed for
      -- reuse: the machine is still called what it was called, and its
      -- replacement should be able to say so.
      CREATE UNIQUE INDEX conflux_credentials_active_name
        ON conflux_credentials (lower(name)) WHERE status = 'active';

      CREATE INDEX conflux_credentials_issued_at
        ON conflux_credentials (issued_at DESC);
    `,
  },
];

export async function runMigrations(pool: Pool): Promise<void> {
  const logger = new Logger('Migrations');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id          text        PRIMARY KEY,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);

    // Locks the ledger for the duration, so two API instances starting together
    // cannot both decide a migration is unapplied and both run it. The second
    // blocks here, then sees the first instance's rows and does nothing.
    await client.query('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');

    const { rows } = await client.query<{ id: string }>(
      'SELECT id FROM schema_migrations',
    );
    const applied = new Set(rows.map((r) => r.id));

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;

      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [
        migration.id,
      ]);
      logger.log(`applied ${migration.id}`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
