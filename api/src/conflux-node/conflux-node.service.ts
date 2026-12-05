import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, getTableColumns, gte, inArray, sql } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { holdOwner } from '../accounts/accounts.service';
import { AnchorClient } from '../anchor/anchor.client';
import type { Actor } from '../common/actor';
import { streamCsv } from '../common/csv';
import {
  newestFirst,
  rangeWhere,
  toPage,
  type Page,
  type Range,
} from '../common/paging';
import { secretMatches } from '../auth/machine.token';
import type { GuardianConfig } from '../config/guardian.config';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  controlEvents,
  guardian,
  nodeRenewals,
  nodes,
  realms,
  type GuardianRow,
  type NodeFallback,
  type NodeRow,
  type RealmRow,
} from '../database/schema';
import { RealmService } from '../realm/realm.service';
import { issueNodeCredential } from './conflux-node.credential';
import {
  nodeViewColumns,
  RENEWAL_COUNT_CAP,
  toRealmRenewalView,
  type CommissionNodeFallbackDto,
  type NodeViewRow,
  type RealmRenewalSummary,
  type RealmRenewalView,
  type UpdateNodeFallbackDto,
} from './conflux-node.dto';
import {
  DEFAULT_GENESIS_FALLBACK,
  deriveFallbackPeers,
  isFallbackPeer,
  normalizeNodeFallback,
  sameNodeFallback,
} from './conflux-node.fallback';
import {
  buildManifest,
  collectorToken,
  dialPort,
  encodeManifest,
  type ExportSettings,
  isPeer,
  renewalUrl,
} from './conflux-node.manifest';

/** Who a node is, as `ConfluxNodeService.roster` reads it. */
export type NodeRosterRow = Pick<
  NodeRow,
  'id' | 'realmId' | 'name' | 'anchorId' | 'status' | 'flows'
>;

/** Where a node sits, sealed as stored: what `compartmentsOf` opens. */
export type NodePlacementRow = Pick<
  NodeRow,
  | 'id'
  | 'name'
  | 'anchorId'
  | 'taints'
  | 'taintGrant'
  | 'taintsMovedAt'
  | 'taintsMovedBy'
>;

/** Where a node sits: see `ConfluxNodeService.compartmentsOf`. */
export interface NodeCompartments {
  commissioned: string[];
  moved: { taints: string[]; gen: string; at: Date; by: string } | null;
}

/**
 * An account that answers for a node, as recorded: its commissioner, or
 * whoever it is handed to.
 */
export interface NodeOwner {
  subject: string;
  username: string | null;
}

/** A node, plus the one-time material, as commissioning returns it. */
export interface CommissionedNode {
  node: NodeRow;
  /** The base64 manifest. The only time any of this leaves the database. */
  manifest: string;
}

/**
 * Commissioning, renewing and revoking the machines in this guardian's tree.
 *
 * **There is no enrolment route here, and that is the product.** A machine is
 * commissioned in advance by a person holding a role in Keycloak, its identity
 * is drawn here, and its operator is handed one file to install with
 * `conflux enrol`. Anonymous self-service enrolment is the public realm's
 * arrangement and is the opposite of what a self-hosted control plane is for —
 * there would be nobody to hold accountable and nothing to revoke.
 *
 * The two things a machine can do afterwards are renew (§ renew) and be refused
 * (§ revoke), and refusing to renew is the whole of revocation. Nothing is
 * pushed and there is no list to distribute.
 */
@Injectable()
export class ConfluxNodeService {
  private readonly logger = new Logger(ConfluxNodeService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly anchor: AnchorClient,
    private readonly realms: RealmService,
    private readonly sealer: SealService,
    private readonly config: ConfigService,
  ) {}

  // --- reading -------------------------------------------------------------

  /** A realm's nodes as a listing shows them, newest first: `nodeViewColumns`. */
  async findAll(
    realmId: string,
    status?: 'active' | 'revoked',
    owner?: string,
  ): Promise<NodeViewRow[]> {
    return this.db
      .select(nodeViewColumns)
      .from(nodes)
      .where(
        and(
          eq(nodes.realmId, realmId),
          status ? eq(nodes.status, status) : undefined,
          owner ? eq(nodes.ownerSubject, owner) : undefined,
        ),
      )
      .orderBy(desc(nodes.issuedAt));
  }

  /**
   * Who each of a realm's nodes is, and nothing more, newest first: what the
   * telemetry, flow, block and inventory reads join their answers onto.
   */
  async roster(realmId: string, status?: 'active'): Promise<NodeRosterRow[]> {
    return this.db
      .select({
        id: nodes.id,
        realmId: nodes.realmId,
        name: nodes.name,
        anchorId: nodes.anchorId,
        status: nodes.status,
        flows: nodes.flows,
      })
      .from(nodes)
      .where(
        and(
          eq(nodes.realmId, realmId),
          status ? eq(nodes.status, status) : undefined,
        ),
      )
      .orderBy(desc(nodes.issuedAt));
  }

  /**
   * Where each active node in a realm sits, sealed as stored, newest first:
   * the columns `compartmentsOf` opens, for an admin's compartment map.
   */
  async placements(realmId: string): Promise<NodePlacementRow[]> {
    return this.db
      .select({
        id: nodes.id,
        name: nodes.name,
        anchorId: nodes.anchorId,
        taints: nodes.taints,
        taintGrant: nodes.taintGrant,
        taintsMovedAt: nodes.taintsMovedAt,
        taintsMovedBy: nodes.taintsMovedBy,
      })
      .from(nodes)
      .where(and(eq(nodes.realmId, realmId), eq(nodes.status, 'active')))
      .orderBy(desc(nodes.issuedAt));
  }

  async findOne(realmId: string, id: string): Promise<NodeRow> {
    const [row] = await this.db
      .select()
      .from(nodes)
      .where(and(eq(nodes.realmId, realmId), eq(nodes.id, id)))
      .limit(1);

    // Scoped by realm, so asking for a node through the wrong realm is a 404
    // rather than a hit. Which realm a node is in is not something a caller
    // learns by guessing at ids.
    if (!row) throw new NotFoundException('Node not found');

    return row;
  }

  /**
   * The bootstrap list: every active genesis node as `host:port`, then the
   * issuer's addresses from the last credential or renewal.
   *
   * This guardian's own first, so a fleet cut from the tree above still
   * bootstraps from the nodes that are always its own; the issuer's after, so
   * while the link above holds the fleet can also reach the tree through them.
   * Ours were checked when commissioned; the issuer's are checked here.
   */
  async bootstrap(upstream?: string[]): Promise<string[]> {
    const [own, issuer] = await Promise.all([
      this.genesisAddresses(),
      upstream ??
        this.db
          .select({ bootstrap: guardian.bootstrap })
          .from(guardian)
          .limit(1)
          .then(([row]) => row?.bootstrap ?? []),
    ]);

    return [...new Set([...own, ...issuer.filter(isPeer)])];
  }

