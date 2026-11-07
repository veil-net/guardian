import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';

import { CurrentUser, Roles } from '../auth/decorators';
import { rangeFilename, slug, streamedAttachment } from '../common/files';
import { RangeQueryDto, toRange, type Page } from '../common/paging';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  ControlEventsService,
  type ControlActor,
} from './control-events.service';
import {
  BlockNodeDto,
  IssueControlCredentialDto,
  MoveTaintsDto,
  SetSubnetsDto,
  type BlockView,
  type BlockedView,
  type CompartmentsView,
  type RealmCompartmentsView,
  type ControlCredentialView,
  type ControlEventView,
  type SubnetsView,
} from './realm-control.dto';
import { RealmControlService } from './realm-control.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/** 2262-01-01: before anchor's int64 nanoseconds run out. */
const LATEST_BLOCK_END = Date.UTC(2262, 0, 1);

/**
 * Realm control: what operators do to a realm's nodes through its admin node,
 * and the record of it.
 *
 * Who may do what follows what an action can reach. A block shuts a machine out
 * of its realm and a taint move changes which machines it may talk to, so both
 * are an admin's; changing what a router serves is a manager's, beside
 * commissioning and revoking. Reading what is in force is anybody's, and the
 * record of who did it is an auditor's, as the other records are.
 */
@Controller('realms/:realmId')
export class RealmControlController {
  constructor(
    private readonly realms: RealmService,
    private readonly control: RealmControlService,
    private readonly events: ControlEventsService,
  ) {}

  /** Every block in force in the realm, matched to its nodes. */
  @Get('blocks')
  @Roles(GuardianRole.User)
  blocks(@Param('realmId', uuid) realmId: string): Promise<BlockView[]> {
    return this.control.blocks(realmId);
  }

  @Post('nodes/:id/block')
  @Roles(GuardianRole.Admin)
  block(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: BlockNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<BlockedView> {
    const notAfter = body.notAfter ? new Date(body.notAfter) : null;
    if (notAfter && notAfter.getTime() <= Date.now()) {
      throw new BadRequestException('notAfter has already passed');
    }
    // anchor carries the end in int64 nanoseconds, which run out in 2262.
    if (notAfter && notAfter.getTime() >= LATEST_BLOCK_END) {
      throw new BadRequestException(
        'notAfter is further off than a block can end; leave it empty for a block that lasts until it is lifted',
      );
    }

    return this.control.block(
      realmId,
      id,
      { reason: body.reason, notAfter },
      actorOf(user, request),
    );
  }

  @Delete('nodes/:id/block')
  @Roles(GuardianRole.Admin)
  unblock(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<{ nodeId: string; reached: number }> {
    return this.control.unblock(realmId, id, actorOf(user, request));
  }

  /**
   * Where a node sits: commissioned, and moved. Admin, as moving it is — the
   * compartment map says which machines can reach which, and is sealed for it.
   */
  @Get('nodes/:id/taints')
  @Roles(GuardianRole.Admin)
  compartments(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
  ): Promise<CompartmentsView> {
    return this.control.compartments(realmId, id);
  }

  /**
   * Where every active node in the realm sits, in one read, for the console's
   * access grid. Admin, as the one-node read is: it is the realm's whole
   * compartment map.
   */
  @Get('compartments')
  @Roles(GuardianRole.Admin)
  realmCompartments(
    @Param('realmId', uuid) realmId: string,
  ): Promise<RealmCompartmentsView[]> {
    return this.control.realmCompartments(realmId);
  }

  @Put('nodes/:id/taints')
  @Roles(GuardianRole.Admin)
  moveTaints(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: MoveTaintsDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<CompartmentsView> {
    return this.control.moveTaints(
      realmId,
      id,
      body.taints,
      actorOf(user, request),
    );
  }

  /** What a node serves to its realm, asked of the node. */
  @Get('nodes/:id/subnets')
  @Roles(GuardianRole.Manager)
  subnets(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
  ): Promise<SubnetsView> {
    return this.control.subnets(realmId, id);
  }

  @Put('nodes/:id/subnets')
  @Roles(GuardianRole.Manager)
  setSubnets(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: SetSubnetsDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<SubnetsView> {
    return this.control.setSubnets(
      realmId,
      id,
      body.subnets,
      actorOf(user, request),
    );
  }

  /**
   * A control credential for an operator, in CLI mode: a conflux manifest,
   * answered once. A manager's route, since subnets is a manager's; block and
   * taint are an admin's, which the service holds it to — a conjunction the
   * route cannot say.
   */
  @Post('control-credentials')
  @Roles(GuardianRole.Manager)
  issueCredential(
    @Param('realmId', uuid) realmId: string,
    @Body() body: IssueControlCredentialDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<ControlCredentialView> {
    return this.control.issueCredential(
      realmId,
      body,
      actorOf(user, request),
      user.roles,
    );
  }

  /**
   * Every action taken in a realm, newest first — refusals included. Auditor,
   * as the other records are: who acted on which machine, and from where.
   */
  @Get('control-events')
  @Roles(GuardianRole.Auditor)
  async controlEvents(
    @Param('realmId', uuid) realmId: string,
    @Query() query: RangeQueryDto,
  ): Promise<Page<ControlEventView>> {
    const range = toRange(query);
    const [, events] = await Promise.all([
      this.realms.findOne(realmId),
      this.events.list(realmId, range),
    ]);

    return events;
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('control-events.csv')
  @Roles(GuardianRole.Auditor)
  async controlEventsCsv(
    @Param('realmId', uuid) realmId: string,
    @Query() query: RangeQueryDto,
  ): Promise<StreamableFile> {
    const range = toRange(query);
    const realm = await this.realms.findOne(realmId);
    return streamedAttachment(
      this.events.csv(realmId, range),
      'text/csv; charset=utf-8',
      rangeFilename(
        `control-events-${slug(realm.name)}`,
        range.from,
        range.to,
        'csv',
      ),
    );
  }
}

/** Who asked, as accounts records it: `sub`, the username, and the address the API saw. */
function actorOf(user: GuardianPrincipal, request: Request): ControlActor {
  return {
    subject: user.subject,
    username: user.username ?? null,
    sourceAddr: request.ip ?? request.socket.remoteAddress ?? null,
  };
}
