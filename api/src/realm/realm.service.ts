import {
  BadRequestException,
  ConflictException,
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
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import type { GuardianConfig } from '../config/guardian.config';
import { credentialWindow } from '../conflux-node/conflux-node.credential';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  nodes,
  observers,
  realms,
  type ObserverRow,
  type RealmRow,
} from '../database/schema';
import type { GuardianCredential } from '../guardian/guardian.credential';
import {
  CAPABILITY,
  POWERS,
  RealmChainVerifier,
  inline,
  toNanos,
  type Grants,
  type Power,
} from './realm.chain';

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

  /** What the guardian realm's chain grants, kept for as long as the chain is. */
  private granted?: { chain: string; grants: Grants };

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
        'This guardian has not been given a realm credential. Put the ' +
          'artifact downloaded from your account at ' +
          'secrets/guardian_credential and run setup.sh.',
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

  /** The root seed, unsealed. The only exit, and it never reaches a response. */
  rootSeed(realm: RealmRow): Buffer {
    return this.sealer.open(realm.rootSeed);
  }

  // --- ingestion -----------------------------------------------------------

  /**
   * Verifies a credential's delegation against the genesis it names, and reads
   * back what the signature says: which realm, and how deep it may delegate.
   *
   * **The `pathLen` is read from a chain that was actually verified, not from
   * `tier`.** The credential may name a tier, and a tier implies a budget — tier1
   * buys 0, tier2 buys 1, tier3 buys 2 — but that is a number in a JSON document
   * this deployment was handed, and it is not the number anchor will enforce. A
   * disagreement is logged loudly: the signature is the one that decides.
   *
   * An expired delegation verifies, as a cut tree. That is a state this realm
   * runs in, not a reason to refuse it.
   */
  async verifyCredential(
    credential: GuardianCredential,
  ): Promise<{ realmId: string; pathLen: number; grants: Grants }> {
    const verified = await this.verifyOwn({
      chain: credential.chain,
      rootSeed: Buffer.from(credential.key, 'hex'),
      genesis: credential.genesis,
      realmId: credential.realmId,
    });

    const expected = credential.tier
      ? TIER_PATH_LEN[credential.tier]
      : undefined;
    if (expected !== undefined && expected !== verified.pathLen) {
      this.logger.warn(
        `The credential names tier ${credential.tier}, which buys a pathLen of ` +
          `${expected}, and the signed delegation carries ${verified.pathLen}. ` +
          'The signature is what anchor enforces; the tier is display only.',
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
    verified: { realmId: string; pathLen: number },
    options: { name: string; cidr: string; createdBy: string },
  ): Promise<RealmRow> {
    const [row] = await tx
      .insert(realms)
      .values({
        parentRealmId: null,
        depth: 0,
        name: options.name,
        description:
          'The realm this guardian was delegated. Its nodes are the genesis tier.',
        realmId: verified.realmId,
        rootPublicKey: credential.pub,
        rootSeed: this.sealer.seal(Buffer.from(credential.key, 'hex')),
        chain: credential.chain,
        notAfter: new Date(credential.notAfter),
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
    verified: { realmId: string; pathLen: number },
  ): Promise<void> {
    const root = await this.root();

    if (
      verified.realmId !== root.realmId ||
      credential.pub.toLowerCase() !== root.rootPublicKey.toLowerCase()
    ) {
      throw new ConflictException(
        `The mounted credential is for realm ${verified.realmId} and this ` +
          `guardian runs ${root.realmId}. A credential for another realm is ` +
          'another tree, and adopting it would orphan every sub-realm and node ' +
          'here. Mount a credential for this realm, or deploy a new guardian.',
      );
    }

    await this.replaceRootChain(
      root,
      credential.chain,
      new Date(credential.notAfter),
      verified.pathLen,
    );
  }

  // --- minting -------------------------------------------------------------

  /**
   * Delegates a sub-realm from the guardian's own root, spending one level.
   *
   * The depth budget is checked against the **parent's** signed `pathLen`, and
   * the child is delegated at one less. A realm delegated at 0 may admit anchors
   * and delegate no further, so a child of it cannot exist — and refusing here
   * with the tier named says more than the refusal anchor gives when asked to
   * sign past the budget (`CanDelegate`).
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
        'This guardian is delegated with pathLen 0, so it may admit anchors and ' +
          'delegate no further — it cannot create a sub-realm. Every node lives ' +
          'in the guardian realm itself on this tier, which means every node can ' +
          'exchange data with every other. Separating them needs a tier that ' +
          'buys a level of delegation.',
      );
    }

    await this.assertUsable(options.cidr);

    const guardianRow = await this.guardianRow();
    const child = await this.anchor.generateRealmRoot();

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
      caps: SUB_REALM_CAPS,
    });

    // Verified before it is stored, against the same genesis every anchor in the
    // tree pins. A delegation this guardian just signed and cannot then verify
    // is one no node beneath it will accept either, and finding that out now
    // costs one signature rather than a fleet that will not come up.
    const verified = await this.verifier.verify({
      chain: Buffer.from(chain),
      rootSeed: child.seed,
      genesis: guardianRow.genesis,
    });

    try {
      // The realm and its admin node arrive together or not at all, so every
      // realm has the node guardian runs telemetry and control through from
      // the moment it exists.
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(realms)
          .values({
            parentRealmId: parent.id,
            depth: parent.depth + 1,
            name: options.name,
            description: options.description,
            realmId: child.realmId,
            rootPublicKey: child.publicKey.toString('hex'),
            rootSeed: this.sealer.seal(child.seed),
            chain: Buffer.from(chain).toString('base64'),
            notAfter,
            pathLen: parent.pathLen - 1,
            cidr: options.cidr,
            createdBy: options.createdBy,
          })
          .returning();

        await this.admitAdminNode(tx, row, verified.grants);

        return row;
      });
    } catch (error) {
      throw this.translate(error, options.name, options.cidr);
    }
  }

  // --- admin nodes -----------------------------------------------------------

  /**
   * Admits a realm's admin node: an identity of its own, sealed; a compartment
   * no member's taints contain, so it exchanges data with nothing; and its
   * standing credential, carrying telemetry when the chain grants it and no
   * power otherwise. `AdminNodeService` runs it from this row.
   *
   * Here rather than in `AdminNodeService` because realms are created here, in
   * a transaction the row joins, and that service already depends on this one.
   */
  async admitAdminNode(
    tx: Pick<Database, 'insert'>,
    realm: RealmRow,
    grants: Grants,
  ): Promise<ObserverRow> {
    const identity = await this.anchor.generateIdentity();
    const taint = `guardian-admin-${randomBytes(16).toString('hex')}`;
    const credential = await this.issueAdminCred(realm, {
      anchorId: identity.id,
      taint,
      powers: standingPowers(grants),
      days: ADMIN_NODE_DAYS,
    });

    const [row] = await tx
      .insert(observers)
      .values({
        realmId: realm.id,
        anchorId: identity.id,
        identitySeed: this.sealer.seal(Buffer.from(identity.identity)),
        taint,
        chain: credential.chain,
        notAfter: credential.notAfter,
      })
      .returning();

    this.logger.log(`Admitted the admin node of ${realm.name}`);

    return row;
  }

  /**
   * Mints an anchor for an operator to act from, in CLI mode: an identity of its
   * own and a credential under the realm's root, in the compartment given and
   * carrying the powers given. Stored nowhere — `RealmControlService` hands it
   * over once, as a control manifest.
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
    const credential = await this.issueAdminCred(realm, {
      ...options,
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
   */
  async issueAdminCred(
    realm: RealmRow,
    options: { anchorId: string; taint: string; powers: Power[]; days: number },
  ): Promise<{ chain: string; issuedAt: Date; notAfter: Date }> {
    const window = credentialWindow({ realm, days: options.days });

    const { chain } = await this.anchor.issueAnchorCred({
      root: inline(this.rootSeed(realm)),
      rootPassphrase: undefined,
      parentChain: Buffer.from(realm.chain, 'base64'),
      member: options.anchorId,
      notBeforeUnixNanos: window.notBefore,
      notAfterUnixNanos: window.notAfter,
      caps: options.powers.map((power) => CAPABILITY[power]),
      taints: [options.taint],
    });

    return {
      chain: Buffer.from(chain).toString('base64'),
      issuedAt: new Date(Number(window.notBefore / 1_000_000n)),
      notAfter: new Date(window.notAfterIso),
    };
  }

  // --- renewal -------------------------------------------------------------

  /**
   * What the guardian realm's own chain grants: which powers the delegation
   * from above passes down, without which no credential this guardian issues
   * can carry them — its admin nodes' included. Traveller delegates every
   * power; a credential handed over for an offline deployment carries whatever
   * its minter chose.
   *
   * Verified once per chain and kept: a verification is a signature, and the
   * answer changes only when the chain does.
   */
  async grants(): Promise<Grants> {
    const root = await this.root();
    if (this.granted?.chain === root.chain) return this.granted.grants;

    const guardianRow = await this.guardianRow();
    const verified = await this.verifier.verify({
      chain: Buffer.from(root.chain, 'base64'),
      rootSeed: this.rootSeed(root),
      genesis: guardianRow.genesis,
    });
    this.granted = { chain: root.chain, grants: verified.grants };

    return verified.grants;
  }

  /**
   * Re-signs every sub-realm delegation once any of them grants less than it
   * could.
   *
   * Sub-realms were delegated with telemetry alone until admin nodes needed
   * the powers that act on members, and a delegation stored before that
   * withholds them from its whole subtree until it is replaced. "Could" is
   * what the guardian realm's own chain grants: a power withheld above is
   * withheld below whatever this signs, and asking for it would re-sign every
   * sub-realm at every boot. Same roots, same pathLen, a fresh window: the
   * realm and everything in it are untouched, and its nodes pick the new chain
   * up at their next renewal like any other. Returns how many were re-signed.
   */
  async grantPowersToSubRealms(): Promise<number> {
    const above = await this.grants();
    const wanted = POWERS.filter(
      (power) => above[power] && SUB_REALM_CAPS.includes(CAPABILITY[power]),
    );

    const guardianRow = await this.guardianRow();
    const children = (await this.findAll('active')).filter(
      (realm) => realm.parentRealmId !== null,
    );

    for (const child of children) {
      const verified = await this.verifier.verify({
        chain: Buffer.from(child.chain, 'base64'),
        rootSeed: this.rootSeed(child),
        genesis: guardianRow.genesis,
      });
      const missing = wanted.filter((power) => !verified.grants[power]);
      if (missing.length === 0) continue;

      this.logger.log(
        `Sub-realm ${child.name} was delegated without ${missing.join(', ')}; ` +
          're-signing every sub-realm delegation with it.',
      );

      return this.renewDelegations({ all: true });
    }

    return 0;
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
    const parent = await this.root();
    const guardianRow = await this.guardianRow();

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
          'Each keeps the delegation it holds until that lapses. A credential ' +
          'that buys a level of delegation again is what renews them.',
      );

      return 0;
    }

    let renewed = 0;

    for (const child of children) {
      // `all` for the case where nothing is due but every chain is stale
      // anyway: the guardian's own delegation was just replaced, and each
      // sub-realm's stored chain still embeds the link it replaced.
      if (!options.all && child.notAfter > due) continue;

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
        root: inline(this.rootSeed(parent)),
        rootPassphrase: undefined,
        parentChain: Buffer.from(parent.chain, 'base64'),
        subjectPublicKey: Buffer.from(child.rootPublicKey, 'hex'),
        pathLen,
        notBeforeUnixNanos: toNanos(now),
        notAfterUnixNanos: toNanos(notAfter),
        caps: SUB_REALM_CAPS,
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
          updatedAt: new Date(),
        })
        .where(eq(realms.id, child.id));

      renewed += 1;
      this.logger.log(
        `Renewed the delegation for sub-realm ${child.name} until ${notAfter.toISOString()}`,
      );
    }

    return renewed;
  }

  /**
   * Replaces the guardian realm's own chain with a freshly delegated one, after
   * the one outbound renewal succeeds. Returns whether anything changed.
   *
   * **Verified as an ingested credential is**, against the genesis this tree
   * pins and with the root key held here: the chain must end in this realm, and
   * the `pathLen` is read back from the signature. A renewal answered with
   * somebody else's chain, or a narrower delegation after a downgrade, is
   * caught here rather than discovered by the fleet.
   *
   * An answer carrying the chain already held changes nothing and re-signs
   * nothing, which is the ordinary answer to a renewal asked for early.
   */
  async adoptRenewedChain(chain: string, notAfter: Date): Promise<boolean> {
    const root = await this.root();
    if (chain === root.chain) return false;

    const guardianRow = await this.guardianRow();
    const verified = await this.verifyOwn({
      chain,
      rootSeed: this.rootSeed(root),
      genesis: guardianRow.genesis,
      realmId: root.realmId,
    });

    await this.replaceRootChain(root, chain, notAfter, verified.pathLen);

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
  ): Promise<void> {
    if (pathLen < root.pathLen) {
      this.logger.warn(
        `The new delegation carries pathLen ${pathLen}, down from ${root.pathLen}.`,
      );
    }

    await this.db
      .update(realms)
      .set({ chain, notAfter, pathLen, updatedAt: new Date() })
      .where(eq(realms.id, root.id));

    await this.renewDelegations({ all: true });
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
  }): Promise<{ realmId: string; pathLen: number; grants: Grants }> {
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
        `The credential says it is for realm ${options.realmId} and its chain ` +
          `admits ${realmId}. Those are different realms, so the document and ` +
          'the signature disagree.',
      );
    }

    return { realmId, pathLen: verified.pathLen, grants: verified.grants };
  }

  /** Renaming. The range is not editable: nodes already hold addresses from it. */
  async rename(
    id: string,
    changes: { name?: string; description?: string },
  ): Promise<RealmRow> {
    const realm = await this.findActive(id);

    const [row] = await this.db
      .update(realms)
      .set({
        name: changes.name ?? realm.name,
        description: changes.description ?? realm.description,
        updatedAt: new Date(),
      })
      .where(eq(realms.id, id))
      .returning();

    return row;
  }

  // --- archiving -----------------------------------------------------------

  async archive(id: string): Promise<RealmRow> {
    const realm = await this.findOne(id);

    if (realm.parentRealmId === null) {
      throw new ConflictException(
        'The guardian realm cannot be archived. It is the realm this deployment ' +
          'was delegated; withdrawing it would leave every sub-realm beneath a ' +
          'realm that no longer exists.',
      );
    }

    if (realm.status === 'archived') {
      throw new ConflictException('Realm is already archived');
    }

    const [{ count }] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(nodes)
      .where(and(eq(nodes.realmId, id), eq(nodes.status, 'active')));

    if (count > 0) {
      throw new ConflictException(
        `Realm has ${count} active node(s). Revoke them first — archiving would ` +
          'leave machines holding credentials for a realm nothing renews.',
      );
    }

    const now = new Date();
    const [row] = await this.db
      .update(realms)
      .set({ status: 'archived', archivedAt: now, updatedAt: now })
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
          `${cidr} needs at least two host addresses: an IPv4 /30 or larger.`,
        );
      }
      if (row.reserved) {
        throw new BadRequestException(
          row.reserved === '198.18.0.0/15'
            ? `${cidr} overlaps 198.18.0.0/15, where anchor answers the IPv4 ` +
                'peers it translates for. conflux refuses an address there, ' +
                'so choose another range.'
            : `${cidr} overlaps ${row.reserved}, which holds no address a ` +
                'machine sends from (this network, loopback, link-local, ' +
                'multicast or broadcast). conflux refuses one there, so ' +
                'choose another range.',
        );
      }
    } catch (error) {
      // The cast is what rejects a range with host bits set -- `10.31.0.1/24`
      // is the most common way an operator gets one wrong -- and it raises
      // 22P02 rather than returning false. It escaped as a 500 before, which
      // told an operator nothing about the one character they had to change.
      if (pgErrorCode(error) === INVALID_TEXT_REPRESENTATION) {
        throw new BadRequestException(
          `${cidr} is not a valid network. Give the network address rather than ` +
            'a host inside it -- 10.31.0.0/24 rather than 10.31.0.1/24.',
        );
      }

      throw error;
    }
  }

  /** The genesis root this guardian's tree pins, hex: a manifest's `genesis`. */
  async genesis(): Promise<string> {
    return (await this.guardianRow()).genesis;
  }

  private async guardianRow(): Promise<{ genesis: string }> {
    const result = await this.db.execute<{ genesis: string }>(
      sql`SELECT genesis FROM guardian LIMIT 1`,
    );

    const row = result.rows?.[0];
    if (!row) {
      throw new ServiceUnavailableException(
        'This guardian has not been given a realm credential.',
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
        `${cidr} is not a valid network. Give the network address rather than a ` +
          'host inside it.',
      );
    }

    return error as Error;
  }
}

