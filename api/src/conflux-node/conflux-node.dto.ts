import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsIP,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { isIPv4, isIPv6 } from 'node:net';

import { AbsentOrSet, NAME, trim } from '../common/dto';
import { parseIpv6Groups } from '../realm-control/realm-control.dto';
import {
  nodes,
  type FallbackCarriers,
  type FallbackTls,
  type NodeFallback,
  type NodeRenewalRow,
  type NodeRow,
} from '../database/schema';
import { FALLBACK_CARRIERS, FALLBACK_TLS } from './conflux-node.fallback';
import { ANCHOR_ID } from './conflux-node.manifest';

/**
 * What conflux will carry as a compartment label (`internal/config/spec.go`,
 * `ValidateTaint`).
 *
 * Printable ASCII, and none of space, comma, `+` or `@`: a comma would split one
 * label into two, and `+` and `@` bind a served network to compartments
 * (`SUBNET@a+b`), so conflux refuses all three at import. The ranges below are
 * `!` to `*`, `-` to `?` and `A` to `~`.
 *
 * Deliberately a shade stricter than conflux, which accepts any printing UTF-8.
 * Excluding it keeps `@Length` exact: the limit is 64 *bytes*, and a JavaScript
 * string length only equals a byte count while the characters are ASCII.
 *
 * Restated rather than imported because this is the last point a bad label can
 * be refused to somebody's face. Past here it reaches a manifest, and the
 * complaint arrives from conflux at import, about a value chosen at
 * commissioning.
 */
export const TAINT = /^[\x21-\x2a\x2d-\x3f\x41-\x7e]+$/;

const MULTICAST_V4 = /^(22[4-9]|23\d)\./;

const UINT64_MAX = (1n << 64n) - 1n;
const BYTE_SIZE_MULTIPLIERS: Record<string, bigint> = {
  '': 1n,
  b: 1n,
  kb: 1_000n,
  mb: 1_000_000n,
  gb: 1_000_000_000n,
  tb: 1_000_000_000_000n,
  pb: 1_000_000_000_000_000n,
  kib: 1n << 10n,
  mib: 1n << 20n,
  gib: 1n << 30n,
  tib: 1n << 40n,
  pib: 1n << 50n,
};

/**
 * Validates an optional positive byte-size quota hint for a data node, matching
 * `anchor/internal/dataspec/dataspec.go:ParseByteSize` (plus requiring > 0 and <= 32 chars).
 */
export function validateDataMaxSize(raw: string): string | null {
  if (typeof raw !== 'string') return 'dataMaxSize must be a string.';
  const value = raw.trim();
  if (!value) return 'dataMaxSize must not be empty.';
  if (value.length > 32) {
    return 'dataMaxSize must be at most 32 characters.';
  }
  const m = /^(\d+)\s*([a-zA-Z]*)$/.exec(value);
  if (!m) {
    return 'dataMaxSize must be a positive integer with optional unit (B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, or PiB).';
  }
  const num = BigInt(m[1]);
  if (num > UINT64_MAX) {
    return 'dataMaxSize overflows uint64.';
  }
  const unit = m[2].toLowerCase();
  if (!Object.hasOwn(BYTE_SIZE_MULTIPLIERS, unit)) {
    return `Unknown byte size unit "${m[2]}" (want B, KB, MB, GB, TB, PB, KiB, MiB, GiB, TiB, or PiB).`;
  }
  const mult = BYTE_SIZE_MULTIPLIERS[unit];
  const total = num * mult;
  if (total === 0n) {
    return 'dataMaxSize must be greater than zero.';
  }
  if (total > UINT64_MAX) {
    return 'dataMaxSize overflows uint64.';
  }
  return null;
}

/**
 * Validates an optional site / failure-domain display label for a data node.
 * Rejects empty strings, control characters, and values exceeding 64 UTF-8 bytes.
 */
export function validateDataZone(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'dataZone must not be empty.';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) {
    return 'dataZone must not contain control characters.';
  }
  if (Buffer.byteLength(value, 'utf8') > 64) {
    return 'dataZone must be at most 64 bytes of UTF-8.';
  }
  return null;
}

