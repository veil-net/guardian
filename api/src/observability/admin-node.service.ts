import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Subscription } from 'rxjs';

import { KeyedTurns, Turns } from '../common/turns';
import { AnchorBinary } from '../anchor/anchor.binary';
import {
  ANCHOR_CONFIG,
  assertSocketPath,
  type AnchorConfig,
} from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { anchorReason, isServiceError } from '../anchor/anchor.errors';
import { Reason, Tristate } from '../anchor/gen/anchor/v1/common';
import { Config } from '../anchor/gen/anchor/v1/lifecycle';
import type { GuardianConfig } from '../config/guardian.config';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  adminNodes,
  type AdminNodeRow,
  type RealmRow,
} from '../database/schema';
import { GuardianService } from '../guardian/guardian.service';
import { inline, type ControlPower, type Grants } from '../realm/realm.chain';
import {
  ADMIN_NODE_DAYS,
  RealmService,
  standingPowers,
} from '../realm/realm.service';
import { AdminNodeClient } from './admin-node.client';

/**
 * Where in-band telemetry stands for a realm, as the console reads it.
 *
 * - `running`: the realm's admin node is up and ordering reports.
 * - `starting`: it is being brought up; the first reports follow.
 * - `withheld`: this guardian's own delegation does not grant
 *   `CAPABILITY_TELEMETRY`, so no credential it issues can carry it. The admin
 *   node still runs, for control, on a credential carrying no power.
 * - `failed`: the admin node could not be started; `reason` says why, and the
 *   next round tries again.
 * - `off`: nothing to run — no realm credential, or no sealing key.
 */
export type InBandState =
  'running' | 'starting' | 'withheld' | 'failed' | 'off';

interface Running {
  realm: RealmRow;
  row: AdminNodeRow;
  daemon: AnchorDaemon;
  client: AdminNodeClient;
  runtimeDir: string;
  state: 'starting' | 'running' | 'failed';
  reason: string | null;
  /** The bootstrap addresses its anchor was started with: the fleet's. */
  bootstrap: string[];
  /** The stream-fallback peers its anchor was started with: the fleet's. */
  fallbackPeers: string[];
  /** Whether its daemon ever listened: a failed node that never did needs a fresh one. */
  connected: boolean;
  /**
   * Whether the standing credential still has to go back on: putting it back
   * after an action failed while the daemon stayed up, so the action's
   * ten-minute credential is what it holds. Retried every round until it goes.
   */
  standingPending?: boolean;
}

/**
 * The admin nodes: one anchor of guardian's own in every realm, through which
 * the console reads the fleet in-band and acts on it.
 *
 * **One per realm, because an order is same-realm only.** anchor refuses an
 * order between realms in either direction, so the guardian realm's admin node
 * cannot ask or act on a sub-realm's nodes and the other way round. And one
 * `anchord` hosts one anchor, so each admin node is a daemon of its own: a
 * second `AnchorDaemon`, under `/var/lib/anchor/admin/`, started with
 * `-allow-credentials=false` so it signs nothing.
 *
 * **Made with its realm, and long-lived.** `RealmService` admits a realm's
 * admin node in the transaction that creates the realm; this service starts
 * every one when the API boots, keeps it running, and brings up a new realm's
 * at the next round.
 *
 * **What it holds.** Between actions, its standing credential: a week long,
 * renewed daily into the running anchor with `SetRealmCred`, carrying
 * telemetry when the delegation grants it and no power otherwise. For an
 * operator's action, `withPower` mints a credential carrying the one power the
 * action needs, ten minutes long, installs it, acts, and puts the standing one
 * back. anchor reads an order's power from whichever credential is installed
 * at the moment it signs (`block.go`), and what a member checks later — a
 * block, a taint record — it checks as of when it was signed.
 *
 * **What an admin node is not.** It is not a node: it has no manifest, no
 * address, no renewal bearer, and it is in no bootstrap list. It runs in a
 * compartment of its own (`admin_nodes.taint`) that no member's taints contain,
 * so it exchanges no data with anything — taints gate data, not orders. It has
 * no TUN device, relays for nobody, maps no port and probes no LAN: it dials
 * the fleet's bootstrap peers, outbound, and asks — this guardian's own
 * genesis nodes first, then the issuer's from its credential, as every member
 * does, so a guardian with no genesis node of its own still reaches its
 * members through the tree above.
 */
