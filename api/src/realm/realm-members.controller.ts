import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';

import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import {
  AddRealmMemberDto,
  ProvisionScopedAccountDto,
  SetScopedAccountEnabledDto,
  UpdateRealmMemberDto,
  type ProvisionedScopedAccountView,
  type RealmMemberView,
} from './realm-members.dto';
import { RealmMembersService } from './realm-members.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * Manages scoped `guardian-realm-member` memberships on a sub-realm (`depth > 0`),
 * and scoped-account provisioning/lifecycle strictly bounded to that sub-realm.
 */
@Controller('realms/:realmId/members')
export class RealmMembersController {
  constructor(
    private readonly members: RealmMembersService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get()
  @Roles(GuardianRole.Auditor)
  @ServiceScope('accounts:read', 'accounts:provision-scoped')
  async list(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmMemberView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.members.list(realmId);
  }

  @Post()
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async add(
    @Param('realmId', uuid) realmId: string,
    @Body() body: AddRealmMemberDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<RealmMemberView> {
    await this.realmAccess.assertAllRealms(
      user,
      'Attaching an existing account by subject requires realmScope "all"; use /members/provision for scoped service accounts.',
    );
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.members.add(
      realmId,
      { subject: body.subject, access: body.access ?? 'operator' },
      actor,
    );
  }

  @Post('provision')
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async provision(
    @Param('realmId', uuid) realmId: string,
    @Body() body: ProvisionScopedAccountDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<ProvisionedScopedAccountView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.members.provisionAccount(realmId, body, actor);
  }

  @Patch(':subject')
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async updateAccess(
    @Param('realmId', uuid) realmId: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @Body() body: UpdateRealmMemberDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmMemberView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.members.updateAccess(realmId, subject, body.access);
  }

  @Delete(':subject')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async remove(
    @Param('realmId', uuid) realmId: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    await this.members.remove(realmId, subject, actor);
  }

  @Post(':subject/password')
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async resetPassword(
    @Param('realmId', uuid) realmId: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ temporaryPassword: string }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.members.resetScopedAccountPassword(realmId, subject, actor);
  }

  @Patch(':subject/account')
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async setEnabled(
    @Param('realmId', uuid) realmId: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @Body() body: SetScopedAccountEnabledDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ subject: string; enabled: boolean }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.members.setScopedAccountEnabled(
      realmId,
      subject,
      body.enabled,
      actor,
    );
  }

  @Delete(':subject/account')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(GuardianRole.Admin)
  @ServiceScope('accounts:provision-scoped')
  async deleteAccount(
    @Param('realmId', uuid) realmId: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    await this.members.deleteScopedAccount(realmId, subject, actor);
  }
}
