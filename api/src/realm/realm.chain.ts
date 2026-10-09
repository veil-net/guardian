import { Injectable, Logger } from '@nestjs/common';

import { AnchorClient } from '../anchor/anchor.client';
import { CredentialLink_Kind } from '../anchor/gen/anchor/v1/credentials';

/** A `Secret` carrying its material rather than a path the daemon would open. */
export const inline = (value: Buffer) => ({
  source: { $case: 'inline' as const, inline: value },
});

export const toNanos = (at: Date): bigint => BigInt(at.getTime()) * 1_000_000n;

/** What a verified chain says about the realm at the end of it. */
export interface VerifiedChain {
  /** Every realm from the pinned genesis down to this one. */
  realmPath: string[];

  /** How many further levels the last delegation permits. */
  pathLen: number;

  /**
   * Whether every delegation in the chain grants `CAPABILITY_TELEMETRY`, which
   * is what an anchor this realm admits needs to order telemetry from the
   * others: a power is intersected down the chain, so one link withholding it
   * withholds it from everything beneath.
   */
  grantsTelemetry: boolean;
}

/**
 * Verifies a delegation chain, which cannot be done directly.
 *
 * **`InspectCredential` on a delegation chain checks nothing**, and this is
 * anchor's design rather than a gap. `CheckChain` binds a chain to the AnchorID
 * it admits, so a chain ending in a realm credential has no subject and the
 * daemon says exactly that: *"the chain does not end in an anchor credential, so
 * there is no subject to bind it to and nothing to check it for."*
 *
 * It still parses. It still returns a `realmPath`, a `cutDepth` and a `pathLen`
 * — all of them read out of the bytes, none of them checked against anything.
 * **That is the trap this class exists to avoid.** A guardian that read its
 * delegation budget out of a parse would be enforcing a number whoever wrote the
 * document chose, which is worse than enforcing none: it looks like a control.
 *
 * So: mint one throwaway anchor credential under the realm, and inspect *that*
 * against the pinned genesis. It ends in an anchor credential, so the daemon
 * runs the same `CheckChain` an inbound handshake runs — every signature, every
 * issuer-to-subject link, every path-length budget, from the genesis down. The
 * identity is discarded; only the answer is kept.
 *
 * One signature per verification, on a path that runs at ingestion and when a
 * sub-realm is minted. That is the right price for the difference between "the
 * tree says" and "this file claims".
 */
@Injectable()
export class RealmChainVerifier {
  private readonly logger = new Logger(RealmChainVerifier.name);

  constructor(private readonly anchor: AnchorClient) {}

  async verify(options: {
    /** The chain to check, genesis down to the realm being verified. */
    chain: Buffer;
    /** That realm's root seed — needed to sign the probe. */
    rootSeed: Buffer;
    /** The genesis public key, hex, out of the ingested credential. */
    genesis: string;
  }): Promise<VerifiedChain> {
    const probe = await this.anchor.generateIdentity();

    const now = new Date();
    const { chain } = await this.anchor.issueAnchorCred({
      root: inline(options.rootSeed),
      rootPassphrase: undefined,
      parentChain: options.chain,
      member: probe.id,
      notBeforeUnixNanos: toNanos(now),
      // A minute. It is discarded before it could be used and never leaves this
      // process, so the window only has to be long enough not to be refused as
      // already closed.
      notAfterUnixNanos: toNanos(new Date(now.getTime() + 60_000)),
      caps: [],
      taints: [],
    });

    const read = await this.anchor.inspectCredential(
      Buffer.from(chain),
      inline(Buffer.from(options.genesis, 'hex')),
    );

    if (!read.verified) {
      throw new Error(
        `The delegation does not verify against the genesis root it names: ` +
          `${read.verifyReason}`,
      );
    }

    // The last *realm* link, not the last link — the probe's own anchor
    // credential is on the end and carries a pathLen of zero, which would read
    // as "this realm may not delegate" on every realm in the tree.
    const delegations = read.links.filter(
      (link) => link.kind === CredentialLink_Kind.KIND_REALM,
    );
    const last = delegations.at(-1);

    if (!last) {
      throw new Error(
        'The chain contains no delegation, so it admits anchors directly to the ' +
          'genesis realm. That is not a realm this guardian can run.',
      );
    }

    if (read.cutDepth > 0) {
      // Not an error. A cut realm still signs for everything beneath it, which
      // is the whole point — but an operator should know before they wonder why
      // nothing of ours answers.
      this.logger.warn(
        `The tree is cut at depth ${read.cutDepth}: this realm is separated from ` +
          'the one above it and keeps running within itself.',
      );
    }

    return {
      realmPath: read.realmPath,
      pathLen: last.pathLen,
      grantsTelemetry: delegations.every((link) =>
        grants(link.caps, TELEMETRY),
      ),
    };
  }
}

/** anchor's capability bits, as `CredentialLink.caps` carries them. */
const TELEMETRY = 1n << 16n;
const ALL = 1n << 63n;

/** Whether a link's caps include `bit`: named, or every power. */
function grants(caps: bigint, bit: bigint): boolean {
  return (caps & ALL) !== 0n || (caps & bit) !== 0n;
}
