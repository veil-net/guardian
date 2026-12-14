import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { Public } from '../auth/decorators';
import { FlowRecordsService } from '../flow-records/flow-records.service';
import { InventoryService } from './inventory.service';
import { OtlpTokenGuard } from './otlp.guard';
import { observedFlows } from './otlp.logs';

/**
 * Where the collector hands over observed flows, probe summaries and refusals: OTLP/HTTP, JSON, `POST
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
 * Its body is read by its own parser, up to 24 MiB (`OTLP_BODY_LIMIT`), mounted in `main.ts`
 * (`otlp.body.ts`). Answers `{}`, OTLP's empty `ExportLogsServiceResponse`:
 * records it could not use are dropped, not refused, so the collector does not
 * retry what would be dropped again -- a row the database refuses for what it
 * holds among them. A batch that could not be written -- the database down,
 * restarting or out of connections -- is a 503, with none of it folded into
 * the inventory (a store written before the failure keeps its rows, which
 * the batch sent again skips), which the collector sends again (OTLP/HTTP retries a 429, 502, 503 or 504,
 * and drops one answered anything else); a body that is not OTLP stays the
 * 400 it is.
 *
 * **Two stores, one batch.** Each record is kept whole in the flow store
 * (`FlowRecordsService`, which keeps probe summaries and refusals beside the
 * flows, and never hands them on) and then folded into the inventory. The store goes
 * first and skips a record it already holds, so a batch the inventory could
 * not take is sent again and lands once in each: a 503 from either is a batch
 * the inventory has not counted. So a batch the flow store cannot take is not
 * folded into the inventory either, until it can.
 */
@Controller('otlp')
@Public()
@SkipThrottle({ default: true, address: true })
export class OtlpController {
  private readonly logger = new Logger(OtlpController.name);

  constructor(
    private readonly inventory: InventoryService,
    private readonly records: FlowRecordsService,
  ) {}

  @Post('v1/logs')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OtlpTokenGuard)
  async logs(@Body() body: unknown): Promise<Record<string, never>> {
    const batch = observedFlows(body);
    try {
      // The batch's active nodes, read once for both.
      const realms = await this.records.activeRealms(batch);
      await this.records.ingest(batch, realms);
      await this.inventory.ingest(batch, new Set(realms.keys()));
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(
        `Could not write a batch of observed flows, which the collector sends again: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'The batch could not be written just now.',
      );
    }
    return {};
  }
}
