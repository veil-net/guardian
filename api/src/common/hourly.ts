import { Logger } from '@nestjs/common';

/** An hour, in milliseconds: how often stores are pruned and agents followed. */
export const HOUR_MS = 60 * 60 * 1000;

const logger = new Logger('Hourly');

/** A job that runs every hour until stopped. */
export interface Hourly {
  stop(): void;
}

/**
 * Runs `job` now and every hour after: a store's prune, or the agents'
 * following of their owners. `unref`, so the timer never holds the process
 * open at shutdown. The job logs its own failures; one it lets through is
 * logged here, never left an unhandled rejection, and it is tried again next
 * hour either way.
 */
export function everyHour(job: () => Promise<unknown>): Hourly {
  const run = () => {
    job().catch((error: unknown) =>
      logger.error(
        `An hourly job failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  };
  run();
  const timer = setInterval(run, HOUR_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
