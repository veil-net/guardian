import { ConflictException } from '@nestjs/common';
import { AnchorClient } from '../anchor/anchor.client';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import type { RealmRow } from '../database/schema';
import { inline } from '../realm/realm.chain';

/**
 * The local runtime mode capabilities a node credential carries, derived from
 * the node's commissioned flags.
 *
 * `DEFENSE` is granted only when `node.defense` is `true`, following anchor's
 * design so `anchord` can export `conflux host-defense` metrics and
 * `stage="host_defense"` refusal records. In `anchor`, `CAPABILITY_DEFENSE`
 * alone authorizes the 5 active-defense RPC pairs (10 RPCs: Publish/Delete
 * for canary, tarpit, mirage, freeze-egress, and redirect), while DNS canary
 * `PublishDNS`/`DeleteDNS` require
 * **both** `CapPolicy` and `CapDefense`. Realm control powers (`TELEMETRY`,
 * `BLOCK`, `TAINT`, `SUBNETS`, `POLICY`, `DATA`, `ALL`) are NEVER granted to
 * node credentials.
 */
export function nodeCapabilities(node: {
  observer: boolean;
  flows: boolean;
  dataNode: boolean;
  defense?: boolean;
}): Capability[] {
  const caps: Capability[] = [];
  if (!node.observer) caps.push(Capability.CAPABILITY_PROTECT);
  if (node.flows) caps.push(Capability.CAPABILITY_DISCOVERY);
  if (node.dataNode) caps.push(Capability.CAPABILITY_DATA_NODE);
  if (node.defense) caps.push(Capability.CAPABILITY_DEFENSE);
  return caps;
}

/** What one issuance produced. */
export interface IssuedCredential {
  chain: string;
  issuedAt: string;
  notAfter: string;
}

const DAY_MS = 86_400_000;

