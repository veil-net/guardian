/** An hour, in milliseconds: how often stores are pruned and agents followed. */
export const HOUR_MS = 60 * 60 * 1000;

/** A job that runs every hour until stopped. */
export interface Hourly {
  stop(): void;
}

/**
 * Runs `job` now and every hour after: a store's prune, or the agents'
 * following of their owners. `unref`, so the timer never holds the process
 * open at shutdown. The job logs its own failures and is tried again next hour.
 */
export function everyHour(job: () => Promise<unknown>): Hourly {
  void job();
  const timer = setInterval(() => void job(), HOUR_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
