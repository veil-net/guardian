import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';

export type CheckState = 'up' | 'down';

export interface DependencyCheck {
  status: CheckState;
  latencyMs?: number;
  error?: string;
}

export interface ReadinessReport {
  status: CheckState;
  checks: Record<string, DependencyCheck>;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly config: ConfigService,
  ) {}

  /**
   * Liveness: is this process able to serve at all.
   *
   * Deliberately checks nothing external. A liveness probe that fails because a
   * dependency is down invites an orchestrator to restart a perfectly healthy
   * process, which never fixes the dependency and usually makes the outage
   * worse.
   */
  liveness(): { status: 'ok'; uptimeSeconds: number } {
    return {
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  /**
   * Readiness: can this instance actually serve requests right now.
   *
   * Checks the two dependencies without which every meaningful request fails:
   * the database, and the JWKS endpoint that token validation depends on.
   */
  async readiness(): Promise<ReadinessReport> {
    const [database, jwks] = await Promise.all([
      this.checkDatabase(),
      this.checkJwks(),
    ]);

    const checks = { database, jwks };
    const status: CheckState = Object.values(checks).every(
      (c) => c.status === 'up',
    )
      ? 'up'
      : 'down';

    return { status, checks };
  }

  private async checkDatabase(): Promise<DependencyCheck> {
    const started = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { status: 'up', latencyMs: Date.now() - started };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Database check failed: ${message}`);
      return {
        status: 'down',
        latencyMs: Date.now() - started,
        error: message,
      };
    }
  }

  private async checkJwks(): Promise<DependencyCheck> {
    const started = Date.now();
    const uri = this.config.getOrThrow<string>('oidc.jwksUri');

    try {
      // Short timeout: readiness must answer promptly even when Keycloak is
      // wedged rather than down, otherwise the probe itself becomes the outage.
      const response = await fetch(uri, {
        signal: AbortSignal.timeout(3_000),
      });

      if (!response.ok) {
        return {
          status: 'down',
          latencyMs: Date.now() - started,
          error: `JWKS endpoint returned ${response.status}`,
        };
      }

      const body = (await response.json()) as { keys?: unknown[] };
      if (!Array.isArray(body.keys) || body.keys.length === 0) {
        return {
          status: 'down',
          latencyMs: Date.now() - started,
          error: 'JWKS document contains no keys',
        };
      }

      return { status: 'up', latencyMs: Date.now() - started };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`JWKS check failed: ${message}`);
      return {
        status: 'down',
        latencyMs: Date.now() - started,
        error: message,
      };
    }
  }
}
