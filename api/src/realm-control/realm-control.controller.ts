import {
  BadRequestException,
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
  StreamableFile,
} from '@nestjs/common';
import {
  CurrentUser,
  DenyUserOnly,
  HumanOnly,
  RequirePermission,
} from '../auth/decorators';
import {
  hasPermission,
  resolvePrincipalPermissions,
} from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import { CurrentActor, type Actor } from '../common/actor';
import { rangeFilename, slug, streamedAttachment } from '../common/files';
import {
  NodeRangeQueryDto,
  RangeQueryDto,
  toRange,
  type Page,
} from '../common/paging';
import { type GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import { ControlEventsService } from './control-events.service';
import {
  BlockNodeDto,
  CollectSnapshotDto,
  IssueControlCredentialDto,
  KillFlowsDto,
  MoveTaintsDto,
  QuarantineNodeDto,
  RekeyNodeDto,
  SetSubnetsDto,
  type BlockView,
  type BlockedView,
  type CompartmentsView,
  type KillFlowsView,
  type QuarantineView,
  type QuarantinedView,
  type RealmCompartmentsView,
  type RekeyView,
  type SnapshotView,
  type ControlCredentialView,
  type ControlEventView,
  type SubnetsView,
} from './realm-control.dto';
import { RealmControlService } from './realm-control.service';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * `anchor`'s `proto.MaxWireTime` (`1<<62 - 1` ns = 2116-02-20T23:53:38.427Z).
 * Both blocks and policy quarantines are bounded by it on the wire.
 */
export const MAX_WIRE_TIME_MS = Number(((1n << 62n) - 1n) / 1_000_000n);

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
  @RequirePermission('node-control:read', 'nodes:read', 'telemetry:read')
  async blocks(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<BlockView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedBy = this.realmAccess.ownedNodeFilter(user) ?? undefined;
    return this.control.blocks(realmId, ownedBy);
  }

  @Post('nodes/:id/block')
  @RequirePermission('node-control:write')
  async block(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: BlockNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<BlockedView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    const notAfter = parseFutureNotAfter(body.notAfter, 'block');

    return this.control.block(
      realmId,
      id,
      { reason: body.reason, notAfter },
      actor,
    );
  }

  @Delete('nodes/:id/block')
  @RequirePermission('node-control:write')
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
   * Every soft quarantine in force in the realm, matched to its nodes.
   * Sealed `allowTaints` names are redacted to `[]` unless the caller holds
   * `node-control:write`; `allowTaintCount` is always included.
   */
  @Get('quarantines')
  @RequirePermission(
    'node-control:read',
    'policies:read',
    'nodes:read',
    'telemetry:read',
  )
  async quarantines(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<QuarantineView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    const ownedBy = this.realmAccess.ownedNodeFilter(user) ?? undefined;
    return this.control.quarantines(realmId, ownedBy, canReadTaints(user));
  }

  @Post('nodes/:id/quarantine')
  @RequirePermission('node-control:write')
  async quarantine(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: QuarantineNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<QuarantinedView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    const notAfter = parseFutureNotAfter(body.notAfter, 'quarantine');

    return this.control.quarantine(
      realmId,
      id,
      {
        reason: body.reason,
        allowPeers: body.allowPeers,
        allowPrefixes: body.allowPrefixes,
        allowTaints: body.allowTaints,
        notAfter,
      },
      actor,
    );
  }

  @Delete('nodes/:id/quarantine')
  @RequirePermission('node-control:write')
  async unquarantine(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<{ nodeId: string; reached: number }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.unquarantine(realmId, id, actor);
  }

  @Post('nodes/:id/kill-flows')
  @RequirePermission('node-control:write')
  async killFlows(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: KillFlowsDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<KillFlowsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.killFlows(realmId, id, body, actor);
  }

  @Post('nodes/:id/rekey')
  @RequirePermission('node-control:write')
  async rekey(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: RekeyNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<RekeyView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.rekey(realmId, id, body, actor);
  }

  /**
   * Collects an ephemeral forensic snapshot using standing `CAPABILITY_TELEMETRY`.
   * Requires `telemetry:read` + `flow-records:read` (and `inventory:read` when
   * `includeCbom` is true), never user-only.
   */
  @Post('nodes/:id/snapshot')
  @RequirePermission('telemetry:read')
  @DenyUserOnly()
  async snapshot(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @Body() body: CollectSnapshotDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<SnapshotView> {
    const held = resolvePrincipalPermissions(user);
    if (!hasPermission(held, 'flow-records:read')) {
      throw new ForbiddenException(
        'Collecting a forensic snapshot requires flow-records:read.',
      );
    }
    if (body.includeCbom && !hasPermission(held, 'inventory:read')) {
      throw new ForbiddenException(
        'Collecting a CBOM in a forensic snapshot requires inventory:read.',
      );
    }
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.control.snapshot(realmId, id, body, actor);
  }

  /**
   * Where a node sits: commissioned, and moved. Admin, as moving it is — the
   * compartment map says which machines can reach which, and is sealed for it.
   */
  @Get('nodes/:id/taints')
  @RequirePermission('node-control:write')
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
  @RequirePermission('node-control:write')
  async realmCompartments(
    @Param('realmId', uuid) realmId: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<RealmCompartmentsView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    return this.control.realmCompartments(realmId);
  }

  @Put('nodes/:id/taints')
  @RequirePermission('node-control:write')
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
  @RequirePermission('nodes:write', 'node-control:write')
  async subnets(
    @Param('realmId', uuid) realmId: string,
    @Param('id', uuid) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<SubnetsView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    return this.control.subnets(realmId, id);
  }

  @Put('nodes/:id/subnets')
  @RequirePermission('nodes:write', 'node-control:write')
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
  @RequirePermission('nodes:write')
  @HumanOnly()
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
  @RequirePermission('node-control:read', 'audit-logs:read')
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
  @RequirePermission('node-control:read', 'audit-logs:read')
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

export function parseFutureNotAfter(
  raw: string | null | undefined,
  label: string,
): Date | null {
  const notAfter = raw ? new Date(raw) : null;
  if (notAfter && !Number.isFinite(notAfter.getTime())) {
    throw new BadRequestException('notAfter is not a valid ISO 8601 timestamp');
  }
  if (notAfter && notAfter.getTime() <= Date.now()) {
    throw new BadRequestException('notAfter is in the past');
  }
  // anchor bounds wire timestamps to proto.MaxWireTime (2116-02-20T23:53:38.427Z).
  if (notAfter && notAfter.getTime() > MAX_WIRE_TIME_MS) {
    throw new BadRequestException(
      `notAfter is later than the latest end a ${label} supports; leave it empty for a ${label} that lasts until it is lifted`,
    );
  }
  return notAfter;
}

function canReadTaints(user: GuardianPrincipal): boolean {
  return hasPermission(resolvePrincipalPermissions(user), 'node-control:write');
}
