import { EventEmitter } from 'node:events';
import { Client, Pool } from 'pg';

import { DatabaseModule, guardPool, PG_POOL } from './database.module';

/**
 * A connection that fails while it is lent out, with no query on it, is heard
 * and logged rather than thrown: what Postgres ending a transaction left idle
 * past `idle_in_transaction_session_timeout` does to a slow CSV download.
 */
describe('the database pool', () => {
  const setup = () => {
    const logger = { error: jest.fn() };
    const pool = guardPool(new Pool({ max: 1 }), logger);
    return { pool, logger };
  };

  it('logs a lent-out connection’s failure, never throws it', () => {
    const { pool, logger } = setup();
    const client = new Client();
    pool.emit('connect', client);

    // pg-pool has taken its own listener off a client it lent out.
    expect(() =>
      client.emit(
        'error',
        new Error('terminating connection due to idle-in-transaction timeout'),
      ),
    ).not.toThrow();
    expect(logger.error).toHaveBeenCalledWith(
      'A database connection failed: terminating connection due to idle-in-transaction timeout',
    );
  });

  it('keeps listening for the life of the connection', () => {
    const { pool, logger } = setup();
    const client = new EventEmitter();
    pool.emit('connect', client);

    client.emit('error', new Error('one'));
    client.emit('error', new Error('two'));
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('takes an idle client’s failure, which pg-pool re-emits on the pool', () => {
    const { pool } = setup();
    expect(() =>
      pool.emit('error', new Error('Connection terminated'), new Client()),
    ).not.toThrow();
  });

  it('ends the pool in onApplicationShutdown() rather than onModuleDestroy()', async () => {
    const end = jest.fn().mockResolvedValue(undefined);
    const moduleRef = {
      get: (token: unknown) => (token === PG_POOL ? { end } : undefined),
    };
    const mod = new DatabaseModule(moduleRef as never);

    await (
      mod as unknown as { onModuleDestroy?: () => Promise<void> }
    ).onModuleDestroy?.();
    expect(end).not.toHaveBeenCalled();

    const shutdown = (
      mod as unknown as { onApplicationShutdown?: () => Promise<void> }
    ).onApplicationShutdown;
    expect(typeof shutdown).toBe('function');
    await shutdown!.call(mod);
    expect(end).toHaveBeenCalledTimes(1);
  });
});
