import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { randomBytes } from 'node:crypto';

import { AnchorClient } from '../anchor/anchor.client';
import { isExpiredDelegationError } from '../anchor/anchor.errors';
import {
  Capability,
  CredentialLink_Kind,
} from '../anchor/gen/anchor/v1/credentials';
import type { GuardianConfig } from '../config/guardian.config';
import { credentialWindow } from '../conflux-node/conflux-node.credential';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import {
  DRIZZLE,
  INVALID_TEXT_REPRESENTATION,
  pgErrorCode,
  UNIQUE_VIOLATION,
  type Database,
} from '../database/database.module';
import {
  adminNodes,
  guardian,
  nodes,
  realms,
  type AdminNodeRow,
  type RealmRow,
} from '../database/schema';
import type { GuardianCredential } from '../guardian/guardian.credential';
import {
  CAPABILITY,
  POWERS,
  RealmChainVerifier,
  grantsOf,
  inline,
  toNanos,
  type Grants,
  type Power,
  type VerifiedChain,
} from './realm.chain';

/** What a credential's own chain was verified to say: its realm, and the rest. */
export type Verified = Omit<VerifiedChain, 'realmPath'> & { realmId: string };

/** An admin node, signed and sealed, before its row is written. */
type AdminNodeAdmission = Pick<
  AdminNodeRow,
  'anchorId' | 'identitySeed' | 'taint' | 'chain' | 'notAfter'
>;

/**
 * Realms: the operator's own subtree of the anchor realm tree.
 *
 * **A realm is a key now, not a name and a range.** What separates two realms is
 * a signature chain anchor checks on every frame — `MayExchangeData` is
 * same-realm-and-nothing-else — rather than a subject convention a client was
 * asked to follow. That is the whole of what changed, and most of this file is
 * the consequences.
 *
 * Three rules from anchor (`internal/realm/policy.go`, and `orders.go` for the
 * last) shape everything here, and an operator designing a tree has to know
 * all three:
 *
 *  - **Serving runs the whole length of a line of descent.** A node in the
 *    guardian's own realm relays circuits for every anchor in every sub-realm
 *    beneath it, at any depth, until a cut.
 *  - **Data moves one realm and no further.** So a genesis node carries a
 *    sub-realm's traffic without being able to read it or send any — and so
 *    **every sub-realm is flat**: a device and the gateway that connects its
 *    network must be in the *same* sub-realm, because a gateway that cannot talk
 *    to the devices it routes for is not a gateway. That, and not guardian
 *    policy, is what decides how a tree gets carved up.
 *  - **Two realms may reuse one address range**, because an address is only ever
 *    resolved among anchors that may exchange data. See `realms.cidr`.
 */
@Injectable()
export class RealmService {
  private readonly logger = new Logger(RealmService.name);

  /** What the guardian realm's chain grants and caps, kept for as long as the chain is. */
  private granted?: {
    chain: string;
    info: Promise<{ grants: Grants; maxRealms: number; maxNodes: number }>;
  };

