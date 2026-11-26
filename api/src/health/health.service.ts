import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { AnchorDaemon } from '../anchor/anchor.daemon';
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
    private readonly daemon: AnchorDaemon,
    private readonly config: ConfigService,
  ) {}

  /**
   * Whether the signer keeps failing.
   *
   * `AnchorDaemon` restarts anchord with backoff, and marks itself degraded
   * after enough consecutive failures until a spawn has stayed up a minute
   * (`STABLE_MS`): one that comes up for seconds between failures is still
   * degraded.
   * Without this a deployment that could not mint or renew anything would
   * report itself ready, and the first sign of it would be a node failing to
   * renew days later.
   *
   * Reported here rather than made fatal: the process stays up on purpose, so an
   * operator can still sign in and read what state their fleet is in. A control
   * plane that exits because it cannot sign takes the diagnosis with it. What it
   * must not do is claim to be ready.
   *
   * Synchronous, and not a probe. The daemon already knows -- asking it over
   * gRPC would add a call that hangs in exactly the case this is reporting.
   */
  private checkAnchord(): DependencyCheck {
    const degraded = this.daemon.degraded;

    return degraded ? { status: 'down', error: degraded } : { status: 'up' };
  }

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
   * Checks the three dependencies without which every meaningful request
   * fails: the database, the JWKS endpoint token validation depends on, and the
   * daemon every credential is signed by.
   */
  async readiness(): Promise<ReadinessReport> {
    const [database, jwks] = await Promise.all([
      this.checkDatabase(),
      this.checkJwks(),
    ]);

    const checks = { database, jwks, anchord: this.checkAnchord() };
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

      // Every way down goes through the catch, so each one is logged: the
      // answer to an unauthenticated caller carries no error string.
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`JWKS endpoint returned ${response.status}`);
      }

      const body = (await response.json()) as { keys?: unknown[] };
      if (!Array.isArray(body.keys) || body.keys.length === 0) {
        throw new Error('JWKS document contains no keys');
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
