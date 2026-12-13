import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import {
  AnyAccount,
  CurrentUser,
  HumanOnly,
  RequirePermission,
} from '../auth/decorators';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, sourceAddrOf, type Actor } from '../common/actor';
import { ApproveDto, AuthorizeDto, RedeemDto, RefreshDto } from './agent.dto';
import {
  AgentLinksService,
  type IssuedRefresh,
  type LinkPreview,
  type LinkRefusal,
  type LinkView,
  type Refreshed,
} from './agent-links.service';

/**
 * OAuth sign-in for a person's agent (`AgentLinksService`). The approval page
 * asks `preview` and `approve` as the signed-in person; the MCP server's
 * `/oauth/token` asks `redeem` and `refresh` as the agent itself, with the
 * token Keycloak gave it for the client id and secret the AI client sent.
 */
@Controller('agent')
export class AgentOAuthController {
  constructor(private readonly links: AgentLinksService) {}

  @Post('oauth/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  preview(
    @Body() body: AuthorizeDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<LinkPreview | LinkRefusal> {
    return this.links.preview(user, body);
  }

  @Post('oauth/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  approve(
    @Body() body: ApproveDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ redirectTo: string }> {
    return this.links.approve(user, body, actor);
  }

  @Post('oauth/redeem')
  @HttpCode(HttpStatus.OK)
  @AnyAccount()
  redeem(
    @Body() body: RedeemDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() req: Request,
  ): Promise<IssuedRefresh> {
    return this.links.redeem(user, body, sourceAddrOf(req));
  }

  @Post('oauth/refresh')
  @HttpCode(HttpStatus.OK)
  @AnyAccount()
  refresh(
    @Body() body: RefreshDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Refreshed> {
    return this.links.refresh(user, body);
  }

  @Get('account/links')
  @RequirePermission('findings:read', 'inventory:read')
  @HumanOnly()
  list(@CurrentUser() user: GuardianPrincipal): Promise<LinkView[]> {
    return this.links.links(user);
  }

  @Delete('account/links/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('findings:write', 'inventory:write')
  @HumanOnly()
  unlink(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    return this.links.unlink(id, user, actor);
  }
}
