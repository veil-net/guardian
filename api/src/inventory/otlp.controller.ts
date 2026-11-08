import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { Public } from '../auth/decorators';
import { InventoryService } from './inventory.service';
import { OtlpTokenGuard } from './otlp.guard';

/**
 * Where the collector hands over observed flows: OTLP/HTTP, JSON, `POST
 * /otlp/v1/logs` (collector/config.yaml, `otlp_http/inventory`).
 *
 * **Never reachable from outside the stack.** caddy routes nothing here — its
 * OTLP paths go to the collector — and the console's backend-for-frontend
 * forwards no `otlp` path, so the only caller is the collector on the compose
 * network, with the bearer `OtlpTokenGuard` checks. `@Public()` is to
 * `JwtAuthGuard`, which knows only about people.
 *
 * **Not throttled.** One caller, which batches every five seconds and retries
 * with backoff; a fleet's flows are its volume, not a flood, and a 429 would
 * only delay them.
 *
 * Its body is read by its own parser, up to 4 MiB, mounted in `main.ts`
 * (`otlp.body.ts`). Answers `{}`, OTLP's empty `ExportLogsServiceResponse`:
 * records it could not use are dropped, not refused, so the collector does not
 * retry what would be dropped again.
 */
@Controller('otlp')
@Public()
@SkipThrottle({ default: true, address: true })
export class OtlpController {
  constructor(private readonly inventory: InventoryService) {}

  @Post('v1/logs')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OtlpTokenGuard)
  async logs(@Body() body: unknown): Promise<Record<string, never>> {
    await this.inventory.ingest(body);
    return {};
  }
}
