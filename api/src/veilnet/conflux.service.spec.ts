import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { ConfluxService } from './conflux.service';

/**
 * The credential store, with the database stubbed.
 *
 * `resolveToken` is the one worth testing hardest: it runs on every connection
 * and it is the only thing standing between a guessed token and this
 * guardian's fabric. Everything it can be handed is untrusted input.
 */

const ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const SECRET = 'a-secret';

function poolReturning(rows: unknown[]) {
  const query = jest.fn().mockResolvedValue({ rows });
  return { pool: { query } as unknown as Pool, query };
}

function activeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    name: 'field-laptop',
    description: '',
    status: 'active',
    issued_by: 'sub-1',
    issued_at: new Date(),
    revoked_by: null,
    revoked_at: null,
    last_admitted_at: null,
    token_hash: createHash('sha256').update(SECRET, 'utf8').digest(),
    ...overrides,
  };
}

describe('ConfluxService.resolveToken', () => {
  it('resolves a live credential', async () => {
    const { pool } = poolReturning([activeRow()]);

    const credential = await new ConfluxService(pool).resolveToken(
      `${ID}.${SECRET}`,
    );

    expect(credential?.name).toBe('field-laptop');
  });

  it('refuses the right id with the wrong secret', async () => {
    const { pool } = poolReturning([activeRow()]);

    expect(
      await new ConfluxService(pool).resolveToken(`${ID}.wrong`),
    ).toBeNull();
  });

  it('refuses a revoked credential', async () => {
    // Revocation is a row, and this is where it takes effect.
    const { pool } = poolReturning([activeRow({ status: 'revoked' })]);

    expect(
      await new ConfluxService(pool).resolveToken(`${ID}.${SECRET}`),
    ).toBeNull();
  });

  it('refuses a token naming nothing', async () => {
    const { pool } = poolReturning([]);

    expect(
      await new ConfluxService(pool).resolveToken(`${ID}.${SECRET}`),
    ).toBeNull();
  });

  it.each([
    ['undefined', undefined],
    ['empty', ''],
    ['no separator', 'aaaabbbb'],
    ['no id', `.${SECRET}`],
    ['no secret', `${ID}.`],
    ['a non-uuid id', `not-a-uuid.${SECRET}`],
  ])(
    'refuses a malformed token (%s) without querying',
    async (_label, token) => {
      const { pool, query } = poolReturning([activeRow()]);

      expect(await new ConfluxService(pool).resolveToken(token)).toBeNull();
      // The uuid check is not cosmetic: Postgres raises on a bad uuid cast rather
      // than returning no rows, and an unauthenticated caller must not be able to
      // turn a guess into an exception inside the callout loop.
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('keeps the secret out of the row it returns', async () => {
    const { pool } = poolReturning([activeRow()]);

    const credential = await new ConfluxService(pool).resolveToken(
      `${ID}.${SECRET}`,
    );

    expect(credential).not.toHaveProperty('token_hash');
    expect(JSON.stringify(credential)).not.toContain(SECRET);
  });
});

describe('ConfluxService.issue', () => {
  it('returns a token the caller can present, and stores only its hash', async () => {
    const { pool, query } = poolReturning([activeRow()]);

    const issued = await new ConfluxService(pool).issue(
      'field-laptop',
      '',
      'sub-1',
    );

    const [, params] = query.mock.calls[0] as [string, unknown[]];
    const [, , storedHash] = params as [string, string, Buffer, string];
    const secret = issued.token.slice(issued.token.indexOf('.') + 1);

    expect(issued.token.startsWith(`${ID}.`)).toBe(true);
    // What is written is a hash of what is returned, and nothing else: there is
    // no path back from the row to the token.
    expect(storedHash).toEqual(createHash('sha256').update(secret).digest());
    expect(params).not.toContain(secret);
  });

  it('reports a name clash as a conflict rather than a server error', async () => {
    const query = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );

    await expect(
      new ConfluxService({ query } as unknown as Pool).issue(
        'taken',
        '',
        'sub-1',
      ),
    ).rejects.toThrow(/already exists/);
  });
});
