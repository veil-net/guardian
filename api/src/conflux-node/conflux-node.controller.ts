import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';

import { AccountsService } from '../accounts/accounts.service';
import { CurrentUser, Roles } from '../auth/decorators';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  CommissionNodeDto,
  ListNodesDto,
  UpdateNodeDto,
  toNodeView,
  toRenewalView,
  type CommissionedNodeView,
  type NodeView,
  type RenewalView,
} from './conflux-node.dto';
import { CollectorCredentials } from './conflux-node.collector';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Commissioning, listing and revoking the machines in one overlay realm.
 *
 * Nested under the overlay realm because a node has no meaning outside one: its
 * credential is signed by that realm's root, its address comes out of that
 * realm's range, and reading it through the wrong one is a 404 rather than a
 * hit. Which overlay realm a node is in is not something a caller learns by
 * guessing at ids.
 *
 * **The whole write surface here is `manager`, and reading is `user`.** That is
 * the tier's definition rather than a split between additive and destructive:
 * a manager runs the fleet, and every credential this controller hands out or
 * withdraws belongs to a machine rather than to the tree above it, as does
 * whose machine it is. Nothing here touches an overlay realm, which is why
 * nothing here is `admin`.
 */
@Controller('realms/:realmId/nodes')
export class ConfluxNodeController {
  constructor(
    private readonly nodes: ConfluxNodeService,
    private readonly realms: RealmService,
    private readonly collector: CollectorCredentials,
    private readonly accounts: AccountsService,
  ) {}

  @Post()
  @Roles(GuardianRole.Manager)
  async commission(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: CommissionNodeDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<CommissionedNodeView> {
    const realm = await this.realms.findActive(realmId);

    const { node, manifest } = await this.nodes.commission({
      realm,
      name: body.name,
      description: body.description ?? '',
      publicAddr: body.publicAddr,
      address: body.address,
      taints: body.taints,
      flows: body.flows,
      issuedBy: { subject: user.subject, username: user.username ?? null },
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
  @Roles(GuardianRole.User)
  async list(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ListNodesDto,
  ): Promise<NodeView[]> {
    // Side by side: the realm's 404 still wins, and a realm that exists costs
    // one round trip rather than two.
    const [, rows] = await Promise.all([
      this.realms.findOne(realmId),
      this.nodes.findAll(realmId, query.status, query.owner),
    ]);

    return rows.map(toNodeView);
  }

  @Get(':id')
  @Roles(GuardianRole.User)
  async findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<NodeView> {
    return toNodeView(await this.nodes.findOne(realmId, id));
  }

  /**
   * Hands the machine to another account: an enabled person, checked in
   * Keycloak before anything is written, and recorded as an `owner-changed`
   * control event.
   *
   * `manager`, beside commissioning and revoking: whose machine it is belongs
   * to whoever runs the fleet. Owning one grants nothing, so the owner gains
   * no power over it that their role does not already give them.
   */
  @Patch(':id')
  @Roles(GuardianRole.Manager)
  async update(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @Req() request: Request,
  ): Promise<NodeView> {
    // The node's 404 before Keycloak is asked anything about the account.
    await this.nodes.findOne(realmId, id);
    const owner = await this.accounts.ownerFor(body.owner);

    return toNodeView(
      await this.nodes.setOwner(realmId, id, owner, {
        subject: user.subject,
        username: user.username ?? null,
        sourceAddr: request.ip ?? request.socket.remoteAddress ?? null,
      }),
    );
  }

  /**
   * The manifest again, for a machine being rebuilt.
   *
   * **`manager`, and it is the only read on this controller above `user`.**
   * Every other read here returns a view derived by omission; this one returns
   * the identity seed and the renewal bearer — the two things that make whoever
   * holds the document *be* that anchor and able to keep it current.
   *
   * So it sits at the tier that hands credentials out, not the tier that
   * receives them. A `user` is somebody given a manifest by a manager; letting
   * them fetch any machine's would make the lowest tier able to walk off with
   * the fleet, and "handing out an existing machine's identity is closer to
   * revoking one" — which is also `manager`.
   *
   * It exists because the alternative is worse. Without it a lost manifest costs
   * a re-commissioning — a new AnchorID and a new overlay address — and every
   * peer that knew the old one is orphaned, which is exactly the outcome the
   * renewal design works to avoid.
   */
  @Get(':id/manifest')
  @Roles(GuardianRole.Manager)
  async manifest(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ manifest: string }> {
    return { manifest: await this.nodes.manifest(realmId, id) };
  }

  /**
   * A node's renewal history, most recent first.
   *
   * **`auditor`, which is the tier this route exists for** — and, through the
   * composites, every tier above it. It is the record of what a machine has
   * actually been doing, as opposed to what it was authorised to do.
   * Commissioning and revocation already carry the Keycloak subject that
   * performed them; this is the other half, and without it a node refused every
   * minute for a week and a node renewing normally look identical through one
   * timestamp.
   *
   * Not `user`. Somebody deploying a machine needs to know whether it came up,
   * which telemetry answers; the refusal reasons, the source addresses and the
   * attempts of every other machine in the realm are an audit surface rather
   * than an operational one.
   *
   * It carries the refusal reasons, which the machine itself is never told —
   * every refusal answers with the same status and the same body so that a
   * token holder learns nothing from it. The operator is the one who needs to
   * know why.
   */
  @Get(':id/renewals')
  @Roles(GuardianRole.Auditor)
  async renewals(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<RenewalView[]> {
    const rows = await this.nodes.renewals(realmId, id);

    return rows.map(toRenewalView);
  }

  @Delete(':id')
  @Roles(GuardianRole.Manager)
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
