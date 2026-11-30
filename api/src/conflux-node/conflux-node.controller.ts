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
} from '@nestjs/common';

import { AccountsService } from '../accounts/accounts.service';
import { CurrentUser, Roles } from '../auth/decorators';
import { CurrentActor, type Actor } from '../common/actor';
import { GuardianRole } from '../auth/roles';
import { RealmService } from '../realm/realm.service';
import {
  CommissionNodeDto,
  ListNodesDto,
  UpdateNodeDto,
  toNodeView,
  type CommissionedNodeView,
  type NodeView,
} from './conflux-node.dto';
import { CollectorCredentials } from './conflux-node.collector';
import {
  type IssuedManifestLinkView,
  ManifestLinks,
  type ManifestLinkView,
} from './conflux-node.links';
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
 * **The whole write surface here is `manager`, and reading is `user`** (the
 * manifest again is `manager`, what became of a manifest link `auditor`). That is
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
    private readonly links: ManifestLinks,
  ) {}

  @Post()
  @Roles(GuardianRole.Manager)
  async commission(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: CommissionNodeDto,
    @CurrentActor() actor: Actor,
  ): Promise<CommissionedNodeView> {
    const realm = await this.realms.findActive(realmId);

    const { node, manifest } = await this.nodes.commission({
      realm,
      name: body.name,
      description: body.description ?? '',
      publicAddr: body.publicAddr,
      address: body.address,
      taints: body.taints,
      kind: body.kind,
      exports: body.exports,
      flows: body.flows,
      issuedBy: actor,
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
    @CurrentActor() actor: Actor,
  ): Promise<NodeView> {
    // The node's 404 before Keycloak is asked anything about the account.
    await this.nodes.findOne(realmId, id);
    const owner = await this.accounts.ownerFor(body.owner);

    return toNodeView(await this.nodes.setOwner(realmId, id, owner, actor));
  }

  /**
   * The manifest again, for a machine being rebuilt.
   *
   * **`manager`, the one read on this controller that hands a secret over.**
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
   * A link by which a phone collects its manifest once, shown to the manager
   * as a QR code (contract §10). `manager`, as the manifest itself is: it is
   * the same hand-over, to whoever scans it.
   */
  @Post(':id/manifest-links')
  @Roles(GuardianRole.Manager)
  issueManifestLink(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentActor() actor: Actor,
  ): Promise<IssuedManifestLinkView> {
    return this.links.issue(realmId, id, actor);
  }

  /**
   * Whether that link was collected, when and from where. `auditor`: it
   * answers no bearer, and what became of a link the control record names
   * (`details.link`) is theirs to read, as the record is.
   */
  @Get(':id/manifest-links/:linkId')
  @Roles(GuardianRole.Auditor)
  manifestLink(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('linkId', new ParseUUIDPipe({ version: '4' })) linkId: string,
  ): Promise<ManifestLinkView> {
    return this.links.status(realmId, id, linkId);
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
