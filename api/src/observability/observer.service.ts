import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { AnchorClient } from '../anchor/anchor.client';
import { ANCHOR_CONFIG, type AnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { anchorReason, isServiceError } from '../anchor/anchor.errors';
import { Reason, Tristate } from '../anchor/gen/anchor/v1/common';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import { Config } from '../anchor/gen/anchor/v1/lifecycle';
import { credentialWindow } from '../conflux-node/conflux-node.credential';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { observers, type ObserverRow, type RealmRow } from '../database/schema';
import { GuardianService } from '../guardian/guardian.service';
import { inline } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import { ObserverClient } from './observer.client';

/**
 * Where in-band telemetry stands for a realm, as the console reads it.
 *
 * - `running`: an observer is up in that realm and ordering reports.
 * - `starting`: one is being brought up; the first reports follow.
 * - `withheld`: this guardian's own delegation does not grant
 *   `CAPABILITY_TELEMETRY`, so no credential it issues can carry it.
 * - `failed`: the observer could not be started; `reason` says why, and the
 *   next tick tries again.
 * - `off`: nothing to run — no realm credential, or no sealing key.
 */
export type InBandState =
  'running' | 'starting' | 'withheld' | 'failed' | 'off';

interface Running {
  realm: RealmRow;
  row: ObserverRow;
  daemon: AnchorDaemon;
  client: ObserverClient;
  state: 'starting' | 'running' | 'failed';
  reason: string | null;
  /** The genesis addresses its anchor was started with. */
  bootstrap: string[];
}

/**
 * The observers: one anchor of guardian's own in every realm, holding
 * `CAPABILITY_TELEMETRY`, through which the console reads the fleet in-band.
 *
 * **One per realm, because an order is same-realm only.** anchor refuses a
 * telemetry order between realms in either direction, so the guardian realm's
 * observer cannot ask a sub-realm's nodes and the other way round. And one
 * `anchord` hosts one anchor, so each observer is a daemon of its own: a
 * second `AnchorDaemon`, under `/var/lib/anchor/o/`, started with
 * `-allow-credentials=false` so it signs nothing.
 *
 * **What an observer is not.** It is not a node: it has no manifest, no
 * address, no renewal bearer, and it is in no bootstrap list. It runs in a
 * compartment of its own (`observers.taint`) that no member's taints contain,
 * so it exchanges no data with anything — taints gate data, not orders. It has
 * no TUN device, relays for nobody, maps no port and probes no LAN: it dials
 * this guardian's own genesis nodes, outbound, and asks.
 *
 * Its credential is short — a week — and renewed daily into the running anchor
 * with `SetRealmCred`, so a deployment that stops renewing it loses its
 * observers within days rather than leaving a capability-bearing credential
 * valid for months.
 */
@Injectable()
export class ObserverService implements OnApplicationShutdown {
  private readonly logger = new Logger(ObserverService.name);

  private readonly running = new Map<string, Running>();

  /** Whether the guardian realm's delegation grants telemetry, by its chain. */
  private grants: { chain: string; telemetry: boolean } | null = null;

  /** Serialises `sync`, which the poller and a restart may both call. */
  private syncing: Promise<void> = Promise.resolve();

  private stopping = false;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ANCHOR_CONFIG) private readonly base: AnchorConfig,
    private readonly anchor: AnchorClient,
    private readonly realms: RealmService,
    private readonly nodes: ConfluxNodeService,
    private readonly guardian: GuardianService,
    private readonly sealer: SealService,
  ) {}

  /** The observer running in a realm, if one is. */
  observerFor(realmId: string): ObserverClient | null {
    const running = this.running.get(realmId);

    return running?.state === 'running' ? running.client : null;
  }

  /** Where in-band telemetry stands for a realm, and why when it is not up. */
  stateOf(realm: Pick<RealmRow, 'id' | 'status'>): {
    state: InBandState;
    reason: string | null;
  } {
    if (this.grants && !this.grants.telemetry) {
      return {
        state: 'withheld',
        reason:
          "this guardian's own delegation does not grant telemetry, so no " +
          'credential it issues can carry it',
      };
    }

    const running = this.running.get(realm.id);
    if (running) return { state: running.state, reason: running.reason };

    // An active realm with no observer yet is one the next round brings up —
    // a realm minted a moment ago, or the first round since boot.
    return realm.status === 'active'
      ? { state: 'starting', reason: 'an observer is brought up within 30 s' }
      : { state: 'off', reason: null };
  }

  /** Every realm with a running observer, for the poller. */
  observing(): { realm: RealmRow; client: ObserverClient }[] {
    return [...this.running.values()]
      .filter((r) => r.state === 'running')
      .map((r) => ({ realm: r.realm, client: r.client }));
  }

  /**
   * Brings the observers in line with the realms: one for every active realm,
   * none for an archived one, every credential well inside its window. Never
   * throws; what fails is recorded per realm and tried again next time.
   */
  sync(): Promise<void> {
    this.syncing = this.syncing.then(() => this.reconcile());

    return this.syncing;
  }

  private async reconcile(): Promise<void> {
    if (this.stopping) return;

    try {
      await this.guardian.ready();
      if (!this.sealer.available() || !(await this.realms.adopted())) return;

      const root = await this.realms.root();
      if (this.grants?.chain !== root.chain) {
        const telemetry = await this.realms.grantsTelemetry();
        this.grants = { chain: root.chain, telemetry };

        if (!telemetry) {
          this.logger.warn(
            "This guardian's delegation does not grant CAPABILITY_TELEMETRY, so " +
              'no observer can be admitted: the console reads the fleet over ' +
              'OTLP only. A credential whose delegation grants it enables them.',
          );
          await this.stopAll();
          return;
        }

        // Once per root chain: sub-realms delegated before observers existed
        // withhold telemetry from their subtree until re-signed.
        await this.realms.grantTelemetryToSubRealms();
      }
      if (!this.grants.telemetry) return;

      const active = await this.realms.findAll('active');
      const wanted = new Map(active.map((realm) => [realm.id, realm]));
      const genesis = await this.nodes.genesisAddresses();

      for (const [realmId, running] of this.running) {
        if (!wanted.has(realmId)) await this.retire(running);
      }

      for (const realm of active) {
        const running = this.running.get(realm.id);
        if (!running) {
          await this.bringUp(realm);
        } else {
          running.realm = realm;
          if (running.state === 'failed') {
            await this.startAnchor(running);
          } else if (
            running.state === 'running' &&
            !sameMembers(running.bootstrap, genesis)
          ) {
            // anchor reads its bootstrap list at start and nowhere else, so an
            // observer started before the first genesis node was commissioned
            // — a fresh deployment's always is — would otherwise never find
            // anyone. Restarting costs its connections, and only when the
            // genesis tier changes.
            await this.restartAnchor(running);
          }
          await this.renewIfDue(running);
        }
      }
    } catch (error) {
      this.logger.error(`Could not sync the observers: ${describe(error)}`);
    }
  }

  // --- one observer --------------------------------------------------------

  private async bringUp(realm: RealmRow): Promise<void> {
    let row: ObserverRow;
    try {
      row = await this.rowFor(realm);
    } catch (error) {
      this.logger.error(
        `Could not admit an observer to ${realm.name}: ${describe(error)}`,
      );
      return;
    }

    const config = observerDaemonConfig(this.base, realm);
    const daemon = new AnchorDaemon(config);
    const client = new ObserverClient(daemon, config);
    const running: Running = {
      realm,
      row,
      daemon,
      client,
      state: 'starting',
      reason: null,
      bootstrap: [],
    };
    this.running.set(realm.id, running);

    try {
      await client.connect(() => {
        // A restarted daemon hosts no anchor: start it again.
        running.state = 'starting';
        void this.startAnchor(running);
      });
    } catch (error) {
      running.state = 'failed';
      running.reason = `its anchord did not start: ${describe(error)}`;
      this.logger.error(`Observer for ${realm.name}: ${running.reason}`);
      return;
    }

    await this.startAnchor(running);
    await this.renewIfDue(running);
  }

  /** Builds and starts the observer's anchor in a daemon that is listening. */
  private async startAnchor(running: Running): Promise<void> {
    try {
      const guardianRow = await this.guardian.row();
      const bootstrap = await this.nodes.genesisAddresses();
      running.bootstrap = bootstrap;

      const started = await running.client.start(
        Config.fromPartial({
          identity: inline(this.sealer.open(running.row.identitySeed)),
          realmRoot: inline(Buffer.from(guardianRow.genesis, 'hex')),
          realmCred: inline(Buffer.from(running.row.chain, 'base64')),
          listenPort: 0,
          bootstrap,
          taints: [running.row.taint],
          // Userspace, and passive: no TUN device, so nothing on this host is
          // routed through it and it needs no capability of the container's;
          // no relaying for others, no port mapping requests to the host's
          // gateway, no multicast probing of the container network.
          enableTun: false,
          relay: Tristate.TRISTATE_NO,
          portMapping: Tristate.TRISTATE_NO,
          lanDiscovery: Tristate.TRISTATE_NO,
          learnRoutes: Tristate.TRISTATE_NO,
        }),
      );

      running.state = 'running';
      running.reason = bootstrap.length
        ? null
        : 'no genesis node is commissioned yet, so it has nothing to dial';
      this.logger.log(
        `Observer ${started.id.slice(0, 16)}… is up in ${running.realm.name}`,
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
      running.reason = `its anchor did not start: ${describe(error)}`;
      this.logger.error(
        `Observer for ${running.realm.name}: ${running.reason}`,
      );
    }
  }

  /** Starts a fresh anchor in the same daemon, with the current bootstrap list. */
  private async restartAnchor(running: Running): Promise<void> {
    this.logger.log(
      `The genesis tier changed; restarting the observer in ${running.realm.name}`,
    );
    running.state = 'starting';
    await running.client.stop().catch(() => undefined);
    await this.startAnchor(running);
  }

  /**
   * The observer's row, admitted on first use: an identity, a compartment of
   * its own, and a credential with `CAPABILITY_TELEMETRY` under the realm root.
   */
  private async rowFor(realm: RealmRow): Promise<ObserverRow> {
    const [existing] = await this.db
      .select()
      .from(observers)
      .where(eq(observers.realmId, realm.id))
      .limit(1);
    if (existing) return existing;

    const identity = await this.anchor.generateIdentity();
    const taint = `guardian-observer-${randomBytes(16).toString('hex')}`;
    const credential = await this.issue(realm, identity.id, taint);

    const [row] = await this.db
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

    this.logger.log(`Admitted an observer to ${realm.name}`);

    return row;
  }

  /**
   * Re-issues the credential once less than `RENEW_WITHIN` of it is left, and
   * installs it into the running anchor without a restart.
   */
  private async renewIfDue(running: Running): Promise<void> {
    if (running.row.notAfter.getTime() - Date.now() > RENEW_WITHIN_MS) return;

    try {
      const credential = await this.issue(
        running.realm,
        running.row.anchorId,
        running.row.taint,
      );
      const [row] = await this.db
        .update(observers)
        .set({
          chain: credential.chain,
          notAfter: credential.notAfter,
          updatedAt: new Date(),
        })
        .where(eq(observers.id, running.row.id))
        .returning();
      running.row = row;

      if (running.state === 'running') {
        await running.client.setRealmCred(Buffer.from(row.chain, 'base64'));
      }
    } catch (error) {
      this.logger.error(
        `Could not renew the observer in ${running.realm.name}: ${describe(error)}`,
      );
    }
  }

  /** A week, `CAPABILITY_TELEMETRY`, and its one compartment. */
  private async issue(
    realm: RealmRow,
    anchorId: string,
    taint: string,
  ): Promise<{ chain: string; notAfter: Date }> {
    const window = credentialWindow({ realm, days: OBSERVER_DAYS });

    const { chain } = await this.anchor.issueAnchorCred({
      root: inline(this.realms.rootSeed(realm)),
      rootPassphrase: undefined,
      parentChain: Buffer.from(realm.chain, 'base64'),
      member: anchorId,
      notBeforeUnixNanos: window.notBefore,
      notAfterUnixNanos: window.notAfter,
      // The one power, and only on this credential: it reads a member's own
      // report and changes nothing on it. Nodes are issued with none.
      caps: [Capability.CAPABILITY_TELEMETRY],
      taints: [taint],
    });

    return {
      chain: Buffer.from(chain).toString('base64'),
      notAfter: new Date(window.notAfterIso),
    };
  }

  /** Stops a realm's observer and forgets it: the realm was archived. */
  private async retire(running: Running): Promise<void> {
    await this.stop(running);
    this.running.delete(running.realm.id);
    await this.db.delete(observers).where(eq(observers.id, running.row.id));
    this.logger.log(`Retired the observer in ${running.realm.name}`);
  }

  private async stop(running: Running): Promise<void> {
    running.client.close();
    await running.daemon.onApplicationShutdown();
  }

  private async stopAll(): Promise<void> {
    for (const running of this.running.values()) await this.stop(running);
    this.running.clear();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.syncing.catch(() => undefined);
    await this.stopAll();
  }
}