/**
 * Validates an optional read-only S3 gateway listen hint (`overlay:<port>` or
 * `<ip>:<port>`), matching `anchor/internal/dataspec/dataspec.go:ValidateS3Listen`.
 * Rejects wildcard (`0.0.0.0`, `::`), multicast, port 0, URLs, credentials, and paths.
 */
export function validateS3Endpoint(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'S3 endpoint hint must not be empty.';
  if (value.length > 128)
    return 'S3 endpoint hint must be at most 128 characters.';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f\s/@?#]/.test(value)) {
    return 'S3 endpoint hint must be overlay:<port> or <ip>:<port> without credentials, schemes, or paths.';
  }
  if (value.toLowerCase().startsWith('overlay:')) {
    const portStr = value.slice('overlay:'.length);
    if (!/^[1-9]\d{0,4}$/.test(portStr) || Number(portStr) > 65_535) {
      return 'S3 overlay port must be an integer from 1 to 65535.';
    }
    return null;
  }
  let host: string;
  let portStr: string;
  let bracketed = false;
  if (value.startsWith('[')) {
    bracketed = true;
    const close = value.indexOf(']');
    if (close === -1 || value[close + 1] !== ':') {
      return 'S3 endpoint hint must be overlay:<port> or <ip>:<port>.';
    }
    host = value.slice(1, close);
    portStr = value.slice(close + 2);
  } else {
    const colon = value.lastIndexOf(':');
    if (colon === -1 || value.indexOf(':') !== colon) {
      return 'S3 endpoint hint must be overlay:<port> or <ip>:<port>.';
    }
    host = value.slice(0, colon);
    portStr = value.slice(colon + 1);
  }
  if (!/^[1-9]\d{0,4}$/.test(portStr) || Number(portStr) > 65_535) {
    return 'S3 endpoint port must be an integer from 1 to 65535.';
  }
  if (!bracketed) {
    if (!isIPv4(host)) {
      return 'S3 endpoint hint must be overlay:<port> or <ip>:<port>.';
    }
    if (host === '0.0.0.0') {
      return 'S3 endpoint hint must not use an unspecified wildcard address.';
    }
    if (MULTICAST_V4.test(host)) {
      return 'S3 endpoint hint must not use a multicast address.';
    }
    return null;
  }
  if (!isIPv6(host)) {
    return 'S3 endpoint hint must be overlay:<port> or <ip>:<port>.';
  }
  const groups = parseIpv6Groups(host);
  if (!groups) {
    return 'S3 endpoint hint must be overlay:<port> or <ip>:<port>.';
  }
  const allZero = groups.every((g) => g === 0);
  if (allZero) {
    return 'S3 endpoint hint must not use an unspecified wildcard address.';
  }
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) {
    return 'S3 endpoint hint must not use a multicast address.';
  }
  // IPv4-mapped ::ffff:0:0/96: check unspecified and multicast v4
  const isV4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (isV4Mapped) {
    const firstOctet = (groups[6] >> 8) & 0xff;
    const isZeroV4 = groups[6] === 0 && groups[7] === 0;
    const isMulticastV4 = firstOctet >= 224 && firstOctet <= 239;
    if (isZeroV4 || isMulticastV4) {
      return 'S3 endpoint hint must not use an unspecified or multicast address.';
    }
  }
  return null;
}

/**
 * Stream-fallback listener settings when commissioning a genesis node.
 * Omitted sub-fields take their defaults (`443`, `self-signed`, `/anchor`).
 */
export class CommissionNodeFallbackDto {
  @IsIn(FALLBACK_CARRIERS)
  carriers!: FallbackCarriers;

  @AbsentOrSet()
  @IsInt()
  @Min(1)
  @Max(65_535)
  listenPort?: number;

  @AbsentOrSet()
  @IsIn(FALLBACK_TLS)
  tls?: FallbackTls;

  @AbsentOrSet()
  @IsString()
  @Length(0, 253)
  @trim()
  domain?: string;