  /** Parsed sub-realm capability hints, keyed by `realm.id` (replaced on rotation, evicted on archive). */
  private readonly childGrantsCache = new Map<
    string,
    { chain: string; grants: Promise<Grants> }
  >();
  /** Bumped on archive() so an in-flight grantsFor() never re-inserts a just-evicted sub-realm. */
  private childCacheEpoch = 0;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly anchor: AnchorClient,
    private readonly verifier: RealmChainVerifier,
    private readonly sealer: SealService,
    private readonly config: ConfigService,
  ) {}

  // --- reading -------------------------------------------------------------

  /** The realm the ingested credential delegated. The one row with no parent. */
  async root(): Promise<RealmRow> {
    const [row] = await this.db
      .select()
      .from(realms)
      .where(isNull(realms.parentRealmId))
      .limit(1);

    if (!row) {
      throw new ServiceUnavailableException(
        'No realm credential is installed. Save the credential downloaded ' +
          'from your account to secrets/guardian_credential and run setup.sh.',
      );
    }

    return row;
  }

  /** Whether one has been ingested, without throwing. For health and for the UI. */
  async adopted(): Promise<boolean> {
    const [row] = await this.db
      .select({ id: realms.id })
      .from(realms)
      .where(isNull(realms.parentRealmId))
      .limit(1);

    return Boolean(row);
  }

  /**
   * This guardian's root realm joined with its genesis record in one snapshot,
   * or null before a credential has been ingested.
   */
  async pinTree(): Promise<{
    genesis: string;
    chain: Buffer;
    rootSeed: Buffer;
    notAfter: Date;
    severedAt: Date | null;
  } | null> {
    const [row] = await this.db
      .select({
        root: realms,
        genesis: guardian.genesis,
        severedAt: guardian.severedAt,
      })
      .from(realms)
      .leftJoin(guardian, sql`true`)
      .where(isNull(realms.parentRealmId))
      .limit(1);

    if (!row) return null;
    if (!row.genesis) {
      throw new ServiceUnavailableException(
        'No realm credential is installed.',
      );
    }

    return {
      genesis: row.genesis,
      chain: Buffer.from(row.root.chain, 'base64'),
      rootSeed: this.rootSeed(row.root),
      notAfter: row.root.notAfter,
      severedAt: row.severedAt,
    };
  }

  async findAll(status?: 'active' | 'archived'): Promise<RealmRow[]> {
    const rows = await this.db
      .select()
      .from(realms)
      .where(status ? eq(realms.status, status) : undefined)
      .orderBy(realms.depth, desc(realms.createdAt));

    return rows;
  }

  async findOne(id: string): Promise<RealmRow> {
    const [row] = await this.db
      .select()
      .from(realms)
      .where(eq(realms.id, id))
      .limit(1);

    if (!row) throw new NotFoundException('Realm not found');

    return row;
  }

  async findActive(id: string): Promise<RealmRow> {
    const realm = await this.findOne(id);
    if (realm.status !== 'active') {
      throw new ConflictException('Realm is archived');
    }

    return realm;
  }

  /**
   * Whether this guardian can still re-sign a realm's delegation, which is
   * what `credentialWindow` clamps a credential in it by. A sub-realm's, while
   * its own carries a level to spend (`pathLen` ≥ 1): after a downgrade to 0 it
   * cannot (`renewDelegations`), and their nodes then run cut at the
   * sub-realm's edge rather than stop. Never the guardian realm's, which is
   * the delegation from above, so the root is read only for a sub-realm.
   */
  async resignable(realm: Pick<RealmRow, 'parentRealmId'>): Promise<boolean> {
    return realm.parentRealmId !== null && (await this.root()).pathLen >= 1;
  }

  /** The root seed, unsealed. The only exit, and it never reaches a response. */
  rootSeed(realm: Pick<RealmRow, 'rootSeed' | 'realmId'>): Buffer {
    return this.sealer.open(
      realm.rootSeed,
      sealedAt(realms.rootSeed, realm.realmId),
    );
  }

  // --- ingestion -----------------------------------------------------------

  /**
   * Verifies a credential's delegation against the genesis it names, and reads
   * back what the signature says: which realm, and how deep it may delegate.
   *
   * **The `pathLen` is read from a chain that was actually verified** — the
   * signed chain is what anchor enforces.
   *
   * Fresh adoption requires a live (un-expired) delegation: `anchord` refuses
   * signing the verification probe beneath an expired one, while a realm
   * already adopted before expiry keeps running its cut subtree.
   */
  async verifyCredential(credential: GuardianCredential): Promise<Verified> {
    const verified = await this.verifyOwn({
      chain: credential.chain,
      rootSeed: Buffer.from(credential.key, 'hex'),
      genesis: credential.genesis,
      realmId: credential.realmId,
    });

    // The signed date is the one kept; a document that says otherwise is
    // told.
    if (
      Math.abs(Date.parse(credential.notAfter) - verified.notAfter.getTime()) >=
      1000
    ) {
      this.logger.warn(
        `The credential says its delegation lasts until ${credential.notAfter}, ` +
          `and the signed one until ${verified.notAfter.toISOString()}. The ` +
          'signature is what anchor enforces, and is what is kept.',
      );
    }

    if (verified.pathLen === 0) {
      this.logger.warn(
        'This realm is delegated with pathLen 0, so it may admit anchors and ' +
          'delegate no further. Sub-realms are not available: every node will ' +
          'live in the guardian realm itself, which means every node can ' +
          'exchange data with every other. A delegation that buys a level is ' +
          'what separates them.',
      );
    }

    return verified;
  }

  /**
   * Writes the realm a verified credential delegated, inside the caller's
   * transaction, so it and the guardian row arrive together or not at all.
   */
  async insertRoot(
    tx: Pick<Database, 'insert'>,
    credential: GuardianCredential,
    verified: Verified,
    options: { name: string; cidr: string; createdBy: string },
  ): Promise<RealmRow> {
    const [row] = await tx
      .insert(realms)
      .values({
        parentRealmId: null,
        depth: 0,
        name: options.name,
        description:
          'The realm delegated to this guardian. Its nodes form the genesis tier.',
        realmId: verified.realmId,
        rootPublicKey: credential.pub,
        rootSeed: this.sealer.seal(
          Buffer.from(credential.key, 'hex'),
          sealedAt(realms.rootSeed, verified.realmId),
        ),
        chain: credential.chain,
        notAfter: verified.notAfter,
        pathLen: verified.pathLen,
        cidr: options.cidr,
        createdBy: options.createdBy,
      })
      .returning();

    return row;
  }

  /**
   * Takes a fresh credential's delegation for the realm already held.
   *
   * **The same realm or nothing.** The realm id and the root key must both be
   * the ones this guardian already runs: sub-realms, nodes and every credential
   * beneath were signed by that key, and a different one is a different tree.
   * The sealed root seed is left as it is — the same key, sealed once.
   */
  async readopt(
    credential: GuardianCredential,
    verified: Verified,
    root: RealmRow,
    onWrite?: (tx: Database) => Promise<void>,
  ): Promise<void> {
    this.assertSameRealm(root, verified.realmId, credential.pub);

    // A fresh document can carry the chain already held -- a re-download -- and
    // then nothing beneath needs re-signing.
    if (credential.chain === root.chain) {
      await onWrite?.(this.db);
      return;
    }

    await this.replaceRootChain(
      root,
      credential.chain,
      verified.notAfter,
      verified.pathLen,
      onWrite,
    );
  }

  /**
   * Refuses a credential for another realm by what it says, before anything is
   * signed or compared: its root key, and its realm id when it gives one. The
   * realm id is the key's, so the two cannot disagree in a genuine document.
   * Answers the root it was checked against.
   */
  async refuseAnotherRealm(credential: GuardianCredential): Promise<RealmRow> {
    const root = await this.root();
    this.assertSameRealm(root, credential.realmId, credential.pub);

    return root;
  }

  private assertSameRealm(
    root: RealmRow,
    realmId: string | null,
    pub: string,
  ): void {
    if (
      (realmId !== null && realmId !== root.realmId) ||
      pub.toLowerCase() !== root.rootPublicKey.toLowerCase()
    ) {
      throw new ConflictException(
        `The mounted credential is for realm ${realmId ?? `with root key ${pub.slice(0, 16)}…`}, ` +
          `but this guardian runs realm ${root.realmId}. A credential for ` +
          'another realm belongs to a different tree; adopting it would orphan ' +
          'every sub-realm and node here. Mount a credential for this realm, or ' +
          'deploy a new guardian.',
      );
    }
  }

  // --- minting -------------------------------------------------------------

  /**
   * Delegates a sub-realm from the guardian's own root, spending one level.
   *
   * The depth budget is checked against the **parent's** signed `pathLen`, and
   * the child is delegated at one less. A realm delegated at 0 may admit anchors
   * and delegate no further, so a child of it cannot exist — and refusing here
   * with the signed budget named says more than the refusal anchor gives when
   * asked to sign past the budget (`CanDelegate`).
   */
  async mint(options: {
    name: string;
    description: string;
    cidr: string;
    createdBy: string;
  }): Promise<RealmRow> {
    const parent = await this.root();

    if (parent.pathLen < 1) {
      throw new ConflictException(
        'This guardian is delegated with pathLen 0: it can admit nodes but ' +
          'cannot create sub-realms. Every node stays in the guardian realm ' +
          'and can exchange data with every other node. Separating nodes ' +
          'requires a realm credential delegated with pathLen of at least 1.',
      );
    }

    const [, guardianRow, child, grants] = await Promise.all([
      this.assertUsable(options.cidr),
      this.guardianRow(),
      this.anchor.generateRealmRoot(),
      // What the guardian realm's chain grants, and so this one: it is delegated
      // every power, and a power withheld above is withheld beneath.
      this.grants(parent),
    ]);

    // Whole seconds, as anchor signs them, so the row says what the chain does.
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const days = this.config.getOrThrow<GuardianConfig['delegationDays']>(
      'guardian.delegationDays',
    );
    const notAfter = new Date(now.getTime() + days * 86_400_000);

    const { chain } = await this.anchor.issueRealmCred({
      root: inline(this.rootSeed(parent)),
      rootPassphrase: undefined,
      parentChain: Buffer.from(parent.chain, 'base64'),
      subjectPublicKey: child.publicKey,
      pathLen: parent.pathLen - 1,
      notBeforeUnixNanos: toNanos(now),
      notAfterUnixNanos: toNanos(notAfter),
      caps: subRealmCaps(grants),
      maxRealms: 0,
      maxNodes: 0,
    });

    const realmLike = {
      chain: Buffer.from(chain).toString('base64'),
      notAfter,
      parentRealmId: parent.id,
      realmId: child.realmId,
      rootSeed: this.sealer.seal(
        child.seed,
        sealedAt(realms.rootSeed, child.realmId),
      ),
    };

    // Its admin node, signed before anything is written: no anchord call inside
    // the transaction below, which would hold a pooled connection and the
    // realm's name across the signer's deadlines. Resignable: the root's
    // pathLen ≥ 1 was checked above.
    const adminNode = await this.prepareAdminNode(realmLike, grants, true);

    // Verified before it is stored, against the same genesis every anchor in the
    // tree pins -- through the admin node's own credential, which ends in an
    // anchor and so checks the whole chain, the new delegation included, with
    // no probe to sign. A delegation this guardian just signed and cannot then
    // verify is one no node beneath it will accept either, and finding that
    // out now costs one call rather than a fleet that will not come up.
    await this.verifier.read(
      Buffer.from(adminNode.chain, 'base64'),
      guardianRow.genesis,
    );

    try {
      // The realm and its admin node arrive together or not at all, so every
      // realm has the node guardian runs telemetry and control through from
      // the moment it exists.
      return await this.db.transaction(async (tx) => {
        // Signed under the guardian realm's chain as it was read above. A
        // renewal adopted since then has re-signed every sub-realm it could
        // see, and this one it could not: kept, it would hand its nodes the
        // superseded link, and be stamped newer than the chain that replaced it,
        // so no staleness rule would catch it. Locked for share, so a renewal
        // still to be adopted waits for this one and then re-signs it too.
        const [held] = await tx
          .select({ chain: realms.chain })
          .from(realms)
          .where(eq(realms.id, parent.id))
          .for('share');
        if (held?.chain !== parent.chain) {
          throw new ConflictException(
            "This guardian's delegation was renewed while the sub-realm was " +
              'being signed with the previous one. Nothing was created; create ' +
              'the sub-realm again.',
          );
        }

        const [row] = await tx
          .insert(realms)
          .values({
            parentRealmId: parent.id,
            depth: parent.depth + 1,
            name: options.name,
            description: options.description,
            realmId: child.realmId,
            rootPublicKey: child.publicKey.toString('hex'),
            rootSeed: realmLike.rootSeed,
            chain: realmLike.chain,
            notAfter,
            pathLen: parent.pathLen - 1,
            cidr: options.cidr,
            createdBy: options.createdBy,
          })
          .returning();

        await this.insertAdminNode(tx, row, adminNode);

        return row;
      });
    } catch (error) {
      throw this.translate(error, options.name, options.cidr);
    }
  }

  // --- admin nodes -----------------------------------------------------------

  /**
   * Admits a realm's admin node, signing half: an identity of its own, sealed;
   * a compartment no member's taints contain, so it exchanges data with
   * nothing; and its standing credential, carrying telemetry when the chain
   * grants it and no power otherwise. Nothing is stored: the realm is written
   * in a transaction with `insertAdminNode`, and this is done first so no
   * signer call is made inside it. `AdminNodeService` runs it from that row.
   *
   * Here rather than in `AdminNodeService` because realms are created here, and
   * that service already depends on this one. `resignable` as `issueAdminCred`
   * takes it.
   */
  async prepareAdminNode(
    realm: Pick<
      RealmRow,
      'chain' | 'notAfter' | 'parentRealmId' | 'rootSeed' | 'realmId'
    >,
    grants: Grants,
    resignable?: boolean,
  ): Promise<AdminNodeAdmission> {
    const identity = await this.anchor.generateIdentity();
    const taint = `guardian-admin-${randomBytes(16).toString('hex')}`;
    const credential = await this.issueAdminCred(realm, {
      anchorId: identity.id,
      taint,
      powers: standingPowers(grants),
      days: ADMIN_NODE_DAYS,
      resignable,
    });

    return {
      anchorId: identity.id,
      identitySeed: this.sealer.seal(
        Buffer.from(identity.identity),
        sealedAt(adminNodes.identitySeed, identity.id),
      ),
      taint,
      chain: credential.chain,
      notAfter: credential.notAfter,
    };
  }

  /** The writing half: the admin node's row, in the caller's transaction. */
  async insertAdminNode(
    tx: Pick<Database, 'insert'>,
    realm: Pick<RealmRow, 'id' | 'name'>,
    admission: AdminNodeAdmission,
  ): Promise<AdminNodeRow> {
    const [row] = await tx
      .insert(adminNodes)
      .values({ realmId: realm.id, ...admission })
      .returning();

    this.logger.log(`Admitted the admin node of ${realm.name}`);

    return row;
  }

  /**
   * Mints an anchor for an operator to act from, in CLI mode: an identity of its
   * own and a credential under the realm's root, in the compartment given and
   * carrying the powers given plus `CAPABILITY_PROTECT` so `conflux up
   * --no-ipv4` can attach its local TUN interface (while the unique
   * `guardian-cli-<hex>` compartment still prevents any data exchange with
   * fleet nodes). Stored nowhere — `RealmControlService` hands it over once, as
   * a control manifest.
   */
  async mintControlAnchor(
    realm: RealmRow,
    options: { taint: string; powers: Power[]; days: number },
  ): Promise<{
    anchorId: string;
    identitySeed: Buffer;
    chain: string;
    issuedAt: Date;
    notAfter: Date;
  }> {
    const identity = await this.anchor.generateIdentity();
    const powers: Power[] = options.powers.includes('protect')
      ? options.powers
      : [...options.powers, 'protect'];
    const credential = await this.issueAdminCred(realm, {
      ...options,
      powers,
      anchorId: identity.id,
    });

    return {
      anchorId: identity.id,
      identitySeed: Buffer.from(identity.identity),
      ...credential,
    };
  }

  /**
   * Signs a credential for a realm's admin node under the realm's root: its
   * standing one, or one carrying a control power for the length of an action.
   * And for an operator's anchor in CLI mode (`mintControlAnchor`).
   *
   * Always in the node's own compartment. anchor installs a replacement only
   * if it grants the taints the running anchor started with (`ErrCredTaints`),
   * so a credential in any other would be refused by the node it is for.
   *
   * `resignable` is `RealmService.resignable`, read here unless a caller that
   * has just read the root passes it.
   */
  async issueAdminCred(
    realm: Pick<
      RealmRow,
      'chain' | 'notAfter' | 'parentRealmId' | 'rootSeed' | 'realmId'
    >,
    options: {
      anchorId: string;
      taint: string;
      powers: Power[];
      days: number;
      resignable?: boolean;
    },
  ): Promise<{ chain: string; issuedAt: Date; notAfter: Date }> {
    return this.issueLeafCred(realm, {
      anchorId: options.anchorId,
      taints: [options.taint],
      caps: options.powers.map((power) => CAPABILITY[power]),
      days: options.days,
      resignable: options.resignable,
    });
  }

  /**
   * Signs a short-lived leaf credential carrying zero control powers for an
   * on-demand userspace S3 bridge anchor, bound to the target data node's
   * compartments.
   */
  async issueBridgeCred(
    realm: Pick<
      RealmRow,
      'chain' | 'notAfter' | 'parentRealmId' | 'rootSeed' | 'realmId'
    >,
    options: {
      anchorId: string;
      taints: string[];
      minutes: number;
    },
  ): Promise<{ chain: string; issuedAt: Date; notAfter: Date }> {
    return this.issueLeafCred(realm, {
      anchorId: options.anchorId,
      taints: options.taints,
      caps: [],
      days: options.minutes / (24 * 60),
    });
  }

  private async issueLeafCred(
    realm: Pick<
      RealmRow,
      'chain' | 'notAfter' | 'parentRealmId' | 'rootSeed' | 'realmId'
    >,
    options: {
      anchorId: string;
      taints: string[];
      caps: Capability[];
      days: number;
      resignable?: boolean;
    },
  ): Promise<{ chain: string; issuedAt: Date; notAfter: Date }> {
    const window = credentialWindow({
      realm,
      days: options.days,
      resignable: options.resignable ?? (await this.resignable(realm)),
    });

    const { chain } = await this.anchor.issueAnchorCred({
      root: inline(this.rootSeed(realm)),
      rootPassphrase: undefined,
      parentChain: Buffer.from(realm.chain, 'base64'),
      member: options.anchorId,
      notBeforeUnixNanos: window.notBefore,
      notAfterUnixNanos: window.notAfter,
      caps: options.caps,
      taints: options.taints,
    });

    return {
      chain: Buffer.from(chain).toString('base64'),
      issuedAt: new Date(Number(window.notBefore / 1_000_000n)),
      notAfter: new Date(window.notAfterIso),
    };
  }

  // --- renewal -------------------------------------------------------------

  /**
   * Verified capability grants and effective subtree quotas for the guardian
   * realm's chain. Verified once per chain and cached until the chain changes.
   */
  async chainInfo(
    root?: RealmRow,
  ): Promise<{ grants: Grants; maxRealms: number; maxNodes: number }> {
    const held = root ?? (await this.root());
    if (this.granted?.chain !== held.chain) {
      // The promise, not its answer, so callers that miss at once -- the admin
      // nodes' first round and a status route at boot -- verify once between
      // them. Forgotten if it fails, so the next caller asks again.
      const info = this.guardianRow()
        .then(async (guardianRow) => {
          const heldBuf = Buffer.from(held.chain, 'base64');
          try {
            return await this.verifier.verify({
              chain: heldBuf,
              rootSeed: this.rootSeed(held),
              genesis: guardianRow.genesis,
            });
          } catch (verifyErr) {
            // Only fall back on an expired-delegation issuance refusal (never
            // on a transient signer failure or genesis-pin mismatch), and only
            // when the stored root admin-node chain strictly extends `held.chain`
            // (so we never cache stale grants from an earlier chain).
            if (!isExpiredDelegationError(verifyErr)) throw verifyErr;

            const [rootAdmin] = await this.db
              .select({ chain: adminNodes.chain })
              .from(adminNodes)
              .where(eq(adminNodes.realmId, held.id))
              .limit(1);
            if (!rootAdmin) throw verifyErr;

            const adminBuf = Buffer.from(rootAdmin.chain, 'base64');
            const extendsHeld =
              heldBuf.length > 0 &&
              adminBuf.length > heldBuf.length &&
              adminBuf[0] === heldBuf[0] + 1 &&
              adminBuf.subarray(1, heldBuf.length).equals(heldBuf.subarray(1));
            if (!extendsHeld) throw verifyErr;

            try {
              return await this.verifier.read(adminBuf, guardianRow.genesis);
            } catch (readErr) {
              if (readErr instanceof HttpException) throw readErr;
              throw verifyErr;
            }
          }
        })
        .then((verified) => ({
          grants: verified.grants,
          maxRealms: verified.maxRealms,
          maxNodes: verified.maxNodes,
        }));
      const entry = { chain: held.chain, info };
      this.granted = entry;
      info.catch(() => {
        if (this.granted === entry) this.granted = undefined;
      });
    }

    return this.granted.info;
  }

  /**
   * What the guardian realm's own chain grants: which powers the delegation
   * from above passes down, without which no credential this guardian issues
   * can carry them — its admin nodes' included.
   */
  async grants(root?: RealmRow): Promise<Grants> {
    return (await this.chainInfo(root)).grants;
  }

  /**
   * Effective capability grants for a target realm's delegation chain: the
   * guardian root's verified grants intersected with the sub-realm's own chain
   * links (when `realm` is a sub-realm).
   */
  async grantsFor(realm: RealmRow): Promise<Grants> {
    if (realm.parentRealmId === null) {
      return this.grants(realm);
    }
    const epoch = this.childCacheEpoch;
    const rootGrants = await this.grants();
    let entry = this.childGrantsCache.get(realm.id);
    if (!entry || entry.chain !== realm.chain) {
      const childPromise = this.anchor
        .inspectCredential(Buffer.from(realm.chain, 'base64'))
        .then((read) => {
          const realmLinks = read.links.filter(
            (link) => link.kind === CredentialLink_Kind.KIND_REALM,
          );
          return grantsOf(realmLinks.map((link) => link.caps));
        });
      entry = { chain: realm.chain, grants: childPromise };
      if (epoch === this.childCacheEpoch) {
        this.childGrantsCache.set(realm.id, entry);
        childPromise.catch(() => {
          if (this.childGrantsCache.get(realm.id)?.grants === childPromise) {
            this.childGrantsCache.delete(realm.id);
          }
        });
      }
    }
    const childGrants = await entry.grants;
    return POWERS.reduce((acc, power) => {
      acc[power] = rootGrants[power] && childGrants[power];
      return acc;
    }, {} as Grants);
  }

  /**
   * Re-signs the sub-realm delegations that are coming up, and returns how many.
   *
   * **This is guardian's own key doing it**, which is why a lapsed delegation
   * from us cannot stop it. `issueRealmCred` rather than `renewRealmLink`: the
   * replacement is stored as the sub-realm's whole chain and handed to nodes as
   * their `parentChain` at their next renewal, which is how a fresh delegation
   * reaches a fleet without anything being gossiped.
   *
   * Node credentials are clamped to their realm's delegation, so every node
   * comes back before this date and leaves with the fresher one. That makes the
   * ordinary case need no `OfferRealmLinks` at all — which matters, because this
   * guardian's daemon hosts no anchor and has nothing to offer a link *to*.
   *
   * **`pathLen` is never narrowed** unless the delegation above narrowed first.
   * anchor refuses a renewed link that narrows what the realms beneath it need
   * (`ErrLinkNarrows`), and the one it holds then lapses on schedule — a cut
   * subtree with nothing in a log connecting it to the renewal that caused it.
   */
  async renewDelegations(options: { all?: boolean } = {}): Promise<number> {
    const [parent, guardianRow] = await Promise.all([
      this.root(),
      this.guardianRow(),
    ]);

    const days = this.config.getOrThrow<GuardianConfig['delegationDays']>(
      'guardian.delegationDays',
    );
    const lead = this.config.getOrThrow<GuardianConfig['renewalLeadDays']>(
      'guardian.renewalLeadDays',
    );
    const due = new Date(Date.now() + lead * 86_400_000);

    const children = await this.db
      .select()
      .from(realms)
      .where(
        and(eq(realms.status, 'active'), eq(realms.parentRealmId, parent.id)),
      );

    if (children.length > 0 && parent.pathLen < 1) {
      this.logger.error(
        `This guardian's delegation now carries pathLen 0, so it may delegate ` +
          `no sub-realm, and the ${children.length} it has cannot be re-signed. ` +
          'Each keeps the delegation it holds until that lapses, and is then cut ' +
          'from this realm: its nodes, no longer clamped to it, keep running ' +
          'with each other. A credential that buys a level of delegation again ' +
          'is what renews them.',
      );

      return 0;
    }

    if (children.length === 0) return 0;

    // Due: coming up, signed under a chain of ours that has since been
    // replaced (every sub-realm's stored chain embeds the guardian realm's, so
    // one re-signed before the last replacement still carries the old link),
    // or missing any capability our current root chain grants (e.g. an upgraded
    // stack whose pre-existing sub-realms still hold the old 4-cap chain
    // without `CAPABILITY_POLICY` / `CAPABILITY_DATA`).
    // Fail closed when parent grants cannot be read: never fall back to
    // `SUB_REALM_CAPS` (all capabilities), which would over-delegate on a
    // transient anchord error. Defer cleanly until the next pass.
    let parentGrants: Grants;
    try {
      parentGrants = await this.grants(parent);
    } catch (error) {
      this.logger.warn(
        `Could not read this guardian's granted capabilities; deferring ` +
          `sub-realm delegation renewal until the next pass: ` +
          `${(error as Error)?.message ?? String(error)}`,
      );
      return 0;
    }
    const stale: RealmRow[] = [];
    for (const child of children) {
      if (
        options.all ||
        child.notAfter <= due ||
        child.updatedAt < parent.updatedAt
      ) {
        stale.push(child);
        continue;
      }
      try {
        // Parsed from our own DB row strictly as a staleness hint (a
        // realm-only chain does not end in an anchor credential so anchord
        // does not verify signatures here; every re-sign is verified below).
        const read = await this.anchor.inspectCredential(
          Buffer.from(child.chain, 'base64'),
        );
        const realmLinks = read.links.filter(
          (link) => link.kind === CredentialLink_Kind.KIND_REALM,
        );
        const childGrants = grantsOf(realmLinks.map((link) => link.caps));
        if (POWERS.some((p) => parentGrants[p] && !childGrants[p])) {
          stale.push(child);
        }
      } catch (error) {
        this.logger.warn(
          `Could not inspect sub-realm ${child.name} for missing capabilities: ` +
            `${(error as Error)?.message ?? String(error)}`,
        );
      }
    }
    const rootSeed = this.rootSeed(parent);
    const parentChain = Buffer.from(parent.chain, 'base64');

    // Side by side, and each on its own: one that fails is logged and left due,
    // and stops none of the others.
    const results = await Promise.allSettled(
      stale.map(async (child) => {
        // Whole seconds, as anchor signs them (see `mint`).
        const now = new Date(Math.floor(Date.now() / 1000) * 1000);
        const notAfter = new Date(now.getTime() + days * 86_400_000);

        // Narrowed only when the delegation above narrowed first. A child signed
        // wider than its parent leaves would only be clamped by anchor
        // (`pathBudget`), and its stored `pathLen` would then overstate it.
        const pathLen = Math.min(child.pathLen, parent.pathLen - 1);
        if (pathLen < child.pathLen) {
          this.logger.warn(
            `Sub-realm ${child.name} is re-signed at pathLen ${pathLen}, down from ` +
              `${child.pathLen}, because the delegation above it narrowed.`,
          );
        }

        const { chain } = await this.anchor.issueRealmCred({
          root: inline(rootSeed),
          rootPassphrase: undefined,
          parentChain,
          subjectPublicKey: Buffer.from(child.rootPublicKey, 'hex'),
          pathLen,
          notBeforeUnixNanos: toNanos(now),
          notAfterUnixNanos: toNanos(notAfter),
          caps: subRealmCaps(parentGrants),
          maxRealms: 0,
          maxNodes: 0,
        });

        await this.verifier.verify({
          chain: Buffer.from(chain),
          rootSeed: this.rootSeed(child),
          genesis: guardianRow.genesis,
        });

        await this.db
          .update(realms)
          .set({
            chain: Buffer.from(chain).toString('base64'),
            notAfter,
            pathLen,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(eq(realms.id, child.id));

        this.logger.log(
          `Renewed the delegation for sub-realm ${child.name} until ${notAfter.toISOString()}`,
        );
      }),
    );

    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        this.logger.error(
          `Could not re-sign sub-realm ${stale[i].name}; it is tried again on ` +
            `the next pass: ${(result.reason as Error)?.message ?? String(result.reason)}`,
        );
      }
    });

    return results.filter((result) => result.status === 'fulfilled').length;
  }

  /**
   * Replaces the guardian realm's own chain with a freshly delegated one, after
   * the one outbound renewal succeeds. Returns whether it was replaced.
   *
   * **Verified as an ingested credential is**, against the genesis this tree
   * pins and with the root key held here: the chain must end in this realm,
   * and its window and `pathLen` are read back from the signature. A renewal
   * answered with somebody else's chain is refused here rather than discovered
   * by the fleet. A narrower one, after a downgrade, is adopted with a warning
   * -- it is what the realm above now grants -- and leaves sub-realms it can no
   * longer carry to lapse as cut (`renewDelegations`).
   *
   * **Replaced only for a material change**: a later end, a different budget
   * or set of powers, or a different date the link above is severed. Before a
   * paid period rolls over traveller answers every renewal with the same date
   * in a new signature, and adopting each would re-sign every sub-realm every
   * six hours for nothing; the chain held is as good for as long.
   */
  async adoptRenewedChain(
    chain: string,
    notAfter: Date,
    severedAt: Date | null,
    onWrite?: (tx: Database) => Promise<void>,
  ): Promise<boolean> {
    const root = await this.root();
    if (chain === root.chain) {
      await onWrite?.(this.db);
      return false;
    }

    // If the currently held chain has already expired (e.g. cold cache after
    // API restart), `this.grants(root)` fails under anchor's `CanIssue` freeze.
    // Treat `held === null` as a material change so a fresh valid chain always
    // replaces an expired one.
    const [guardianRow, held] = await Promise.all([
      this.guardianRow(),
      this.chainInfo(root).catch(() => null),
    ]);
    const verified = await this.verifyOwn({
      chain,
      rootSeed: this.rootSeed(root),
      genesis: guardianRow.genesis,
      realmId: root.realmId,
    });

    if (Math.abs(verified.notAfter.getTime() - notAfter.getTime()) >= 1000) {
      this.logger.warn(
        `The renewal says its delegation lasts until ${notAfter.toISOString()}, ` +
          `and the signed one until ${verified.notAfter.toISOString()}; the ` +
          'signed date is the one kept.',
      );
    }

    const material =
      held === null ||
      verified.notAfter.getTime() !== root.notAfter.getTime() ||
      verified.pathLen !== root.pathLen ||
      verified.maxRealms !== held.maxRealms ||
      verified.maxNodes !== held.maxNodes ||
      POWERS.some((power) => verified.grants[power] !== held.grants[power]) ||
      (severedAt?.getTime() ?? null) !==
        (guardianRow.severedAt?.getTime() ?? null);
    if (!material) {
      await onWrite?.(this.db);
      this.logger.log(
        'The renewal answered the delegation already held, in a new signature; ' +
          'nothing beneath it is re-signed.',
      );
      return false;
    }

    await this.replaceRootChain(
      root,
      chain,
      verified.notAfter,
      verified.pathLen,
      onWrite,
    );

    return true;
  }

  /**
   * Writes the guardian realm's new delegation, then re-signs every sub-realm
   * from it.
   *
   * Every sub-realm holds a chain whose top link is the one just replaced, so
   * all of them are re-signed regardless of when they were due. That is what
   * carries the fresh link down to nodes at their own next renewal, which is how
   * a renewal reaches a fleet without anything being gossiped.
   *
   * **`{ all: true }`, and never by writing a past expiry to make them look
   * due.** A failure part-way through — one bad realm — would leave the rest
   * recorded as already expired, and `credentialWindow` refuses to issue against
   * a window that has closed: node issuance would stop, which is the one thing
   * this design exists to make impossible.
   */
  private async replaceRootChain(
    root: RealmRow,
    chain: string,
    notAfter: Date,
    pathLen: number,
    onWrite?: (tx: Database) => Promise<void>,
  ): Promise<void> {
    if (pathLen < root.pathLen) {
      this.logger.warn(
        `The new delegation carries pathLen ${pathLen}, down from ${root.pathLen}.`,
      );
    }

    if (onWrite) {
      await this.db.transaction(async (tx) => {
        await tx
          .update(realms)
          .set({ chain, notAfter, pathLen, updatedAt: sql`clock_timestamp()` })
          .where(eq(realms.id, root.id));
        await onWrite(tx);
      });
    } else {
      await this.db
        .update(realms)
        .set({ chain, notAfter, pathLen, updatedAt: sql`clock_timestamp()` })
        .where(eq(realms.id, root.id));
    }

    // Adopted either way: a sub-realm that could not be re-signed now is due
    // on the next pass, signed under a chain since replaced.
    try {
      await this.renewDelegations({ all: true });
    } catch (error) {
      this.logger.error(
        `Adopted the new delegation; re-signing the sub-realms beneath it failed ` +
          `and is tried again on the next pass: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Verifies a chain this guardian would sign under, and reads back its realm
   * and `pathLen`. `realmId`, when given, is what the chain must end in.
   */
  private async verifyOwn(options: {
    chain: string;
    rootSeed: Buffer;
    genesis: string;
    realmId: string | null;
  }): Promise<Verified> {
    const verified = await this.verifier.verify({
      chain: Buffer.from(options.chain, 'base64'),
      rootSeed: options.rootSeed,
      genesis: options.genesis,
    });

    const realmId = verified.realmPath.at(-1);
    if (!realmId) {
      throw new BadRequestException('The delegation names no realm.');
    }

    if (options.realmId !== null && options.realmId !== realmId) {
      throw new BadRequestException(
        `The credential names realm ${options.realmId}, but its chain admits ` +
          `realm ${realmId}. The document and the signature do not match.`,
      );
    }

    return {
      realmId,
      pathLen: verified.pathLen,
      grants: verified.grants,
      maxRealms: verified.maxRealms,
      maxNodes: verified.maxNodes,
      notBefore: verified.notBefore,
      notAfter: verified.notAfter,
    };
  }

  /**
   * Renaming. The range is not editable: nodes already hold addresses from it.
   * Logged with the Keycloak subject that asked, as archiving is: minting
   * records `createdBy`, and these change what operators see a realm as.
   */
  async rename(
    id: string,
    changes: { name?: string; description?: string },
    by: string,
  ): Promise<RealmRow> {
    const realm = await this.findActive(id);
    const set: Partial<Pick<RealmRow, 'name' | 'description'>> = {};
    if (changes.name !== undefined) set.name = changes.name;
    if (changes.description !== undefined)
      set.description = changes.description;
    if (Object.keys(set).length === 0) return realm;

    try {
      const [row] = await this.db
        .update(realms)
        // Not `updatedAt`: that marks the chain's signing, which a name is
        // not (see `renewDelegations`).
        .set(set)
        .where(and(eq(realms.id, id), eq(realms.status, 'active')))
        .returning();
      if (!row) throw new ConflictException('Realm is archived');
      this.logger.log(`Renamed realm ${realm.name} to ${row.name} for ${by}`);

      return row;
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      // Another active realm's name is a 409, as it is when minting.
      throw this.translate(error, changes.name ?? realm.name, realm.cidr);
    }
  }

  // --- archiving -----------------------------------------------------------

  /**
   * In one transaction, holding the realm's row: commissioning takes the same
   * lock before it adds a node, so no node can arrive between the count below
   * and the archive, and leave an active machine in a realm nothing renews.
   */
  async archive(id: string, by: string): Promise<RealmRow> {
    const row = await this.db.transaction(async (tx) => {
      const [realm] = await tx
        .select()
        .from(realms)
        .where(eq(realms.id, id))
        .for('update');
      if (!realm) throw new NotFoundException('Realm not found');

      return this.archiveLocked(tx, realm);
    });
    this.childCacheEpoch += 1;
    this.childGrantsCache.delete(row.id);
    this.logger.log(`Archived realm ${row.name} for ${by}`);

    return row;
  }

  private async archiveLocked(
    tx: Pick<Database, 'select' | 'update'>,
    realm: RealmRow,
  ): Promise<RealmRow> {
    const id = realm.id;

    if (realm.parentRealmId === null) {
      throw new ConflictException(
        'The guardian realm cannot be archived. It is the realm delegated to ' +
          'this deployment, and every sub-realm depends on it.',
      );
    }

    if (realm.status === 'archived') {
      throw new ConflictException('Realm is already archived');
    }

    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(nodes)
      .where(and(eq(nodes.realmId, id), eq(nodes.status, 'active')));

    if (count > 0) {
      throw new ConflictException(
        `Realm has ${count} active ${count === 1 ? 'node' : 'nodes'}. Revoke ` +
          `${count === 1 ? 'it' : 'them'} first; archiving would leave nodes ` +
          'holding credentials that are no longer renewed.',
      );
    }

    const now = new Date();
    const [row] = await tx
      .update(realms)
      .set({ status: 'archived', archivedAt: now })
      .where(eq(realms.id, id))
      .returning();

    return row;
  }

  // --- allocation ----------------------------------------------------------

  /**
   * Locks a realm row so an address can be allocated inside the same
   * transaction. Unchanged from the flat model, because address arithmetic did
   * not change — only what an address means.
   */
  async lockForAllocation(
    tx: Pick<Database, 'execute'>,
    id: string,
  ): Promise<{ id: string; cidr: string }> {
    const result = await tx.execute<{
      id: string;
      cidr: string;
      status: string;
    }>(
      sql`SELECT id, cidr::text AS cidr, status FROM realms WHERE id = ${id} FOR UPDATE`,
    );

    const row = result.rows?.[0];
    if (!row) throw new NotFoundException('Realm not found');
    if (row.status !== 'active')
      throw new ConflictException('Realm is archived');

    return { id: row.id, cidr: row.cidr };
  }

  /**
   * Refuses a range Postgres will not take, one too small to be useful, and
   * one holding addresses conflux will not put on a machine
   * (`ParseOverlayIPv4`): anything a host does not send from, and anchor's
   * translation pool. Refused here, once, rather than as every manifest in the
   * realm failing `conflux enrol`.
   */
  private async assertUsable(cidr: string): Promise<void> {
    try {
      const result = await this.db.execute<{
        usable: boolean;
        reserved: string | null;
      }>(sql`
        SELECT family(${cidr}::cidr) = 4 AND masklen(${cidr}::cidr) <= 30 AS usable,
               (SELECT r FROM unnest(${UNUSABLE_RANGES}::cidr[]) AS r
                 WHERE ${cidr}::cidr && r LIMIT 1)::text AS reserved
      `);

      const row = result.rows?.[0];
      if (!row?.usable) {
        throw new BadRequestException(
          `${cidr} must have at least two host addresses (an IPv4 /30 or larger).`,
        );
      }
      if (row.reserved) {
        throw new BadRequestException(
          row.reserved === '198.18.0.0/15'
            ? `${cidr} overlaps 198.18.0.0/15, which anchor reserves for ` +
                'IPv4 address translation. conflux rejects addresses in this ' +
                'range; choose another range.'
            : `${cidr} overlaps ${row.reserved}, a reserved range with no ` +
                'usable source address (this network, loopback, link-local, ' +
                'multicast or broadcast). conflux rejects addresses in this ' +
                'range; choose another range.',
        );
      }
    } catch (error) {
      // The cast is what rejects a range with host bits set -- `10.31.0.1/24`
      // is the most common way an operator gets one wrong -- and it raises
      // 22P02 rather than returning false. It escaped as a 500 before, which
      // told an operator nothing about the one character they had to change.
      if (pgErrorCode(error) === INVALID_TEXT_REPRESENTATION) {
        throw new BadRequestException(
          `${cidr} is not a valid network. Enter the network address, not a ` +
            'host address within it (for example, 10.31.0.0/24, not 10.31.0.1/24).',
        );
      }

      throw error;
    }
  }

  /** The genesis root this guardian's tree pins, hex: a manifest's `genesis`. */
  async genesis(): Promise<string> {
    return (await this.guardianRow()).genesis;
  }

  /** The guardian's genesis public key hex, or null when no credential is installed yet. */
  async genesisOrNull(): Promise<string | null> {
    const [row] = await this.db
      .select({ genesis: guardian.genesis })
      .from(guardian)
      .limit(1);
    return row?.genesis ?? null;
  }

  async guardianRow(): Promise<{
    genesis: string;
    severedAt: Date | null;
  }> {
    const [row] = await this.db
      .select({ genesis: guardian.genesis, severedAt: guardian.severedAt })
      .from(guardian)
      .limit(1);

    if (!row) {
      throw new ServiceUnavailableException(
        'No realm credential is installed.',
      );
    }

    return row;
  }

  private translate(error: unknown, name: string, cidr: string): Error {
    const code = pgErrorCode(error);

    if (code === UNIQUE_VIOLATION) {
      return new ConflictException(`A realm named "${name}" already exists`);
    }

    if (code === INVALID_TEXT_REPRESENTATION) {
      return new BadRequestException(
        `${cidr} is not a valid network. Enter the network address, not a host ` +
          'address within it.',
      );
    }

    return error as Error;
  }
}

/**
 * The powers a sub-realm may grant its members: all ten.
 *
 * What a delegation leaves out is withheld from the whole subtree, so this is
 * the ceiling on every credential beneath, and every power is in it for one
 * holder: the admin node guardian runs in each realm (see `AdminNodeService`).
 * It orders telemetry from every member on its standing credential, and it is
 * given `block`, `taint`, `subnets`, `policy` or `data` for the length of one
 * operator's action. An order is same-realm only, so the guardian realm's admin
 * node cannot act on a sub-realm's nodes: each realm needs its own, and its own
 * ceiling.
 *
 * The ceiling is not who holds a power. Fleet nodes carry only their
 * commissioned runtime mode bits (`CAPABILITY_PROTECT`, `CAPABILITY_DISCOVERY`,
 * `CAPABILITY_DATA_NODE`, and `CAPABILITY_DEFENSE` when `defense` is enabled —
 * note `anchor` also checks `CAPABILITY_DEFENSE` on active-defense policy RPCs)
 * via `nodeCapabilities`, never realm control powers (`TELEMETRY`, `BLOCK`,
 * `TAINT`, `SUBNETS`, `POLICY`, `DATA`, `ALL`). An admin node
 * holds a power that acts on members or policy for at most ten minutes after an
 * action. The root seed that could sign more is sealed here, as it always was.
 */
export const SUB_REALM_CAPS: Capability[] = [
  Capability.CAPABILITY_TELEMETRY,
  Capability.CAPABILITY_BLOCK,
  Capability.CAPABILITY_TAINT,
  Capability.CAPABILITY_SUBNETS,
  Capability.CAPABILITY_POLICY,
  Capability.CAPABILITY_DATA,
  Capability.CAPABILITY_DEFENSE,
  Capability.CAPABILITY_DISCOVERY,
  Capability.CAPABILITY_PROTECT,
  Capability.CAPABILITY_DATA_NODE,
];

/** Powers a sub-realm delegation may pass: only those granted by the parent chain. */
export function subRealmCaps(grants: Grants): Capability[] {
  return POWERS.filter((power) => grants[power]).map(
    (power) => CAPABILITY[power],
  );
}

/** An admin node's standing credential: renewed daily, so a week is ample. */
export const ADMIN_NODE_DAYS = 7;

/** What an admin node holds between actions: telemetry, when it is granted. */
export function standingPowers(grants: Grants): Power[] {
  return grants.telemetry ? ['telemetry'] : [];
}

/**
 * What no realm's range may overlap, as one Postgres array literal: this
 * network, loopback, link-local, multicast and broadcast, which conflux refuses
 * as no address a host sends from, and the pool anchor translates IPv4 peers in.
 */
const UNUSABLE_RANGES =
  '{0.0.0.0/8,127.0.0.0/8,169.254.0.0/16,224.0.0.0/4,255.255.255.255/32,198.18.0.0/15}';
