import {
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';

import { Public } from '../auth/decorators';
import { WorkloadCommissionDto, WorkloadRenewDto } from './idp.dto';
import { IdpEventsService } from './idp-events.service';
import { WorkloadIdentityService } from './workload-identity.service';

/**
 * Unauthenticated (no Keycloak session) inbound routes authenticated strictly
 * by connector-specific sealed secrets or verified OIDC workload JWTs. Every
 * handler refuses with 503 when `GUARDIAN_IDP_CONNECTORS=off`.
 */
@Public()
@Controller()
export class IdpInboundController {
  constructor(
    private readonly idpEvents: IdpEventsService,
    private readonly workload: WorkloadIdentityService,
  ) {}

  @Post('idp/scim/:connectorId/Users')
  scimCreateUser(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    return this.idpEvents.ingestScimUser(connectorId, authHeader, body);
  }

  @Put('idp/scim/:connectorId/Users/:externalId')
  scimUpdateUser(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    return this.idpEvents.ingestScimUser(connectorId, authHeader, {
      ...body,
      externalId,
    });
  }

  @Post('idp/webhooks/:connectorId')
  webhook(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Headers('x-guardian-signature') sig: string | undefined,
    @Headers('x-hub-signature-256') hubSig: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: unknown,
  ) {
    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      throw new UnauthorizedException(
        'Raw request body required for HMAC verification.',
      );
    }
    return this.idpEvents.handleWebhook(
      connectorId,
      req.rawBody,
      sig ?? hubSig,
      body,
    );
  }

  @Post('workload/commission')
  workloadCommission(
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: WorkloadCommissionDto,
  ) {
    return this.workload.commission(authHeader, body);
  }

  @Post('workload/renew')
  workloadRenew(
    @Headers('authorization') authHeader: string | undefined,
    @Req() req: Request,
    @Body() body: WorkloadRenewDto,
  ) {
    return this.workload.renew(authHeader, body, req.ip ?? null);
  }
}