  /**
   * The names of the nodes among these AnchorIDs, revoked ones included: what
   * a flow table shows in place of a peer's id when the peer is one of ours.
   */
  async namesByAnchorId(anchorIds: string[]): Promise<Map<string, string>> {
    const rows = await this.db
      .select({ anchorId: nodes.anchorId, name: nodes.name })
      .from(nodes)
      .where(inArray(nodes.anchorId, anchorIds));

    return new Map(rows.map((r) => [r.anchorId, r.name]));
  }

  /**
   * This guardian's own genesis nodes' derived stream-fallback peers, oldest
   * first, and nobody else's: what an admin node dials when UDP is blocked.
   */
  async genesisFallbackPeers(): Promise<string[]> {
    const rows = await this.db
      .select({
        anchorId: nodes.anchorId,
        publicAddr: nodes.publicAddr,
        fallback: nodes.fallback,
      })
      .from(nodes)
      .where(and(eq(nodes.role, 'genesis'), eq(nodes.status, 'active')))
      .orderBy(nodes.issuedAt);

    return [...new Set(rows.flatMap((r) => deriveFallbackPeers(r)))];
  }

  /**
   * The fleet's stream-fallback peer list: every active genesis node's derived
   * endpoints first, then the issuer's valid `fallbackPeers` from the last
   * credential or renewal, deduplicated.
   */
  async fallbackPeers(upstream?: string[]): Promise<string[]> {
    const [own, issuer] = await Promise.all([
      this.genesisFallbackPeers(),
      upstream ??
        this.db
          .select({ fallbackPeers: guardian.fallbackPeers })
          .from(guardian)
          .limit(1)
          .then(([row]) => row?.fallbackPeers ?? []),
    ]);

    return [...new Set([...own, ...issuer.filter(isFallbackPeer)])];
  }

  /**
   * This guardian's own genesis nodes as `host:port`, oldest first, and nobody
   * else's: what an admin node bootstraps from. It is there to reach this
   * guardian's members, which its own genesis tier reaches, so it opens no
   * dependency on the issuer's network.
   */
  async genesisAddresses(): Promise<string[]> {
    const rows = await this.db
      .select({ publicAddr: nodes.publicAddr })
      .from(nodes)
      .where(and(eq(nodes.role, 'genesis'), eq(nodes.status, 'active')))
      .orderBy(nodes.issuedAt);

    // Every genesis row has one: nodes_public_addr_matches_role.
    return rows.map((r) => r.publicAddr!);
  }

  // --- commissioning -------------------------------------------------------

  /**
   * Draws an identity, admits it, and returns the one file its operator installs.
   *
   * **Role is derived from where the node sits, never taken from the caller.** A
   * node in the guardian's own realm is a genesis node — publicly reachable, in
   * the bootstrap list of every manifest, relaying for and collecting from
   * everything beneath, and carrying no user data because nothing else is in its
   * realm. A node in a sub-realm is a member, which is where devices and
   * networks actually connect.
   *
   * Deriving it makes the combinations that do not exist unrepresentable. A
   * "genesis node" in a sub-realm would be a bootstrap address nothing beneath it
   * could use; a "member node" in the guardian realm would be a machine in the
   * tier that carries everyone's traffic and can read none of it. Both would mint
   * cleanly and fail as something else.
   *
   * The refusals around `publicAddr` are symmetric for the same reason: required
   * on a genesis node, forbidden on a member. A genesis node exists to be dialed,
   * and one without an address is a bootstrap entry that answers nothing.
   */
  async commission(options: {
    realm: RealmRow;
    name: string;
    description: string;
    publicAddr?: string;
    address?: string;
    taints?: string[];
    /** Flow records in the export block; on unless turned off. */
    flows?: boolean;
    /** Forward-only gateway mode (member nodes only). */
    gateway?: boolean;
    /** Internet exit hint (member gateway nodes only; requires `gateway`). */
    exit?: boolean;
    /** Stream-fallback listener settings (genesis nodes only). */
    fallback?: CommissionNodeFallbackDto;
    /** The commissioner, who owns the machine until a manager hands it on. */
    issuedBy: NodeOwner;
  }): Promise<CommissionedNode> {
    const role = options.realm.parentRealmId === null ? 'genesis' : 'member';

    if (role === 'genesis' && !options.publicAddr) {
      throw new BadRequestException(
        'A node in the guardian realm is a genesis node and serves as the ' +
          'bootstrap address for every other node in the tree. It requires ' +
          'publicAddr as host:port, as clients dial it.',
      );
    }

    if (role === 'member' && options.publicAddr) {
      throw new BadRequestException(
        `Nodes in sub-realm "${options.realm.name}" are member nodes and take no ` +
          'publicAddr. Only genesis nodes in the guardian realm serve as ' +
          'bootstrap addresses.',
      );
    }

    if (options.publicAddr && !dialPort(options.publicAddr)) {
      throw new BadRequestException(
        `${options.publicAddr} is not a valid host:port. The host must not ` +
          'contain ":", "," or "@", and the port must be from 1 to 65535.',
      );
    }

    let gateway = false;
    let exit = false;
    let fallback: NodeFallback | null = null;

    if (role === 'genesis') {
      if (options.gateway || options.exit) {
        throw new BadRequestException(
          'Genesis nodes run in seed/relay mode and do not take gateway or exit.',
        );
      }
      if (options.address) {
        throw new BadRequestException(
          'Genesis nodes run in seed mode with no overlay IPv4 address.',
        );
      }
      const checked = normalizeNodeFallback(
        options.fallback ?? DEFAULT_GENESIS_FALLBACK,
      );
      if ('error' in checked) {
        throw new BadRequestException(checked.error);
      }
      fallback = checked.value;
    } else {
      if (options.fallback) {
        throw new BadRequestException(
          `Nodes in sub-realm "${options.realm.name}" are member nodes and do not ` +
            'host a stream-fallback listener; they dial fallbackPeers only.',
        );
      }
      gateway = options.gateway === true;
      exit = options.exit === true;
      if (exit && !gateway) {
        throw new BadRequestException('exit requires gateway mode.');
      }
      if (gateway && options.address) {
        throw new BadRequestException(
          'Gateway member nodes run in forward-only mode and take no overlay IPv4 address.',
        );
      }
    }

    // Before an identity is drawn, so a deployment with no realm credential
    // refuses without having minted a key for a machine that cannot be
    // admitted; and kept, for the manifest at the end.
    const held = await this.guardianRow();

    const identity = await this.anchor.generateIdentity();
    const days = this.config.getOrThrow<GuardianConfig['nodeCredentialDays']>(
      'guardian.nodeCredentialDays',
    );

    // A closed window is a 409 of its own, and the signer's failures keep
    // theirs (503, 504): neither is repainted as something it is not.
    const credential = await issueNodeCredential({
      client: this.anchor,
      realm: options.realm,
      rootSeed: this.realms.rootSeed(options.realm),
      anchorId: identity.id,
      taints: options.taints ?? [],
      days,
      resignable: await this.realms.resignable(options.realm),
    });

    // 32 bytes of CSPRNG output, base64url, in two independent values. The
    // renewal one mints credentials; the collector one only identifies this node
    // to a telemetry endpoint — and the collector is the edge-facing service
    // every machine in the fleet talks to, so one secret for both would mean its
    // compromise yields chain-minting authority.
    const renewalSecret = randomBytes(32).toString('base64url');
    const collectorSecret = randomBytes(32).toString('base64url');

    // Whether a collector is configured at all, which is what the column
    // records. The block itself is built per node, once the row exists.
    const exports = Boolean(
      this.config.getOrThrow<GuardianConfig['otlpEndpoint']>(
        'guardian.otlpEndpoint',
      ),
    );

    const row = await this.db.transaction(async (tx) => {
      // The commissioner owns it: not an account being deleted meanwhile.
      await holdOwner(tx, options.issuedBy);
      const locked = await this.realms.lockForAllocation(tx, options.realm.id);
      const address =
        role === 'genesis' || gateway
          ? null
          : options.address
            ? await this.claimAddress(
                tx,
                { ...locked, name: options.realm.name },
                options.address,
              )
            : await this.allocateAddress(tx, locked);

      try {
        const [inserted] = await tx
          .insert(nodes)
          .values({
            realmId: options.realm.id,
            name: options.name,
            description: options.description,
            anchorId: identity.id,
            identitySeed: this.sealer.seal(
              Buffer.from(identity.identity),
              sealedAt(nodes.identitySeed, identity.id),
            ),
            role,
            publicAddr: options.publicAddr ?? null,
            address,
            gateway,
            exit,
            fallback,
            chain: credential.chain,
            notAfter: new Date(credential.notAfter),
            renewalSecret: this.sealer.seal(
              Buffer.from(renewalSecret, 'utf8'),
              sealedAt(nodes.renewalSecret, identity.id),
            ),
            collectorSecret: this.sealer.seal(
              Buffer.from(collectorSecret, 'utf8'),
              sealedAt(nodes.collectorSecret, identity.id),
            ),
            exports,
            flows: exports && options.flows !== false,
            // Sealed on the way in, once. An empty list is stored as null
            // rather than as a sealed empty array: "this guardian did not
            // decide" and "this guardian decided on nothing" are the same
            // answer, and one representation of it is enough.
            taints: options.taints?.length
              ? this.sealer.seal(
                  Buffer.from(JSON.stringify(options.taints)),
                  sealedAt(nodes.taints, identity.id),
                )
              : null,
            issuedBy: options.issuedBy.subject,
            ownerSubject: options.issuedBy.subject,
            ownerUsername: options.issuedBy.username,
          })
          .returning();

        return inserted;
      } catch (error) {
        if (pgErrorCode(error) === UNIQUE_VIOLATION) {
          throw new ConflictException(
            `Realm "${options.realm.name}" already has an active node named ` +
              `"${options.name}"`,
          );
        }

        throw error;
      }
    });

    const manifest = await this.manifestFor(row, options.realm, held);

    this.logger.log(
      `Commissioned ${role} node ${row.name} (${row.anchorId}) in realm ` +
        `${options.realm.name}, until ${row.notAfter.toISOString()}`,
    );

    return { node: row, manifest };
  }

