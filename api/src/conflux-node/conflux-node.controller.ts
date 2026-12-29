import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import type { CreatedAccountView } from '../accounts/accounts.dto';
import { AccountsService } from '../accounts/accounts.service';
import {
  AllowRoles,
  CurrentUser,
  HumanOnly,
  RequirePermission,
} from '../auth/decorators';
import { hasPermission, resolveHumanPermissions } from '../auth/permissions';
import { RealmAccessService } from '../auth/realm-access.service';
import { CurrentActor, type Actor } from '../common/actor';
import type { Transaction } from '../common/csv';
import { AccountIdentityDto } from '../common/dto';
import { overlayIpv6FromGenesisHex } from '../common/overlay-ipv6';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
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
import { ConfluxNodeService } from './conflux-node.service';

/**
 * Internal sentinel thrown inside a DB transaction when a locked node row's
 * owner changed concurrently since `prepareKeepsOwner` ran, so the transaction
 * rolls back (releasing row & advisory locks) before Keycloak is queried again.
 */
class OwnerChangedInTx extends Error {
  constructor(readonly ownerSubject: string) {
    super('Node owner changed concurrently.');
  }
}

interface PreparedKeepsOwner {
  skip: boolean;
  isUserBySubject: Map<string, boolean>;
  operated: string[] | null;
}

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
    private readonly realmAccess: RealmAccessService,
  ) {}

  @Post()
  @RequirePermission('nodes:write')
  async commission(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Body() body: CommissionNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<CommissionedNodeView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    const realm = await this.realms.findActive(realmId);

    const { node, manifest } = await this.nodes.commission({
      realm,
      name: body.name,
      description: body.description ?? '',
      publicAddr: body.publicAddr,
      address: body.address,
      taints: body.taints,
      flows: body.flows,
      gateway: body.gateway,
      exit: body.exit,
      observer: body.observer,
      dataNode: body.dataNode,
      defense: body.defense,
      dataZone: body.dataZone,
      dataS3Endpoint: body.dataS3Endpoint,
      dataMaxSize: body.dataMaxSize,
      fallback: body.fallback,
      issuedBy: actor,
    });

    // After the row exists, so the file is a projection of the table. Failure
    // here is logged and not thrown: the machine has been commissioned and its
    // manifest is about to be handed over, and refusing the response now would
    // leave a node that exists and an operator who never saw its identity.
    await this.collector.rewrite();
    const genesisHex = await this.nodes.genesisHex();

    return {
      node: toNodeView(
        node,
        overlayIpv6FromGenesisHex(genesisHex, node.anchorId),
      ),
      manifest,
      renewalUrl: this.nodes.renewalUrlFor(node.id),
    };
  }

  @Get()
  @RequirePermission('nodes:read', 'node-control:write')
  async list(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Query() query: ListNodesDto,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<NodeView[]> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'viewer');
    // A `guardian-user` sees ONLY nodes allocated to them (never another owner).
    const ownerFilter = this.realmAccess.ownedNodeFilter(user) ?? query.owner;
    // Side by side: the realm's 404 still wins, and a realm that exists costs
    // one round trip rather than two.
    const [, rows, genesisHex] = await Promise.all([
      this.realms.findOne(realmId),
      this.nodes.findAll(realmId, query.status, ownerFilter),
      this.nodes.genesisHex(),
    ]);

    return rows.map((row) =>
      toNodeView(row, overlayIpv6FromGenesisHex(genesisHex, row.anchorId)),
    );
  }

  @Get(':id')
  @RequirePermission('nodes:read', 'node-control:write')
  async findOne(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<NodeView> {
    await this.realmAccess.assertNodeAccess(realmId, id, user);
    const [row, genesisHex] = await Promise.all([
      this.nodes.findOne(realmId, id),
      this.nodes.genesisHex(),
    ]);
    return toNodeView(row, overlayIpv6FromGenesisHex(genesisHex, row.anchorId));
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
  @RequirePermission('nodes:write')
  async update(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: UpdateNodeDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<NodeView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    if (
      body.owner !== undefined &&
      this.realmAccess.isServiceAccount(user) &&
      user.realmScope !== 'all'
    ) {
      throw new ForbiddenException(
        'Scoped service accounts cannot reassign node owners.',
      );
    }
    const hasStorage =
      body.dataZone !== undefined ||
      body.dataS3Endpoint !== undefined ||
      body.dataMaxSize !== undefined;
    if (
      body.owner === undefined &&
      body.fallback === undefined &&
      !hasStorage
    ) {
      throw new BadRequestException(
        'At least one of owner, fallback, dataZone, dataS3Endpoint, or dataMaxSize must be provided.',
      );
    }
    // The node's 404 before Keycloak is asked anything about the account.
    let who: GuardianPrincipal | undefined;
    let currentOwner:
      { id: string; realmId: string; ownerSubject: string } | undefined;
    if (body.owner) {
      currentOwner = await this.nodes.findOne(realmId, id);
      who = await this.assertMayHandTo(user, body.owner);
    }
    const owner = body.owner
      ? await this.accounts.ownerFor(body.owner)
      : undefined;
    const changes = {
      owner,
      fallback: body.fallback,
      dataZone: body.dataZone,
      dataS3Endpoint: body.dataS3Endpoint,
      dataMaxSize: body.dataMaxSize,
    };

    const updated =
      who && owner && currentOwner && !this.realmAccess.isAdmin(who)
        ? await this.withPreparedKeepsOwner(
            who,
            currentOwner,
            owner.subject,
            (prepared) =>
              this.nodes.updateNode(realmId, id, changes, actor, (row, tx) =>
                this.assertKeepsOwner(
                  who,
                  row,
                  owner.subject,
                  false,
                  prepared,
                  tx,
                ),
              ),
          )
        : await this.nodes.updateNode(realmId, id, changes, actor);
    const genesisHex = await this.nodes.genesisHex();
    return toNodeView(
      updated,
      overlayIpv6FromGenesisHex(genesisHex, updated.anchorId),
    );
  }

  /**
   * A new user who owns this node: made with a temporary password, shown once,
   * and the node handed to them, together. How a manager makes a user, so
   * none they make is one their People list would not show
   * (`AccountsController`). The account is taken back if the node cannot be
   * handed over.
   */
  @Post(':id/owner-account')
  @RequirePermission('accounts:write')
  @HumanOnly()
  async ownerAccount(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: AccountIdentityDto,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<CreatedAccountView & { node: NodeView }> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    if (!hasPermission(resolveHumanPermissions(user.roles), 'nodes:write')) {
      throw new ForbiddenException(
        'Making a node’s owner hands the node on, which needs nodes:write.',
      );
    }
    const node = await this.nodes.findOne(realmId, id);
    // A revoked node keeps its last owner as a record: it is never handed on.
    if (node.status !== 'active') {
      throw new ConflictException(
        `${node.name} is revoked, so it is not handed to anyone: make the user with a running node.`,
      );
    }
    // The node's present owner kept among the manager's people, before anyone
    // is made, and again with their account held as the node is handed on.
    const initialPrepared = await this.prepareKeepsOwner(user, node, null);
    await this.assertKeepsOwner(user, node, null, false, initialPrepared);
    const made = await this.accounts.create(
      { ...body, role: GuardianRole.User },
      actor,
    );
    try {
      const updated = await this.withPreparedKeepsOwner(
        user,
        node,
        made.account.id,
        (prepared) =>
          this.nodes.updateNode(
            realmId,
            id,
            {
              owner: {
                subject: made.account.id,
                username: made.account.username,
              },
            },
            actor,
            (row, tx) =>
              this.assertKeepsOwner(
                user,
                row,
                made.account.id,
                false,
                prepared,
                tx,
              ),
          ),
        initialPrepared,
      );
      const genesisHex = await this.nodes.genesisHex();
      return {
        ...made,
        node: toNodeView(
          updated,
          overlayIpv6FromGenesisHex(genesisHex, updated.anchorId),
        ),
      };
    } catch (error) {
      await this.accounts.rollbackCreatedUser(made.account.id);
      throw error;
    }
  }

  /**
   * A manager hands a node only to a user they answer for (one who owns a node
   * in a realm they operate), or keeps it; an admin, to anyone a node may be
   * handed to. A service account hands it on as the person who made it may.
   * Answers whose rule it was, for `assertKeepsOwner`.
   */
  private async assertMayHandTo(
    user: GuardianPrincipal,
    owner: string,
  ): Promise<GuardianPrincipal> {
    const who = this.realmAccess.isServiceAccount(user)
      ? await this.creatorOf(user)
      : user;
    if (!who) {
      throw new ForbiddenException(
        'The person who made this service account no longer has an account, so it hands nodes on to no one: an admin does.',
      );
    }
    if (owner === who.subject) return who;
    const managed = await this.realmAccess.managedPeople(who);
    if (managed === null) return who;
    const theirs = managed.includes(owner)
      ? await this.accounts.usersAmong([owner])
      : new Set<string>();
    if (!theirs.has(owner)) {
      throw new ForbiddenException(
        'A manager hands a node only to a user who owns a node in a realm they operate, or keeps it.',
      );
    }
    return who;
  }

  /**
   * Resolves Keycloak role membership and operated realm scope BEFORE opening
   * a DB transaction, so `assertKeepsOwner` never holds row/advisory locks
   * across external Keycloak HTTP calls or second-connection pool queries.
   */
  private async prepareKeepsOwner(
    who: GuardianPrincipal,
    node: { id: string; realmId: string; ownerSubject: string },
    next: string | null,
  ): Promise<PreparedKeepsOwner> {
    if (this.realmAccess.isAdmin(who)) {
      return { skip: true, isUserBySubject: new Map(), operated: null };
    }
    const operated = await this.realmAccess.operatedRealmIds(who);
    if (
      operated !== null &&
      (operated.length === 0 || !operated.includes(node.realmId))
    ) {
      return { skip: true, isUserBySubject: new Map(), operated };
    }
    const isUserBySubject = new Map<string, boolean>();
    const previous = node.ownerSubject;
    if (previous !== next && previous !== who.subject) {
      const users = await this.accounts.usersAmong([previous]);
      isUserBySubject.set(previous, users.has(previous));
    }
    return { skip: false, isUserBySubject, operated };
  }

  /**
   * Runs `work` with pre-resolved Keycloak/scope metadata; if the locked row's
   * owner changed concurrently inside `tx`, exits `tx` (releasing all locks),
   * re-prepares outside `tx` (at most 1 retry), and re-enters `tx`.
   */
  private async withPreparedKeepsOwner<T>(
    who: GuardianPrincipal,
    initial: { id: string; realmId: string; ownerSubject: string },
    next: string | null,
    work: (prepared: PreparedKeepsOwner) => Promise<T>,
    precomputed?: PreparedKeepsOwner,
  ): Promise<T> {
    let prepared =
      precomputed ?? (await this.prepareKeepsOwner(who, initial, next));
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await work(prepared);
      } catch (error) {
        if (error instanceof OwnerChangedInTx && attempt === 0) {
          prepared = await this.prepareKeepsOwner(
            who,
            {
              id: initial.id,
              realmId: initial.realmId,
              ownerSubject: error.ownerSubject,
            },
            next,
          );
          continue;
        }
        if (error instanceof OwnerChangedInTx) {
          throw new ConflictException(
            'Node owner changed concurrently; please retry.',
          );
        }
        throw error;
      }
    }
    throw new ConflictException(
      'Node owner changed concurrently; please retry.',
    );
  }

  /**
   * A manager never hands away, or deletes, the node that keeps a user among
   * their people while that user runs no node anywhere else: they would drop
   * out of the People list with no one there to delete them but an admin.
   * One who still runs a node elsewhere is answered for there. `next`: who it
   * goes to (null before its new owner is made, or when it is deleted).
   */
  private async assertKeepsOwner(
    who: GuardianPrincipal,
    node: { id: string; realmId: string; ownerSubject: string },
    next: string | null,
    deleting: boolean,
    prepared: PreparedKeepsOwner,
    tx?: Transaction,
  ): Promise<void> {
    if (prepared.skip) return;
    const previous = node.ownerSubject;
    if (previous === next || previous === who.subject) return;

    if (!prepared.isUserBySubject.has(previous)) {
      throw new OwnerChangedInTx(previous);
    }
    if (!prepared.isUserBySubject.get(previous)) return;
    if (
      await this.nodes.ownerStillKeptInTx(
        tx,
        previous,
        node.id,
        node.realmId,
        prepared.operated,
      )
    ) {
      return;
    }

    throw new ConflictException(
      deleting
        ? 'This is the last node keeping its owner among your people: delete their account first.'
        : 'This is the last node keeping its owner among your people: revoke it instead, then delete their account.',
    );
  }

  /**
   * The person whose rule a service account's hand-over follows: who made it,
   * as they now are; null once their account is gone.
   */
  private async creatorOf(
    user: GuardianPrincipal,
  ): Promise<GuardianPrincipal | null> {
    const subject = await this.realmAccess.serviceAccountCreator(user);
    const roles = subject ? await this.accounts.rolesIfThere(subject) : null;
    return subject && roles ? { subject, roles } : null;
  }

  /**
   * The manifest again, for a machine being rebuilt.
   *
   * Returns the identity seed and the renewal bearer — the two things that make
   * whoever holds the document *be* that anchor and able to keep it current.
   *
   * **A `manager` (or `admin`) fetches it for any node in a realm they operate;
   * a `user` fetches it only for a node they own** (`assertNodeAccess`). That
   * prevents a user from walking off with the fleet while letting a node's
   * owner rebuild their own machine without re-commissioning (which would mint
   * a new AnchorID and overlay address and orphan every peer).
   */
  @Get(':id/manifest')
  @RequirePermission('nodes:write')
  @AllowRoles(GuardianRole.User)
  async manifest(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<{ manifest: string }> {
    if (this.realmAccess.isUserOnly(user)) {
      await this.realmAccess.assertNodeAccess(realmId, id, user, 'viewer');
    } else {
      await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    }
    return { manifest: await this.nodes.manifest(realmId, id) };
  }

  @Delete(':id')
  @RequirePermission('nodes:write')
  async revoke(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
  ): Promise<NodeView> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    const node = await this.nodes.revoke(realmId, id, user.subject);

    // The revoked node's line disappears here, which is the half of revocation
    // that bites immediately. The other half -- its anchor credential -- lapses
    // on its own schedule, because there is nothing to push.
    await this.collector.rewrite();

    const genesisHex = await this.nodes.genesisHex();
    return toNodeView(
      node,
      overlayIpv6FromGenesisHex(genesisHex, node.anchorId),
    );
  }

  /**
   * Permanently deletes a revoked (retired) node. Active nodes return 409 and
   * must be revoked first.
   */
  @Delete(':id/permanent')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('nodes:write')
  async remove(
    @Param('realmId', new ParseUUIDPipe({ version: '4' })) realmId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: GuardianPrincipal,
    @CurrentActor() actor: Actor,
  ): Promise<void> {
    await this.realmAccess.assertRealmAccess(realmId, user, 'operator');
    // One whose maker is gone answers for no one's people.
    const who = this.realmAccess.isServiceAccount(user)
      ? ((await this.creatorOf(user)) ?? { subject: user.subject, roles: [] })
      : user;
    if (this.realmAccess.isAdmin(who)) {
      await this.nodes.remove(realmId, id, actor);
      return;
    }
    const current = await this.nodes.findOne(realmId, id);
    await this.withPreparedKeepsOwner(who, current, null, (prepared) =>
      this.nodes.remove(realmId, id, actor, (row, tx) =>
        this.assertKeepsOwner(who, row, null, true, prepared, tx),
      ),
    );
  }
}
