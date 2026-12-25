import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';

import { AnchorClient } from '../anchor/anchor.client';
import { isPinnedRefusal } from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';
import type { GuardianConfig } from '../config/guardian.config';
import { parseGuardianCredential } from '../guardian/guardian.credential';
import { inline, RealmChainVerifier, toNanos } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';

/**
 * The realm id a genesis public key names, as anchor derives it
 * (`internal/id`, `Derive` and `DeriveRealm`):
 *
 *     "realm" + base32(SHA3-256("veilnet/anchor/id/v1" || 0x00 || suite || key))
 *
 * in lowercase without padding. The suite is the one byte `internal/suite` gives a
 * key of that length — `ForSignPublicKey`: ML-DSA-87 (2592 bytes) is 0x01 and
 * ML-DSA-65 (1952) 0x02 — so the key names its suite, as it does for anchor.
 *
 * This is the value a release build of `anchord` is pinned to (`-X
 * pinnedGenesis`), and so the pin a conflux release has to carry for this guardian.
 */
export function realmIdOf(publicKeyHex: string): string {
  const key = Buffer.from(publicKeyHex, 'hex');
  const suite = SUITE_BY_KEY_LENGTH[key.length];
  if (suite === undefined) {
    throw new Error(
      `A ${key.length}-byte genesis key is no ML-DSA public key anchor knows.`,
    );
  }
  const digest = createHash('sha3-256')
    .update('veilnet/anchor/id/v1')
    .update(Buffer.from([0x00, suite]))
    .update(key)
    .digest();

  return `realm${base32(digest)}`;
}

/** `internal/suite`: each suite's packed public key length, and its byte. */
const SUITE_BY_KEY_LENGTH: Record<number, number> = { 2592: 0x01, 1952: 0x02 };

/** RFC 4648 base32, lowercase and unpadded: anchor's `id.Encoding`. */
function base32(bytes: Buffer): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];

  return out;
}

/** What a pin is proven against: this guardian's realm, and the genesis above it. */
export interface Tree {
  /** The genesis public key, hex. */
  genesis: string;
  /** The delegation from the genesis down to this guardian's realm. */
  chain: Buffer;
  /** This guardian's realm root seed: what signs the probe. */
  rootSeed: Buffer;
  /** Delegation expiry; when lapsed, `anchord` refuses signing new probe credentials. */
  notAfter?: Date;
  /** When the link above this realm was severed, if sooner than `notAfter`. */
  severedAt: Date | null;
}

/**
 * The signer's `anchord` is not pinned to this guardian's tree. `message` is shown
 * to operators and in a refusal, so it names the two realm ids and nothing local.
 */
export class PinRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PinRefused';
  }
}

/**
 * Proves the `anchord` the signer runs is pinned to the genesis this guardian's
 * realm descends from.
 *
 * **Asked, not read.** A release build's pin is garbled into it, so nothing short of
 * the daemon can say what it is, and two questions settle it:
 *
 *  - **Is it pinned at all?** A root of no tree's, drawn for the purpose, is asked to
 *    issue as a genesis. A pinned build refuses (`REASON_REALM_ROOT_PINNED`, naming
 *    the one genesis it accepts); one that signs is pinned to nothing, and is refused.
 *  - **Is it pinned here?** It is asked to sign beneath this guardian's realm, as
 *    `RealmChainVerifier` does: a pinned build signs only under a parent chain that
 *    begins at its genesis, and the result is checked against the genesis key. So
 *    the pin is the realm id that key derives (`realmIdOf`), and that is checked
 *    against the realm the daemon itself reads at the head of the chain.
 *
 * Both answers are throwaway credentials, discarded before they could be used.
 */
@Injectable()
export class ConfluxPin {
  /** The pin last proven, and the `anchord` it was proven on. */
  private proven: { anchordSha256: string; pin: string } | null = null;

  /** The probe's AnchorID, drawn at the first proof. */
  private member?: Promise<string>;

  constructor(
    private readonly anchor: AnchorClient,
    private readonly verifier: RealmChainVerifier,
    private readonly realms: RealmService,
    private readonly config: ConfigService,
  ) {}

