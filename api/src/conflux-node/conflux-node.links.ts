import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';

import type { Actor } from '../common/actor';
import type { GuardianConfig } from '../config/guardian.config';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  controlEvents,
  nodeManifestLinks,
  nodes,
  type NodeManifestLinkRow,
  type NodeRow,
} from '../database/schema';
import { controlRow } from '../realm-control/control-events.service';
import { manifestLinkUrl } from './conflux-node.manifest';
import { ConfluxNodeService } from './conflux-node.service';

/** How long a phone's manifest link can be redeemed. */
export const MANIFEST_LINK_MINUTES = 10;

/** A manifest link as the manager who issued it reads it. Never its bearer. */
export interface ManifestLinkView {
  id: string;
  /**
   * `pending` until the phone collects it, its time is up by the API's clock,
   * a newer link ends it, or its node is revoked.
   */
  state: 'pending' | 'collected' | 'expired';
  expiresAt: string;
  /** When the manifest was handed over, and to which address. */
  usedAt: string | null;
  usedFrom: string | null;
}

/** What issuing one answers: the link itself, this once. */
export interface IssuedManifestLinkView extends ManifestLinkView {
  /**
   * Where the phone asks, with the bearer it presents as the fragment:
   * `https://<guardian>/nodes/<nodeId>/manifest#<nodeId>.<token>`. Answered
   * here and kept nowhere.
   */
  url: string;
}

/**
 * A phone's manifest, handed over once by a link (contract §10).
 *
 * A manifest is tens of kilobytes holding an identity seed and two bearers,
 * and a phone has no `scp`: without this it travels by mail or by a file
 * sync, and stays wherever those keep things. Here a manager asks for a link,
 * the console shows it as a QR code, and the phone that scans it is answered
 * with its manifest once, within ten minutes.
 *
 * **The link is the credential, so it is treated as one.** Its bearer is 32
 * bytes of CSPRNG output, kept only as a hash, answered to the manager who
 * asked and to nobody again. It rides in the URL's fragment, which a browser
 * never sends, and is redeemed by a POST with an `Authorization` header: a
 * camera's preview or a scanner that fetches the address spends nothing and
 * learns nothing. It is spent by one statement, so of two callers holding it
 * one is answered, and a newer link for the same node ends it.
 */
