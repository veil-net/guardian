import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';

import type { GuardianConfig } from '../config/guardian.config';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { guardian, type GuardianRow } from '../database/schema';
import { RealmService } from '../realm/realm.service';
import {
  parseGuardianCredential,
  type GuardianCredential,
} from './guardian.credential';

/** What the operator-facing status route returns. Sealed values are absent. */
export interface GuardianStatus {
  adopted: boolean;
  guardianId?: string;
  guardianName?: string;
  tier?: string;
  realmId?: string;
  genesis?: string;
  parent?: string;
  /** How many further levels this guardian may delegate. 0 means no sub-realms. */
  pathLen?: number;
  notAfter?: string;
  severedAt?: string | null;
  lastRenewalAt?: string | null;
  lastRenewalError?: string | null;
  issuedAt?: string;
}

/**
 * This deployment's one relationship with whoever delegated its realm.
 *
 * Two jobs, and the boundary between them is the product:
 *
 *  - **Ingestion.** One base64 artifact, fed in once, from which this guardian
 *    gets a realm root it holds the private half of. After that it mints its own
 *    sub-realms and its own node credentials with its own key, and nothing about
 *    that path touches the network.
 *  - **Delegation renewal.** The one outbound call this deployment makes. It
 *    keeps the link to the tree above alive, and **a failure here must not stop
 *    anything else.** What a lapse costs is the issuer's bootstrap, the issuer's
 *    relays and the issuer's anchors as peers — not the operator's ability to run
 *    and renew their own tree. A control plane that refused to sign because it
 *    could not reach an API on the internet would be exactly the outage the realm
 *    tree is designed not to have, and it would arrive at the worst moment.
 */
