import { Injectable, Logger } from '@nestjs/common';

import { AnchorClient } from '../anchor/anchor.client';
import {
  Capability,
  CredentialLink_Kind,
} from '../anchor/gen/anchor/v1/credentials';

/** A `Secret` carrying its material rather than a path the daemon would open. */
export const inline = (value: Buffer) => ({
  source: { $case: 'inline' as const, inline: value },
});

export const toNanos = (at: Date): bigint => BigInt(at.getTime()) * 1_000_000n;

/**
 * anchor's capability bits over a realm and its subtree, by the name guardian
 * uses for each:
 * - `telemetry`: read a member's own report
 * - `block`, `taint`, `subnets`, `policy`, `data`, `defense`: control & policy powers
 * - `discovery`, `protect`, `dataNode`: guardian subscription / section gates
 */
export type Power =
  | 'telemetry'
  | 'block'
  | 'taint'
  | 'subnets'
  | 'policy'
  | 'data'
  | 'defense'
  | 'discovery'
  | 'protect'
  | 'dataNode';

/** The powers an admin node or CLI control credential can hold for actions. */
export type ControlPower =
  'block' | 'taint' | 'subnets' | 'policy' | 'data' | 'defense';

export const POWERS: readonly Power[] = [
  'telemetry',
  'block',
  'taint',
  'subnets',
  'policy',
  'data',
  'defense',
  'discovery',
  'protect',
  'dataNode',
];

/** Each power as a credential request names it. */
export const CAPABILITY: Record<Power, Capability> = {
  telemetry: Capability.CAPABILITY_TELEMETRY,
  block: Capability.CAPABILITY_BLOCK,
  taint: Capability.CAPABILITY_TAINT,
  subnets: Capability.CAPABILITY_SUBNETS,
  policy: Capability.CAPABILITY_POLICY,
  data: Capability.CAPABILITY_DATA,
  defense: Capability.CAPABILITY_DEFENSE,
  discovery: Capability.CAPABILITY_DISCOVERY,
  protect: Capability.CAPABILITY_PROTECT,
  dataNode: Capability.CAPABILITY_DATA_NODE,
};

/** Which powers a chain grants. */
export type Grants = Record<Power, boolean>;

/** What a verified chain says about the realm at the end of it. */
export interface VerifiedChain {
  /** Every realm from the pinned genesis down to this one. */
  realmPath: string[];

  /**
   * How many further levels this realm may delegate: the chain's budget as
   * anchor counts it (`pathBudget`), which is the last delegation's `pathLen`
   * unless a link above it left less.
   */
  pathLen: number;

  /**
   * Which powers every delegation in the chain grants, and so which an anchor
   * this realm admits can be given: a power is intersected down the chain, so
   * one link withholding it withholds it from everything beneath.
   */
  grants: Grants;

  /** Effective subtree limits narrowed across delegation links (0 = unlimited). */
  maxRealms: number;
  maxNodes: number;

  /** The last delegation's window, as it is signed rather than as a document says. */
  notBefore: Date;
  notAfter: Date;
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
 * One signature per verification -- at ingestion and re-adoption, a renewal,
 * each sub-realm re-signed, and `RealmService.grants` when its chain changes.
 * That is the right price for the difference between "the tree says" and "this
 * file claims". The probe's identity is drawn once and reused: its credential
 * is discarded, so nothing about it needs to be new.
 */
@Injectable()
export class RealmChainVerifier {
  private readonly logger = new Logger(RealmChainVerifier.name);

  /** The probe's AnchorID, drawn at the first verification. */
  private probe?: Promise<string>;

  constructor(private readonly anchor: AnchorClient) {}

  async verify(options: {
    /** The chain to check, genesis down to the realm being verified. */
    chain: Buffer;
    /** That realm's root seed — needed to sign the probe. */
    rootSeed: Buffer;
    /** The genesis public key, hex, out of the ingested credential. */
    genesis: string;
  }): Promise<VerifiedChain> {
    this.probe ??= this.anchor.generateIdentity().then(
      (identity) => identity.id,
      (error: unknown) => {
        this.probe = undefined;
        throw error;
      },
    );
    const member = await this.probe;

    const now = new Date();
    const { chain } = await this.anchor.issueAnchorCred({
      root: inline(options.rootSeed),
      rootPassphrase: undefined,
      parentChain: options.chain,
      member,
      notBeforeUnixNanos: toNanos(now),
      // A minute. It is discarded before it could be used and never leaves this
      // process, so the window only has to be long enough not to be refused as
      // already closed.
      notAfterUnixNanos: toNanos(new Date(now.getTime() + 60_000)),
      caps: [],
      taints: [],
    });

    return this.read(Buffer.from(chain), options.genesis);
  }