  /** The pin proven on an `anchord`, by its digest, or null if it has not been. */
  pinOf(anchordSha256: string): string | null {
    return this.proven?.anchordSha256 === anchordSha256
      ? this.proven.pin
      : null;
  }

  /**
   * The tree to prove against: the realm this guardian holds, or, before one has
   * been ingested, the mounted credential's. Null with neither, or a credential
   * that does not parse — which `GuardianService` reports on its own.
   */
  async tree(): Promise<Tree | null> {
    if (await this.realms.adopted()) {
      const [root, g] = await Promise.all([
        this.realms.root(),
        this.realms.guardianRow(),
      ]);

      return {
        genesis: g.genesis,
        chain: Buffer.from(root.chain, 'base64'),
        rootSeed: this.realms.rootSeed(root),
        notAfter: root.notAfter,
        severedAt: g.severedAt,
      };
    }

    const raw = this.config.get<GuardianConfig['credential']>(
      'guardian.credential',
    );
    if (!raw) return null;
    try {
      const credential = parseGuardianCredential(raw, 'The realm credential');

      return {
        genesis: credential.genesis,
        chain: Buffer.from(credential.chain, 'base64'),
        rootSeed: Buffer.from(credential.key, 'hex'),
        notAfter: new Date(credential.notAfter),
        severedAt: credential.severedAt ? new Date(credential.severedAt) : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Proves the signer now running is pinned to `tree`'s genesis, and records the
   * pin against `anchordSha256`, the `anchord` it runs.
   *
   * Rejects with `PinRefused` when it is pinned elsewhere or nowhere; with anything
   * else (a daemon not answering, a chain that does not verify) as it came.
   */
  async prove(tree: Tree, anchordSha256: string): Promise<string> {
    const pin = realmIdOf(tree.genesis);
    const member = await this.probe();
    const now = new Date();

    // Pinned at all: a root of no tree may not issue as a genesis. The refusal
    // is the answer asked for, so it is not logged as a fault.
    const stranger = await this.anchor.generateRealmRoot();
    let refused = false;
    let pinnedTo: string | null = null;
    try {
      await this.anchor.issueAnchorCred(
        {
          root: inline(stranger.seed),
          rootPassphrase: undefined,
          parentChain: Buffer.alloc(0),
          member,
          notBeforeUnixNanos: toNanos(now),
          // A minute: discarded before it could be used.
          notAfterUnixNanos: toNanos(new Date(now.getTime() + 60_000)),
          caps: [],
          taints: [],
        },
        Reason.REASON_REALM_ROOT_PINNED,
      );
    } catch (error) {
      if (!isPinnedRefusal(error)) throw error;
      refused = true;
      // anchor names the genesis it accepts ("…, and only realm… is one"); read
      // when it is there, for the message, and never relied on.
      pinnedTo =
        /only (realm[a-z2-7]+) is one/.exec(error.cause.details)?.[1] ?? null;
    }
    if (!refused) {
      throw new PinRefused(
        'its anchord is not pinned to a genesis, so it would sign for any ' +
          'realm root',
      );
    }
    if (pinnedTo !== null && pinnedTo !== pin) {
      throw new PinRefused(
        `its anchord is pinned to ${pinnedTo}, and this guardian's realm ` +
          `descends from ${pin}`,
      );
    }

    // Pinned here: it signs beneath this guardian's realm, and what it signed
    // verifies against the genesis key.
    let head: string | undefined;
    try {
      const verified = await this.verifier.verify({
        chain: tree.chain,
        rootSeed: tree.rootSeed,
        genesis: tree.genesis,
      });
      head = verified.realmPath[0];
    } catch (error) {
      if (!isPinnedRefusal(error)) throw error;
      throw new PinRefused(
        `its anchord is pinned to ${pinnedTo ?? 'another genesis'}, and this ` +
          `guardian's realm descends from ${pin}`,
      );
    }
    if (head !== pin) {
      throw new Error(
        `anchord reads ${head} at the head of this guardian's chain, but its ` +
          `genesis key derives ${pin}`,
      );
    }

    this.proven = { anchordSha256, pin };

    return pin;
  }

  private probe(): Promise<string> {
    return (this.member ??= this.anchor.generateIdentity().then(
      (identity) => identity.id,
      (error: unknown) => {
        this.member = undefined;
        throw error;
      },
    ));
  }
}
