import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';

/**
 * Conflux client credentials, issued and revoked locally.
 *
 * **A credential is a secret, not a key pair.** Nothing is signed when one is
 * issued and nothing reaches NATS: the row holds a hash, and a client
 * authenticates as `<credential id>.<secret>`. `TransmatService` resolves that
 * against this table at connect time and mints a NATS user for the life of one
 * connection -- so there is no durable credential to steal, expire, or carry in
 * a revocation list.
 *
 * The same token works on both paths a client can take. Connected to this
 * guardian's own node it is resolved by the local callout; connected straight
 * to the traveller it is resolved by the traveller-facing one. Both land in the
 * guardian's account, so the two are the same fabric.
 *
 * **Revocation is a row, and it takes effect on the next connect.** Flipping
 * `status` is the whole of it -- nothing is re-signed and nothing is pushed. A
 * client already connected keeps its connection until its user JWT expires,
 * which is what bounds that wait; see `VeilnetConfig.confluxAuthTtlSeconds`.
 */

export type ConfluxCredentialStatus = 'active' | 'revoked';

export interface ConfluxCredential {
  id: string;
  name: string;
  description: string;
  status: ConfluxCredentialStatus;
  issuedBy: string;
  issuedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
  lastAdmittedAt: Date | null;
}

/** The issue response: the record, plus the one copy of the token there is. */
export interface IssuedConfluxCredential extends ConfluxCredential {
  /**
   * `<credential id>.<secret>`. Returned once, at issue, and never retrievable
   * again -- the secret is hashed on the way in. Losing it costs a re-issue,
   * not a recovery.
   */
  token: string;
}

interface CredentialRow {
  id: string;
  name: string;
  description: string;
  status: ConfluxCredentialStatus;
  issued_by: string;
  issued_at: Date;
  revoked_by: string | null;
  revoked_at: Date | null;
  last_admitted_at: Date | null;
}

const COLUMNS = `id, name, description, status, issued_by, issued_at,
                 revoked_by, revoked_at, last_admitted_at`;

/** Postgres raises this when a unique index is violated. */
const UNIQUE_VIOLATION = '23505';

function toCredential(row: CredentialRow): ConfluxCredential {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    issuedBy: row.issued_by,
    issuedAt: row.issued_at,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
    lastAdmittedAt: row.last_admitted_at,
  };
}

@Injectable()
export class ConfluxService {
  private readonly logger = new Logger(ConfluxService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Issues a credential for one conflux client.
   *
   * **Every call mints a new one and there is no re-issue.** The secret is
   * hashed on the way in, so this response is the only copy of the token that
   * will ever exist. Replacing a client's credential is a rotation: issue a
   * second one, install it, then revoke the first.
   */
  async issue(
    name: string,
    description: string,
    issuedBy: string,
  ): Promise<IssuedConfluxCredential> {
    // 256 bits of CSPRNG output. base64url so the token survives being carried
    // in a URL, a header, or a NATS connect option without escaping.
    const secret = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(secret, 'utf8').digest();

    let row: CredentialRow;
    try {
      const result = await this.pool.query<CredentialRow>(
        `INSERT INTO conflux_credentials (name, description, token_hash, issued_by)
         VALUES ($1, $2, $3, $4)
         RETURNING ${COLUMNS}`,
        [name, description, hash, issuedBy],
      );
      row = result.rows[0];
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        // The index is partial, so this can only be a clash with an *active*
        // credential -- worth saying, because "that name is taken" is confusing
        // when the operator can see a revoked one by that name in the list.
        throw new ConflictException(
          `An active conflux credential named "${name}" already exists`,
        );
      }
      throw err;
    }

    return { ...toCredential(row), token: `${row.id}.${secret}` };
  }

  /**
   * Every credential, newest first -- revoked ones included, because a revoked
   * row is what keeps that client out and hiding it would misrepresent the
   * deployment.
   */
  async findAll(
    status?: ConfluxCredentialStatus,
  ): Promise<ConfluxCredential[]> {
    const { rows } = await this.pool.query<CredentialRow>(
      `SELECT ${COLUMNS} FROM conflux_credentials
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY issued_at DESC`,
      [status ?? null],
    );

    return rows.map(toCredential);
  }

