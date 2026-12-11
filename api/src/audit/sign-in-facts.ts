import { sql } from 'drizzle-orm';

import type { Database } from '../database/database.module';

/** What Keycloak's records say of one person's signing in. */
export interface SignInFacts {
  lastSignInAt: Date | null;
  lastFailureAt: Date | null;
}

/**
 * Each person's last sign-in and last failed one, from `keycloak_events`: one
 * index lookup each (`keycloak_events_user_at`), however long the record.
 * `LOGIN` and `LOGIN_ERROR` are sign-in types only, never an admin operation,
 * so the kind needs no test.
 */
export async function signInFacts(
  db: Database,
  subjects: string[],
): Promise<Map<string, SignInFacts>> {
  if (!subjects.length) return new Map();
  const values = sql.join(
    subjects.map((s) => sql`(${s})`),
    sql`, `,
  );
  const { rows } = await db.execute<{
    subject: string;
    last_sign_in: Date | string | null;
    last_failure: Date | string | null;
  }>(sql`
    SELECT s.subject,
      (SELECT max(e.at) FROM keycloak_events e
        WHERE e.user_subject = s.subject AND e.type = 'LOGIN') AS last_sign_in,
      (SELECT max(e.at) FROM keycloak_events e
        WHERE e.user_subject = s.subject AND e.type = 'LOGIN_ERROR') AS last_failure
    FROM (VALUES ${values}) AS s(subject)`);
  const date = (v: Date | string | null) => (v === null ? null : new Date(v));
  return new Map(
    rows.map((r) => [
      r.subject,
      {
        lastSignInAt: date(r.last_sign_in),
        lastFailureAt: date(r.last_failure),
      },
    ]),
  );
}