  @AbsentOrSet()
  @IsString()
  @Length(1, 255)
  @trim()
  path?: string;
}

/**
 * Full stream-fallback settings on PATCH: all four core fields are required so
 * a partial edit never silently resets another field to a default.
 */
export class UpdateNodeFallbackDto {
  @IsIn(FALLBACK_CARRIERS)
  carriers!: FallbackCarriers;

  @IsInt()
  @Min(1)
  @Max(65_535)
  listenPort!: number;

  @IsIn(FALLBACK_TLS)
  tls!: FallbackTls;

  @AbsentOrSet()
  @IsString()
  @Length(0, 253)
  @trim()
  domain?: string;

  @IsString()
  @Length(1, 255)
  @trim()
  path!: string;
}

/**
 * Commissioning one machine.
 *
 * **There is no `role` here, and that is the point.** What a node does follows
 * from the realm it is in — a node in the guardian's own realm is a genesis
 * node, a node in a sub-realm is a member — so accepting it would make the
 * combinations that do not exist askable for. A "genesis node" in a sub-realm is
 * a bootstrap address nothing beneath it can use; a "member node" in the
 * guardian realm is a machine in the tier that carries everyone's traffic and
 * can read none of it. Both would mint cleanly and fail as something else.
 *
 * `address` and `taints` **are** here, and both are optional. The realm's range
 * still decides an address when none is given — lowest free first, inside the
 * transaction that inserts the row — and no taint is a real answer too: the
 * realm's shared compartment. What changed is that an operator who has
 * already written a machine into a routing table, or who runs compartments
 * inside a realm, can say so at commissioning rather than editing each machine
 * afterwards.
 */
export class CommissionNodeDto {
  @IsString()
  @Length(1, 64)
  @Matches(NAME)
  @trim()
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;

  /**
   * `host:port`, as a client dials it. **Genesis nodes only**, and required
   * there.
   *
   * Refused on a member node rather than ignored. Both directions are errors
   * because both are somebody believing something untrue about their tree, and
   * a field that is silently dropped on one path and load-bearing on another is
   * the kind of difference an operator discovers by wondering why it will not
   * stick.
   */
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @trim()
  publicAddr?: string;

  /**
   * The overlay address this machine should hold, out of its realm's range.
   *
   * A bare address, not a prefix: the realm's `cidr` decides the prefix and a
   * caller repeating it could only disagree. Containment and collision are
   * checked against the realm inside the allocating transaction, so asking for
   * an address in another realm's range, or one an active node already holds,
   * is refused rather than written.
   *
   * Omit it and the allocator picks the lowest free one, which is what almost
   * everybody should do. This exists for the machine whose address is already in
   * somebody's firewall.
   */
  @IsOptional()
  @IsIP()
  @trim()
  address?: string;

  /**
   * The compartments this machine sits in, inside its realm. Its credential
   * commits to them, so it starts under exactly these and no others.
   *
   * Empty or omitted is the realm's default compartment, which every untainted
   * node in the realm shares: one flat network, which is what a sub-realm
   * usually is.
   *
   * anchor's rule is containment rather than overlap: two anchors exchange data
   * only if one carries every taint the other does. So listing two here narrows
   * this machine to peers that carry both, which is rarely what somebody means
   * the first time.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  @Matches(TAINT, { each: true })
  taints?: string[];

  /**
   * Whether the node exports flow records: who it talks to, on what port, and
   * how much. On unless turned off here. They are recorded by conflux's
   * observer, which the console's commands start (`conflux up --observe`), so
   * turning them off later is `conflux up --no-observe` on the machine, and on
   * again for one commissioned with them off `conflux up --observe --export
   * <collector>`: its export block says flows off until `--export` turns them on.
   */
  @IsOptional()
  @IsBoolean()
  flows?: boolean;

  /**
   * Forward-only gateway mode (member nodes only). Skips overlay IPv4
   * allocation and writes `gateway: true` into the manifest.
   */
  @AbsentOrSet()
  @IsBoolean()
  gateway?: boolean;