  /**
   * Rebuilds a node's manifest from what is stored, base64.
   *
   * **The same document, not a new one.** The identity seed, the chain, the
   * renewal bearer and the collector credential all come back out of the
   * database exactly as they went in — which is the whole reason those columns
   * are *sealed* rather than hashed. A hash is the stronger choice for a value
   * nothing needs to reproduce; every one of these has to survive the round
   * trip.
   *
   * That is what makes a rebuilt machine possible. Without it, losing a manifest
   * costs a re-commissioning — a new identity, a new AnchorID and a new overlay
   * address — which is the outcome the rest of this design works to avoid. The
   * choice is between handing the same document back to an admin, and making a
   * lost file cost a machine its place on the network.
   *
   * What *is* read fresh on every call is the bootstrap list, so a manifest
   * downloaded after the genesis tier changed names the current one.
   */
  private async manifestFor(
    node: NodeRow,
    realm: RealmRow,
    held?: GuardianRow,
  ): Promise<string> {
    // First: a node whose compartments will not unseal is issued nothing.
    const taints = this.taintsOf(node);
    const guardianRow = held ?? (await this.guardianRow());
    const [bootstrap, fallbackPeers] = await Promise.all([
      this.bootstrap(guardianRow.bootstrap),
      this.fallbackPeers(guardianRow.fallbackPeers),
    ]);
    const collector = this.exportSettings();

    return encodeManifest(
      buildManifest({
        node,
        realm,
        genesis: guardianRow.genesis,
        identitySeed: this.sealer.open(
          node.identitySeed,
          sealedAt(nodes.identitySeed, node.anchorId),
        ),
        taints,
        renewalSecret: `${node.id}.${this.sealer
          .open(
            node.renewalSecret,
            sealedAt(nodes.renewalSecret, node.anchorId),
          )
          .toString('utf8')}`,
        bootstrap,
        fallbackPeers,
        apiUrl: this.apiUrl(),
        collector: collector && {
          settings: collector,
          secret: this.sealer
            .open(
              node.collectorSecret,
              sealedAt(nodes.collectorSecret, node.anchorId),
            )
            .toString('utf8'),
        },
      }),
    );
  }

  /**
   * Hands an admin the manifest for a machine they are rebuilding.
   *
   * Refused for a revoked node. Its credential is no longer renewed, so the
   * document would install an identity that stops working at its next expiry
   * and gives no sign of why in the meantime — and handing out the seed of a
   * machine somebody deliberately removed is the wrong default whatever the
   * intent.
   *
   * Logged at warning every time. It emits an identity seed, and the only
   * honest way to treat that is as an event worth a record.
   */
  async manifest(realmId: string, id: string): Promise<string> {
    const [found, realm] = await Promise.all([
      this.findOne(realmId, id),
      this.realms.findActive(realmId),
    ]);
    let node = found;

    const revoked = () =>
      new ConflictException(
        `Node "${node.name}" is revoked. Its credential is no longer renewed, so ` +
          'this manifest would install an identity that stops working when the ' +
          'credential expires. Commission a replacement node instead.',
      );
    if (node.status !== 'active') throw revoked();

    // A lapsed chain is re-signed first: conflux refuses to import a manifest
    // whose credential has expired, so a rebuilt machine would otherwise be
    // stuck with a document it cannot install. The same identity, the same
    // realm, a fresh window -- a renewal the operator asked for.
    if (node.notAfter <= new Date()) {
      const credential = await issueNodeCredential({
        client: this.anchor,
        realm,
        rootSeed: this.realms.rootSeed(realm),
        anchorId: node.anchorId,
        taints: this.taintsOf(node),
        days: this.config.getOrThrow<GuardianConfig['nodeCredentialDays']>(
          'guardian.nodeCredentialDays',
        ),
        resignable: await this.realms.resignable(realm),
      });
      // Only while it is still active, as a renewal is: a revoke that
      // commits while this signed is not undone by a chain handed out after it.
      const [renewed] = await this.db
        .update(nodes)
        .set({
          chain: credential.chain,
          notAfter: new Date(credential.notAfter),
          lastRenewedAt: new Date(credential.issuedAt),
        })
        .where(and(eq(nodes.id, node.id), eq(nodes.status, 'active')))
        .returning();
      if (!renewed) throw revoked();
      node = renewed;
      await this.record(node, 'renewed', 'manifest re-issued', null, null);
    }

    this.logger.warn(
      `Re-issued the manifest for ${node.anchorId} (${node.name}); it carries ` +
        'the identity seed and the renewal bearer',
    );

    return this.manifestFor(node, realm);
  }

