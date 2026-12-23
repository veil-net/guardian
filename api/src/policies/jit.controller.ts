import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';

import { CurrentUser, HumanOnly, RequirePermission } from '../auth/decorators';
import { nodeOwnerOf } from '../auth/node-owner';
import { RealmAccessService } from '../auth/realm-access.service';
import { isAuditorOnlyRole, type GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import {
  DenyJitGrantDto,
  ExtendJitGrantDto,
  ListJitGrantsQueryDto,
  RequestJitGrantDto,
  RevokeJitGrantDto,
  type JitGrantView,
  type RevokeJitGrantResult,
} from './jit.dto';
import { JitService } from './jit.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('realms/:realmId/jit-grants')
export class JitController {
  constructor(
    private readonly jit: JitService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @RequirePermission('jit-grants:read')
  async list(
    @Param('realmId', uuid) realmId: string,
    @Query() query: ListJitGrantsQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<JitGrantView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.jit.list(realmId, query, nodeOwnerOf(user));
  }

  @Post('requests')
  @HumanOnly()
  @RequirePermission('jit-grants:read')
  async request(
    @Param('realmId', uuid) realmId: string,
    @Body() body: RequestJitGrantDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<JitGrantView> {
    if (isAuditorOnlyRole(user.roles)) {
      throw new ForbiddenException(
        'Auditors have read-only access and cannot request temporary access.',
      );
    }
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    let ownerSubject = nodeOwnerOf(user);
    if (ownerSubject === null) {
      const canOperate = await this.realmAccess
        .assertRealmAccess(realmId, user, 'operator')
        .then(() => true)
        .catch((err) => {
          if (err instanceof ForbiddenException) return false;
          throw err;
        });
      if (!canOperate) ownerSubject = user.subject;
    }
    return this.jit.request(realmId, body, actor, ownerSubject);
  }

  @Post(':id/approve')
  @HumanOnly()
  @RequirePermission('jit-grants:write')
  async approve(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<JitGrantView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.jit.approve(realmId, id, actor);
  }

  @Post(':id/deny')
  @HumanOnly()
  @RequirePermission('jit-grants:write')
  async deny(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: DenyJitGrantDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<JitGrantView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.jit.deny(realmId, id, body, actor);
  }

  @Post(':id/extend')
  @HumanOnly()
  @RequirePermission('jit-grants:write')
  async extend(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: ExtendJitGrantDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<JitGrantView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.jit.extend(realmId, id, body, actor);
  }

  @Post(':id/revoke')
  @RequirePermission('jit-grants:write')
  async revoke(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: RevokeJitGrantDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<RevokeJitGrantResult> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.jit.revoke(realmId, id, body, actor);
  }
}
