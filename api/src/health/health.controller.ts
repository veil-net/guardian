import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators';
import { HealthService } from './health.service';

/**
 * Health endpoints are public by necessity: an orchestrator probing them has no
 * credentials to present. They are therefore kept free of anything an anonymous
 * caller should not see -- no versions, no hostnames, no dependency URLs, and on
 * failure a status word rather than the underlying error string.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Liveness. Checks nothing external -- see HealthService.liveness(). */
  @Public()
  @Get()
  @HttpCode(200)
  live() {
    return this.health.liveness();
  }

  /**
   * Readiness. 200 when every dependency is reachable, 503 otherwise, so that
   * `depends_on: condition: service_healthy` and any load balancer in front
   * both behave correctly.
   */
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    const report = await this.health.readiness();

    res.status(report.status === 'up' ? 200 : 503);

    // Per-check error strings stay in the logs. An unauthenticated caller gets
    // the shape of the outage, not connection strings or stack traces.
    return {
      status: report.status,
      checks: Object.fromEntries(
        Object.entries(report.checks).map(([name, check]) => [
          name,
          { status: check.status, latencyMs: check.latencyMs },
        ]),
      ),
    };
  }
}