  // --- renewal -------------------------------------------------------------

  /**
   * Signs a fresh chain for a machine that already exists.
   *
   * **No session, no person, and it works after the credential has expired.** A
   * node that was switched off for a month renews on its next start and keeps
   * its AnchorID and its overlay address; there is no window to miss. Refusing an
   * expired credential here would mean a machine coming back from a shelf could
   * never rejoin, and the only remedy would be re-enrolment — which is a new
   * identity, a new address, and every peer orphaned with nothing said.
   *
   * Three things are checked and all three are about the same machine: the
   * bearer's id matches the path, the secret matches in constant time, and the
   * AnchorID in the body matches the row. The third is what stops a valid token
   * being used to mint a chain for somebody else's anchor.
   *
   * **Every refusal is the same 403 with the same body.** Which nodes exist, and
   * whether one was revoked rather than never created, are not things a token
   * holder learns from the answer.
   *
   * It re-issues into the **same realm**, always. anchor refuses a replacement
   * that would move an anchor's realm path — "re-delegating an anchor is a
   * restart, not a renewal" — because where an anchor sits is what its peers'
   * access decisions were made against.
   */
  async renew(
    nodeId: string,
    secret: string,
    anchorId: string,
    sourceAddr: string | null = null,
  ): Promise<{
    chain: string;
    notAfter: string;
    bootstrap: string[];
    fallbackPeers: string[];
  }> {
    // The node and its realm in one read.
    const [joined] = await this.db
      .select({ node: nodes, realm: realms })
      .from(nodes)
      .innerJoin(realms, eq(realms.id, nodes.realmId))
      .where(eq(nodes.id, nodeId))
      .limit(1);
    const row = joined?.node;

    /**
     * Every refusal is recorded, and none of them is explained to the caller.
     *
     * The answer is the same status and the same body whatever went wrong:
     * which nodes exist, and whether one was revoked rather than never created,
     * are not things a token holder learns from it. (An unknown id is answered
     * sooner, with no unseal or record behind it; ids are random v4 UUIDs, so
     * there is nothing to probe for.) The operator does need to
     * know -- a node refused every minute for a week and a node renewing
     * normally are the two states that most need telling apart, and one
     * overwritten timestamp cannot.
     *
     * **Nothing is written when the node id names nothing.** There is no row to
     * attach it to, and writing one anyway would let an unauthenticated caller
     * grow the table without bound. A request naming a real node is bounded by
     * the fleet size and, because the route is throttled, by a rate.
     */
    const refuse = async (reason: string) => {
      if (row) await this.record(row, 'refused', reason, sourceAddr, anchorId);

      return new ForbiddenException('Not renewable');
    };

    if (!row) throw new ForbiddenException('Not renewable');

    // The bearer first, so a refusal is recorded for what it was: anybody who
    // knows a revoked node's id is refused for the secret, not as the machine.
    if (
      !secretMatches(
        this.sealer
          .open(row.renewalSecret, sealedAt(nodes.renewalSecret, row.anchorId))
          .toString('utf8'),
        secret,
      )
    ) {
      throw await refuse('renewal secret did not match');
    }

    // Not constant-time, and does not need to be: an AnchorID is public, it is
    // in the manifest the caller already holds, and the token above has already
    // been proven. What this stops is a good token being pointed at a different
    // anchor.
    if (row.anchorId !== anchorId) {
      throw await refuse(
        `token belongs to this node but names anchor ${anchorId}`,
      );
    }

    if (row.status !== 'active') throw await refuse('node is revoked');

    const realm = joined.realm;
    if (realm.status !== 'active') {
      throw await refuse(`realm "${realm.name}" is archived`);
    }

    const days = this.config.getOrThrow<GuardianConfig['nodeCredentialDays']>(
      'guardian.nodeCredentialDays',
    );

    // Read before anything is signed: a node whose compartments will not
    // unseal is refused, never handed a credential for some other set.
    let taints: string[];
    try {
      taints = this.taintsOf(row);
    } catch {
      throw await refuse('node compartments could not be read');
    }

    // Signed, and the bootstrap list read, side by side. A window that has
    // closed -- a sub-realm whose delegation lapsed -- is the same refusal as
    // any other, and recorded with its reason. So is anything else the signer
    // answers that is not a failure of its own: the request is this API's,
    // from a node already proven, so a "bad request" or a "forbidden" in the
    // signer's words is no answer to hand a node, which is told the one thing.
    // What the signer could not do at all (5xx) stays a failure, and is not
    // recorded as a refusal.
    const resignable = await this.realms.resignable(realm);
    const [credential, bootstrap, fallbackPeers] = await Promise.all([
      issueNodeCredential({
        client: this.anchor,
        realm,
        rootSeed: this.realms.rootSeed(realm),
        anchorId: row.anchorId,
        taints,
        days,
        resignable,
      }).catch(async (error: unknown) => {
        if (error instanceof HttpException && error.getStatus() < 500) {
          throw await refuse(error.message);
        }
        throw error;
      }),
      this.bootstrap(),
      this.fallbackPeers(),
    ]);

    const notAfter = new Date(credential.notAfter);

    // Only while it is still active: a revoke that commits while this one was
    // signing has refused it, and the chain just signed is never handed over.
    const renewed = await this.db
      .update(nodes)
      .set({ chain: credential.chain, notAfter, lastRenewedAt: new Date() })
      .where(and(eq(nodes.id, row.id), eq(nodes.status, 'active')))
      .returning({ id: nodes.id });
    if (renewed.length === 0) {
      throw await refuse('node was revoked during renewal');
    }

    // `lastRenewedAt` is kept as well as this, deliberately: a listing wants one
    // column rather than a correlated subquery over a table that only grows, and
    // the history answers the questions the column cannot.
    await this.record(row, 'renewed', null, sourceAddr, anchorId);

    this.logger.log(
      `Renewed ${row.anchorId} in realm ${realm.name} until ${notAfter.toISOString()}`,
    );

    // The layout conflux expects and parses as RFC 3339, in the whole seconds
    // anchor signed (`credentialWindow`). See docs/contracts/guardian-node.md.
    // `bootstrap` is optional there and conflux writes it into the manifest, so
    // a change to the genesis tier reaches the fleet at its next renewal rather
    // than only at its next manifest.
    return {
      chain: credential.chain,
      notAfter: credential.notAfter,
      bootstrap,
      fallbackPeers,
    };
  }