/** An observer's credential window. Renewed daily, so a week is ample. */
const OBSERVER_DAYS = 7;

/** Renewed once less than this is left. */
const RENEW_WITHIN_MS = 6 * 86_400_000;

/**
 * Each observer's daemon: its own runtime directory under the signer's, named
 * for its realm, with Credentials off.
 *
 * The directory is cut from the realm's id rather than its name, which an
 * operator can change and which would have to be escaped; twelve hex
 * characters keep the socket path well inside `sun_path`.
 */
export function observerDaemonConfig(
  base: AnchorConfig,
  realm: Pick<RealmRow, 'id' | 'name'>,
): AnchorConfig {
  const runtimeDir = join(
    base.runtimeDir,
    'o',
    realm.id.replace(/-/g, '').slice(0, 12),
  );
  const socketPath = join(runtimeDir, 'anchord.sock');

  if (socketPath.length > MAX_SOCKET_PATH) {
    throw new Error(
      `An observer's socket would be ${socketPath.length} bytes and the ` +
        `platform limit is ${MAX_SOCKET_PATH}: ${socketPath}`,
    );
  }

  return {
    ...base,
    name: `observer ${realm.name}`,
    runtimeDir,
    credentialsDir: join(runtimeDir, 'creds'),
    socketPath,
    tokenFile: join(runtimeDir, 'token'),
    pidFile: join(runtimeDir, 'anchord.pid'),
    allowCredentials: false,
  };
}

/** Linux's `sun_path`, less the NUL, as `loadAnchorConfig` checks. */
const MAX_SOCKET_PATH = 104;

/** Whether two address lists hold the same addresses, in any order. */
function sameMembers(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
