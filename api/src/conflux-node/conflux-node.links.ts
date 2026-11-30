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
} from '../database/schema';
import { ConfluxNodeService } from './conflux-node.service';

/** How long a phone's manifest link can be redeemed. */
export const MANIFEST_LINK_MINUTES = 10;

/** A manifest link as the manager who issued it reads it. Never its bearer. */
export interface ManifestLinkView {
  id: string;
  /** `pending` until the phone collects it or its time is up, by the API's clock. */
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
   * who made it.
   */
  async issue(
    realmId: string,
    nodeId: string,
    actor: Actor,
  ): Promise<IssuedManifestLinkView> {
    const node = await this.nodes.findOne(realmId, nodeId);

    if (node.kind !== 'phone') {
      throw new BadRequestException(
        `Node "${node.name}" is a machine, which installs its manifest from a ` +
          'file (conflux enrol --manifest FILE). A manifest link is for a ' +
          'phone, which scans it.',
      );
    }
    if (node.status !== 'active') {
      throw new ConflictException(
        `Node "${node.name}" is revoked, so its manifest is no longer handed out.`,
      );
    }

    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + MANIFEST_LINK_MINUTES * 60_000);

    const link = await this.db.transaction(async (tx) => {
      await tx
        .update(nodeManifestLinks)
        .set({ expiresAt: now })
        .where(and(eq(nodeManifestLinks.nodeId, nodeId), pending(now)));
      const [made] = await tx
        .insert(nodeManifestLinks)
        .values({ nodeId, tokenHash: hashOf(token), expiresAt })
        .returning();
      await tx.insert(controlEvents).values({
        actorSubject: actor.subject,
        actorUsername: actor.username,
        realmId,
        nodeId,
        action: 'manifest-link-issued',
        outcome: 'done',
        details: { link: made.id, expiresAt: expiresAt.toISOString() },
        sourceAddr: actor.sourceAddr,
      });

      return made;
    });

    this.logger.warn(
      `Manifest link ${link.id} issued for ${node.anchorId} (${node.name}) by ` +
        `${actor.username ?? actor.subject}, until ${expiresAt.toISOString()}`,
    );

    const origin = this.config
      .getOrThrow<GuardianConfig['apiUrl']>('guardian.apiUrl')
      .replace(/\/+$/, '');

    return {
      ...toView(link, now),
      url: `${origin}/nodes/${nodeId}/manifest#${nodeId}.${token}`,
    };
  }

  /** Whether a link was collected, and from where: for the manager's dialog. */
  async status(
    realmId: string,
    nodeId: string,
    linkId: string,
  ): Promise<ManifestLinkView> {
    // Through the realm, as every node route is: a 404 for another realm's.
    await this.nodes.findOne(realmId, nodeId);
    const [link] = await this.db
      .select()
      .from(nodeManifestLinks)
      .where(
        and(
          eq(nodeManifestLinks.id, linkId),
          eq(nodeManifestLinks.nodeId, nodeId),
        ),
      )
      .limit(1);
    if (!link) throw new NotFoundException('Manifest link not found');

    return toView(link, new Date());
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
        // A node revoked, or a realm archived, since the link was made.
        if (error instanceof HttpException && error.getStatus() < 500) {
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

/** A link nobody has collected, whose time is not up. */
const pending = (now: Date) =>
  and(isNull(nodeManifestLinks.usedAt), gt(nodeManifestLinks.expiresAt, now));

/** What is kept of a bearer: its SHA-256, which says nothing of it. */
const hashOf = (token: string) =>
  createHash('sha256').update(token).digest('base64url');

function toView(link: NodeManifestLinkRow, now: Date): ManifestLinkView {
  return {
    id: link.id,
    state: link.usedAt
      ? 'collected'
      : link.expiresAt > now
        ? 'pending'
        : 'expired',
    expiresAt: link.expiresAt.toISOString(),
    usedAt: link.usedAt?.toISOString() ?? null,
    usedFrom: link.usedFrom,
  };
}