  /**
   * One line of a node's renewal history.
   *
   * Never allowed to fail the request it describes. A renewal that succeeded and
   * then could not be written down is still a renewal, and throwing here would
   * turn an audit problem into a machine that cannot get a credential -- which
   * is the wrong way round for both.
   */
  private async record(
    node: { id: string; realmId: string },
    outcome: 'renewed' | 'refused',
    reason: string | null,
    sourceAddr: string | null,
    presentedAnchorId: string | null,
  ): Promise<void> {
    try {
      await this.db.insert(nodeRenewals).values({
        nodeId: node.id,
        realmId: node.realmId,
        outcome,
        reason,
        sourceAddr,
        presentedAnchorId,
      });
    } catch (error) {
      this.logger.error(
        `Could not record a ${outcome} renewal for ${node.id}: ` +
          `${(error as Error).message}`,
      );
    }
  }

  /**
   * A realm's last day of renewals at a glance: each hour's count of renewed
   * and refused, its latest refusal, every node's latest attempt, and how
   * many attempts each node has made, up to `RENEWAL_COUNT_CAP`.
   *
   * Counted in Postgres, over `node_renewals_realm_at`, so a revoked machine
   * retrying every minute counts as every attempt it made rather than as a
   * page of them. The hours run back from now, oldest first, each starting
   * where the one before ended.
   */
  async realmRenewals(
    realmId: string,
    now = new Date(),
  ): Promise<RealmRenewalSummary> {
    const since = new Date(now.getTime() - DAY_MS);
    const inDay = and(
      eq(nodeRenewals.realmId, realmId),
      gte(nodeRenewals.at, since),
    );

    // Each node's latest -- what DISTINCT ON (node_id) ORDER BY at DESC, id
    // DESC answers -- read through node_renewals_node_at, one entry a node:
    // over the realm's rows, DISTINCT ON would read every renewal it ever had.
    const last = this.db
      .select({
        id: nodeRenewals.id,
        nodeId: nodeRenewals.nodeId,
        realmId: nodeRenewals.realmId,
        at: nodeRenewals.at,
        outcome: nodeRenewals.outcome,
        reason: nodeRenewals.reason,
        sourceAddr: nodeRenewals.sourceAddr,
        presentedAnchorId: nodeRenewals.presentedAnchorId,
      })
      .from(nodeRenewals)
      .where(eq(nodeRenewals.nodeId, nodes.id))
      .orderBy(...newestFirst(nodeRenewals.at, nodeRenewals.id))
      .limit(1)
      .as('last');

    // Each node's attempts, through node_renewals_node_at as `last` is, and
    // no further than the cap: count(*) over at most that many of its index
    // entries, one row a node, a node with none counted 0.
    const recent = this.db
      .select({ id: nodeRenewals.id })
      .from(nodeRenewals)
      .where(eq(nodeRenewals.nodeId, nodes.id))
      .limit(RENEWAL_COUNT_CAP)
      .as('recent');
    const tally = this.db
      .select({ n: sql<number>`count(*)::int`.as('n') })
      .from(recent)
      .as('tally');

    // Its hour, 0 the oldest; the clamp keeps a row stamped in the very
    // instant of `now` in the last hour.
    const hour = sql<number>`least(23, floor(extract(epoch from (${nodeRenewals.at} - ${since.toISOString()}::timestamptz)) / 3600))::int`;

    const [, counted, [refusal], latest, perNode] = await Promise.all([
      this.realms.findOne(realmId),
      this.db
        .select({
          hour,
          renewed: sql<number>`count(*) filter (where ${nodeRenewals.outcome} = 'renewed')::int`,
          refused: sql<number>`count(*) filter (where ${nodeRenewals.outcome} = 'refused')::int`,
        })
        .from(nodeRenewals)
        .where(inDay)
        // By the first column: the expression again would be a second
        // parameter Postgres cannot tell is the same.
        .groupBy(sql`1`),
      this.db
        .select()
        .from(nodeRenewals)
        .where(and(inDay, eq(nodeRenewals.outcome, 'refused')))
        .orderBy(...newestFirst(nodeRenewals.at, nodeRenewals.id))
        .limit(1),
      this.db
        .select({
          id: last.id,
          nodeId: last.nodeId,
          realmId: last.realmId,
          at: last.at,
          outcome: last.outcome,
          reason: last.reason,
          sourceAddr: last.sourceAddr,
          presentedAnchorId: last.presentedAnchorId,
        })
        .from(nodes)
        .crossJoinLateral(last)
        .where(eq(nodes.realmId, realmId))
        .orderBy(desc(last.at), desc(last.id)),
      this.db
        .select({ nodeId: nodes.id, n: tally.n })
        .from(nodes)
        .crossJoinLateral(tally)
        .where(eq(nodes.realmId, realmId)),
    ]);

    const byHour = new Map(counted.map((c) => [c.hour, c]));
    return {
      hours: Array.from({ length: 24 }, (_, i) => ({
        at: new Date(since.getTime() + i * HOUR_MS).toISOString(),
        renewed: byHour.get(i)?.renewed ?? 0,
        refused: byHour.get(i)?.refused ?? 0,
      })),
      lastRefusal: refusal ? toRealmRenewalView(refusal) : null,
      latest: latest.map(toRealmRenewalView),
      counts: Object.fromEntries(perNode.map((c) => [c.nodeId, c.n])),
    };
  }

  /**
   * A realm's renewals over a period, every node's or one node's, a page at
   * a time, newest first -- read through `node_renewals_realm_at`, the realm
   * written with each row, or `node_renewals_node_at` for one node.
   */
  async realmRenewalHistory(
    realmId: string,
    range: Range,
    nodeId?: string,
  ): Promise<Page<RealmRenewalView>> {
    const [, rows] = await Promise.all([
      this.realms.findOne(realmId),
      this.db
        .select()
        .from(nodeRenewals)
        .where(this.realmRenewalsWhere(realmId, range, nodeId))
        .orderBy(...newestFirst(nodeRenewals.at, nodeRenewals.id))
        .limit(range.limit + 1),
    ]);
    return toPage(rows, range.limit, toRealmRenewalView);
  }