@Injectable()
export class GuardianService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GuardianService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly realms: RealmService,
    private readonly sealer: SealService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Ingests the mounted credential, if there is one and nothing has been
   * ingested yet.
   *
   * At bootstrap rather than on a route, because the artifact arrives as a
   * mounted file rather than as a request — the deployer puts it in
   * `./secrets/`, setup.sh validates it, and compose mounts it. There is no operator-facing upload
   * and deliberately not: the root seed would then cross a session, a log and a
   * request body on its way in.
   */
  async onApplicationBootstrap(): Promise<void> {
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

      return;
    }

    if (await this.realms.adopted()) {
      this.logger.log('A realm credential has already been ingested');

      return;
    }

    try {
      await this.ingest(
        parseGuardianCredential(raw, 'The mounted realm credential'),
      );
    } catch (error) {
      // Logged rather than thrown. A bad credential is a deployment that an
      // operator has to look at, and a process that exits on boot gives them a
      // container restarting every five seconds instead of a UI that says what
      // is wrong.
      this.logger.error(
        `The mounted realm credential was refused: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Writes the credential, the realm it delegated, and the one secret that can
   * only ever be generated once.
   *
   * All in one transaction. The telemetry secret and the realm row have to
   * arrive together or not at all: a realm with no secret is a tree whose nodes
   * report to nobody, and a secret with no realm is a value nothing can use and
   * that a second ingestion would then refuse to replace.
   */
  async ingest(credential: GuardianCredential): Promise<GuardianRow> {
    if (await this.realms.adopted()) {
      throw new ConflictException(
        'This guardian has already ingested a realm credential. A second one ' +
          'would be a second tree behind the same database, and every question ' +
          'about "the" realm root would have two answers.',
      );
    }

    /**
     * Generated here, once, and never again.
     *
     * It is anchor's gate on in-band telemetry and it is **start-time
     * configuration with no `renew`**. A second value is not a rotation: it
     * leaves every node commissioned before it answering under a secret nothing
     * proves, until each of them is restarted — and the only symptom is a fleet
     * that silently reports nothing. The single-row rule on this table is what
     * makes "once" a fact the database holds rather than a comment.
     */
    const telemetrySecret = randomBytes(32).toString('hex');

    const row = await this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(guardian)
        .values({
          guardianId: credential.guardianId,
          guardianName: credential.guardianName,
          tier: credential.tier,
          genesis: credential.genesis,
          parent: credential.parent,
          severedAt: credential.severedAt
            ? new Date(credential.severedAt)
            : null,
          renewalUrl: credential.renewalUrl,
          renewalToken: this.sealer.seal(
            Buffer.from(credential.renewalToken, 'utf8'),
          ),
          telemetrySecret: this.sealer.seal(
            Buffer.from(telemetrySecret, 'utf8'),
          ),
          release: credential.release,
          issuedAt: new Date(credential.issuedAt),
        })
        .returning();

      return inserted;
    });

    const realm = await this.realms.adopt(credential, {
      name: credential.guardianName,
      // Every node this guardian commissions in its own realm gets an address
      // out of this. It is the genesis tier, which is small by nature — a /24 is
      // 254 machines that are all publicly reachable, and a deployment needing
      // more of those has a different problem.
      cidr: '10.0.0.0/24',
      createdBy: 'setup.sh',
    });

    this.logger.log(
      `Ingested the realm credential for ${credential.guardianName}: realm ` +
        `${realm.realmId} at tier ${credential.tier}, pathLen ${realm.pathLen}, ` +
        `delegation until ${realm.notAfter.toISOString()}`,
    );

    return row;
  }

  // --- reading -------------------------------------------------------------

  async row(): Promise<GuardianRow> {
    const [found] = await this.db.select().from(guardian).limit(1);

    if (!found) {
      throw new ServiceUnavailableException(
        'This guardian has not been given a realm credential. Put it at ' +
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
   * than leaked by default. That is the one property worth having here, and
   * `{ ...row }` with deletions does not have it: a deletion is something
   * somebody has to remember, and the failure is silent.
   */
  async status(): Promise<GuardianStatus> {
    const [found] = await this.db.select().from(guardian).limit(1);
    if (!found) return { adopted: false };

    const realm = await this.realms.root();

    return {
      adopted: true,
      guardianId: found.guardianId,
      guardianName: found.guardianName,
      tier: found.tier,
      realmId: realm.realmId,
      genesis: found.genesis,
      parent: found.parent,
      pathLen: realm.pathLen,
      notAfter: realm.notAfter.toISOString(),
      severedAt: found.severedAt?.toISOString() ?? null,
      lastRenewalAt: found.lastRenewalAt?.toISOString() ?? null,
      lastRenewalError: found.lastRenewalError,
      issuedAt: found.issuedAt.toISOString(),
    };
  }

  // --- the one outbound call ----------------------------------------------

  /**
   * Asks for a fresh delegation, and records what happened either way.
   *
   * `POST <renewalUrl>` with `Authorization: Bearer <renewalToken>`, answered
   * with a chain, a `notAfter` and a `severedAt`. The response also carries a
   * `link` — the renewed edge on its own, for installing on one running anchor
   * so it spreads by gossip — and **this guardian deliberately ignores it.**
   *
   * There is nothing here to install it on: the daemon this API supervises hosts
   * no anchor. It does not need one. A sub-realm's stored chain is re-signed from
   * the fresh guardian chain, and every node credential is clamped to its
   * sub-realm's delegation — so each node comes back before that date and leaves
   * with the fresher link inside its new chain. The renewal reaches the fleet
   * through the renewals that were going to happen anyway.
   *
   * **Never throws to a caller that matters.** The scheduler logs and records;
   * issuance and node renewal do not consult this at all.
   */
  async renewDelegation(): Promise<{ renewed: boolean; reason?: string }> {
    const row = await this.row();

    try {
      const response = await fetch(row.renewalUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.sealer.open(row.renewalToken).toString('utf8')}`,
        },
        signal: AbortSignal.timeout(30_000),
      });

      if (!response.ok) {
        // The body is read and kept short. A 403 here is every refusal the
        // issuer makes — suspended, downgraded, deleted, wrong token — answered
        // identically on purpose, so the text is all there is.
        const body = (await response.text()).slice(0, 512);

        return this.recordFailure(
          row.id,
          `${response.status} from ${row.renewalUrl}: ${body}`,
        );
      }

      const payload = (await response.json()) as {
        chain?: string;
        notAfter?: string;
        severedAt?: string | null;
      };

      if (!payload.chain || !payload.notAfter) {
        return this.recordFailure(
          row.id,
          'the renewal returned no chain, so there is nothing to install',
        );
      }

      const notAfter = new Date(payload.notAfter);

      await this.db
        .update(guardian)
        .set({
          severedAt: payload.severedAt ? new Date(payload.severedAt) : null,
          lastRenewalAt: new Date(),
          lastRenewalError: null,
        })
        .where(eq(guardian.id, row.id));

      await this.realms.adoptRenewedChain(payload.chain, notAfter);

      this.logger.log(
        `Renewed this guardian's delegation until ${notAfter.toISOString()}`,
      );

      return { renewed: true };
    } catch (error) {
      return this.recordFailure(row.id, (error as Error).message);
    }
  }

  private async recordFailure(
    id: string,
    reason: string,
  ): Promise<{ renewed: false; reason: string }> {
    await this.db
      .update(guardian)
      .set({ lastRenewalAt: new Date(), lastRenewalError: reason })
      .where(eq(guardian.id, id));

    this.logger.warn(
      `Could not renew this guardian's delegation: ${reason}. This does not ` +
        'stop anything on this side: sub-realms and nodes go on being issued ' +
        'and renewed with the realm root held here. What lapses is reachability ' +
        'to the tree above — their bootstrap, their relays and their anchors as ' +
        'peers.',
    );

    return { renewed: false, reason };
  }
}