@Injectable()
export class AdminNodeService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AdminNodeService.name);

  private readonly running = new Map<string, Running>();

  /**
   * What the guardian realm's delegation grants, by its chain.
   * `grantsFailed` remembers an earlier cold-start failure so the first
   * subsequent success refreshes already-tracked admin nodes before starting.
   */
  private grants: { chain: string; grants: Grants } | null = null;
  private grantsFailed = false;

  /** Serialises `sync`: one round at a time, a slow one included. */
  private readonly rounds = new Turns();

  /** Settles once the first round has brought the admin nodes up, or tried. */
  readonly firstRound: Promise<void>;
  private settleFirstRound!: () => void;

  /**
   * One queue per realm, so a credential is installed by one thing at a time:
   * an action's power and its putting back, or the daily renewal.
   */
  private readonly locks = new KeyedTurns();

  private timer?: NodeJS.Timeout;
  private stopping = false;

  /** Moves every admin node onto a conflux release once it is taken. */
  private moves?: Subscription;

  /** How often the admin nodes are brought in line with the realms. */
  private readonly tickMs: number;

  /** Whether an operator may act through them (`GUARDIAN_CONSOLE_CONTROL`). */
  private readonly consoleControl: boolean;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ANCHOR_CONFIG) private readonly base: AnchorConfig,
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly guardian: GuardianService,
    private readonly sealer: SealService,
    config: ConfigService,
    private readonly binary: AnchorBinary,
  ) {
    this.firstRound = new Promise(
      (resolve) => (this.settleFirstRound = resolve),
    );
    this.tickMs =
      config.getOrThrow<GuardianConfig['inBandIntervalSeconds']>(
        'guardian.inBandIntervalSeconds',
      ) * 1000;
    this.consoleControl = config.getOrThrow<GuardianConfig['consoleControl']>(
      'guardian.consoleControl',
    );
  }

  /**
   * Starts every realm's admin node as soon as the guardian is ready, and
   * keeps them in line with the realms from then on — on its own, not as a
   * side effect of the telemetry rounds.
   */
  onApplicationBootstrap(): void {
    // Each admin node runs the live release's anchord, never one on trial: a
    // release reaches them once the signer has proved it (`ConfluxUpdater`), and
    // then at once, through the crash path, which starts each anchor again.
    this.moves = this.binary.changed$.subscribe(() => {
      const anchord = this.binary.livePath();
      for (const running of this.running.values()) {
        if (running.daemon.runs(anchord)) continue;
        this.logger.log(
          `Restarting the admin node of ${running.realm.name} onto ${anchord}`,
        );
        running.daemon.recycle(running.daemon.generation);
      }
    });
    void this.guardian.ready().then(
      () => this.loop(),
      () => undefined,
    );
  }

  private async loop(): Promise<void> {
    if (this.stopping) return;
    await this.sync();
    this.settleFirstRound();
    if (this.stopping) return;
    this.timer = setTimeout(() => void this.loop(), this.tickMs);
    this.timer.unref();
  }

  /** The admin node running in a realm, if one is. */
  adminNodeFor(realmId: string): AdminNodeClient | null {
    const running = this.running.get(realmId);

    return running?.state === 'running' ? running.client : null;
  }

  /**
   * Whether the console acts on members (GUARDIAN_CONSOLE_CONTROL=on). Off,
   * no admin node is ever given a power, and operators act from the CLI with
   * a control credential instead.
   */
  get consoleActs(): boolean {
    return this.consoleControl;
  }

  /** A realm's admin node's AnchorID, which signs what it does for the console. */
  anchorIdOf(realmId: string): string | null {
    return this.running.get(realmId)?.row.anchorId ?? null;
  }

  /** Where in-band telemetry stands for a realm, and why when it is not up. */
  stateOf(realm: Pick<RealmRow, 'id' | 'status'>): {
    state: InBandState;
    reason: string | null;
  } {
    // A node that failed says so first: telemetry withheld is no reason for it
    // not to be running, and the console shows this reason for both.
    const running = this.running.get(realm.id);
    if (running?.state === 'failed') {
      return { state: running.state, reason: running.reason };
    }

    if (this.grants && !this.grants.grants.telemetry) {
      return {
        state: 'withheld',
        reason: "this guardian's delegation does not grant telemetry",
      };
    }

    if (running) return { state: running.state, reason: running.reason };

    // An active realm with no admin node up yet is one the next round brings
    // up — a realm minted a moment ago, or the first round since boot.
    return realm.status === 'active'
      ? {
          state: 'starting',
          reason: `the admin node starts within ${this.tickMs / 1000} s`,
        }
      : { state: 'off', reason: null };
  }

  /**
   * Every realm whose admin node can order telemetry, for the poller: running,
   * and holding a credential that carries it.
   */
  observing(): { realm: RealmRow; client: AdminNodeClient }[] {
    if (this.grants && !this.grants.grants.telemetry) return [];

    return [...this.running.values()]
      .filter((r) => r.state === 'running')
      .map((r) => ({ realm: r.realm, client: r.client }));
  }

  /**
   * Whether `realmId` is still tracked as an active realm (including while its
   * admin node is momentarily `'starting'` or `'failed'`), vs retired/archived.
   */
  isTracked(realmId: string): boolean {
    return this.running.has(realmId);
  }

  /**
   * Runs `fn` against a realm's admin node while it holds `power`, and only
   * then.
   *
   * The credential is minted for this call — the standing one's powers and
   * `power`, in the node's own compartment, ten minutes long — installed, and
   * replaced by the standing one again once `fn` settles, whether it worked
   * or not. A failure to put it back is logged and tried again every round
   * until it goes through, and the power lapses with the credential regardless.
   *
   * Refused, before anything is signed, when console control is off, when the
   * delegation withholds the power, and when the realm's admin node is not
   * running.
   */
  async withPower<T>(
    realmId: string,
    power: ControlPower | readonly ControlPower[],
    fn: (client: AdminNodeClient) => Promise<T>,
  ): Promise<T> {
    if (!this.consoleControl) {
      throw new ConflictException(
        'Console control is disabled on this guardian (GUARDIAN_CONSOLE_CONTROL=off). ' +
          'Use conflux with a control credential issued by guardian.',
      );
    }

    const needed: readonly ControlPower[] =
      typeof power === 'string' ? [power] : power;
    const grants = await this.realms.grants();
    for (const p of needed) {
      if (!grants[p]) {
        throw new ConflictException(
          `This guardian's delegation does not grant ${p}, so no credential ` +
            `it issues can include it. A realm credential whose delegation grants ` +
            `${p} is required.`,
        );
      }
    }

    const running = this.running.get(realmId);
    if (running?.state !== 'running') {
      const reason = running?.reason ?? 'it has not started yet';
      throw new ServiceUnavailableException(
        `The admin node of this realm is not running: ${reason}.`,
      );
    }

    const label = needed.join('+');
    return this.locks.run(realmId, async () => {
      // Re-check inside the per-realm lock: a retirement or daemon restart may
      // have raced between the pre-lock check and acquiring the lock.
      const current = this.running.get(realmId);
      if (current !== running || current.state !== 'running') {
        const reason = current?.reason ?? 'it has not started yet';
        throw new ServiceUnavailableException(
          `The admin node of this realm is not running: ${reason}.`,
        );
      }
      const standing = standingPowers(grants);
      const credential = await this.realms.issueAdminCred(running.realm, {
        anchorId: running.row.anchorId,
        taint: running.row.taint,
        powers: [...new Set([...standing, ...needed])],
        days: CONTROL_MINUTES / (24 * 60),
      });
      // Installed inside the try: an install that times out after anchord
      // took it must still be followed by the standing one going back.
      try {
        await running.client.setRealmCred(
          Buffer.from(credential.chain, 'base64'),
        );
        this.logger.log(
          `The admin node of ${running.realm.name} holds ${label} until ` +
            credential.notAfter.toISOString(),
        );
        return await fn(running.client);
      } finally {
        await running.client
          .setRealmCred(Buffer.from(running.row.chain, 'base64'))
          .then(
            () => {
              running.standingPending = false;
              this.logger.log(
                `The admin node of ${running.realm.name} is back on its standing credential`,
              );
            },
            (error) => {
              // Tried again every round: once the action's credential lapses
              // it would otherwise sit on an expired one until its standing
              // credential came due, up to a day later, reading and doing
              // nothing in its realm.
              running.standingPending = true;
              this.logger.error(
                `Could not put the standing credential back on the admin node ` +
                  `of ${running.realm.name}: ${describe(error)}. Its ${label} ` +
                  `lapses at ${credential.notAfter.toISOString()} regardless, ` +
                  'and the standing one is tried again next round.',
              );
            },
          );
      }
    });
  }

  /**
   * Brings the admin nodes in line with the realms: one for every active
   * realm, none for an archived one, every standing credential well inside its
   * window and carrying what the delegation grants. Never throws; what fails is
   * recorded per realm and tried again next time.
   */
  sync(): Promise<void> {
    return this.rounds.run(() => this.reconcile());
  }

  private async reconcile(): Promise<void> {
    if (this.stopping) return;

    try {
      await this.guardian.ready();
      const root = await this.realms.root().catch(() => null);
      if (!root) return;

      let refresh: (running: Running) => boolean = () => false;
      let roundGrantsFailed = false;
      if (this.grants?.chain !== root.chain) {
        const before = this.grants?.grants;
        try {
          const grants = await this.realms.grants();

          if (!grants.telemetry) {
            this.logger.warn(
              "This guardian's delegation does not grant CAPABILITY_TELEMETRY: " +
                'the console reads the fleet over OTLP only, and the admin nodes ' +
                'run for control alone. A credential whose delegation grants it ' +
                'enables in-band telemetry.',
            );
          }

          this.grants = { chain: root.chain, grants };

          // A chain that grants telemetry now and did not before, or the other
          // way round, changes what every standing credential should carry. And
          // any fresh root chain carries a fresh link to the realm above: anchor
          // takes a fresher link from any peer's renewed credential, so the
          // guardian realm's admin node — whose standing credential is that
          // chain and a leaf — re-signed now spreads it at once rather than at
          // its next renewal, up to a day later. That is why the `link`
          // traveller returns beside the chain needs no installing here.
          if (before) {
            const flipped = before.telemetry !== grants.telemetry;
            refresh = (running) =>
              flipped || running.realm.parentRealmId === null;
          } else if (this.grantsFailed) {
            refresh = () => true;
          }
          this.grantsFailed = false;
        } catch (error) {
          this.grantsFailed = true;
          roundGrantsFailed = true;
          // A lapsed root delegation cannot sign a probe credential on cold
          // start, but existing admin nodes still hold valid pre-lapse
          // standing credentials; warn and proceed to reconcile them.
          this.logger.warn(
            `Could not verify root delegation grants (continuing with existing admin nodes): ${describe(error)}`,
          );
        }
      }

      const [active, peers] = await Promise.all([
        this.realms.findAll('active'),
        this.nodes.fleetPeers(),
      ]);
      const { bootstrap, fallbackPeers } = peers;
      const wanted = new Map(active.map((realm) => [realm.id, realm]));

      // Every realm side by side: each has a daemon and a lock of its own, so
      // a deployment of many realms comes up at once rather than one after
      // another, and one slow or failing realm holds up no other.
      const retiring = [...this.running]
        .filter(([realmId]) => !wanted.has(realmId))
        .map(([, running]) => this.retire(running));
      const rounds = active.map((realm) =>
        this.reconcileOne(
          realm,
          bootstrap,
          fallbackPeers,
          refresh,
          roundGrantsFailed,
        ),
      );
      const settled = await Promise.allSettled([...retiring, ...rounds]);
      for (const result of settled) {
        if (result.status === 'rejected') {
          this.logger.error(
            `Could not sync an admin node: ${describe(result.reason)}`,
          );
        }
      }
    } catch (error) {
      this.logger.error(`Could not sync the admin nodes: ${describe(error)}`);
    }
  }

  /** One realm's part of a round. */
  private async reconcileOne(
    realm: RealmRow,
    bootstrap: string[],
    fallbackPeers: string[],
    refresh: (running: Running) => boolean,
    grantsFailed: boolean,
  ): Promise<void> {
    // Shutdown waits for the round in hand: one stopping starts nothing more.
    if (this.stopping) return;
    const running = this.running.get(realm.id);
    if (!running) {
      await this.bringUp(realm, grantsFailed);
      return;
    }
    running.realm = realm;
    if (refresh(running)) {
      await this.refreshStanding(running, grantsFailed);
    }
    if (running.state === 'failed' && !running.connected) {
      // Its daemon never listened, and an AnchorDaemon keeps its first
      // start's failure: another start on it would fail the same way. A
      // fresh one, as if the realm were new; the row is kept.
      await this.locks.run(realm.id, async () => {
        await this.stop(running).catch(() => undefined);
        this.running.delete(realm.id);
      });
      await this.bringUp(realm, grantsFailed);
      return;
    }
    if (running.state === 'failed') {
      await this.locks.run(realm.id, () => this.startAnchor(running));
    } else if (
      running.state === 'running' &&
      (!sameMembers(running.bootstrap, bootstrap) ||
        !sameMembers(running.fallbackPeers, fallbackPeers))
    ) {
      // anchor reads its bootstrap list at start and nowhere else, so an
      // admin node started before the first genesis node was
      // commissioned, or before a renewal moved the issuer's addresses,
      // would otherwise keep a list that no longer holds. Restarting costs
      // its connections, and only when the list changes; it waits for any
      // action in hand.
      await this.locks.run(realm.id, () => this.restartAnchor(running));
    }
    if (running.state === 'running' && running.standingPending) {
      await this.locks.run(realm.id, async () => {
        if (
          this.stopping ||
          this.running.get(realm.id) !== running ||
          running.state !== 'running' ||
          !running.standingPending
        ) {
          return;
        }
        await running.client.setRealmCred(
          Buffer.from(running.row.chain, 'base64'),
        );
        running.standingPending = false;
        this.logger.log(
          `The admin node of ${realm.name} is back on its standing credential`,
        );
      });
    }
    await this.renewIfDue(running, grantsFailed);
  }

  // --- one admin node --------------------------------------------------------

  private async bringUp(realm: RealmRow, grantsFailed = false): Promise<void> {
    // Written with the realm, in the transaction that created it.
    const [row] = await this.db
      .select()
      .from(adminNodes)
      .where(eq(adminNodes.realmId, realm.id))
      .limit(1);
    if (!row) throw new Error(`${realm.name} has no admin node`);

    const config = adminNodeDaemonConfig(this.base, realm);
    const daemon = new AnchorDaemon(config, this.binary.liveAnchord);
    const client = new AdminNodeClient(daemon, config);
    const running: Running = {
      realm,
      row,
      daemon,
      client,
      runtimeDir: config.runtimeDir,
      state: 'starting',
      reason: null,
      bootstrap: [],
      fallbackPeers: [],
      connected: false,
    };
    this.running.set(realm.id, running);

    // Signed again as it comes up, so a standing credential carries what the
    // delegation grants now rather than when the row was written: one
    // signature per realm per boot. Skip when this round's root grants probe
    // already failed (lapsed cold start) so we do not repeat N failing RPCs.
    if (!grantsFailed) {
      await this.refreshStanding(running);
    }
    if (this.stopping) return;

    try {
      await client.connect(() => {
        // A restarted daemon hosts no anchor: start it again, after any
        // action in hand.
        running.state = 'starting';
        void this.locks.run(realm.id, () => this.startAnchor(running));
      });
      running.connected = true;
    } catch (error) {
      running.state = 'failed';
      running.reason = `anchord did not start: ${describe(error)}`;
      this.logger.error(`Admin node of ${realm.name}: ${running.reason}`);
      return;
    }

    await this.locks.run(realm.id, () => this.startAnchor(running));
  }

  /** Builds and starts the admin node's anchor in a daemon that is listening. */
  private async startAnchor(running: Running): Promise<void> {
    if (this.stopping || this.running.get(running.realm.id) !== running) return;
    try {
      // The issuer's lists from the row read here, so both come from one
      // snapshot of it, as a member's manifest does.
      const guardianRow = await this.guardian.row();
      const { bootstrap, fallbackPeers } =
        await this.nodes.fleetPeers(guardianRow);
      running.bootstrap = bootstrap;
      running.fallbackPeers = fallbackPeers;

      const started = await running.client.start(
        Config.fromPartial({
          identity: inline(
            this.sealer.open(
              running.row.identitySeed,
              sealedAt(adminNodes.identitySeed, running.row.anchorId),
            ),
          ),
          realmRoot: inline(Buffer.from(guardianRow.genesis, 'hex')),
          realmCred: inline(Buffer.from(running.row.chain, 'base64')),
          listenPort: 0,
          bootstrap,
          fallbackPeers,
          taints: [running.row.taint],
          // Its own files, inside the daemon's credentials directory on the
          // anchor volume: the realm's knowledge — the blocks in force — and
          // the realm links it adopted, held across a restart of the API.
          dir: STATE_DIR,
          // Userspace, and passive: no TUN device, so nothing on this host is
          // routed through it and it needs no capability of the container's;
          // no relaying for others, no port mapping requests to the host's
          // gateway, no multicast probing of the container network, and no
          // hole punching, so its UDP goes to the fleet's bootstrap peers and
          // nowhere else (docs/deployment.md): this guardian's own genesis
          // nodes, then the issuer's. It reaches members through them,
          // relayed, which is what the genesis tier is for.
          // Defense-in-depth (mirroring traveller's anchor.watch.ts): admin
          // nodes only initiate outbound connections for telemetry/control
          // orders, dropping unsolicited inbound overlay L3/L4 while keeping
          // stateful replies and anchor/{order,policy,data}/1.
          outboundOnly: true,
          enableTun: false,
          relay: Tristate.TRISTATE_NO,
          portMapping: Tristate.TRISTATE_NO,
          holePunch: Tristate.TRISTATE_NO,
          lanDiscovery: Tristate.TRISTATE_NO,
          learnRoutes: Tristate.TRISTATE_NO,
        }),
      );

      // Started on the standing credential, so nothing is left to put back.
      running.state = 'running';
      running.standingPending = false;
      running.reason = bootstrap.length
        ? null
        : 'it has no bootstrap address: no genesis node is commissioned here, and this guardian’s credential lists no valid issuer address';
      this.logger.log(
        `Admin node ${started.id.slice(0, 16)}… is up in ${running.realm.name}`,
      );
    } catch (error) {
      // Already running is success: a restart raced a start.
      if (
        isServiceError(error) &&
        anchorReason(error) === Reason.REASON_ALREADY_RUNNING
      ) {
        running.state = 'running';
        running.reason = null;
        return;
      }

      running.state = 'failed';
      running.reason = `the admin node's anchor did not start: ${describe(error)}`;
      this.logger.error(
        `Admin node of ${running.realm.name}: ${running.reason}`,
      );
    }
  }

  /** Starts a fresh anchor in the same daemon, with the current bootstrap list. */
  private async restartAnchor(running: Running): Promise<void> {
    this.logger.log(
      `The bootstrap peers changed; restarting the admin node of ${running.realm.name}`,
    );
    running.state = 'starting';
    await running.client.stop().catch(() => undefined);
    await this.startAnchor(running);
  }

  /** Re-issues the standing credential once less than `RENEW_WITHIN` of it is left. */
  private async renewIfDue(
    running: Running,
    grantsFailed = false,
  ): Promise<void> {
    if (running.row.notAfter.getTime() - Date.now() > RENEW_WITHIN_MS) return;
    // Clamped to a sub-realm's delegation, a standing credential can be no
    // longer than it already is until that delegation is renewed: signing it
    // again would only write the same date, every round. One nothing can
    // renew is not clamped (`credentialWindow`, the run cut), so it is signed.
    if (
      running.row.notAfter.getTime() >= running.realm.notAfter.getTime() &&
      (await this.realms.resignable(running.realm))
    ) {
      return;
    }

    await this.refreshStanding(running, grantsFailed);
  }

  /**
   * Signs the standing credential again — a week, carrying what the
   * delegation grants — stores it, and installs it into the running anchor
   * without a restart. Queued behind any action holding a power, so it never
   * replaces a control credential mid-action.
   */
  private async refreshStanding(
    running: Running,
    grantsFailed = false,
  ): Promise<void> {
    if (grantsFailed && !this.grants) return;
    await this.locks.run(running.realm.id, async () => {
      if (this.stopping || this.running.get(running.realm.id) !== running) {
        return;
      }
      try {
        const grants = this.grants?.grants ?? (await this.realms.grants());
        const credential = await this.realms.issueAdminCred(running.realm, {
          anchorId: running.row.anchorId,
          taint: running.row.taint,
          powers: standingPowers(grants),
          days: ADMIN_NODE_DAYS,
        });
        const [row] = await this.db
          .update(adminNodes)
          .set({
            chain: credential.chain,
            notAfter: credential.notAfter,
            updatedAt: new Date(),
          })
          .where(eq(adminNodes.id, running.row.id))
          .returning();
        if (!row) return;
        running.row = row;

        if (
          running.state === 'running' &&
          this.running.get(running.realm.id) === running
        ) {
          await running.client.setRealmCred(Buffer.from(row.chain, 'base64'));
          running.standingPending = false;
        }
      } catch (error) {
        // A running anchor not handed what was just stored -- or not stored
        // either, which costs only a second install of the same chain -- is
        // given it next round, as after an action, rather than at the next
        // renewal a day on.
        if (running.state === 'running') running.standingPending = true;
        this.logger.error(
          `Could not renew the admin node of ${running.realm.name}: ${describe(error)}`,
        );
      }
    });
  }

  /** Stops a realm's admin node and forgets it: the realm was archived. */
  private async retire(running: Running): Promise<void> {
    const realmId = running.realm.id;
    await this.locks.run(realmId, async () => {
      this.running.delete(realmId);
      await this.stop(running);
      rmSync(running.runtimeDir, { recursive: true, force: true });
      await this.db.delete(adminNodes).where(eq(adminNodes.id, running.row.id));
    });
    this.logger.log(`Retired the admin node of ${running.realm.name}`);
  }

  private async stop(running: Running): Promise<void> {
    running.client.close();
    await running.daemon.onApplicationShutdown();
  }

  /**
   * Side by side: each daemon is given its grace to say goodbye to its realm,
   * and one realm after another would outlast the container's stop grace.
   */
  private async stopAll(): Promise<void> {
    await Promise.all([...this.running.values()].map((r) => this.stop(r)));
    this.running.clear();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.moves?.unsubscribe();
    if (this.timer) clearTimeout(this.timer);
    await this.rounds.idle();
    this.settleFirstRound();
    await this.stopAll();
  }
}

