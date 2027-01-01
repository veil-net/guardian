import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentUser, RequirePermission } from '../auth/decorators';
import {
  hasPermission,
  resolvePrincipalPermissions,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import type { RealmPolicyStatus } from '../database/schema';
import type { BlockedView } from '../realm-control/realm-control.dto';
import {
  CreatePolicyDto,
  ExtendPolicyDto,
  ListPoliciesQueryDto,
  PromoteToBlockDto,
  SimulateRulesDto,
  UpdatePolicyDto,
  type PolicyView,
  type SimulationResult,
} from './policies.dto';
import { PoliciesService } from './policies.service';

const uuid = new ParseUUIDPipe({ version: '4' });

function canWritePolicies(user: GuardianPrincipal): boolean {
  return hasPermission(resolvePrincipalPermissions(user), 'policies:write');
}

function canRedirect(user: GuardianPrincipal): boolean {
  return hasPermission(resolvePrincipalPermissions(user), 'node-control:write');
}

function canReadIdpProvenance(user: GuardianPrincipal): boolean {
  return hasPermission(
    resolvePrincipalPermissions(user),
    'idp-integrations:read',
  );
}

@Controller('realms/:realmId/policies')
export class PoliciesController {
  constructor(
    private readonly policies: PoliciesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  private async canOperatePolicies(
    realmId: string,
    user: GuardianPrincipal,
  ): Promise<boolean> {
    if (!canWritePolicies(user)) return false;
    return this.realmAccess
      .assertRealmAccess(realmId, user, 'operator')
      .then(() => true)
      .catch((err) => {
        if (err instanceof ForbiddenException) return false;
        throw err;
      });
  }

  @Get()
  @RequirePermission('policies:read')
  async list(
    @Param('realmId', uuid) realmId: string,
    @Query() query: ListPoliciesQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<PolicyView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.policies.list(
      realmId,
      query,
      await this.canOperatePolicies(realmId, user),
      canReadIdpProvenance(user),
    );
  }

  @Post('rules/simulate')
  @RequirePermission('policies:read')
  async simulate(
    @Param('realmId', uuid) realmId: string,
    @Body() body: SimulateRulesDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<SimulationResult> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.policies.simulateRules(
      realmId,
      body,
      await this.canOperatePolicies(realmId, user),
    );
  }

  @Get(':policyId')
  @RequirePermission('policies:read')
  async get(
    @Param('realmId', uuid) realmId: string,
    @Param('policyId', uuid) policyId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<PolicyView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.policies.get(
      realmId,
      policyId,
      await this.canOperatePolicies(realmId, user),
      canReadIdpProvenance(user),
    );
  }

  @Post()
  @RequirePermission('policies:write')
  async create(
    @Param('realmId', uuid) realmId: string,
    @Body() body: CreatePolicyDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<PolicyView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.policies.create(
      realmId,
      body,
      actor,
      canWritePolicies(user),
      canRedirect(user),
      false,
      canReadIdpProvenance(user),
    );
  }

  @Put(':policyId')
  @RequirePermission('policies:write')
  async update(
    @Param('realmId', uuid) realmId: string,
    @Param('policyId', uuid) policyId: string,
    @Body() body: UpdatePolicyDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<PolicyView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.policies.update(
      realmId,
      policyId,
      body,
      actor,
      canWritePolicies(user),
      canRedirect(user),
      undefined,
      canReadIdpProvenance(user),
    );
  }

  @Delete(':policyId')
  @RequirePermission('policies:write')
  async remove(
    @Param('realmId', uuid) realmId: string,
    @Param('policyId', uuid) policyId: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ id: string; status: RealmPolicyStatus; reached: number }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.policies.remove(realmId, policyId, actor, canRedirect(user));
  }

  @Post(':policyId/extend')
  @RequirePermission('policies:write')
  async extend(
    @Param('realmId', uuid) realmId: string,
    @Param('policyId', uuid) policyId: string,
    @Body() body: ExtendPolicyDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<PolicyView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.policies.extend(
      realmId,
      policyId,
      body,
      actor,
      canWritePolicies(user),
      canRedirect(user),
      canReadIdpProvenance(user),
    );
  }

  @Post(':policyId/promote-to-block')
  @RequirePermission('node-control:write')
  async promoteToBlock(
    @Param('realmId', uuid) realmId: string,
    @Param('policyId', uuid) policyId: string,
    @Body() body: PromoteToBlockDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ blocked: BlockedView; policy: PolicyView }> {
    if (!canWritePolicies(user)) {
      throw new ForbiddenException(
        'Promoting a policy to a block requires policies:write permission.',
      );
    }
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.policies.promoteToBlock(
      realmId,
      policyId,
      body,
      actor,
      canWritePolicies(user),
      canReadIdpProvenance(user),
    );
  }
}
