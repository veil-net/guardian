import {
  ConflictException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { and, count, eq, gt } from 'drizzle-orm';

import { backoff } from '../common/backoff';
import { Turns } from '../common/turns';
import type { GuardianConfig } from '../config/guardian.config';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { guardian, nodes, realms, type GuardianRow } from '../database/schema';
import type { Grants } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import {
  parseGuardianCredential,
  type GuardianCredential,
} from './guardian.credential';

/**
 * The key that names the guardian row where its values are sealed
 * (`sealedAt`): it is the one row of its table, so its table names it.
 */
const GUARDIAN_ROW = 'guardian';

/**
 * How this guardian's one relationship upward stands.
 *
 *  - `online`: it holds a renewal pair, and the last attempt (if any) worked.
 *  - `offline`: its credential carries no renewal pair. A deployment with no
 *    egress is a supported mode, so this is a state, never an error.
 *  - `failed`: the last attempt did not work. Nothing on this side stops.
 */
export type RenewalState = 'online' | 'offline' | 'failed';

/**
 * Why the mounted credential was refused, or could not be checked, in the
 * words the log gives, and when.
 */
export interface CredentialRefusal {
  message: string;
  at: string;
}

/**
 * Customer-usable subtree quotas for this guardian. `maxNodes` subtracts
 * Traveller's guardian-admin node allowance (`1 + maxRealms`) when the signed
 * limit is finite so operators see commissioned-node capacity (`0` = unlimited).
 */
export interface GuardianQuotas {
  maxNodes: number;
  maxRealms: number;
  nodesUnlimited: boolean;
  realmsUnlimited: boolean;
  activeNodes: number;
  activeSubRealms: number;
}

/**
 * Converts a signed `maxNodes` chain limit into customer-usable node capacity.
 * Note: Traveller issues `maxNodes > 0` paired with a finite `maxRealms` so
 * each sub-realm's admin node overhead is budgeted up front (`rawMaxNodes - 1 - maxRealms`).
 */
export function usableNodeQuota(
  rawMaxNodes: number,
  rawMaxRealms: number,
): number {
  if (rawMaxNodes <= 0) return 0;
  return Math.max(0, rawMaxNodes - 1 - Math.max(0, rawMaxRealms));
}

/** What the operator-facing status route returns. Sealed values are absent. */
export interface GuardianStatus {
  adopted: boolean;
  /**
   * The windows this guardian signs with, from its configuration and whether
   * or not a credential is adopted, so the console measures by them rather
   * than by numbers of its own: a node credential's lifetime
   * (`GUARDIAN_NODE_CREDENTIAL_DAYS`), a sub-realm delegation's
   * (`GUARDIAN_DELEGATION_DAYS`), and how long before its end a delegation --
   * this guardian's own or a sub-realm's -- is renewed
   * (`GUARDIAN_RENEWAL_LEAD_DAYS`).
   */
  nodeCredentialDays: number;
  delegationDays: number;
  renewalLeadDays: number;
  /** How many days the flow store keeps a record (`GUARDIAN_RECORD_RETENTION_DAYS`). */
  recordRetentionDays: number;
  /**
   * The mounted credential this boot refused, and why: one that does not
   * parse or verify, or another realm's. A refused first credential leaves
   * nothing adopted; a refused re-adoption leaves the realm already held
   * running. Null when the mounted one was adopted, was the one held, or there
   * is none, and while the signer does not answer: that refuses nothing.
   */
  credentialRefused: CredentialRefusal | null;
  /**
   * The mounted credential the signer has not answered for yet, since when,
   * and its last answer: restarting, or slow. It is read again at the
   * daemon's backoff until the signer answers, and is then adopted or
   * refused. Null once it has been, or when none is mounted.
   */
  credentialUnchecked: CredentialRefusal | null;
  guardianId?: string | null;
  guardianName?: string;
  realmId?: string;
  genesis?: string;
  parent?: string;
  /** How many further levels this guardian may delegate. 0 means no sub-realms. */
  pathLen?: number;
  notAfter?: string;
  severedAt?: string | null;
  renewal?: RenewalState;
  /**
   * Whether this realm is cut from the genesis tree: its delegation has passed
   * `notAfter`, or the link above it was severed. Existing nodes keep working
   * inside the cut subtree; new issuance and renewals beneath the lapsed link
   * are refused until a fresh credential is adopted.
   */
  cut?: boolean;
  lastRenewalAt?: string | null;
  lastRenewalError?: string | null;
  issuedAt?: string;
  /**
   * Where operators block, move and route nodes: through the console, or with
   * the CLI (`GUARDIAN_CONSOLE_CONTROL`).
   */
  control?: 'console' | 'cli';
  /**
   * Which powers this guardian's own delegation grants, and so which any
   * credential it issues can carry. Null when the chain could not be read just
   * now — the signer is restarting — rather than a status route that fails.
   */
  powers?: Grants | null;
  /** Customer-usable subtree limits and live usage counts. */
  quotas?: GuardianQuotas | null;
}

/** What one renewal attempt came to, for the scheduler to pace the next. */
export interface RenewalOutcome {
  renewed: boolean;
  reason?: string;
  /**
   * Whether trying again soon could help: a network failure, a timeout, a 409,
   * a 429 or a 5xx. A 4xx otherwise is a refusal or a misconfiguration that the
   * next attempt meets again.
   */
  retryable?: boolean;
  /** From a 429's `Retry-After`, in milliseconds. */
  retryAfterMs?: number;
}

/**
 * This deployment's one relationship with whoever delegated its realm.
 *
 * Two jobs, and the boundary between them is the product:
 *
 *  - **Ingestion.** One base64 artifact, mounted at boot, from which this
 *    guardian gets a realm root it holds the private half of. After that it
 *    mints its own sub-realms and its own node credentials with its own key, and
 *    nothing about that path touches the network. A fresh credential for the
 *    same realm — renewed or re-issued — is adopted the same way at the next
 *    boot, leaving sub-realms, nodes and the telemetry secret alone.
 *  - **Delegation renewal.** The one outbound call this deployment makes, and
 *    only when the credential carries a renewal pair. It keeps the link to the
 *    tree above alive, and **existing nodes keep running through a failure
 *    here.** A lapse cuts this subtree off from the issuer's bootstrap, relays
 *    and outside peers, and freezes new issuance and renewal beneath the lapsed
 *    link until a fresh delegation is adopted.
 */
@Injectable()
export class GuardianService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(GuardianService.name);

  /** Memoised: see `ready`. */
  private booted?: Promise<void>;

  /** The mounted credential this boot refused, if it refused one: see `status`. */
  private refused: CredentialRefusal | null = null;

  /** The mounted credential the signer has not answered for yet: see `status`. */
  private unchecked: CredentialRefusal | null = null;
  /** The next reading of a credential the signer did not answer for. */
  private recheck?: NodeJS.Timeout;
  private stopped = false;
  /**
   * The readings of the mounted credential and the scheduler's ticks, one at a
   * time: a reading may replace the root chain the tick renews from, and a
   * tick reads the renewal pair a reading may replace (`exclusively`).
   */
  private readonly turns = new Turns();
  /** Settles `settled`; set before it, as class fields are set in order. */
  private settle!: () => void;
  private readonly verdict = new Promise<void>(
    (resolve) => (this.settle = resolve),
  );

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realms: RealmService,
    private readonly sealer: SealService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): Promise<void> {
    return this.ready();
  }

  /**
   * Stops pending rechecks and waits for any in-flight reading or scheduler
   * turn to settle before `DatabaseModule.onApplicationShutdown()` drains the
   * pool. A reading under way exits before touching the database once stopped.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.recheck);
    this.recheck = undefined;
    await this.turns.idle();
  }

  /**
   * Settles once the mounted credential has been ingested, adopted or refused,
   * or the signer has not answered for it (it is then read again on its own,
   * and the scheduler asks again soon: `checking`).
   *
   * Idempotent, and what the scheduler waits on before its first tick: Nest
   * runs one module's bootstrap hooks side by side, so a tick that did not wait
   * would find no realm on a first boot and sleep six hours before renewing.
   */
  ready(): Promise<void> {
    return (this.booted ??= this.adoptMounted());
  }

  /**
   * Ingests the mounted credential, or adopts it over the one held when it is a
   * fresher credential for the same realm.
   *
   * At bootstrap rather than on a route, because the artifact arrives as a
   * mounted file rather than as a request — the deployer puts it in
   * `./secrets/`, setup.sh validates it, and compose mounts it. There is no
   * operator-facing upload, deliberately: the root seed would then cross a
   * session, a log and a request body on its way in.
   */
  private async adoptMounted(): Promise<void> {
    const raw = this.config.get<GuardianConfig['credential']>(
      'guardian.credential',
    );

    if (!raw) {
      this.logger.warn(
        'No realm credential is mounted. The API is up and Keycloak will ' +
          'authenticate, but nothing can be minted or renewed until one is ' +
          'ingested: put it at secrets/guardian_credential, run setup.sh, ' +
          'and restart the API.',
      );
      this.settle();

      return;
    }

    await this.turns.run(() => this.checkMounted(raw, 1));
  }

  /**
   * Settles once the mounted credential has its verdict -- adopted or refused,
   * or none is mounted -- which `ready` does not wait for when the signer has
   * not answered: what needs the realm and may wait for it, as the pin's proof.
   */
  settled(): Promise<void> {
    return this.verdict;
  }

  /** Whether a mounted credential is still to be read to a verdict: see `credentialUnchecked`. */
  get checking(): boolean {
    return this.unchecked !== null;
  }

  /**
   * Runs `work` once no reading of the mounted credential is under way, and
   * holds the next reading until it ends: the scheduler's tick, which renews
   * the chain and uses the renewal pair a reading may replace.
   */
  exclusively<T>(work: () => Promise<T>): Promise<T> {
    return this.turns.run(work);
  }

  /**
   * One reading of the mounted credential: adopted, or refused for a fault of
   * its own. Never throws, since a later reading runs on a timer.
   *
   * A signer restarting or slow to answer says nothing about the credential,
   * which the console would have the operator replace: it is read again at the
   * daemon's own backoff until the signer answers (`credentialUnchecked`).
   * Ingesting and re-adopting verify before they write, so a reading the
   * signer did not answer wrote nothing. Run in turn with the scheduler's ticks
   * (`exclusively`); once the API is stopping, it reads nothing, and a failure
   * then is the database going, not the credential.
   */
  private async checkMounted(raw: string, attempt: number): Promise<void> {
    if (this.stopped) return;
    try {
      const credential = parseGuardianCredential(
        raw,
        'The mounted realm credential',
      );

      if (await this.realms.adopted()) {
        if (this.stopped) return;
        await this.readopt(credential);
      } else {
        if (this.stopped) return;
        await this.ingest(credential);
      }
      if (this.stopped) return;
      this.unchecked = null;
      this.settle();
    } catch (error) {
      // Logged rather than thrown. A bad credential is a deployment that an
      // operator has to look at, and a process that exits on boot gives them a
      // container restarting every five seconds instead of a UI that says what
      // is wrong -- the status route answers it (`credentialRefused`). A
      // refused re-adoption leaves the realm already held running.
      if (this.stopped) return;
      const message = (error as Error).message;
      if (signerUnanswered(error)) {
        if (!this.unchecked) {
          this.logger.error(
            `The mounted realm credential could not be checked: ${message}. ` +
              'Nothing is refused; it is read again until the signer answers.',
          );
        }
        this.unchecked = {
          message,
          at: this.unchecked?.at ?? new Date().toISOString(),
        };
        this.recheck = setTimeout(
          () => void this.turns.run(() => this.checkMounted(raw, attempt + 1)),
          backoff(attempt),
        );
        this.recheck.unref();
        return;
      }
      this.unchecked = null;
      this.refused = { message, at: new Date().toISOString() };
      this.logger.error(`The mounted realm credential was refused: ${message}`);
      this.settle();
    }
  }

  /**
   * Writes the credential, the realm it delegated, and the one secret that can
   * only ever be generated once.
   *
   * Verified first, then written in one transaction. The telemetry secret and
   * the realm row arrive together or not at all, and nothing is written for a
   * credential whose chain does not verify — a guardian row with no realm would
   * refuse every later ingestion on the single-row rule.
   */
  async ingest(credential: GuardianCredential): Promise<GuardianRow | null> {
    const verified = await this.realms.verifyCredential(credential);
    if (this.stopped) return null;

    // Generated here, once, and never again: the single-row rule on this table
    // is what makes "once" a fact the database holds rather than a comment.
    const telemetrySecret = randomBytes(32).toString('hex');
    const name =
      credential.guardianName ?? `Realm ${verified.realmId.slice(5, 13)}`;

    // The guardian realm's admin node -- telemetry from the genesis tier, and
    // control over it -- signed before the transaction, which then makes no
    // signer call.
    const adminNode = await this.realms.prepareAdminNode(
      {
        chain: credential.chain,
        notAfter: verified.notAfter,
        parentRealmId: null,
        realmId: verified.realmId,
        rootSeed: this.sealer.seal(
          Buffer.from(credential.key, 'hex'),
          sealedAt(realms.rootSeed, verified.realmId),
        ),
      },
      verified.grants,
    );
    if (this.stopped) return null;

    const { row, realm } = await this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(guardian)
        .values({
          ...this.fromCredential(credential),
          guardianName: name,
          telemetrySecret: this.sealer.seal(
            Buffer.from(telemetrySecret, 'utf8'),
            sealedAt(guardian.telemetrySecret, GUARDIAN_ROW),
          ),
        })
        .returning();

      const root = await this.realms.insertRoot(tx, credential, verified, {
        name,
        // Every node this guardian commissions in its own realm gets an address
        // out of this. It is the genesis tier, which is small by nature — a /24
        // is 254 machines that are all publicly reachable.
        cidr: '10.0.0.0/24',
        createdBy: 'setup.sh',
      });

      // With the realm, as every sub-realm's is.
      await this.realms.insertAdminNode(tx, root, adminNode);

      return { row: inserted, realm: root };
    });

    this.logger.log(
      `Ingested the realm credential for ${name}: realm ${realm.realmId}, ` +
        `pathLen ${realm.pathLen}, delegation until ${realm.notAfter.toISOString()}, ` +
        `renewal ${credential.renewal ? 'online' : 'offline'}`,
    );
    this.warnIfCut(credential);

    return row;
  }

  /**
   * Adopts a fresh credential for the realm already held.
   *
   * **Fresh means issued later than the one last adopted.** The mounted file is
   * read at every boot, and after an online renewal it is still the file
   * adopted at setup: adopting it again would put an older chain back. A
   * re-issued credential carries a later `issuedAt`, and is adopted whole even
   * when an online renewal has since given a later chain, because mounting it is
   * an operator's decision — going offline, for one: chain, renewal pair and
   * bootstrap, while the root seed, the telemetry secret, every sub-realm and
   * every node stay as they are. One for
   * another realm is refused, and the realm already held goes on running.
   */
  async readopt(credential: GuardianCredential): Promise<boolean> {
    const held = await this.row();

    // Another realm's is refused whenever it was issued, before freshness is
    // asked: one older than the held one would otherwise be passed over
    // without a word, rather than named for what it is.
    const root = await this.realms.refuseAnotherRealm(credential);

    if (new Date(credential.issuedAt) <= held.issuedAt) {
      this.logger.log(
        'The mounted realm credential is the one already adopted, or older',
      );

      return false;
    }

    const verified = await this.realms.verifyCredential(credential);
    if (this.stopped) return false;
    await this.realms.readopt(credential, verified, root, async (tx) => {
      await tx
        .update(guardian)
        .set({
          ...this.fromCredential(credential),
          guardianName: credential.guardianName ?? held.guardianName,
          lastRenewalError: null,
        })
        .where(eq(guardian.id, held.id));
    });

    this.logger.log(
      `Adopted a fresh realm credential for ${verified.realmId}: delegation ` +
        `until ${credential.notAfter}, renewal ${credential.renewal ? 'online' : 'offline'}. ` +
        'Sub-realms, nodes and the telemetry secret are unchanged.',
    );
    this.warnIfCut(credential);

    return true;
  }

  /** The columns a credential decides, for both ingestion and re-adoption. */
  private fromCredential(credential: GuardianCredential) {
    return {
      guardianId: credential.guardianId,
      genesis: credential.genesis,
      parent: credential.parent,
      severedAt: credential.severedAt ? new Date(credential.severedAt) : null,
      renewalUrl: credential.renewal?.url ?? null,
      renewalToken: credential.renewal
        ? this.sealer.seal(
            Buffer.from(credential.renewal.token, 'utf8'),
            sealedAt(guardian.renewalToken, GUARDIAN_ROW),
          )
        : null,
      bootstrap: credential.bootstrap,
      fallbackPeers: credential.fallbackPeers,
      issuedAt: new Date(credential.issuedAt),
    };
  }

  /**
   * Warns when a realm's delegation is expired or severed: existing anchors
   * keep communicating in their cut subtree, while new issuance and renewal
   * beneath the lapsed link pause until a fresh delegation is adopted. (Fresh
   * adoption itself requires a live delegation because `anchord` refuses
   * signing the verification probe beneath an expired one.)
   */
  private warnIfCut(credential: GuardianCredential): void {
    const now = Date.now();
    const lapsed = Date.parse(credential.notAfter) <= now;
    const severed =
      credential.severedAt !== null && Date.parse(credential.severedAt) <= now;

    if (lapsed || severed) {
      this.logger.warn(
        `This realm's delegation ${lapsed ? `expired at ${credential.notAfter}` : `was severed at ${credential.severedAt}`}, ` +
          'so it is cut from the genesis tree: existing nodes keep exchanging ' +
          'data within their sub-realms and revocation and in-band telemetry continue ' +
          '(while OTLP export pauses until renewed), ' +
          'while new commissioning, delegation and credential renewal beneath ' +
          'the expired link pause and the link above (bootstrap, relays, ' +
          'external peers) is lost. A fresh credential rejoins it and resumes ' +
          'issuance without re-commissioning existing nodes.',
      );
    }
  }

  // --- reading -------------------------------------------------------------

  async row(): Promise<GuardianRow> {
    const [found] = await this.db.select().from(guardian).limit(1);

    if (!found) {
      throw new ServiceUnavailableException(
        'No realm credential is installed. Save it to ' +
          'secrets/guardian_credential and run setup.sh.',
      );
    }

    return found;
  }

  /**
   * The status an operator reads, **derived by omission**.
   *
   * Every field is named. Nothing is spread out of a row, so a column added
   * later — another sealed secret, say — is absent from this by default rather
   * than leaked by default.
   */
  async status(): Promise<GuardianStatus> {
    const [[found], realm] = await Promise.all([
      this.db
        .select({
          guardianId: guardian.guardianId,
          guardianName: guardian.guardianName,
          genesis: guardian.genesis,
          parent: guardian.parent,
          severedAt: guardian.severedAt,
          renewalUrl: guardian.renewalUrl,
          lastRenewalAt: guardian.lastRenewalAt,
          lastRenewalError: guardian.lastRenewalError,
          issuedAt: guardian.issuedAt,
        })
        .from(guardian)
        .limit(1),
      // No root yet is "not adopted"; a database that cannot be read is an
      // error, not the first-boot screen.
      this.realms.root().catch((error: unknown) => {
        if (error instanceof ServiceUnavailableException) return null;
        throw error;
      }),
    ]);
    // Said adopted or not: the windows it signs with, and a refused or
    // unchecked credential.
    const always = {
      nodeCredentialDays: this.config.getOrThrow<
        GuardianConfig['nodeCredentialDays']
      >('guardian.nodeCredentialDays'),
      delegationDays: this.config.getOrThrow<GuardianConfig['delegationDays']>(
        'guardian.delegationDays',
      ),
      renewalLeadDays: this.config.getOrThrow<
        GuardianConfig['renewalLeadDays']
      >('guardian.renewalLeadDays'),
      recordRetentionDays: this.config.getOrThrow<
        GuardianConfig['recordRetentionDays']
      >('guardian.recordRetentionDays'),
      credentialRefused: this.refused,
      credentialUnchecked: this.unchecked,
    };
    if (!found || !realm) return { adopted: false, ...always };

    const now = new Date();
    const [chain, [nodeCount], [subRealmCount]] = await Promise.all([
      // Verified once per chain and kept (`RealmService.chainInfo`), so this is a
      // signature at the first status after a boot or a renewal, and none after.
      this.realms.chainInfo(realm).catch(() => null),
      this.db
        .select({ n: count() })
        .from(nodes)
        .where(and(eq(nodes.status, 'active'), eq(nodes.observer, false))),
      this.db
        .select({ n: count() })
        .from(realms)
        .where(and(eq(realms.status, 'active'), gt(realms.depth, 0))),
    ]);

    const quotas: GuardianQuotas | null = chain
      ? {
          maxNodes: usableNodeQuota(chain.maxNodes, chain.maxRealms),
          maxRealms: chain.maxRealms,
          nodesUnlimited: chain.maxNodes <= 0,
          realmsUnlimited: chain.maxRealms <= 0,
          activeNodes: Number(nodeCount?.n ?? 0),
          activeSubRealms: Number(subRealmCount?.n ?? 0),
        }
      : null;

    return {
      adopted: true,
      ...always,
      guardianId: found.guardianId,
      guardianName: found.guardianName,
      realmId: realm.realmId,
      genesis: found.genesis,
      parent: found.parent,
      pathLen: realm.pathLen,
      notAfter: realm.notAfter.toISOString(),
      severedAt: found.severedAt?.toISOString() ?? null,
      renewal: !found.renewalUrl
        ? 'offline'
        : found.lastRenewalError
          ? 'failed'
          : 'online',
      cut:
        realm.notAfter <= now ||
        (found.severedAt !== null && found.severedAt <= now),
      lastRenewalAt: found.lastRenewalAt?.toISOString() ?? null,
      lastRenewalError: found.lastRenewalError,
      issuedAt: found.issuedAt.toISOString(),
      control: this.config.getOrThrow<GuardianConfig['consoleControl']>(
        'guardian.consoleControl',
      )
        ? 'console'
        : 'cli',
      powers: chain?.grants ?? null,
      quotas,
    };
  }

  /**
   * Triggers an immediate delegation renewal so admins can pick up updated
   * capabilities and quotas right after changing their subscription.
   */
  async renewNow(): Promise<GuardianStatus> {
    const outcome = await this.turns.run(() => this.renewDelegation());
    if (!outcome.renewed) {
      if (outcome.reason === 'offline') {
        throw new ConflictException(
          'Offline deployment: replace secrets/guardian_credential and restart the API.',
        );
      }
      throw new ServiceUnavailableException(
        outcome.reason ?? 'Could not acquire updated credentials.',
      );
    }
    return this.status();
  }

  // --- the one outbound call ----------------------------------------------

  /**
   * Asks for a fresh delegation, and records what happened either way.
   *
   * `POST <renewalUrl>` with `Authorization: Bearer <renewalToken>` and no body,
   * answered with `{chain, link, notAfter, severedAt, bootstrap, fallbackPeers}`
   * (traveller's
   * `GuardianDelegationResponseSchema`). The `chain` is verified exactly as an
   * ingested one is before it replaces the one held, and `bootstrap` replaces
   * the issuer's list. `link` — the renewed edge on its own, for installing on
   * one running anchor so it spreads by gossip — is **deliberately ignored**:
   * the signing daemon hosts no anchor, and the guardian realm's admin node,
   * whose standing credential is the fresh chain and a leaf, is re-signed at
   * its next round once the root chain changes (`AdminNodeService.reconcile`),
   * so anchor takes the fresher link from it at once. A sub-realm's stored
   * chain is re-signed from the fresh one too, so each node leaves its next
   * renewal with the fresher link inside its new chain.
   *
   * Bounded every way the threat model asks: thirty seconds, a 1 MiB answer,
   * TLS verified by Node, and no redirect followed — the bearer goes to the
   * host the credential named and nowhere else.
   *
   * **Never throws to a caller that matters.** The scheduler logs and records;
   * issuance and node renewal do not consult this at all. With no renewal pair
   * it calls nothing and reports offline.
   */
  async renewDelegation(
    timeoutMs = RENEWAL_TIMEOUT_MS,
  ): Promise<RenewalOutcome> {
    const row = await this.row();

    if (!row.renewalUrl || !row.renewalToken) {
      return { renewed: false, reason: 'offline' };
    }

    let response: Response;
    try {
      response = await fetch(row.renewalUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.sealer
            .open(
              row.renewalToken,
              sealedAt(guardian.renewalToken, GUARDIAN_ROW),
            )
            .toString('utf8')}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return this.recordFailure(row.id, describe(error), true);
    }

    let text: string;
    try {
      text = await readCapped(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      return this.recordFailure(row.id, describe(error), true);
    }

    if (!response.ok) {
      // A 403 is every refusal the issuer makes — suspended, downgraded,
      // deleted, wrong token — answered identically on purpose, so the text is
      // all there is.
      const retryable =
        response.status === 409 ||
        response.status === 429 ||
        response.status >= 500;
      const retryAfter = Number(response.headers.get('retry-after'));

      return this.recordFailure(
        row.id,
        `${response.status} from ${row.renewalUrl}: ${text.slice(0, 512)}`,
        retryable,
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : undefined,
      );
    }

    const renewal = parseRenewal(text);
    if (typeof renewal === 'string') {
      return this.recordFailure(row.id, renewal, false);
    }

    const now = new Date();
    try {
      // Adopted and recorded in one transaction so a crash or DB failure never
      // leaves realms.notAfter renewed while guardian.severedAt / bootstrap lag.
      await this.realms.adoptRenewedChain(
        renewal.chain,
        renewal.notAfter,
        renewal.severedAt,
        async (tx) => {
          await tx
            .update(guardian)
            .set({
              severedAt: renewal.severedAt,
              // An answer naming no list leaves the one held, rather than none.
              ...(renewal.bootstrap && { bootstrap: renewal.bootstrap }),
              ...(renewal.fallbackPeers !== undefined && {
                fallbackPeers: renewal.fallbackPeers,
              }),
              lastRenewalAt: now,
              lastRenewalError: null,
            })
            .where(eq(guardian.id, row.id));
        },
      );
    } catch (error) {
      // A signer restarting or slow to answer says nothing about the chain,
      // which is asked about again soon rather than at the next six-hourly tick.
      const transient = signerUnanswered(error);
      return this.recordFailure(
        row.id,
        `the renewed delegation ${transient ? 'could not be verified' : 'was rejected'}: ${describe(error)}`,
        transient,
      );
    }

    this.logger.log(
      `Renewed this guardian's delegation until ${renewal.notAfter.toISOString()}`,
    );

    return { renewed: true };
  }

  private async recordFailure(
    id: string,
    reason: string,
    retryable: boolean,
    retryAfterMs?: number,
  ): Promise<RenewalOutcome> {
    await this.db
      .update(guardian)
      .set({ lastRenewalAt: new Date(), lastRenewalError: reason })
      .where(eq(guardian.id, id));

    this.logger.warn(
      `Could not renew this guardian's delegation: ${reason}. While the ` +
        'current delegation remains valid, sub-realms and nodes continue ' +
        'issuing and renewing locally; once it lapses, existing anchors keep ' +
        'exchanging data within their cut subtree while new issuance and ' +
        'reachability to the tree above pause until renewed.',
    );

    return { renewed: false, reason, retryable, retryAfterMs };
  }
}