  /** A realm's renewals over a period as CSV, however long; see `streamCsv`. */
  async realmRenewalsCsv(
    realmId: string,
    range: Pick<Range, 'from' | 'to'>,
    nodeId?: string,
  ): Promise<{ realmName: string; stream: Readable }> {
    const realm = await this.realms.findOne(realmId);
    const stream = streamCsv(this.db, {
      header: [
        'at',
        'node_id',
        'node',
        'outcome',
        'reason',
        'source_addr',
        'presented_anchor_id',
      ],
      // The node's name from the same snapshot as its renewals.
      read: (tx, cursor, limit) =>
        tx
          .select({ ...getTableColumns(nodeRenewals), node: nodes.name })
          .from(nodeRenewals)
          .leftJoin(nodes, eq(nodes.id, nodeRenewals.nodeId))
          .where(this.realmRenewalsWhere(realmId, { ...range, cursor }, nodeId))
          .orderBy(...newestFirst(nodeRenewals.at, nodeRenewals.id))
          .limit(limit),
      cells: (row) => [
        row.at.toISOString(),
        row.nodeId,
        row.node,
        row.outcome,
        row.reason,
        row.sourceAddr,
        row.presentedAnchorId,
      ],
    });
    return { realmName: realm.name, stream };
  }

  private realmRenewalsWhere(
    realmId: string,
    range: Pick<Range, 'from' | 'to' | 'cursor'>,
    nodeId?: string,
  ) {
    return and(
      eq(nodeRenewals.realmId, realmId),
      nodeId ? eq(nodeRenewals.nodeId, nodeId) : undefined,
      ...rangeWhere(nodeRenewals.at, nodeRenewals.id, range),
    );
  }

  // --- revocation ----------------------------------------------------------

  /**
   * Refuses this machine from now on.
   *
   * **This is the whole revocation mechanism.** Nothing is pushed, no list is
   * distributed, and the credential the machine already holds goes on working
   * until it lapses — so the configured window is the revocation latency and the
   * only dial on it.
   *
   * The faster thing is a block, and it is a separate act: the realm's admin
   * node publishes it and every member shuts the machine out within minutes,
   * and it can be lifted (`RealmControlService.block`). Revoking does not block
   * by itself, because a revocation is final and a block is an admin's call
   * that a manager revoking a machine may not make; the console offers both at
   * once to whoever holds both.
   */
  async revoke(
    realmId: string,
    id: string,
    revokedBy: string,
  ): Promise<NodeRow> {
    // One statement, and only while it is active: two revokes at once cannot
    // both win and overwrite who did it. Only a miss asks why -- a 404 for a
    // node that is not this realm's, a 409 for one already revoked.
    const [row] = await this.db
      .update(nodes)
      .set({ status: 'revoked', revokedAt: new Date(), revokedBy })
      .where(
        and(
          eq(nodes.id, id),
          eq(nodes.realmId, realmId),
          eq(nodes.status, 'active'),
        ),
      )
      .returning();

    if (!row) {
      await this.findOne(realmId, id);
      throw new ConflictException('Node is already revoked');
    }

    this.logger.log(
      `Revoked ${row.anchorId}; its credential stops verifying at ` +
        `${row.notAfter.toISOString()} and will not be renewed`,
    );

    return row;
  }

