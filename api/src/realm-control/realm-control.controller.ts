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
  StreamableFile,
} from '@nestjs/common';
import { CurrentUser, Roles, ServiceScope } from '../auth/decorators';
import { RealmAccessService } from '../auth/realm-access.service';
import { CurrentActor, type Actor } from '../common/actor';
import { rangeFilename, slug, streamedAttachment } from '../common/files';
import {
  NodeRangeQueryDto,
  RangeQueryDto,
  toRange,
  type Page,
} from '../common/paging';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import { ControlEventsService } from './control-events.service';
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
    private readonly realmAccess: RealmAccessService,
  ) {}

  /** Every block in force in the realm, matched to its nodes. */
  @Get('blocks')
  @Roles(GuardianRole.User, GuardianRole.Auditor)
  @ServiceScope('nodes:read', 'nodes:control', 'telemetry:read')
  async blocks(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<BlockView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedBy = this.realmAccess.ownedNodeFilter(user) ?? undefined;
    return this.control.blocks(realmId, ownedBy);
  }

  @Post('nodes/:id/block')
  @Roles(GuardianRole.Admin)
  @ServiceScope('nodes:control')
  async block(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: BlockNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<BlockedView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    const notAfter = body.notAfter ? new Date(body.notAfter) : null;
    if (notAfter && notAfter.getTime() <= Date.now()) {
      throw new BadRequestException('notAfter is in the past');
    }
    // anchor carries the end in int64 nanoseconds, which run out in 2262.
    if (notAfter && notAfter.getTime() >= LATEST_BLOCK_END) {
      throw new BadRequestException(
        'notAfter is later than the latest end a block supports; leave it empty for a block that lasts until it is lifted',
      );
    }

    return this.control.block(
      realmId,
      id,
      { reason: body.reason, notAfter },
      actor,
    );
  }

  @Delete('nodes/:id/block')
  @Roles(GuardianRole.Admin)
  @ServiceScope('nodes:control')
  async unblock(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ nodeId: string; reached: number }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.unblock(realmId, id, actor);
  }

  /**
   * Where a node sits: commissioned, and moved. Admin, as moving it is — the
   * compartment map says which machines can reach which, and is sealed for it.
   */
  @Get('nodes/:id/taints')
  @Roles(GuardianRole.Admin)
  @ServiceScope('nodes:control')
  async compartments(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CompartmentsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.control.compartments(realmId, id);
  }

  /**
   * Where every active node in the realm sits, in one read, for the console's
   * access grid. Admin, as the one-node read is: it is the realm's whole
   * compartment map.
   */
  @Get('compartments')
  @Roles(GuardianRole.Admin)
  @ServiceScope('nodes:control')
  async realmCompartments(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmCompartmentsView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.control.realmCompartments(realmId);
  }

  @Put('nodes/:id/taints')
  @Roles(GuardianRole.Admin)
  @ServiceScope('nodes:control')
  async moveTaints(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: MoveTaintsDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<CompartmentsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.moveTaints(realmId, id, body.taints, actor);
  }

  /** What a node serves to its realm, asked of the node. */
  @Get('nodes/:id/subnets')
  @Roles(GuardianRole.Manager)
  @ServiceScope('nodes:manage', 'nodes:control')
  async subnets(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<SubnetsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.subnets(realmId, id);
  }

  @Put('nodes/:id/subnets')
  @Roles(GuardianRole.Manager)
  @ServiceScope('nodes:manage', 'nodes:control')
  async setSubnets(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: SetSubnetsDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<SubnetsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.setSubnets(realmId, id, body.subnets, actor);
  }

  /**
   * A control credential for an operator, in CLI mode: a conflux manifest,
   * answered once. A manager's route, since subnets is a manager's; block and
   * taint are an admin's, which the service holds it to — a conjunction the
   * route cannot say.
   */
  @Post('control-credentials')
  @Roles(GuardianRole.Manager)
  async issueCredential(
    @Param('realmId', uuid) realmId: string,
    @Body() body: IssueControlCredentialDto,
    @CurrentActor() actor: Actor,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<ControlCredentialView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.issueCredential(realmId, body, actor, user.roles);
  }

  /**
   * Every action taken in a realm, newest first — refusals included. Auditor
   * and Manager (for their allocated realms). `?node=` for one node's alone.
   */
  @Get('control-events')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('audit:read')
  async controlEvents(
    @Param('realmId', uuid) realmId: string,
    @Query() query: NodeRangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<Page<ControlEventView>> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const range = toRange(query);
    const [, events] = await Promise.all([
      this.realms.findOne(realmId),
      this.events.list(realmId, range, query.node),
    ]);

    return events;
  }

  /** The record over a period as CSV, whole: `?from&to`. */
  @Get('control-events.csv')
  @Roles(GuardianRole.Auditor, GuardianRole.Manager)
  @ServiceScope('audit:read')
  async controlEventsCsv(
    @Param('realmId', uuid) realmId: string,
    @Query() query: RangeQueryDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<StreamableFile> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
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
