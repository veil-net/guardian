import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import type { Response } from 'express';
import { catchError, throwError, type Observable } from 'rxjs';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  FlowCompareDto,
  FlowSearchDto,
  FlowSummaryDto,
  RECORD_ID,
} from './flow-query.dto';
import {
  FlowQueryService,
  TooManyFlowQueries,
  type Coverage,
  type FlowPage,
  type FlowRecordView,
  type FlowSummary,
} from './flow-query.service';

/**
 * A 429 for a flow-query limit (a service account's minute, or queries at
 * once), with its wait in `Retry-After`, for a client to back off by.
 */
@Injectable()
export class RetryAfter implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof TooManyFlowQueries) {
          context
            .switchToHttp()
            .getResponse<Response>()
            .setHeader('Retry-After', String(error.retryAfter));
        }
        return throwError(() => error);
      }),
    );
  }
}

/**
 * A record's id: 1 to 15 digits, as MCP's tools take one. Past a bigint, or
 * not a number, it is a 400 rather than an error from the database.
 */
export class RecordIdPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    if (!RECORD_ID.test(value) || Number(value) < 1) {
      throw new BadRequestException(
        'A flow record id is a whole number of 1 to 15 digits, as a query answered it.',
      );
    }
    return Number(value);
  }
}

/**
 * A realm's flow records, as an AI agent queries them over MCP: search,
 * summarize, compare two windows, one record whole, and which nodes are
 * observed.
 *
 * **`flow-records:read`**: an auditor, a manager in their realms, an admin,
 * and a service account granted it; a `user` reads only the records of the
 * nodes they own (`nodeOwnerOf`), since a record names the process, PID,
 * user and client address behind a flow.
 *
 * **Scoped as every realm route is**: the realm by its id (404 if there is
 * none, or it is not the caller's), and its own nodes' records, not its
 * sub-realms'. The queries are `POST`s because their filters are a body, and
 * read nothing but the store (`FlowQueryService`, which holds them to their
 * limits); coverage also asks the metrics store for capture losses.
 */
@Controller('realms/:realmId/flow-records')
@UseInterceptors(RetryAfter)
export class FlowRecordsController {
  constructor(
    private readonly queries: FlowQueryService,
    private readonly realmAccess: RealmAccessService,
    private readonly realms: RealmService,
  ) {}

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async search(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowSearchDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowPage> {
    await this.realm(realmId, user);
    return this.queries.search(realmId, user, body);
  }

  @Post('summarize')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async summarize(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowSummaryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowSummary> {
    await this.realm(realmId, user);
    return this.queries.summarize(realmId, user, body);
  }

  @Post('compare')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('flow-records:read')
  async compare(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: FlowCompareDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowSummary> {
    await this.realm(realmId, user);
    return this.queries.compare(realmId, user, body);
  }

  @Get('coverage')
  @RequirePermission('flow-records:read')
  async coverage(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Coverage> {
    await this.realm(realmId, user);
    return this.queries.coverage(realmId, user);
  }

  @Get(':id')
  @RequirePermission('flow-records:read')
  async get(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', RecordIdPipe) id: number,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<FlowRecordView> {
    await this.realm(realmId, user);
    return this.queries.get(realmId, user, id);
  }

  /** The caller may read the realm, and it exists. */
  private async realm(realmId: string, user: GuardianPrincipal) {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    await this.realms.findOne(realmId);
  }
}