  /**
   * Permanently deletes a revoked (retired) node record.
   *
   * Active nodes must be revoked first (409). Deleting cascades the node's
   * `node_renewals` and `inventory_flows` rows, leaves prior `control_events`
   * on the realm with `node_id = NULL`, and writes a `node-deleted` control
   * event naming the deleted node in the same transaction.
   */
  async remove(realmId: string, id: string, actor: Actor): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, id)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found');
      if (row.status !== 'revoked') {
        throw new ConflictException(
          'Node is active; revoke it before deleting.',
        );
      }

      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId: null,
        action: 'node-deleted',
        outcome: 'done',
        details: {
          name: row.name,
          anchorId: row.anchorId,
          role: row.role,
          revokedAt: row.revokedAt?.toISOString() ?? null,
          revokedBy: row.revokedBy,
        },
        sourceAddr: actor.sourceAddr,
      });

      await tx.delete(nodes).where(eq(nodes.id, row.id));

      this.logger.log(
        `Deleted revoked ${row.role} node ${row.name} (${row.anchorId}) by ` +
          `${actor.username ?? actor.subject}`,
      );
    });
  }

  // --- ownership -----------------------------------------------------------

  /**
   * Hands a node to another account, and records who did it.
   *
   * One transaction, with the row locked: the change and its control event
   * are written together or not at all, so two managers at once cannot both
   * win while only one is on the record. The account is the caller's to
   * check (an enabled person, `AccountsService.ownerFor`), and is held in it
   * against its deletion (`holdOwner`). Naming the owner it already has
   * changes nothing and records nothing.
   *
   * A revoked node keeps the owner it had: the record says whose it was when
   * it was withdrawn, which is the question an assessor asks of it.
   */
  async setOwner(
    realmId: string,
    id: string,
    owner: NodeOwner,
    actor: Actor,
  ): Promise<NodeRow> {
    return this.db.transaction(async (tx) => {
      await holdOwner(tx, owner);
      const [row] = await tx
        .select()
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, id)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found');
      if (row.status !== 'active') {
        throw new ConflictException(
          'Node is revoked; its owner remains as recorded at revocation.',
        );
      }
      if (row.ownerSubject === owner.subject) return row;

      const [updated] = await tx
        .update(nodes)
        .set({ ownerSubject: owner.subject, ownerUsername: owner.username })
        .where(eq(nodes.id, row.id))
        .returning();

      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId: row.id,
        action: 'owner-changed',
        outcome: 'done',
        details: {
          from: { subject: row.ownerSubject, username: row.ownerUsername },
          to: { subject: owner.subject, username: owner.username },
        },
        sourceAddr: actor.sourceAddr,
      });

      this.logger.log(
        `Node ${row.name} (${row.anchorId}) handed from ` +
          `${row.ownerUsername ?? row.ownerSubject} to ` +
          `${owner.username ?? owner.subject} by ` +
          `${actor.username ?? actor.subject}`,
      );

      return updated;
    });
  }

  /**
   * Updates an active genesis node's stream-fallback listener settings, and
   * records who changed it (`fallback-changed`) in the same transaction.
   *
   * Writing the same settings already held changes nothing and records nothing.
   */
  async setFallback(
    realmId: string,
    id: string,
    input: UpdateNodeFallbackDto,
    actor: Actor,
  ): Promise<NodeRow> {
    const checked = normalizeNodeFallback(input);
    if ('error' in checked) {
      throw new BadRequestException(checked.error);
    }
    const next = checked.value;

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, id)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found');
      if (row.role !== 'genesis') {
        throw new BadRequestException(
          'Only genesis nodes host a stream-fallback listener.',
        );
      }
      if (row.status !== 'active') {
        throw new ConflictException(
          'Node is revoked; its stream-fallback settings cannot be changed.',
        );
      }
      if (sameNodeFallback(row.fallback, next)) return row;

      const [updated] = await tx
        .update(nodes)
        .set({ fallback: next })
        .where(eq(nodes.id, row.id))
        .returning();

      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId: row.id,
        action: 'fallback-changed',
        outcome: 'done',
        details: { from: row.fallback, to: next },
        sourceAddr: actor.sourceAddr,
      });

      this.logger.log(
        `Genesis node ${row.name} (${row.anchorId}) stream fallback set to ` +
          `${next.carriers}:${next.listenPort} (${next.tls}) by ` +
          `${actor.username ?? actor.subject}`,
      );

      return updated;
    });
  }

  /**
   * Atomically applies owner and/or stream-fallback updates to an active node
   * in one transaction with the row locked.
   */
  async updateNode(
    realmId: string,
    id: string,
    changes: { owner?: NodeOwner; fallback?: UpdateNodeFallbackDto },
    actor: Actor,
  ): Promise<NodeRow> {
    if (changes.owner && !changes.fallback) {
      return this.setOwner(realmId, id, changes.owner, actor);
    }
    if (changes.fallback && !changes.owner) {
      return this.setFallback(realmId, id, changes.fallback, actor);
    }
    if (!changes.owner && !changes.fallback) {
      throw new BadRequestException(
        'At least one of owner or fallback must be provided.',
      );
    }

    const checked = normalizeNodeFallback(changes.fallback!);
    if ('error' in checked) {
      throw new BadRequestException(checked.error);
    }
    const nextFallback = checked.value;
    const nextOwner = changes.owner!;

    return this.db.transaction(async (tx) => {
      await holdOwner(tx, nextOwner);
      const [row] = await tx
        .select()
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, id)))
        .limit(1)
        .for('update');

      if (!row) throw new NotFoundException('Node not found');
      if (row.role !== 'genesis') {
        throw new BadRequestException(
          'Only genesis nodes host a stream-fallback listener.',
        );
      }
      if (row.status !== 'active') {
        throw new ConflictException(
          'Node is revoked; its settings cannot be changed.',
        );
      }

      const ownerChanged = row.ownerSubject !== nextOwner.subject;
      const fallbackChanged = !sameNodeFallback(row.fallback, nextFallback);
      if (!ownerChanged && !fallbackChanged) return row;

      const [updated] = await tx
        .update(nodes)
        .set({
          ...(ownerChanged
            ? {
                ownerSubject: nextOwner.subject,
                ownerUsername: nextOwner.username,
              }
            : {}),
          ...(fallbackChanged ? { fallback: nextFallback } : {}),
        })
        .where(eq(nodes.id, row.id))
        .returning();

      if (ownerChanged) {
        await tx.insert(controlEvents).values({
          actorSubject: actor.subject,
          actorUsername: actor.username,
          realmId,
          nodeId: row.id,
          action: 'owner-changed',
          outcome: 'done',
          details: {
            from: { subject: row.ownerSubject, username: row.ownerUsername },
            to: { subject: nextOwner.subject, username: nextOwner.username },
          },
          sourceAddr: actor.sourceAddr,
        });
      }
      if (fallbackChanged) {
        await tx.insert(controlEvents).values({
          actorSubject: actor.subject,
          actorUsername: actor.username,
          realmId,
          nodeId: row.id,
          action: 'fallback-changed',
          outcome: 'done',
          details: { from: row.fallback, to: nextFallback },
          sourceAddr: actor.sourceAddr,
        });
      }

      return updated;
    });
  }

  // --- compartments --------------------------------------------------------

  /**
   * Where a node sits: the compartments it was commissioned into — the set
   * its manifest and every renewal carry, empty for the realm's default — and
   * where an admin last moved it, if anybody has. Unsealed, so the caller is an
   * admin's route.
   */
  compartmentsOf(
    node: Omit<NodePlacementRow, 'id' | 'name'>,
  ): NodeCompartments {
    const moved = node.taintGrant
      ? (JSON.parse(
          this.sealer
            .open(node.taintGrant, sealedAt(nodes.taintGrant, node.anchorId))
            .toString('utf8'),
        ) as {
          gen: string;
          taints: string[];
        })
      : null;

    return {
      commissioned: this.taintsOf(node),
      moved:
        moved && node.taintsMovedAt
          ? {
              taints: moved.taints,
              gen: moved.gen,
              at: node.taintsMovedAt,
              by: node.taintsMovedBy ?? '',
            }
          : null,
    };
  }

  /**
   * Writes down where a Taints order moved a node: the generation anchor
   * granted and the compartments named, sealed.
   *
   * Never `taints`: renewals and manifests go on carrying the commissioned
   * set, which is the only one the node's credential may be renewed with. The
   * machine holds the move as a grant of its own, from its directory, across
   * restarts; this is so the console can say where it is.
   *
   * **The newest generation wins, whatever order the writes land in.** Two
   * moves of one node are granted in turn, under the realm's admin node, but
   * written down after it, so the later grant's write can land first. With
   * the row locked, a move older than the one held changes nothing, and the
   * row as it stands is answered. A held grant that will not unseal is
   * replaced.
   */
  async recordTaintMove(
    node: Pick<NodeRow, 'id'>,
    move: { gen: bigint; taints: string[]; by: string },
  ): Promise<NodeRow> {
    return this.db.transaction(async (tx) => {
      const [held] = await tx
        .select()
        .from(nodes)
        .where(eq(nodes.id, node.id))
        .limit(1)
        .for('update');
      if (!held) throw new NotFoundException('Node not found');
      if (this.grantGen(held) >= move.gen) return held;

      const [row] = await tx
        .update(nodes)
        .set({
          taintGrant: this.sealer.seal(
            Buffer.from(
              JSON.stringify({ gen: move.gen.toString(), taints: move.taints }),
            ),
            sealedAt(nodes.taintGrant, held.anchorId),
          ),
          taintsMovedAt: new Date(),
          taintsMovedBy: move.by,
        })
        .where(eq(nodes.id, node.id))
        .returning();

      return row;
    });
  }

  /** The generation of the move held for a node: -1 for none, or one that will not unseal. */
  private grantGen(node: Pick<NodeRow, 'anchorId' | 'taintGrant'>): bigint {
    if (!node.taintGrant) return -1n;
    try {
      const { gen } = JSON.parse(
        this.sealer
          .open(node.taintGrant, sealedAt(nodes.taintGrant, node.anchorId))
          .toString('utf8'),
      ) as { gen: string };
      return BigInt(gen);
    } catch (error) {
      this.logger.error(
        `Could not read the move held for ${node.anchorId}: ${
          (error as Error).message
        }. The move being written replaces it.`,
      );
      return -1n;
    }
  }

  // --- allocation ----------------------------------------------------------

  /**
   * The compartments a node was commissioned into, unsealed.
   *
   * Strict, and deliberately so. These are signed into every credential the
   * node is given and committed to: it must start under exactly these names.
   * A value that will not unseal has no safe stand-in. Empty is the realm's
   * default compartment, a different and wider set than the one guardian
   * decided, so a renewal signed with it would move the node there; and a
   * manifest carrying it could not even start the chain already signed for
   * the node. So nothing is signed or issued for it until the row is mended,
   * and the renewal route records the refusal. Logged at error, because a seal
   * that will not open is either a rotated key or a corrupted row, and both
   * want somebody looking.
   */
  private taintsOf(node: Pick<NodeRow, 'anchorId' | 'taints'>): string[] {
    if (!node.taints) {
      return [];
    }

    try {
      return JSON.parse(
        this.sealer
          .open(node.taints, sealedAt(nodes.taints, node.anchorId))
          .toString('utf8'),
      ) as string[];
    } catch (error) {
      this.logger.error(
        `Could not read the taints for ${node.anchorId}: ${
          (error as Error).message
        }. Nothing is signed or issued for it until that row is mended.`,
      );

      throw new InternalServerErrorException(
        "This node's compartments could not be read, so nothing is signed or " +
          'issued for it. See the API log for details.',
      );
    }
  }

  /**
   * The address an operator asked for, if the realm can give it.
   *
   * Two refusals, a 400 and a 409, each naming what is wrong, because the two ways
   * of getting this wrong look identical from the caller's side and have
   * different fixes: an address outside the realm's range is a caller who has
   * the wrong realm, and one already held is a caller who has the wrong machine.
   *
   * Collision is checked here as well as by the partial unique index. The index
   * is what makes it true under concurrency; this is what makes the message say
   * which node holds it, which the index cannot.
   */
  private async claimAddress(
    tx: Pick<Database, 'execute'>,
    realm: { id: string; cidr: string; name: string },
    wanted: string,
  ): Promise<string> {
    const result = await tx.execute<{
      contained: boolean;
      held_by: string | null;
    }>(sql`
      SELECT ${wanted}::inet << ${realm.cidr}::cidr AS contained,
             (SELECT name FROM nodes
               WHERE realm_id = ${realm.id}
                 AND status = 'active'
                 AND address = ${wanted}::inet
               LIMIT 1) AS held_by
    `);

    const row = result.rows?.[0];

    if (!row?.contained) {
      throw new BadRequestException(
        `${wanted} is outside the range ${realm.cidr} of realm "${realm.name}". ` +
          "A node's address must be within its realm's range.",
      );
    }

    if (row.held_by) {
      throw new ConflictException(
        `${wanted} is already assigned to active node "${row.held_by}" in realm ` +
          `"${realm.name}". Revoke that node first, or omit the address to ` +
          'allocate the lowest free one.',
      );
    }

    return wanted;
  }

  /**
   * The lowest free address in the realm's range, gap-filling.
   *
   * Unchanged from the flat model — the arithmetic did not change, only what an
   * address means. Both families, entirely in host space, inside a transaction
   * that has the realm row locked.
   *
   * `host(x)::inet` normalisation is load-bearing and both ways of getting it
   * wrong are silent: a `cidr` compared against an `inet` never matches, and an
   * address with a prefix on it sorts differently from one without.
   */
  private async allocateAddress(
    tx: Pick<Database, 'execute'>,
    realm: { id: string; cidr: string },
  ): Promise<string | null> {
    const result = await tx.execute<{ address: string }>(sql`
      WITH net AS (SELECT ${realm.cidr}::cidr AS net),
      used AS (
        SELECT address FROM nodes
         WHERE realm_id = ${realm.id} AND status = 'active' AND address IS NOT NULL
      ),
      candidates AS (
        SELECT (host(network((SELECT net FROM net)))::inet + 1) AS addr
        UNION ALL
        SELECT (address + 1) FROM used
      )
      SELECT host(c.addr) AS address
        FROM candidates c, net
       WHERE c.addr << net.net
         AND (family(net.net) = 6 OR c.addr < host(broadcast(net.net))::inet)
         AND NOT EXISTS (SELECT 1 FROM used u WHERE u.address = c.addr)
       ORDER BY c.addr
       LIMIT 1
    `);

    const address = result.rows?.[0]?.address;
    if (!address) {
      throw new ConflictException(
        `Realm range ${realm.cidr} is full: every address is assigned to an ` +
          'active node.',
      );
    }

    return address;
  }

  // --- the collector -------------------------------------------------------

  /**
   * Where this deployment's nodes export, for `exportBlock`: null when no
   * collector is configured, and then no manifest carries a block.
   */
  private exportSettings(): ExportSettings | null {
    const endpoint = this.config.getOrThrow<GuardianConfig['otlpEndpoint']>(
      'guardian.otlpEndpoint',
    );

    if (!endpoint) return null;

    return {
      endpoint,
      insecure: this.config.getOrThrow<boolean>('guardian.otlpInsecure'),
      caCert:
        this.config.get<GuardianConfig['otlpCaCert']>('guardian.otlpCaCert') ??
        null,
      metricIntervalSeconds: this.config.getOrThrow<
        GuardianConfig['metricIntervalSeconds']
      >('guardian.metricIntervalSeconds'),
    };
  }

  /**
   * Every active node's collector token, for the collector's credential file.
   *
   * Built by the same function as the header in its manifest, so the line the
   * collector compares and the value the node sends cannot drift apart.
   */
  async collectorTokens(): Promise<string[]> {
    const rows = await this.db
      .select({
        id: nodes.id,
        anchorId: nodes.anchorId,
        collectorSecret: nodes.collectorSecret,
      })
      .from(nodes)
      .where(and(eq(nodes.status, 'active'), eq(nodes.exports, true)));

    return rows.map((row) =>
      collectorToken(
        row.id,
        this.sealer
          .open(
            row.collectorSecret,
            sealedAt(nodes.collectorSecret, row.anchorId),
          )
          .toString('utf8'),
      ),
    );
  }

  // --- helpers -------------------------------------------------------------

  /** Where a node is told to come back. Public and stable, never a Host header. */
  private apiUrl(): string {
    return this.config.getOrThrow<GuardianConfig['apiUrl']>('guardian.apiUrl');
  }

  /** For a response DTO that wants to show the operator the URL it wrote. */
  renewalUrlFor(nodeId: string): string {
    return renewalUrl(this.apiUrl(), nodeId);
  }

  private async guardianRow() {
    const [row] = await this.db.select().from(guardian).limit(1);

    if (!row) {
      throw new ConflictException(
        'No realm credential is installed, so no node can be commissioned. ' +
          'Save it to secrets/guardian_credential and run setup.sh.',
      );
    }

    return row;
  }
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