  /**
   * Observer only (member nodes only): the machine runs `conflux observe`,
   * conflux's observer and no anchor, so it joins no overlay and takes no
   * overlay IPv4 address. Its flow records stay on, and it takes no gateway.
   * The manifest is a member's, unchanged; only the commands to run differ.
   */
  @AbsentOrSet()
  @IsBoolean()
  observer?: boolean;

  /**
   * Internet exit hint (member gateway nodes only; requires `gateway: true`).
   * Writes `exit: true` into the manifest so `conflux enrol` prints the
   * `--serve-exit --gateway` command.
   */
  @AbsentOrSet()
  @IsBoolean()
  exit?: boolean;

  /**
   * PQC RAID data-node hint (genesis, member, or gateway nodes; refused on observers).
   * Writes `dataNode: true` into the manifest so `conflux enrol` prints `conflux datanode` / `--data`.
   */
  @AbsentOrSet()
  @IsBoolean()
  dataNode?: boolean;

  /** Defence sensor / active-defence role flag (refused on observers). */
  @AbsentOrSet()
  @IsBoolean()
  defense?: boolean;

  /** Optional failure-domain / site display label for a data node (requires `dataNode: true`). */
  @AbsentOrSet()
  @IsString()
  @Length(1, 64)
  @trim()
  dataZone?: string;

  /** Optional read-only S3 gateway listen hint (`overlay:<port>` or `<ip>:<port>`; requires `dataNode: true`). */
  @AbsentOrSet()
  @IsString()
  @Length(1, 128)
  @trim()
  dataS3Endpoint?: string;

  /** Optional positive storage quota hint (`100GiB`, `500GB`, etc.; requires `dataNode: true`). */
  @AbsentOrSet()
  @IsString()
  @Length(1, 32)
  @trim()
  dataMaxSize?: string;

  /**
   * Stream-fallback listener settings (genesis nodes only). Defaults to
   * `{ carriers: 'both', listenPort: 443, tls: 'self-signed', path: '/anchor' }`
   * when omitted on a genesis node; refused on member nodes.
   */
  @AbsentOrSet()
  @IsObject()
  @ValidateNested()
  @Type(() => CommissionNodeFallbackDto)
  fallback?: CommissionNodeFallbackDto;
}

export class ListNodesDto {
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';

  /** Only the machines this account owns: a Keycloak `sub`, a UUID. */
  @IsOptional()
  @IsUUID()
  owner?: string;
}

/**
 * Changing a node: its owner (any active node) and/or its stream-fallback
 * listener settings (active genesis nodes only). At least one field must be
 * provided.
 */
export class UpdateNodeDto {
  /**
   * The account that answers for this machine from now on: a Keycloak `sub`,
   * a UUID, as `GET /accounts` lists it. An enabled person, never a service
   * account. Checked as a UUID before it reaches a Keycloak path.
   */
  @AbsentOrSet()
  @IsUUID()
  @trim()
  owner?: string;

  /**
   * Updated stream-fallback listener settings (active genesis nodes only).
   */
  @AbsentOrSet()
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateNodeFallbackDto)
  fallback?: UpdateNodeFallbackDto;

  /** Updated failure-domain / site display label (active data nodes only; `null` clears). */
  @IsOptional()
  @IsString()
  @Length(1, 64)
  @trim()
  dataZone?: string | null;

  /** Updated S3 gateway listen hint (active data nodes only; `null` clears). */
  @IsOptional()
  @IsString()
  @Length(1, 128)
  @trim()
  dataS3Endpoint?: string | null;

  /** Updated storage quota hint (active data nodes only; `null` clears). */
  @IsOptional()
  @IsString()
  @Length(1, 32)
  @trim()
  dataMaxSize?: string | null;
}

/**
 * What a machine presents to renew, as conflux sends it: `{anchorId, taints}`.
 * Its bearer is in the header. A refusal past here records `anchorId` in the
 * node's history, so only an AnchorID's exact form gets that far.
 */