/**
 * The window every node credential in this guardian's tree is issued for.
 *
 * ```
 * member node:   min(the configured window, its sub-realm's delegation)
 * genesis node:  the configured window
 * ```
 *
 * One clamp, and **the one that is deliberately absent is the point of the
 * product.**
 *
 * ## `days` — the revocation latency, and the only dial on it
 *
 * Revocation here is expiry plus this guardian refusing to renew. Nothing is
 * pushed, there is no list to distribute, and no node consults anything before
 * using a credential it already holds — so the window *is* the policy. This
 * guardian defaults to and caps it at ninety days; anchor signs whatever
 * lifetime it is given. What this expresses is the window an operator chose to
 * be wrong for.
 *
 * ## A member node's sub-realm delegation — clamped, and correctly
 *
 * Past its sub-realm's delegation a node's credential still verifies, as cut:
 * it keeps exchanging data with its realm and loses everything above it. So
 * issuing past the delegation would record a `notAfter` that promises more
 * than the holder has, and the clamp makes the node come back while the
 * delegation still holds.
 *
 * `traveller/api/src/ghost/ghost.credential.ts` argues this one at length and
 * the argument carries over unchanged: the subject here is a **leaf credential**,
 * and the holder's only possible response to either date is to renew. Collapsing
 * them into one `notAfter` tells the node exactly when to come back and hides
 * nothing it could have acted on. That is what distinguishes it from a
 * *delegation*, where the two dates mean different things to different people —
 * its own expiry, which the holder renews, against a sever date above it that
 * only the realm above can move.
 *
 * It also makes the renewal cycle self-correcting, which is what lets this
 * guardian's daemon host no anchor at all. A node clamped to its realm's
 * delegation must come back before that delegation lapses, and when it does it
 * is handed a chain built from the *current* delegation — so a renewed
 * delegation reaches the fleet through ordinary node renewals rather than
 * through `OfferRealmLinks` gossip, which would need a running anchor to offer
 * it to.
 *
 * ## …unless nothing can renew it: the run cut
 *
 * The clamp is only right while this guardian can re-sign the sub-realm: its
 * own delegation carries a level to spend (`pathLen` ≥ 1). After a downgrade
 * to 0 it cannot (`RealmService.renewDelegations`), and the clamp then turns a
 * cut into an outage: every credential in the sub-realm ends with its
 * delegation, renewal can only sign a window that has closed, and a fleet that
 * anchor would keep running within its realm stops.
 *
 * So for a sub-realm that cannot be re-signed (`resignable` false) the node
 * gets the ordinary window, as a genesis node does, even past a delegation that
 * has already lapsed. At that edge the sub-realm is cut from the guardian realm
 * and its nodes go on exchanging data with each other, which is what a lapsed
 * delegation means in anchor; the console says so. A credential that buys a
 * level again re-signs the sub-realm, and its nodes are clamped once more from
 * their next renewal.
 *
 * ## Guardian's own delegation from us — **not clamped, and this is the whole
 * argument for self-hosting**
 *
 * The guardian realm holds a delegation from the realm above it, and that
 * delegation can lapse. Clamping node credentials to it would be the obvious
 * consistency — every link in the chain respected — and it would be wrong. That
 * includes the genesis nodes, which sit in the guardian realm itself: the realm
 * row's `notAfter` is that delegation, so it is the one date this never reads
 * for them.
 *
 * It would hand whoever issued that delegation a switch that stops an operator's
 * self-hosted fleet. A billing lapse, a suspended account, an API that is down
 * for a week: any of those would, a month later, start expiring credentials on
 * machines in a building the issuer has never seen. That is the opposite of what
 * a self-hosted deployment is for, and an operator who bought one to be
 * independent would have bought nothing.
 *
 * It is also not what anchor does. A lapsed delegation **cuts** the tree at that
 * edge and revokes nothing (`anchor/docs/hierarchy.md`). Every anchor beneath
 * keeps its credential, its address and its realm; `Chain.CutDepth` records
 * where the still-live subtree begins; and `MayExchangeData` consults nothing
 * above, so two anchors in one realm "exchange data however badly the tree above
 * them is broken" (`internal/realm/policy.go`). What a lapse costs is the
 * issuer's bootstrap, the issuer's relays and the issuer's anchors as peers —
 * which is why this guardian's genesis nodes are the bootstrap list in every
 * manifest it writes, and why none of them points upward.
 *
 * So a chain issued while the link above was live may legitimately outlive
 * that link. Verifiers accept it with a `cutDepth` that says the branch is
 * running on its own; once a delegation actually lapses, `anchor`
 * (`realm.CanIssue` and `CheckChain`) freezes *new* issuance and renewal
 * beneath that expired link until a fresh delegation is adopted.
 *
 * ## `severedAt` is not a third clamp either
 *
 * For the same reason and one more: this guardian cannot move it even by
 * renewing. It is the link between the issuer and the realm above this one. It
 * is surfaced to the operator as a reachability date; once the delegation
 * above actually lapses, `anchor` (`realm.CanIssue` and `CheckChain`) freezes
 * new issuance and renewal beneath that expired link until a fresh delegation
 * is adopted.
 *
 * ## No subscription clamp
 *
 * There is nothing here to lapse. The operator runs this guardian; the only
 * money in the arrangement is between them and whoever issued the delegation
 * above, which is the clamp deliberately not applied.
 *
 * A window that has already closed is refused rather than issued. The case that
 * matters is commissioning into a sub-realm whose delegation lapsed while nobody
 * looked, and that this guardian could have re-signed: minting a credential that
 * is dead on arrival would look like success and fail at the first handshake.
 */