@Injectable()
export class ManifestLinks {
  private readonly logger = new Logger(ManifestLinks.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly nodes: ConfluxNodeService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Makes a link for a phone's manifest, and answers it, once.
   *
   * For a phone only: a machine installs its manifest from a file, and a route
   * that hands a seed to whoever presents a bearer is not opened wider than
   * what needs it. Not for a revoked node, as its manifest is not
   * (`ConfluxNodeService.manifest`).
   *
   * The link and its record are written together, with any link still pending
   * for the node ended: there is one way in at a time, and it is on the record
   * who made it. The node's row is held while they are, so two managers asking
   * at once make two links one after the other, the second ending the first,
   * and a revoke that commits first refuses the link.
   */
  async issue(
    realmId: string,
    nodeId: string,
    actor: Actor,
  ): Promise<IssuedManifestLinkView> {
    const token = randomBytes(32).toString('base64url');

    const { node, link, now } = await this.db.transaction(async (tx) => {
      const [node] = await tx
        .select(WHAT_A_LINK_ASKS)
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, nodeId)))
        .for('update')
        .limit(1);
      // Through the realm, as every node route is: a 404 for another realm's.
      if (!node) throw new NotFoundException('Node not found');
      if (node.kind !== 'phone') {
        throw new BadRequestException(
          `Node "${node.name}" is a machine, which installs its manifest from ` +
            'a file (conflux enrol --manifest FILE). A manifest link is for ' +
            'a phone, which scans it.',
        );
      }
      if (node.status !== 'active') {
        throw new ConflictException(
          `Node "${node.name}" is revoked, so its manifest is no longer handed out.`,
        );
      }

      const now = new Date();
      const expiresAt = new Date(
        now.getTime() + MANIFEST_LINK_MINUTES * 60_000,
      );
      await tx
        .update(nodeManifestLinks)
        .set({ expiresAt: now })
        .where(and(eq(nodeManifestLinks.nodeId, nodeId), pending(now)));
      const [link] = await tx
        .insert(nodeManifestLinks)
        .values({ nodeId, tokenHash: hashOf(token), expiresAt })
        .returning();
      await tx.insert(controlEvents).values(
        controlRow({
          actor,
          realmId,
          nodeId,
          action: 'manifest-link-issued',
          outcome: 'done',
          details: { link: link.id, expiresAt: expiresAt.toISOString() },
        }),
      );

      return { node, link, now };
    });

    this.logger.warn(
      `Manifest link ${link.id} issued for ${node.anchorId} (${node.name}) by ` +
        `${actor.username ?? actor.subject}, until ${link.expiresAt.toISOString()}`,
    );

    return {
      ...toView(link, node.status, now),
      url: manifestLinkUrl(
        this.config.getOrThrow<GuardianConfig['apiUrl']>('guardian.apiUrl'),
        nodeId,
        token,
      ),
    };
  }

  /**
   * Whether a link was collected, and from where: what the manager's dialog
   * polls, and what an auditor reads of the link a control record names
   * (`details.link`). Never its bearer, which is kept nowhere.
   */
  async status(
    realmId: string,
    nodeId: string,
    linkId: string,
  ): Promise<ManifestLinkView> {
    // Through the realm, as every node route is: a 404 for another realm's.
    const [found] = await this.db
      .select({ link: nodeManifestLinks, node: nodes.status })
      .from(nodeManifestLinks)
      .innerJoin(nodes, eq(nodes.id, nodeManifestLinks.nodeId))
      .where(
        and(
          eq(nodeManifestLinks.id, linkId),
          eq(nodeManifestLinks.nodeId, nodeId),
          eq(nodes.realmId, realmId),
        ),
      )
      .limit(1);
    if (!found) throw new NotFoundException('Manifest link not found');

    return toView(found.link, found.node, new Date());
  }

  /**
   * Hands the manifest to whoever presents a pending link's bearer, once.
   *
   * **Every refusal is the same 403**, as a renewal's is: a bearer nobody
   * issued, one already spent, one whose ten minutes are up, one a newer link
   * ended, a node revoked since. What became of a link is the manager's to
   * read (`status`), not the caller's.
   *
   * The manifest is built before the link is spent, so a signer that is down
   * (a lapsed manifest is re-signed) costs the phone a retry and not its link.
   * The spend is one guarded statement, so two callers racing with one bearer
   * cannot both be answered: the second finds nothing pending, and what was
   * built for it is dropped.
   */
  async redeem(
    nodeId: string,
    token: string,
    sourceAddr: string | null,
  ): Promise<string> {
    const refuse = () => new ForbiddenException('Not redeemable');

    const [link] = await this.db
      .select({ id: nodeManifestLinks.id, realmId: nodes.realmId })
      .from(nodeManifestLinks)
      .innerJoin(nodes, eq(nodes.id, nodeManifestLinks.nodeId))
      .where(
        and(
          eq(nodeManifestLinks.tokenHash, hashOf(token)),
          eq(nodeManifestLinks.nodeId, nodeId),
          pending(new Date()),
        ),
      )
      .limit(1);
    if (!link) throw refuse();

    const manifest = await this.nodes
      .manifest(link.realmId, nodeId)
      .catch((error: unknown) => {
        // A node revoked or a realm archived since the link was made, or a
        // lapsed manifest that cannot be signed again (its realm's own
        // delegation has lapsed too). The phone is told what every refusal
        // is told; why is said here, for whoever is asked about it.
        if (error instanceof HttpException && error.getStatus() < 500) {
          this.logger.warn(
            `Manifest link ${link.id} for node ${nodeId} was not redeemed: ${error.message}`,
          );
          throw refuse();
        }
        throw error;
      });

    const at = new Date();
    const spent = await this.db
      .update(nodeManifestLinks)
      .set({ usedAt: at, usedFrom: sourceAddr })
      .where(and(eq(nodeManifestLinks.id, link.id), pending(at)))
      .returning({ id: nodeManifestLinks.id });
    if (spent.length === 0) throw refuse();

    this.logger.warn(
      `Manifest link ${link.id} collected for node ${nodeId} from ` +
        `${sourceAddr ?? 'an unknown address'}`,
    );

    return manifest;
  }
}

/** What issuing a link reads of its node: not its chain, its seed or its secrets. */
const WHAT_A_LINK_ASKS = {
  name: nodes.name,
  anchorId: nodes.anchorId,
  kind: nodes.kind,
  status: nodes.status,
};

/** A link nobody has collected, whose time is not up. */
const pending = (now: Date) =>
  and(isNull(nodeManifestLinks.usedAt), gt(nodeManifestLinks.expiresAt, now));

/** What is kept of a bearer: its SHA-256, which says nothing of it. */
const hashOf = (token: string) =>
  createHash('sha256').update(token).digest('base64url');

/**
 * A link as its manager reads it. Collected stays collected; one nobody
 * collected is over once its time is up, or its node is revoked, which
 * refuses every redemption from then on.
 */
function toView(
  link: NodeManifestLinkRow,
  node: NodeRow['status'],
  now: Date,
): ManifestLinkView {
  return {
    id: link.id,
    state: link.usedAt
      ? 'collected'
      : node === 'active' && link.expiresAt > now
        ? 'pending'
        : 'expired',
    expiresAt: link.expiresAt.toISOString(),
    usedAt: link.usedAt?.toISOString() ?? null,
    usedFrom: link.usedFrom,
  };
}
