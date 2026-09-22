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
import { CollectorCredentials } from './conflux-node.collector';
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
    private readonly collector: CollectorCredentials,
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

    // After the row exists, so the file is a projection of the table. Failure
    // here is logged and not thrown: the machine has been commissioned and its
    // manifest is about to be handed over, and refusing the response now would
    // leave a node that exists and an operator who never saw its identity.
    await this.collector.rewrite();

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

  /**
   * The manifest again, for a machine being rebuilt.
   *
   * **`admin`, not `user`, and it is the only read on this controller that is.**
   * Every other route here returns a view derived by omission; this one returns
   * the identity seed and the renewal bearer — the two things that make whoever
   * holds the document *be* that anchor and able to keep it current. Commissioning
   * is `user` because it creates a machine that did not exist; handing out an
   * existing machine's identity is closer to revoking one.
   *
   * It exists because the alternative is worse. Without it a lost manifest costs
   * a re-commissioning — a new AnchorID and a new overlay address — and every
   * peer that knew the old one is orphaned, which is exactly the outcome the
   * renewal design works to avoid.
   */
  @Get(':id/manifest')
  @Roles(GuardianRole.Admin)
  async manifest(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ manifest: string }> {
    return { manifest: await this.nodes.manifest(realmId, id) };
  }

  @Delete(':id')
  @Roles(GuardianRole.Admin)
  async revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser('subject') subject: string,
  ): Promise<NodeView> {
    const node = await this.nodes.revoke(realmId, id, subject);

    // The revoked node's line disappears here, which is the half of revocation
    // that bites immediately. The other half -- its anchor credential -- lapses
    // on its own schedule, because there is nothing to push.
    await this.collector.rewrite();

    return toNodeView(node);
  }
}
