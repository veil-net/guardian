import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';

import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  CommissionNodeDto,
  ListNodesDto,
  toNodeView,
  type CommissionedNodeView,
  type NodeView,
} from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Commissioning, listing and revoking the machines in one realm.
 *
 * Nested under the realm because a node has no meaning outside one: its
 * credential is signed by that realm's root, its address comes out of that
 * realm's range, and reading it through the wrong realm is a 404 rather than a
 * hit. Which realm a node is in is not something a caller learns by guessing at
 * ids.
 *
 * Commissioning is `user` and revoking is `admin` — additive against
 * destructive, the same split the rest of this API uses.
 */
@Controller('realms/:realmId/nodes')
export class ConfluxNodeController {
  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly realms: RealmService,
  ) {}

  @Post()
  @Roles(GuardianRole.Admin, GuardianRole.User)
  async commission(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: CommissionNodeDto,
    @CurrentUser('subject') subject: string,
  ): Promise<CommissionedNodeView> {
    const realm = await this.realms.findActive(realmId);

    const { node, manifest } = await this.nodes.commission({
      realm,
      name: body.name,
      description: body.description ?? '',
      publicAddr: body.publicAddr,
      issuedBy: subject,
    });

    return {
      node: toNodeView(node),
      manifest,
      renewalUrl: this.nodes.renewalUrlFor(node.id),
    };
  }

  @Get()
  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  async list(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ListNodesDto,
  ): Promise<NodeView[]> {
    await this.realms.findOne(realmId);
    const rows = await this.nodes.findAll(realmId, query.status);

    return rows.map(toNodeView);
  }

  @Get(':id')
  @Roles(GuardianRole.Admin, GuardianRole.User, GuardianRole.Auditor)
  async findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<NodeView> {
    return toNodeView(await this.nodes.findOne(realmId, id));
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  async revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<NodeView> {
    return toNodeView(await this.nodes.revoke(realmId, id, subject));
  }
}
