/**
 * How long to wait before attempt `attempt + 1` of something that may answer
 * again soon: exponential from a quarter second to half a minute, with jitter,
 * so a restarting fleet does not synchronise.
 */
export function backoff(attempt: number): number {
  const base = Math.min(30_000, 250 * 2 ** (attempt - 1));

  return Math.round(base * (0.8 + Math.random() * 0.4));
}
