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
 * Reads Prometheus, and nothing else.
 *
 * **Instant queries only, and deliberately.** What guardian needs to answer is
 * "what is this machine doing now" — a fleet listing and a node page — and that
 * is one value per series. Range queries are what a graph wants, and a graph is
 * what a dashboard product is for; adding one here would mean this API growing
 * a downsampling and windowing surface that Prometheus already has and that
 * nothing in guardian's UI asks for yet.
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
    const base = this.base();
    if (!base) {
      throw new ServiceUnavailableException(
        'No metrics store is configured (GUARDIAN_PROMETHEUS_URL), so there is ' +
          'nothing to read node state from.',
      );
    }

    const url = `${base}/api/v1/query?query=${encodeURIComponent(query)}`;

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    } catch (error) {
      this.logger.warn(
        `Prometheus is unreachable: ${(error as Error).message}`,
      );

      throw new ServiceUnavailableException(
        'The metrics store is unreachable, so node state cannot be read. This ' +
          'says nothing about whether the nodes themselves are reporting.',
      );
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(
        `The metrics store answered ${response.status} to a query.`,
      );
    }

    const payload = (await response.json()) as {
      status?: string;
      data?: {
        result?: {
          metric?: Record<string, string>;
          value?: [number, string];
        }[];
      };
    };

    if (payload.status !== 'success') {
      throw new ServiceUnavailableException(
        'The metrics store refused the query.',
      );
    }

    return (payload.data?.result ?? []).flatMap((row) => {
      const raw = row.value?.[1];
      const value = raw === undefined ? Number.NaN : Number(raw);

      // NaN and the two infinities are values Prometheus genuinely returns, and
      // none of them is a number to show an operator. Dropped rather than
      // rendered, so a gauge that has never been set reads as absent.
      if (!Number.isFinite(value)) return [];

      return [{ labels: row.metric ?? {}, value }];
    });
  }

  private base(): string {
    return this.config
      .getOrThrow<GuardianConfig['prometheusUrl']>('guardian.prometheusUrl')
      .replace(/\/+$/, '');
  }
}