export class RenewNodeDto {
  @IsString()
  @Matches(ANCHOR_ID, { message: 'anchorId must be a valid anchor ID' })
  anchorId!: string;

  /**
   * The taints the node's current credential grants. Accepted and not acted on:
   * the renewed credential commits to the set this node was commissioned with,
   * which is what it runs, and a node cannot widen its own compartments by
   * asking.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  @IsString({ each: true })
  taints?: string[];
}

/**
 * A node as an operator sees it, built **field by field**.
 *
 * Six sealed columns exist on this row — the identity seed, the renewal
 * secret, the collector secret, the taints, the taint grant and the saved S3
 * secret (`dataS3SecretSealed`) — and the credential chain besides. None of
 * them is listed below, and the way that stays true is that this never starts
 * from the row. A spread with deletions would leak the next sealed column
 * somebody adds, silently, on every list request.
 */
export interface NodeView {
  id: string;
  realmId: string;
  name: string;
  description: string;
  anchorId: string;
  role: string;
  publicAddr: string | null;
  address: string | null;
  gateway: boolean;
  exit: boolean;
  /** Commissioned observer only: it runs `conflux observe`, with no anchor. */
  observer: boolean;
  /** Commissioned as a PQC RAID data node (`dataNode: true` hint in manifest). */
  dataNode: boolean;
  /** Commissioned as a Defence sensor / active-defence node. */
  defense: boolean;
  /** Optional site / failure-domain display label for a data node. */
  dataZone: string | null;
  /** Optional read-only S3 gateway listen hint (never credentials). */
  dataS3Endpoint: string | null;
  /** Optional positive local storage quota hint (`100GiB`, `500GB`, etc.). */
  dataMaxSize: string | null;
  /** Derived overlay IPv6 address from `guardian.genesis` and `anchorId`. */
  overlayIpv6: string | null;
  /** Public half of saved S3 credentials, when configured. */
  dataS3AccessKeyId: string | null;
  /** Whether sealed S3 credentials are stored for this node (never returns the secret). */
  hasSavedS3Credentials: boolean;
  fallback: NodeFallback | null;
  notAfter: string;
  exports: boolean;
  /** Whether its export block turned flow records on. */
  flows: boolean;
  status: string;
  issuedBy: string;
  issuedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  lastRenewedAt: string | null;
  /** Who answers for it: the commissioner, until a manager hands it on. */
  owner: { subject: string; username: string | null };
}

/**
 * The columns a `NodeView` is built from, and all a listing reads: none of
 * the sealed ones, and not the chain, which is tens of kilobytes a node.
 */
export const nodeViewColumns = {
  id: nodes.id,
  realmId: nodes.realmId,
  name: nodes.name,
  description: nodes.description,
  anchorId: nodes.anchorId,
  role: nodes.role,
  publicAddr: nodes.publicAddr,
  address: nodes.address,
  gateway: nodes.gateway,
  exit: nodes.exit,
  observer: nodes.observer,
  dataNode: nodes.dataNode,
  defense: nodes.defense,
  dataZone: nodes.dataZone,
  dataS3Endpoint: nodes.dataS3Endpoint,
  dataMaxSize: nodes.dataMaxSize,
  dataS3AccessKeyId: nodes.dataS3AccessKeyId,
  fallback: nodes.fallback,
  notAfter: nodes.notAfter,
  exports: nodes.exports,
  flows: nodes.flows,
  status: nodes.status,
  issuedBy: nodes.issuedBy,
  issuedAt: nodes.issuedAt,
  revokedBy: nodes.revokedBy,
  revokedAt: nodes.revokedAt,
  lastRenewedAt: nodes.lastRenewedAt,
  ownerSubject: nodes.ownerSubject,
  ownerUsername: nodes.ownerUsername,
};

/** A node as a listing reads it: see `nodeViewColumns`. */
export type NodeViewRow = Pick<NodeRow, keyof typeof nodeViewColumns>;

export function toNodeView(
  row: NodeViewRow,
  overlayIpv6: string | null,
): NodeView {
  const accessKeyId = row.dataS3AccessKeyId ?? null;
  return {
    id: row.id,
    realmId: row.realmId,
    name: row.name,
    description: row.description,
    anchorId: row.anchorId,
    role: row.role,
    publicAddr: row.publicAddr,
    address: row.address,
    gateway: row.gateway ?? false,
    exit: row.exit ?? false,
    observer: row.observer ?? false,
    dataNode: row.dataNode ?? false,
    defense: row.defense ?? false,
    dataZone: row.dataZone ?? null,
    dataS3Endpoint: row.dataS3Endpoint ?? null,
    dataMaxSize: row.dataMaxSize ?? null,
    overlayIpv6,
    dataS3AccessKeyId: accessKeyId,
    hasSavedS3Credentials: accessKeyId !== null,
    fallback: row.fallback ?? null,
    notAfter: row.notAfter.toISOString(),
    exports: row.exports,
    flows: row.flows,
    status: row.status,
    issuedBy: row.issuedBy,
    issuedAt: row.issuedAt.toISOString(),
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastRenewedAt: row.lastRenewedAt?.toISOString() ?? null,
    owner: { subject: row.ownerSubject, username: row.ownerUsername },
  };
}

/**
 * What commissioning returns: the node, and the one file its operator installs.
 *
 * **It carries the identity seed and the renewal bearer**, so anyone holding it
 * *is* that anchor and can keep it current — the same statement conflux's own
 * security documentation makes about the file on the machine.
 *
 * Two routes return it: commissioning (`manager` or above) and
 * `GET /realms/:realmId/nodes/:id/manifest` for a machine being rebuilt
 * (`manager` for their realms, or a `user` for a node they own). The second is
 * why the four columns behind it are sealed rather than hashed, and why it is
 * logged every time.
 */
export interface CommissionedNodeView {
  node: NodeView;
  /** base64. Install with `sudo conflux enrol --manifest FILE` — it needs nothing else. */
  manifest: string;
  /** Repeated back so the operator can see the URL that was written into it. */
  renewalUrl: string;
}

/**
 * One renewal attempt, as an operator reads it.
 *
 * Built field by field like everything else here, though there is nothing
 * sealed on this row — the habit is the protection, because the next column
 * somebody adds is the one that would have been leaked by a spread.
 */
export interface RenewalView {
  id: string;
  at: string;
  outcome: string;
  reason: string | null;
  sourceAddr: string | null;
  presentedAnchorId: string | null;
}

/** A renewal in a realm-wide record: which node it was, as well. */
export interface RealmRenewalView extends RenewalView {
  nodeId: string;
}

/** One hour of a realm's last day: when it began, and how its renewals went. */
export interface RenewalHour {
  at: string;
  renewed: number;
  refused: number;
}

/**
 * The furthest a node's renewals are counted: a count of this many means at
 * least this many, so a revoked machine retrying every minute costs this many
 * index entries rather than its whole history.
 */
export const RENEWAL_COUNT_CAP = 1000;

/** `GET /realms/:realmId/renewals`: the realm's last day at a glance. */
export interface RealmRenewalSummary {
  /** The last 24 hours, an hour at a time, oldest first, counted in Postgres. */
  hours: RenewalHour[];
  /** The latest refusal in those 24 hours, or null. */
  lastRefusal: RealmRenewalView | null;
  /** Every node's latest attempt, revoked nodes' included, newest first. */
  latest: RealmRenewalView[];
  /**
   * Every node's attempts ever, by node id, revoked nodes' included and a
   * node with none as 0, counted no further than `RENEWAL_COUNT_CAP`.
   */
  counts: Record<string, number>;
}

export function toRealmRenewalView(row: NodeRenewalRow): RealmRenewalView {
  return { nodeId: row.nodeId, ...toRenewalView(row) };
}

export function toRenewalView(row: NodeRenewalRow): RenewalView {
  return {
    id: row.id,
    at: row.at.toISOString(),
    outcome: row.outcome,
    reason: row.reason,
    sourceAddr: row.sourceAddr,
    presentedAnchorId: row.presentedAnchorId,
  };
}
