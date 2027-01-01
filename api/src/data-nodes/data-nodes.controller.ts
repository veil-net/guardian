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
} from '@nestjs/common';

import {
  CurrentUser,
  DenyUserOnly,
  RequirePermission,
} from '../auth/decorators';
import {
  hasPermission,
  resolvePrincipalPermissions,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import type { GuardianPrincipal } from '../auth/roles';
import { CurrentActor, type Actor } from '../common/actor';
import {
  CreateDataAclDto,
  CreateDataBucketDto,
  CreateDataFreezeDto,
  SaveDataS3CredentialsDto,
  SimulateDataAclDto,
  UpdateDataAclDto,
  UpdateDataBucketDto,
  type DataAclView,
  type DataBucketView,
  type DataClusterHealthView,
  type DataFreezeView,
  type DataS3CredentialsView,
  type DataSimulationResult,
} from './data-nodes.dto';
import { DataNodesService } from './data-nodes.service';

const uuid = new ParseUUIDPipe({ version: '4' });

function canWriteData(user: GuardianPrincipal): boolean {
  return hasPermission(resolvePrincipalPermissions(user), 'data-nodes:write');
}

function canDecoy(user: GuardianPrincipal): boolean {
  const perms = resolvePrincipalPermissions(user);
  return (
    hasPermission(perms, 'data-nodes:write') &&
    hasPermission(perms, 'node-control:write')
  );
}

function canReadIdpProvenance(user: GuardianPrincipal): boolean {
  return hasPermission(
    resolvePrincipalPermissions(user),
    'idp-integrations:read',
  );
}

function canReadNodeCompartments(user: GuardianPrincipal): boolean {
  return hasPermission(resolvePrincipalPermissions(user), 'node-control:write');
}

@Controller('data')
export class AllRealmsDataController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Get('cluster')
  @DenyUserOnly()
  @RequirePermission('data-nodes:read')
  async cluster(
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataClusterHealthView> {
    const realmIds = await this.realmAccess.readableRealmIds(user);
    let operatedRealmIds: ReadonlySet<string> | 'all';
    if (!canReadNodeCompartments(user)) {
      operatedRealmIds = new Set();
    } else if (this.realmAccess.isServiceAccount(user)) {
      operatedRealmIds = realmIds === null ? 'all' : new Set(realmIds);
    } else {
      const operated = await this.realmAccess.operatedRealmIds(user);
      operatedRealmIds = operated === null ? 'all' : new Set(operated);
    }
    return this.dataNodes.clusterHealth(realmIds, operatedRealmIds);
  }
}

@Controller('realms/:realmId/data')
export class DataNodesController {
  constructor(
    private readonly dataNodes: DataNodesService,
    private readonly realmAccess: RealmAccessService,
  ) {}

  private async canOperateData(
    realmId: string,
    user: GuardianPrincipal,
  ): Promise<boolean> {
    if (!canWriteData(user)) return false;
    return this.realmAccess
      .assertRealmAccess(realmId, user, 'operator')
      .then(() => true)
      .catch((err) => {
        if (err instanceof ForbiddenException) return false;
        throw err;
      });
  }

  private async canOperateNodeCompartments(
    realmId: string,
    user: GuardianPrincipal,
  ): Promise<boolean> {
    if (!canReadNodeCompartments(user)) return false;
    return this.realmAccess
      .assertRealmAccess(realmId, user, 'operator')
      .then(() => true)
      .catch((err) => {
        if (err instanceof ForbiddenException) return false;
        throw err;
      });
  }

  @Get('cluster')
  @RequirePermission('data-nodes:read')
  async cluster(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataClusterHealthView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const canSeeCompartments = await this.canOperateNodeCompartments(
      realmId,
      user,
    );
    return this.dataNodes.clusterHealth(
      [realmId],
      canSeeCompartments ? new Set([realmId]) : new Set(),
    );
  }

  // --- S3 credentials -------------------------------------------------------

  @Put('nodes/:nodeId/s3-credentials')
  @DenyUserOnly()
  @RequirePermission('data-nodes:write')
  async saveS3Credentials(
    @Param('realmId', uuid) realmId: string,
    @Param('nodeId', uuid) nodeId: string,
    @Body() body: SaveDataS3CredentialsDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataS3CredentialsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.saveS3Credentials(realmId, nodeId, body, actor);
  }

  @Delete('nodes/:nodeId/s3-credentials')
  @DenyUserOnly()
  @RequirePermission('data-nodes:write')
  async clearS3Credentials(
    @Param('realmId', uuid) realmId: string,
    @Param('nodeId', uuid) nodeId: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataS3CredentialsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.clearS3Credentials(realmId, nodeId, actor);
  }

  // --- buckets --------------------------------------------------------------

  @Get('buckets')
  @RequirePermission('data-nodes:read')
  async listBuckets(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataBucketView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.dataNodes.listBuckets(realmId);
  }

  @Post('buckets')
  @RequirePermission('data-nodes:write')
  async createBucket(
    @Param('realmId', uuid) realmId: string,
    @Body() body: CreateDataBucketDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataBucketView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.createBucket(realmId, body, actor);
  }

  @Put('buckets/:bucketId')
  @RequirePermission('data-nodes:write')
  async updateBucket(
    @Param('realmId', uuid) realmId: string,
    @Param('bucketId', uuid) bucketId: string,
    @Body() body: UpdateDataBucketDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataBucketView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.updateBucket(realmId, bucketId, body, actor);
  }

  @Delete('buckets/:bucketId')
  @RequirePermission('data-nodes:write')
  async deleteBucket(
    @Param('realmId', uuid) realmId: string,
    @Param('bucketId', uuid) bucketId: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ id: string; deleted: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.deleteBucket(realmId, bucketId, actor);
  }

  // --- data ACLs ------------------------------------------------------------

  @Get('acls')
  @RequirePermission('data-nodes:read')
  async listAcls(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataAclView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.dataNodes.listAcls(
      realmId,
      await this.canOperateData(realmId, user),
      canReadIdpProvenance(user),
    );
  }

  @Post('acls/simulate')
  @RequirePermission('data-nodes:read')
  async simulate(
    @Param('realmId', uuid) realmId: string,
    @Body() body: SimulateDataAclDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataSimulationResult> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.dataNodes.simulateAccess(
      realmId,
      body,
      await this.canOperateData(realmId, user),
    );
  }

  @Get('acls/:aclId')
  @RequirePermission('data-nodes:read')
  async getAcl(
    @Param('realmId', uuid) realmId: string,
    @Param('aclId', uuid) aclId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataAclView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.dataNodes.getAcl(
      realmId,
      aclId,
      await this.canOperateData(realmId, user),
      canReadIdpProvenance(user),
    );
  }

  @Post('acls')
  @RequirePermission('data-nodes:write')
  async createAcl(
    @Param('realmId', uuid) realmId: string,
    @Body() body: CreateDataAclDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataAclView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.createAcl(
      realmId,
      body,
      actor,
      true,
      canReadIdpProvenance(user),
    );
  }

  @Put('acls/:aclId')
  @RequirePermission('data-nodes:write')
  async updateAcl(
    @Param('realmId', uuid) realmId: string,
    @Param('aclId', uuid) aclId: string,
    @Body() body: UpdateDataAclDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataAclView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.updateAcl(
      realmId,
      aclId,
      body,
      actor,
      true,
      undefined,
      canReadIdpProvenance(user),
    );
  }

  @Delete('acls/:aclId')
  @RequirePermission('data-nodes:write')
  async deleteAcl(
    @Param('realmId', uuid) realmId: string,
    @Param('aclId', uuid) aclId: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ id: string; status: 'deleted'; reached: number }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.deleteAcl(realmId, aclId, actor);
  }

  // --- data freezes ---------------------------------------------------------

  @Get('freezes')
  @RequirePermission('data-nodes:read')
  async listFreezes(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataFreezeView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.dataNodes.listFreezes(realmId);
  }

  @Post('freezes')
  @RequirePermission('data-nodes:write')
  async createFreeze(
    @Param('realmId', uuid) realmId: string,
    @Body() body: CreateDataFreezeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataFreezeView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.createFreeze(realmId, body, actor, {
      canDecoy: canDecoy(user),
      requireBoundedTtl: this.realmAccess.isServiceAccount(user),
    });
  }

  @Delete('freezes/:freezeId')
  @RequirePermission('data-nodes:write')
  async deleteFreeze(
    @Param('realmId', uuid) realmId: string,
    @Param('freezeId', uuid) freezeId: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ id: string; status: 'deleted'; reached: number }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.dataNodes.deleteFreeze(
      realmId,
      freezeId,
      actor,
      canDecoy(user),
    );
  }
}