/**
 * What each tier's delegation *should* carry, for corroboration only.
 *
 * Reproduced here rather than imported, because it lives in a repository this
 * one does not depend on and a shared constant across a network boundary is a
 * coupling that pretends to be a guarantee. Nothing is enforced from it — the
 * signed `pathLen` is — and a mismatch is a warning naming both numbers.
 */
const TIER_PATH_LEN: Record<string, number> = {
  tier0: 0,
  tier1: 0,
  tier2: 1,
  tier3: 2,
};

/**
 * The powers a sub-realm may grant its members: all four.
 *
 * What a delegation leaves out is withheld from the whole subtree, so this is
 * the ceiling on every credential beneath, and every power is in it for one
 * holder: the admin node guardian runs in each realm (see `AdminNodeService`).
 * It orders telemetry from every member on its standing credential, and it is
 * given `block`, `taint` or `subnets` for the length of one operator's action.
 * An order is same-realm only, so the guardian realm's admin node cannot act
 * on a sub-realm's nodes: each realm needs its own, and its own ceiling.
 *
 * The ceiling is not who holds a power. Nodes are still issued with none (see
 * `issueNodeCredential`), and an admin node holds a power that acts on members
 * for at most ten minutes after an action. The root seed that could sign more
 * is sealed here, as it always was.
 */
const SUB_REALM_CAPS: Capability[] = [
  Capability.CAPABILITY_TELEMETRY,
  Capability.CAPABILITY_BLOCK,
  Capability.CAPABILITY_TAINT,
  Capability.CAPABILITY_SUBNETS,
];

/** An admin node's standing credential: renewed daily, so a week is ample. */
export const ADMIN_NODE_DAYS = 7;

/** What an admin node holds between actions: telemetry, when it is granted. */
export function standingPowers(grants: Grants): Power[] {
  return grants.telemetry ? ['telemetry'] : [];
}

const UNIQUE_VIOLATION = '23505';
const INVALID_TEXT_REPRESENTATION = '22P02';

/**
 * What no realm's range may overlap, as one Postgres array literal: this
 * network, loopback, link-local, multicast and broadcast, which conflux refuses
 * as no address a host sends from, and the pool anchor translates IPv4 peers in.
 */
const UNUSABLE_RANGES =
  '{0.0.0.0/8,127.0.0.0/8,169.254.0.0/16,224.0.0.0/4,255.255.255.255/32,198.18.0.0/15}';

function pgErrorCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };

  return e?.code ?? e?.cause?.code;
}