  /**
   * Verifies a chain that already ends in an anchor credential -- an admin
   * node's, say -- against the genesis, and reads its realm back: `verify`
   * without the probe, for a caller that has just signed one of its own.
   */
  async read(anchorChain: Buffer, genesis: string): Promise<VerifiedChain> {
    const read = await this.anchor.inspectCredential(
      anchorChain,
      inline(Buffer.from(genesis, 'hex')),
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
      // Not an error. A cut realm's existing pre-lapse anchors keep running
      // within their sub-realms (while new issuance beneath the expired link
      // pauses until a fresh delegation is adopted) — warn the operator so they
      // know why the link above is disconnected.
      this.logger.warn(
        `The tree is cut at depth ${read.cutDepth}: this realm is separated from ` +
          'the one above it; existing nodes keep running within itself while ' +
          'new issuance pauses until renewed.',
      );
    }

    return {
      realmPath: read.realmPath,
      pathLen: pathBudget(delegations.map((link) => link.pathLen)),
      grants: grantsOf(delegations.map((link) => link.caps)),
      maxRealms: quotaBudget(delegations.map((link) => link.maxRealms)),
      maxNodes: quotaBudget(delegations.map((link) => link.maxNodes)),
      notBefore: fromNanos(last.notBeforeUnixNanos),
      notAfter: fromNanos(last.notAfterUnixNanos),
    };
  }
}

const fromNanos = (nanos: bigint): Date => new Date(Number(nanos / 1_000_000n));

/**
 * anchor's capability bits, as `CredentialLink.caps` carries them
 * (`internal/realm/cred.go`). The low sixteen are reserved, and `ALL` is every
 * power, including those a later build defines.
 */
const BIT: Record<Power, bigint> = {
  telemetry: 1n << 16n,
  subnets: 1n << 17n,
  block: 1n << 18n,
  taint: 1n << 19n,
  policy: 1n << 20n,
  data: 1n << 21n,
  defense: 1n << 22n,
  discovery: 1n << 23n,
  protect: 1n << 24n,
  dataNode: 1n << 25n,
};
const ALL = 1n << 63n;

/**
 * Effective subtree limit across delegation links: the minimum positive value,
 * or 0 (unlimited) when every link leaves it unbounded.
 */
export function quotaBudget(limits: number[]): number {
  let effective = 0;
  for (const n of limits) {
    if (n > 0 && (effective === 0 || n < effective)) effective = n;
  }
  return effective;
}

/**
 * The levels a chain's delegations leave beneath its last realm, as anchor
 * counts them (`narrow` in `internal/realm/realm.go`): seven below the genesis
 * — eight links at most, the anchor's own among them — and below each
 * delegation whatever it allowed, never more than was left less the level it
 * spends. So a delegation cannot hand out more depth than it was given, however
 * it signs, and anchor refuses to sign past this.
 */
export function pathBudget(pathLens: number[]): number {
  const budget = pathLens.reduce(
    (left, pathLen) => (pathLen < left ? pathLen : left - 1),
    MAX_DELEGATIONS,
  );

  return Math.max(budget, 0);
}

/** anchor's `maxDelegations`: `MaxChainDepth`, eight, less the anchor's own link. */
const MAX_DELEGATIONS = 7;

/** What a chain grants: each power that every one of its delegations grants. */
export function grantsOf(links: bigint[]): Grants {
  const every = (bit: bigint) =>
    links.length > 0 &&
    links.every((caps) => (caps & ALL) !== 0n || (caps & bit) !== 0n);

  return {
    telemetry: every(BIT.telemetry),
    block: every(BIT.block),
    taint: every(BIT.taint),
    subnets: every(BIT.subnets),
    policy: every(BIT.policy),
    data: every(BIT.data),
    defense: every(BIT.defense),
    discovery: every(BIT.discovery),
    protect: every(BIT.protect),
    dataNode: every(BIT.dataNode),
  };
}