  async findOne(id: string): Promise<ConfluxCredential> {
    const { rows } = await this.pool.query<CredentialRow>(
      `SELECT ${COLUMNS} FROM conflux_credentials WHERE id = $1`,
      [id],
    );
    if (rows.length === 0) {
      throw new NotFoundException('Conflux credential not found');
    }

    return toCredential(rows[0]);
  }

  /**
   * Revokes one credential, leaving every other client connected.
   *
   * The row is kept rather than deleted. A deleted one refuses for a different
   * reason -- the token resolves to nothing -- and a deliberate revocation
   * should be readable as one.
   */
  async revoke(id: string, revokedBy: string): Promise<ConfluxCredential> {
    const { rows } = await this.pool.query<CredentialRow>(
      `UPDATE conflux_credentials
          SET status = 'revoked', revoked_at = now(), revoked_by = $2
        WHERE id = $1 AND status = 'active'
       RETURNING ${COLUMNS}`,
      [id, revokedBy],
    );

    if (rows.length === 0) {
      // Distinguish "no such credential" from "already revoked": the second is
      // not an error the operator needs to act on, but it is not success
      // either, and reporting a 404 for it would send them looking for a row
      // that is right there.
      const existing = await this.findOne(id);
      throw new ConflictException(
        `Conflux credential "${existing.name}" is already revoked`,
      );
    }

    return toCredential(rows[0]);
  }

  /**
   * Resolves a presented token to the credential it names, or null.
   *
   * **The hot path of the callout**, so it is one indexed read by primary key
   * rather than a scan. The id half of the token says which row to read and is
   * not a secret; the secret half is what proves the caller holds the
   * credential, compared in constant time so a caller cannot learn a token by
   * measuring how long a wrong guess takes to be refused.
   *
   * Revoked credentials resolve to null here rather than being filtered by the
   * caller, so there is one place a token is judged.
   */
  async resolveToken(
    token: string | undefined,
  ): Promise<ConfluxCredential | null> {
    if (!token) return null;

    const separator = token.indexOf('.');
    if (separator <= 0) return null;

    const id = token.slice(0, separator);
    const secret = token.slice(separator + 1);
    if (!secret) return null;

    // A malformed id would make Postgres raise on the uuid cast rather than
    // return no rows, and an unauthenticated caller must not be able to turn a
    // guess into an exception in the callout loop.
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      return null;
    }

    const { rows } = await this.pool.query<
      CredentialRow & { token_hash: Buffer }
    >(`SELECT ${COLUMNS}, token_hash FROM conflux_credentials WHERE id = $1`, [
      id,
    ]);
    if (rows.length === 0) return null;

    const row = rows[0];
    if (row.status !== 'active') return null;

    const presented = createHash('sha256').update(secret, 'utf8').digest();
    const expected = row.token_hash;
    // Both are SHA-256 digests, so the lengths always match -- but
    // timingSafeEqual throws rather than returning false on a mismatch, and a
    // corrupt row must not take the callout loop down.
    if (presented.length !== expected.length) return null;
    if (!timingSafeEqual(presented, expected)) return null;

    return toCredential(row);
  }

  /**
   * Records that a credential was just admitted.
   *
   * Best effort and deliberately not awaited by the callout: this is
   * operational telemetry, and a database hiccup should not turn into a refused
   * connection. One write per admission, which the auth TTL bounds -- a client
   * that stays up comes back through the callout only when its user JWT
   * expires.
   */
  markAdmitted(id: string): void {
    this.pool
      .query(
        'UPDATE conflux_credentials SET last_admitted_at = now() WHERE id = $1',
        [id],
      )
      .catch((err: Error) => {
        this.logger.warn(
          `Could not record admission for ${id}: ${err.message}`,
        );
      });
  }
}
