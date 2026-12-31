import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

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
import type { S3ListObjectsResult } from './data-s3-sigv4';
import {
  CompleteDataS3MultipartDto,
  CreateDataS3BucketDto,
  CreateDataS3MultipartDto,
  CreateDataS3SessionDto,
  DataS3Service,
  type DataS3BucketView,
  type DataS3ObjectHeadView,
  type DataS3SessionView,
} from './data-s3.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('realms/:realmId/data/s3/sessions')
@DenyUserOnly()
export class DataS3Controller {
  constructor(
    private readonly s3: DataS3Service,
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Post()
  @RequirePermission('data-nodes:read')
  async createSession(
    @Param('realmId', uuid) realmId: string,
    @Body() body: CreateDataS3SessionDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<DataS3SessionView> {
    const isSa = this.realmAccess.isServiceAccount(user);
    const hasEphemeral =
      body.accessKeyId !== undefined || body.secretAccessKey !== undefined;
    const needsWrite =
      !isSa || body.save === true || hasEphemeral || body.taints !== undefined;
    if (needsWrite) {
      if (
        !hasPermission(resolvePrincipalPermissions(user), 'data-nodes:write')
      ) {
        throw new ForbiddenException(
          'Opening this S3 session requires data-nodes:write.',
        );
      }
      await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    } else {
      await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    }
    return this.s3.createSession(realmId, body, user, actor);
  }

  @Delete(':sessionId')
  @RequirePermission('data-nodes:read')
  async closeSession(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ sessionId: string; closed: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.s3.closeSession(realmId, sessionId, user);
  }

  @Get(':sessionId/buckets')
  @RequirePermission('data-nodes:read')
  async listBuckets(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataS3BucketView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.s3.listBuckets(realmId, sessionId, user);
  }

  @Post(':sessionId/buckets')
  @RequirePermission('data-nodes:write')
  async createBucket(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Body() body: CreateDataS3BucketDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ name: string; created: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.createBucket(realmId, sessionId, body.name, user);
  }

  @Delete(':sessionId/buckets/:bucket')
  @RequirePermission('data-nodes:write')
  async deleteBucket(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ name: string; deleted: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.deleteBucket(realmId, sessionId, bucket, user);
  }

  @Get(':sessionId/buckets/:bucket/objects')
  @RequirePermission('data-nodes:read')
  async listObjects(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('prefix') prefix: string | undefined,
    @Query('delimiter') delimiter: string | undefined,
    @Query('maxKeys') maxKeys: string | undefined,
    @Query('continuationToken') continuationToken: string | undefined,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<S3ListObjectsResult> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.s3.listObjects(
      realmId,
      sessionId,
      bucket,
      { prefix, delimiter, maxKeys, continuationToken },
      user,
    );
  }

  @Get(':sessionId/buckets/:bucket/object/head')
  @RequirePermission('data-nodes:read')
  async headObject(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<DataS3ObjectHeadView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.s3.headObject(realmId, sessionId, bucket, key ?? '', user);
  }

  @Get(':sessionId/buckets/:bucket/object')
  @RequirePermission('data-nodes:read')
  async getObject(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
    @Res() res: Response,
  ): Promise<void> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    await this.s3.getObjectStream(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      user,
      res,
    );
  }

  @Put(':sessionId/buckets/:bucket/object')
  @HttpCode(200)
  @RequirePermission('data-nodes:write')
  async putObject(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() req: Request,
  ): Promise<{ bucket: string; key: string; etag: string | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.putObjectStream(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      user,
      req,
    );
  }

  @Delete(':sessionId/buckets/:bucket/object')
  @RequirePermission('data-nodes:write')
  async deleteObject(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; deleted: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.deleteObject(realmId, sessionId, bucket, key ?? '', user);
  }

  @Post(':sessionId/buckets/:bucket/uploads')
  @RequirePermission('data-nodes:write')
  async createMultipartUpload(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Query('key') key: string,
    @Body() body: CreateDataS3MultipartDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() req: Request,
  ): Promise<{ bucket: string; key: string; uploadId: string }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.createMultipartUpload(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      user,
      req,
      body,
    );
  }

  @Put(':sessionId/buckets/:bucket/uploads/:uploadId/parts/:partNumber')
  @HttpCode(200)
  @RequirePermission('data-nodes:write')
  async uploadPart(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Param('uploadId') uploadId: string,
    @Param('partNumber') partNumber: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() req: Request,
  ): Promise<{ partNumber: number; etag: string }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.uploadPartStream(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      uploadId,
      partNumber,
      user,
      req,
    );
  }

  @Post(':sessionId/buckets/:bucket/uploads/:uploadId/complete')
  @HttpCode(200)
  @RequirePermission('data-nodes:write')
  async completeMultipartUpload(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Param('uploadId') uploadId: string,
    @Query('key') key: string,
    @Body() body: CompleteDataS3MultipartDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; etag: string | null }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.completeMultipartUpload(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      uploadId,
      body.parts,
      user,
    );
  }

  @Delete(':sessionId/buckets/:bucket/uploads/:uploadId')
  @RequirePermission('data-nodes:write')
  async abortMultipartUpload(
    @Param('realmId', uuid) realmId: string,
    @Param('sessionId') sessionId: string,
    @Param('bucket') bucket: string,
    @Param('uploadId') uploadId: string,
    @Query('key') key: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; uploadId: string; aborted: true }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.s3.abortMultipartUpload(
      realmId,
      sessionId,
      bucket,
      key ?? '',
      uploadId,
      user,
    );
  }
}
