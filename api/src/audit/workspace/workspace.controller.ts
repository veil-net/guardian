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
  StreamableFile,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

import {
  AllowRoles,
  CurrentUser,
  RequirePermission,
  Roles,
} from '../../auth/decorators';
import { EXTERNAL_AUDITOR, type GuardianPrincipal } from '../../auth/roles';
import { CurrentActor, type Actor } from '../../common/actor';
import { trim } from '../../common/dto';
import { rangeFilename, streamedAttachment } from '../../common/files';
import type { EvidenceItem, Framework } from '../catalogue';
import { asDownload } from '../evidence/download';
import { FRAMEWORKS } from '../evidence/evidence.dto';
import {
  SigningService,
  type SigningKeyView,
} from '../evidence/signing.service';
import {
  WorkspaceService,
  type AuditDetail,
  type AuditSummary,
  type RequestView,
} from './workspace.service';

/**
 * Every text field is trimmed before it is validated: one of nothing but
 * spaces is refused as empty, never stored as ''.
 */
export class CreateAuditDto {
  @IsString() @trim() @MinLength(1) @MaxLength(120) name!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @IsIn(FRAMEWORKS, { each: true })
  frameworks!: Framework['id'][];
  @IsISO8601({ strict: true }) from!: string;
  @IsISO8601({ strict: true }) to!: string;
}
export class AddMemberDto {
  @IsUUID() account!: string;
}
export class RaiseDto {
  @IsString() @trim() @MinLength(1) @MaxLength(200) title!: string;
  @IsString() @trim() @MinLength(1) @MaxLength(4000) body!: string;
}
export class CommentDto {
  @IsString() @trim() @MinLength(1) @MaxLength(4000) body!: string;
}
export class AnswerDto {
  @IsString() @trim() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsArray()
  @ArrayMaxSize(18)
  @IsString({ each: true })
  @Type(() => String)
  evidence!: string[];
}
export class DecisionDto {
  @IsIn(['accepted', 'rejected']) decision!: 'accepted' | 'rejected';
}

/**
 * The auditor workspace. Opening an audit, admitting its auditors, and
 * answering requests require `audit-workspaces:write`; reading requires
 * `audit-workspaces:read` or membership holding `guardian-external-auditor`;
 * members raise and decide requests.
 */
@Controller('audit/audits')
export class WorkspaceController {
  constructor(
    private readonly workspace: WorkspaceService,
    private readonly signing: SigningService,
  ) {}

  @Post()
  @RequirePermission('audit-workspaces:write')
  create(
    @Body() body: CreateAuditDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuditSummary> {
    return this.workspace.create(
      {
        name: body.name,
        frameworks: body.frameworks,
        from: new Date(body.from),
        to: new Date(body.to),
      },
      user,
    );
  }

  /** Every audit, or an outside auditor's own: who is admitted, and its requests by status. */
  @Get()
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  list(@CurrentUser() user: GuardianPrincipal): Promise<AuditSummary[]> {
    return this.workspace.list(user);
  }

  @Get(':id')
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    return this.workspace.detail(id, user);
  }

  @Post(':id/members')
  @RequirePermission('audit-workspaces:write')
  add(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: AddMemberDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    return this.workspace.addMember(id, body.account, user);
  }

  @Delete(':id/members/:subject')
  @RequirePermission('audit-workspaces:write')
  remove(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('subject', new ParseUUIDPipe()) subject: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    return this.workspace.removeMember(id, subject, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('audit-workspaces:write')
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<AuditDetail> {
    return this.workspace.close(id, user);
  }

  @Post(':id/requests')
  @Roles(EXTERNAL_AUDITOR)
  raise(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RaiseDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    return this.workspace.raise(id, body, user);
  }

  @Post(':id/requests/:requestId/comments')
  @RequirePermission('audit-workspaces:write')
  @AllowRoles(EXTERNAL_AUDITOR)
  comment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: CommentDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    return this.workspace.comment(id, requestId, body.body, user);
  }

  @Post(':id/requests/:requestId/answer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('audit-workspaces:write')
  answer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: AnswerDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    return this.workspace.answer(id, requestId, body, user);
  }

  @Post(':id/requests/:requestId/decision')
  @HttpCode(200)
  @Roles(EXTERNAL_AUDITOR)
  decide(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() body: DecisionDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RequestView> {
    return this.workspace.decide(id, requestId, body.decision, user);
  }

  /**
   * The evidence items the audit's frameworks call on, by name: what its
   * auditors may read through it. An outside auditor reads no catalogue, so
   * this is how it knows them.
   */
  @Get(':id/evidence')
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  evidenceItems(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<EvidenceItem[]> {
    return this.workspace.evidenceItems(id, user);
  }

  /** One evidence item, for the audit's period. */
  @Get(':id/evidence/:item')
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  async evidence(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('item') item: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<StreamableFile> {
    const { audit, output } = await this.workspace.evidenceItem(
      id,
      item,
      user,
      actor,
    );
    return asDownload(output, (ext) =>
      rangeFilename(item, audit.periodFrom, audit.periodTo, ext),
    );
  }

  /**
   * The signing keys, public halves, for an audit's own auditors to check a
   * pack's key against under their own account, as VERIFY.txt asks: the
   * auditor's route (`GET /audit/signing-keys`) is the ladder's.
   */
  @Get(':id/signing-keys')
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  async signingKeys(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<SigningKeyView[]> {
    await this.workspace.access(id, user);
    return this.signing.keys();
  }

  /** A pack for the audit's frameworks and period. */
  @Get(':id/packs/new')
  @RequirePermission('audit-workspaces:read')
  @AllowRoles(EXTERNAL_AUDITOR)
  async pack(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<StreamableFile> {
    const { audit, stream } = await this.workspace.pack(id, user, actor);
    return streamedAttachment(
      stream,
      'application/zip',
      rangeFilename('evidence-pack', audit.periodFrom, audit.periodTo, 'zip'),
    );
  }
}