/** How long the issuer has to answer, body included. */
const RENEWAL_TIMEOUT_MS = 30_000;

/** A chain is a few kilobytes and a bootstrap list a few hundred addresses. */
const MAX_RESPONSE_BYTES = 1024 * 1024;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Validates a renewal answer, or says what is wrong with it. */
function parseRenewal(text: string):
  | {
      chain: string;
      notAfter: Date;
      severedAt: Date | null;
      bootstrap?: string[];
      fallbackPeers?: string[];
    }
  | string {
  let doc: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) throw new Error();
    doc = parsed as Record<string, unknown>;
  } catch {
    return 'the renewal response is not a JSON object';
  }

  const { chain, notAfter, severedAt, bootstrap, fallbackPeers } = doc;
  if (typeof chain !== 'string' || !BASE64.test(chain)) {
    return 'the renewal response has no base64 chain';
  }
  if (typeof notAfter !== 'string' || Number.isNaN(Date.parse(notAfter))) {
    return 'the renewal response has no notAfter timestamp';
  }
  if (
    severedAt !== null &&
    severedAt !== undefined &&
    (typeof severedAt !== 'string' || Number.isNaN(Date.parse(severedAt)))
  ) {
    return 'the renewal response has a severedAt that is not a timestamp';
  }

  return {
    chain,
    notAfter: new Date(notAfter),
    severedAt: typeof severedAt === 'string' ? new Date(severedAt) : null,
    bootstrap: Array.isArray(bootstrap)
      ? bootstrap.filter((v): v is string => typeof v === 'string')
      : undefined,
    fallbackPeers: Array.isArray(fallbackPeers)
      ? fallbackPeers.filter((v): v is string => typeof v === 'string')
      : undefined,
  };
}

/** Reads a body, refusing one past `limit` bytes rather than buffering it. */
async function readCapped(response: Response, limit: number): Promise<string> {
  if (!response.body) return '';

  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    // Leaving the loop by throwing cancels the stream, through the iterator's
    // return(); the rest of the answer is never read.
    if (size > limit) {
      throw new Error(`the renewal response is larger than ${limit} bytes`);
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString('utf8');
}

/** An error's message, with the cause fetch hides it behind. */
function describe(error: unknown): string {
  const e = error as Error & { cause?: { message?: string; code?: string } };
  const cause = e.cause?.code ?? e.cause?.message;

  return cause ? `${e.message} (${cause})` : e.message;
}

/**
 * Whether a failure is the signer not answering -- restarting, or slow -- as
 * `mapGrpcError` maps it: no verdict on what it was asked.
 */
function signerUnanswered(error: unknown): boolean {
  return (
    error instanceof ServiceUnavailableException ||
    error instanceof GatewayTimeoutException
  );
}