export function credentialWindow(options: {
  /** The realm this node is being admitted to. */
  realm: Pick<RealmRow, 'parentRealmId' | 'notAfter'>;
  days: number;
  /**
   * Whether this guardian can still re-sign a sub-realm's delegation: its own
   * carries `pathLen` ≥ 1 (`RealmService.resignable`). Read only for a
   * sub-realm; false is the run cut above.
   */
  resignable: boolean;
}): { notBefore: bigint; notAfter: bigint; notAfterIso: string } {
  // Whole seconds, which is all anchor signs: a window kept to the millisecond
  // would put a `notAfter` in the manifest up to a second past the one in its
  // chain.
  const now = Math.floor(Date.now() / 1000) * 1000;
  const { realm } = options;

  // The guardian realm has no parent here, and its `notAfter` is the delegation
  // from above: never a clamp. Nor is a sub-realm's that nothing can renew.
  const clamped = realm.parentRealmId !== null && options.resignable;
  const until =
    Math.floor(
      Math.min(
        now + options.days * DAY_MS,
        clamped ? realm.notAfter.getTime() : Infinity,
      ) / 1000,
    ) * 1000;

  if (until <= now) {
    throw new ConflictException(
      "The sub-realm's delegation expired at " +
        realm.notAfter.toISOString() +
        ', so no credential can be issued in it. Renew the sub-realm before ' +
        'commissioning nodes into it.',
    );
  }

  return {
    notBefore: BigInt(now) * 1_000_000n,
    notAfter: BigInt(until) * 1_000_000n,
    notAfterIso: new Date(until).toISOString(),
  };
}

/**
 * Admits one anchor to a realm.
 *
 * A free function because the node service and its renewal path both need it and
 * neither owns the other. It takes the realm's root and chain rather than the
 * realm service, so the dependency stays one-way.
 */
export async function issueNodeCredential(options: {
  client: AnchorClient;
  realm: RealmRow;
  rootSeed: Buffer;
  anchorId: string;
  /** The compartments the node runs in. The credential commits to them. */
  taints: string[];
  /** Runtime mode capabilities (`nodeCapabilities`), never cross-node realm control powers. */
  caps: Capability[];
  days: number;
  /** Whether the realm's delegation can still be re-signed (`credentialWindow`). */
  resignable: boolean;
}): Promise<IssuedCredential> {
  const window = credentialWindow({
    realm: options.realm,
    days: options.days,
    resignable: options.resignable,
  });

  const { chain } = await options.client.issueAnchorCred({
    root: inline(options.rootSeed),
    rootPassphrase: undefined,
    parentChain: Buffer.from(options.realm.chain, 'base64'),
    member: options.anchorId,
    notBeforeUnixNanos: window.notBefore,
    notAfterUnixNanos: window.notAfter,

    /**
     * Only the node's commissioned runtime mode bits (`CAPABILITY_PROTECT`,
     * `CAPABILITY_DISCOVERY`, `CAPABILITY_DATA_NODE`, and `CAPABILITY_DEFENSE`
     * when `defense` is enabled — note `anchor` overloads `CAPABILITY_DEFENSE`
     * to also authorize the 5 active-defense RPC pairs (10 RPCs:
     * Publish/Delete for canary, tarpit, mirage, freeze-egress, and redirect),
     * while DNS canary
     * `PublishDNS`/`DeleteDNS` require both `CAPABILITY_POLICY` and
     * `CAPABILITY_DEFENSE`). Realm control powers (`TELEMETRY`, `BLOCK`,
     * `TAINT`, `SUBNETS`, `POLICY`, `DATA`, `ALL`) are strictly withheld from
     * node credentials.
     */
    caps: options.caps,

    /**
     * Committed to, so the node must start under exactly these names and may
     * present no others. Empty is the realm's default compartment. A renewal
     * that moved them would be refused by the node as a restart, not a renewal
     * (`REASON_CRED_TAINTS`), so this is always the set it was commissioned
     * with.
     */
    taints: options.taints,
  });

  return {
    chain: Buffer.from(chain).toString('base64'),
    issuedAt: new Date().toISOString(),
    notAfter: window.notAfterIso,
  };
}
