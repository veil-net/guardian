import {
  BadRequestException,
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
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';

import { Public } from '../auth/decorators';
import { sourceAddrOf } from '../common/actor';
import { IDP_INBOUND_THROTTLE } from '../common/throttle';
import { WorkloadCommissionDto, WorkloadRenewDto } from './idp.dto';
import { IdpEventsService } from './idp-events.service';
import { IdpService } from './idp.service';
import { WorkloadIdentityService } from './workload-identity.service';

function assertPlainObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('SCIM payload must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

/**
 * Unauthenticated (no Keycloak session) inbound routes authenticated strictly
 * by connector-specific sealed secrets or verified OIDC workload JWTs. Every
 * handler refuses with 503 when `GUARDIAN_IDP_CONNECTORS=off`.
 */
@Public()
@Throttle(IDP_INBOUND_THROTTLE)
@Controller()
export class IdpInboundController {
  constructor(
    private readonly idp: IdpService,
    private readonly idpEvents: IdpEventsService,
    private readonly workload: WorkloadIdentityService,
  ) {}

  @Post('idp/scim/:connectorId/Users')
  scimCreateUser(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: unknown,
  ) {
    this.idp.assertEnabled();
    return this.idpEvents.ingestScimUser(
      connectorId,
      authHeader,
      assertPlainObject(body),
    );
  }

  @Put('idp/scim/:connectorId/Users/:externalId')
  scimUpdateUser(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Param('externalId') externalId: string,
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: unknown,
  ) {
    this.idp.assertEnabled();
    const cleaned = externalId.trim();
    if (!cleaned || cleaned.length > 256) {
      throw new BadRequestException(
        'SCIM externalId must be between 1 and 256 characters.',
      );
    }
    return this.idpEvents.ingestScimUser(connectorId, authHeader, {
      ...assertPlainObject(body),
      externalId: cleaned,
    });
  }

  @Post('idp/webhooks/:connectorId')
  webhook(
    @Param('connectorId', new ParseUUIDPipe({ version: '4' }))
    connectorId: string,
    @Headers('x-guardian-signature') sig: string | undefined,
    @Headers('x-hub-signature-256') hubSig: string | undefined,
    @Headers('x-guardian-timestamp') timestamp: string | undefined,
    @Headers('x-guardian-delivery') deliveryId: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Body() body: unknown,
  ) {
    this.idp.assertEnabled();
    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      throw new UnauthorizedException(
        'Raw request body required for HMAC verification.',
      );
    }
    return this.idpEvents.handleWebhook(
      connectorId,
      req.rawBody,
      sig?.trim() || hubSig?.trim() || undefined,
      body,
      { timestamp, deliveryId },
    );
  }

  @Post('workload/commission')
  workloadCommission(
    @Headers('authorization') authHeader: string | undefined,
    @Body() body: WorkloadCommissionDto,
  ) {
    this.idp.assertEnabled();
    return this.workload.commission(authHeader, body);
  }

  @Post('workload/renew')
  workloadRenew(
    @Headers('authorization') authHeader: string | undefined,
    @Req() req: Request,
    @Body() body: WorkloadRenewDto,
  ) {
    this.idp.assertEnabled();
    return this.workload.renew(authHeader, body, sourceAddrOf(req));
  }
}
