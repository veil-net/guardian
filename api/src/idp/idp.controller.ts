import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { HumanOnly, RequirePermission } from '../auth/decorators';
import { CurrentActor, type Actor } from '../common/actor';
import {
  CreateIdpConnectorDto,
  CreateIdpPolicyMappingDto,
  CreateSiemForwarderDto,
  UpdateIdpConnectorDto,
  UpdateIdpPolicyMappingDto,
  UpdateIdpRealmSettingsDto,
  UpdateSiemForwarderDto,
  UpsertIdpIdentityLinkDto,
} from './idp.dto';
import { IdpEventsService } from './idp-events.service';
import { IdpService } from './idp.service';
import { SiemExportService } from './siem-export.service';

@Controller('idp')
export class IdpController {
  constructor(
    private readonly idp: IdpService,
    private readonly idpEvents: IdpEventsService,
    private readonly siem: SiemExportService,
  ) {}

  @Get('status')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  getStatus() {
    return this.idp.getStatus();
  }

  // --- Connectors -----------------------------------------------------------

  @Get('connectors')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  listConnectors() {
    return this.idp.listConnectors();
  }

  @Post('connectors')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  createConnector(
    @Body() dto: CreateIdpConnectorDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.createConnector(dto, actor);
  }

  @Put('connectors/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  updateConnector(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateIdpConnectorDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.updateConnector(id, dto, actor);
  }

  @Delete('connectors/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  deleteConnector(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.idp.deleteConnector(id);
  }

  @Post('connectors/:id/sync')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  async syncConnector(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentActor() actor: Actor,
  ) {
    const res = await this.idp.syncConnector(id, actor, async (tr, conn) => {
      if (tr.kind === 'user_disabled') {
        const steps = await this.idpEvents.applyRevocation(
          conn,
          tr.realmId,
          tr.nodeId,
          'IdP sync detected disabled user',
        );
        const required = conn.autoBlockOnRevoke ? 'block' : 'quarantine';
        return steps.includes(required);
      }
      const steps = await this.idpEvents.applyPostureQuarantine(
        tr.realmId,
        tr.nodeId,
        'IdP sync detected non-compliant device posture',
      );
      return steps.includes('quarantine');
    });
    return {
      connector: res.connector,
      updatedLinks: res.updatedLinks,
      error: res.error,
    };
  }

  // --- Identity links -------------------------------------------------------

  @Get('links')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  listLinks(
    @Query('connectorId', new ParseUUIDPipe({ version: '4', optional: true }))
    connectorId?: string,
    @Query('realmId', new ParseUUIDPipe({ version: '4', optional: true }))
    realmId?: string,
  ) {
    return this.idp.listIdentityLinks({ connectorId, realmId });
  }

  @Post('links')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  upsertLink(@Body() dto: UpsertIdpIdentityLinkDto) {
    return this.idp.upsertIdentityLink(dto);
  }

  @Delete('links/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  deleteLink(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.idp.deleteIdentityLink(id);
  }

  // --- Policy mappings & compiler -------------------------------------------

  @Get('mappings')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  listMappings(
    @Query('connectorId', new ParseUUIDPipe({ version: '4', optional: true }))
    connectorId?: string,
    @Query('realmId', new ParseUUIDPipe({ version: '4', optional: true }))
    realmId?: string,
  ) {
    return this.idp.listMappings({ connectorId, realmId });
  }

  @Post('mappings')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  createMapping(
    @Body() dto: CreateIdpPolicyMappingDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.createMapping(dto, actor);
  }

  @Put('mappings/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  updateMapping(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateIdpPolicyMappingDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.updateMapping(id, dto, actor);
  }

  @Delete('mappings/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  deleteMapping(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.deleteMapping(id, actor);
  }

  @Post('mappings/:id/compile')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  compileMapping(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('dryRun') dryRun: string | undefined,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.compileMapping(id, actor, dryRun === 'true');
  }

  // --- Per-realm settings ---------------------------------------------------

  @Get('realms/:realmId/settings')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  getRealmSettings(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
  ) {
    return this.idp.getRealmSettings(realmId);
  }

  @Put('realms/:realmId/settings')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  updateRealmSettings(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() dto: UpdateIdpRealmSettingsDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.idp.updateRealmSettings(realmId, dto, actor);
  }

  // --- SIEM forwarders ------------------------------------------------------

  @Get('siem')
  @HumanOnly()
  @RequirePermission('idp-integrations:read')
  listForwarders() {
    return this.siem.listForwarders();
  }

  @Post('siem')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  createForwarder(
    @Body() dto: CreateSiemForwarderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.siem.createForwarder(dto, actor);
  }

  @Put('siem/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  updateForwarder(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateSiemForwarderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.siem.updateForwarder(id, dto, actor);
  }

  @Delete('siem/:id')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  deleteForwarder(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.siem.deleteForwarder(id);
  }

  @Post('siem/:id/export')
  @HumanOnly()
  @RequirePermission('idp-integrations:write')
  exportForwarder(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.siem.exportNow(id, actor);
  }
}
