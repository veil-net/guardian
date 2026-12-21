import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { GuardianConfig } from '../config/guardian.config';

/** One series and its most recent value. */
export interface Sample {
  labels: Record<string, string>;
  value: number;
}

/**
 * Where the store stands, beside what a route read from it: `ok`, `down` when
 * it did not answer, `none` when no store is configured.
 */
export type StoreState = 'ok' | 'down' | 'none';

/**
 * A read from the store as a route answers it: a store that is down or absent
 * is a state to show beside whatever else the route has, not a failure of it.
 * Only the client's own 503 counts as down; anything else is still an error.
 */
export async function fromStore<T extends object>(
  configured: boolean,
  read: () => Promise<T>,
): Promise<{ prometheus: StoreState } & Partial<T>> {
  type Stored = { prometheus: StoreState } & Partial<T>;
  if (!configured) return { prometheus: 'none' } as Stored;

  try {
    return { prometheus: 'ok', ...(await read()) };
  } catch (error) {
    if (error instanceof ServiceUnavailableException) {
      return { prometheus: 'down' } as Stored;
    }
    throw error;
  }
}

/** One series over a window: `[unix seconds, value]` per step. */
export interface Series {
  labels: Record<string, string>;
  points: [number, number][];
}

/**
 * Reads Prometheus, and nothing else.
 *
 * **Every query is one this API wrote.** Instant queries answer "what is this
 * machine doing now" for the fleet listing; range queries draw a node's own
 * history in its panel. Both are built from a fixed catalogue on this side
 * (`node-metrics.catalogue.ts`, `flows.service.ts`) with nothing of a request in
 * them but a node id — there is no passthrough, because one would put an
 * unauthenticated expression language behind an authenticated route.
 *
 * Prometheus is on `guardian-internal` and has no authentication of its own, so
 * it is unreachable from outside the stack and this is the only thing that talks
 * to it. That is why it is not published: it holds every node's operational
 * detail.
 */
@Injectable()
export class PrometheusClient {
  private readonly logger = new Logger(PrometheusClient.name);

  constructor(private readonly config: ConfigService) {}

  /** Whether a metrics store is configured. Empty is a supported deployment. */
  configured(): boolean {
    return Boolean(this.base());
  }

  /**
   * One instant query.
   *
   * **A store that is down is a 503 rather than an empty result**, and the
   * distinction is the whole point of this method. "No series" and "could not
   * ask" both render as a fleet reporting nothing, and only one of them means
   * the fleet is actually quiet — so a caller that cannot tell them apart will
   * eventually tell an operator their nodes are down when the truth is that
   * Prometheus is.
   */
  async instant(query: string): Promise<Sample[]> {
    const rows = await this.query<{
      metric?: Record<string, string>;
      value?: [number, string];
    }>('query', new URLSearchParams({ query }));

    return rows.flatMap((row) => {
      const value = finite(row.value?.[1]);

      // NaN and the two infinities are values Prometheus genuinely returns, and
      // none of them is a number to show an operator. Dropped rather than
      // rendered, so a gauge that has never been set reads as absent.
      return value === null ? [] : [{ labels: row.metric ?? {}, value }];
    });
  }

  /**
   * One range query, with the same 503 for a store that is down. Points that
   * are not finite numbers are dropped, so a gap reads as a gap rather than as
   * a zero.
   */
  async range(
    query: string,
    start: number,
    end: number,
    step: number,
  ): Promise<Series[]> {
    const rows = await this.query<{
      metric?: Record<string, string>;
      values?: [number, string][];
    }>(
      'query_range',
      new URLSearchParams({
        query,
        start: String(start),
        end: String(end),
        step: String(step),
      }),
    );

    return rows.map((row) => ({
      labels: row.metric ?? {},
      points: (row.values ?? []).flatMap(([at, raw]) => {
        const value = finite(raw);
        return value === null ? [] : [[at, value] as [number, number]];
      }),
    }));
  }

  private async query<Row>(
    endpoint: 'query' | 'query_range',
    params: URLSearchParams,
  ): Promise<Row[]> {
    const base = this.base();
    if (!base) {
      throw new ServiceUnavailableException(
        'No metrics store is configured (GUARDIAN_PROMETHEUS_URL), so node ' +
          'state cannot be read.',
      );
    }

    let response: Response;
    try {
      // POST form-urlencoded so large realm node regexes never exceed HTTP
      // request-line URL length limits.
      response = await fetch(`${base}/api/v1/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      this.logger.warn(
        `Prometheus is unreachable: ${(error as Error).message}`,
      );

      throw new ServiceUnavailableException(
        'The metrics store is unreachable, so node state cannot be read. This ' +
          'does not indicate whether the nodes are reporting.',
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new ServiceUnavailableException(
        `The metrics store returned HTTP ${response.status} to a query.`,
      );
    }

    // The body is read under the same deadline, and a store cut off halfway
    // through it, or a proxy answering in HTML, is as unreachable as one that
    // never answered: still a 503, never the 500 a raw parse error would be.
    let payload: { status?: string; data?: { result?: Row[] } };
    try {
      payload = (await response.json()) as typeof payload;
    } catch (error) {
      this.logger.warn(
        `Prometheus sent an unreadable answer: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'The metrics store returned a response that could not be parsed.',
      );
    }

    if (payload?.status !== 'success') {
      throw new ServiceUnavailableException(
        'The metrics store rejected the query.',
      );
    }

    return payload.data?.result ?? [];
  }

  private base(): string {
    return this.config
      .getOrThrow<GuardianConfig['prometheusUrl']>('guardian.prometheusUrl')
      .replace(/\/+$/, '');
  }
}

function finite(raw: string | undefined): number | null {
  const value = raw === undefined ? Number.NaN : Number(raw);

  return Number.isFinite(value) ? value : null;
}