/** Renewed once less than this is left. */
const RENEW_WITHIN_MS = 6 * 86_400_000;

/**
 * How long a credential carrying a control power lasts. It is replaced as soon
 * as the action settles; this is the bound if it never is.
 */
const CONTROL_MINUTES = 10;

/** The admin node's own files, relative to its daemon's credentials directory. */
const STATE_DIR = 'state';

/**
 * Each admin node's daemon: its own runtime directory under the signer's,
 * named for its realm, with Credentials off.
 *
 * The directory is cut from the realm's id rather than its name, which an
 * operator can change and which would have to be escaped; twelve hex
 * characters keep the socket path well inside `sun_path`.
 */
export function adminNodeDaemonConfig(
  base: AnchorConfig,
  realm: Pick<RealmRow, 'id' | 'name'>,
): AnchorConfig {
  const runtimeDir = join(
    base.runtimeDir,
    'admin',
    realm.id.replace(/-/g, '').slice(0, 12),
  );
  const socketPath = join(runtimeDir, 'anchord.sock');
  assertSocketPath(socketPath, "An admin node's socket");

  return {
    ...base,
    name: `admin node ${realm.name}`,
    runtimeDir,
    credentialsDir: join(runtimeDir, 'creds'),
    socketPath,
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
    allowCredentials: false,
  };
}

/** Whether two address lists hold the same addresses, in any order. */
function sameMembers(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
