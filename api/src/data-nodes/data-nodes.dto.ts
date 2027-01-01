import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  Validate,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

import { CURSOR_RE } from '../common/paging';
import { TAINT } from '../conflux-node/conflux-node.dto';
import { ANCHOR_ID } from '../conflux-node/conflux-node.manifest';
import type {
  DataBucketRow,
  DataOpRecordRow,
  RealmPolicyRow,
  RealmPolicyStatus,
} from '../database/schema';
import type { IdpPolicyProvenance } from '../policies/idp-provenance';
import { REALM_ID, Rfc3339Instant } from '../policies/policies.dto';
import { Utf8Bytes } from '../realm-control/realm-control.dto';

export const MAX_DATA_BUCKET_LEN = 63;
export const MAX_DATA_KEY_BYTES = 1024;
export const MAX_DATA_POLICY_ID_BYTES = 64;
export const MAX_DATA_REASON_BYTES = 256;
export const MAX_DATA_ACL_RULES = 256;
export const MAX_DATA_RESIDENCY_TAINTS = 32;
export const MAX_DATA_RESIDENCY_REALMS = 32;
export const MAX_DATA_CANARY_PREFIXES = 64;
export const MAX_DATA_OPS_PER_SEC = 1_000_000;
export const MAX_DATA_CONCURRENT_STREAMS = 4096;
export const MAX_DATA_FREEZE_TTL_MS = 7 * 86_400_000;
export const MAX_DATA_ACL_SPEC_BYTES = 96 * 1024;

export const DATA_OPS = ['get', 'put', 'delete', 'list', 'admin'] as const;
export type DataOpKind = (typeof DATA_OPS)[number];

/** Audit event op names emitted by anchor DataNode (`anchor.data.op`). */
export const DATA_AUDIT_OPS = [
  'CREATE_BUCKET',
  'DELETE_BUCKET',
  'HEAD_BUCKET',
  'PUT',
  'GET',
  'HEAD',
  'DELETE',
  'LIST',
  'KEY_ROTATE',
  'ACL_CHANGE',
  'SHARD_GC',
  'SHARD_REPAIR',
  'BITROT_DETECTED',
  'CANARY_HIT',
  'AUTH_REFUSED',
] as const;
export type DataAuditOp = (typeof DATA_AUDIT_OPS)[number];

export const DATA_OP_MASK: Record<DataOpKind, number> = {
  get: 1 << 0,
  put: 1 << 1,
  delete: 1 << 2,
  list: 1 << 3,
  admin: 1 << 4,
};

export const DATA_ACL_RULE_ACTIONS = ['allow', 'deny'] as const;
export type DataAclRuleAction = (typeof DATA_ACL_RULE_ACTIONS)[number];

export const DATA_ACL_PEER_KINDS = ['any', 'id', 'realm', 'taint'] as const;
export type DataAclPeerKind = (typeof DATA_ACL_PEER_KINDS)[number];

export interface DataAclRule {
  id: string;
  action: DataAclRuleAction;
  peerKind: DataAclPeerKind;
  peerId?: string;
  realmId?: string;
  taint?: string;
  keyPrefix?: string;
  ops: DataOpKind[];
  priority: number;
}

export interface DataAclSpec {
  id: string;
  bucket: string;
  defaultDeny: boolean;
  rules: DataAclRule[];
  residencyTaints: string[];
  residencyRealms: string[];
  canaryBucket: boolean;
  canaryPrefixes: string[];
  requireJitDekWrap: boolean;
  opsPerSec: number;
  maxConcurrentStreams: number;
}

export interface DataFreezeSpec {
  id: string;
  bucket: string;
  suspect: string;
  reason: string;
  decoyBucket: string;
}

/** Matches `anchor/internal/dataspec/dataspec.go:ValidateBucket`. */
export function validateBucketName(name: string): string | null {
  if (
    typeof name !== 'string' ||
    name.length < 1 ||
    name.length > MAX_DATA_BUCKET_LEN
  ) {
    return `Bucket name length must be between 1 and ${MAX_DATA_BUCKET_LEN}.`;
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name)) {
    return 'Bucket name must use lowercase ASCII letters, digits, hyphens, or dots, starting and ending with a letter or digit.';
  }
  if (name.includes('..')) {
    return 'Bucket name must not contain "..".';
  }
  return null;
}

/**
 * Validates an S3 SigV4 `(accessKeyId, secretAccessKey)` pair matching
 * `anchor/internal/dataspec/dataspec.go:ValidateS3Credentials` (both required).
 */
export function validateS3Credentials(
  accessKeyId: string,
  secretAccessKey: string,
): string | null {
  if (typeof accessKeyId !== 'string' || typeof secretAccessKey !== 'string') {
    return 'accessKeyId and secretAccessKey must be strings.';
  }
  if (accessKeyId.length < 4 || accessKeyId.length > 128) {
    return 'accessKeyId length must be between 4 and 128.';
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(accessKeyId)) {
    return 'accessKeyId may only contain ASCII letters, digits, "_", "-", or ".".';
  }
  if (secretAccessKey.length < 16 || secretAccessKey.length > 256) {
    return 'secretAccessKey length must be between 16 and 256.';
  }
  for (let i = 0; i < secretAccessKey.length; i++) {
    const c = secretAccessKey.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f) {
      return 'secretAccessKey must contain only printable ASCII characters (no spaces or control characters).';
    }
  }
  return null;
}

export class SaveDataS3CredentialsDto {
  @IsString()
  @Length(4, 128)
  accessKeyId!: string;

  @IsString()
  @Length(16, 256)
  secretAccessKey!: string;
}

export interface DataS3CredentialsView {
  nodeId: string;
  dataS3AccessKeyId: string | null;
  hasSavedS3Credentials: boolean;
}

/** Matches `anchor/internal/dataspec/dataspec.go:ValidatePrefix` / `ValidateKey`. */
export function validateKeyPrefix(
  prefix: string,
  required = false,
): string | null {
  if (typeof prefix !== 'string') return 'Key prefix must be a string.';
  if (!prefix) {
    return required ? 'Key or prefix is required.' : null;
  }
  if (Buffer.byteLength(prefix, 'utf8') > MAX_DATA_KEY_BYTES) {
    return `Key prefix must be at most ${MAX_DATA_KEY_BYTES} bytes of UTF-8.`;
  }
  if (prefix.startsWith('/')) {
    return 'Key prefix must not start with "/".';
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(prefix)) {
    return 'Key prefix must not contain control characters.';
  }
  if (prefix.split('/').includes('..')) {
    return 'Key prefix must not contain ".." path segments.';
  }
  return null;
}

export function validateDataPolicyId(
  id: string,
  label = 'Policy id',
): string | null {
  if (typeof id !== 'string') return `${label} must be a string.`;
  if (Buffer.byteLength(id, 'utf8') > MAX_DATA_POLICY_ID_BYTES) {
    return `${label} must be at most ${MAX_DATA_POLICY_ID_BYTES} bytes of UTF-8.`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(id)) {
    return `${label} must not contain control characters.`;
  }
  return null;
}

/** Parses `ops` as either an array of op names or a comma-separated string. */
export function parseDataOps(raw: unknown): DataOpKind[] | null {
  let parts: string[];
  if (Array.isArray(raw)) {
    parts = [];
    for (const x of raw) {
      if (typeof x !== 'string') return null;
      parts.push(x);
    }
  } else if (typeof raw === 'string') {
    parts = raw.split(',');
  } else {
    return null;
  }
  if (parts.length === 0) return null;
  const out = new Set<DataOpKind>();
  for (const part of parts) {
    const v = part.trim().toLowerCase();
    if (v === 'all' || v === '*') {
      for (const op of DATA_OPS) out.add(op);
    } else if (v === 'read') {
      out.add('get');
    } else if (v === 'write') {
      out.add('put');
    } else if (v === 'del') {
      out.add('delete');
    } else if (v === 'key_wrap') {
      out.add('admin');
    } else if ((DATA_OPS as readonly string[]).includes(v)) {
      out.add(v as DataOpKind);
    } else {
      return null;
    }
  }
  return out.size > 0 ? DATA_OPS.filter((op) => out.has(op)) : null;
}

/** Validates and normalizes a `DataAclSpec` matching `anchor/internal/proto/data.go`. */
export function validateDataAclSpec(raw: unknown): {
  spec?: DataAclSpec;
  error?: string;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'ACL spec must be an object.' };
  }
  const s = raw as Record<string, unknown>;
  if (s.id !== undefined && typeof s.id !== 'string') {
    return { error: 'ACL id must be a string.' };
  }
  const id = typeof s.id === 'string' ? s.id.trim() : '';
  const idErr = validateDataPolicyId(id, 'ACL id');
  if (idErr) return { error: idErr };

  if (s.bucket !== undefined && typeof s.bucket !== 'string') {
    return { error: 'bucket must be a string.' };
  }
  const bucket = typeof s.bucket === 'string' ? s.bucket.trim() : '';
  if (bucket) {
    const bErr = validateBucketName(bucket);
    if (bErr) return { error: bErr };
  }

  if (s.defaultDeny !== undefined && typeof s.defaultDeny !== 'boolean') {
    return { error: 'defaultDeny must be a boolean.' };
  }
  if (s.canaryBucket !== undefined && typeof s.canaryBucket !== 'boolean') {
    return { error: 'canaryBucket must be a boolean.' };
  }
  if (
    s.requireJitDekWrap !== undefined &&
    typeof s.requireJitDekWrap !== 'boolean'
  ) {
    return { error: 'requireJitDekWrap must be a boolean.' };
  }
  const defaultDeny = s.defaultDeny === undefined ? true : s.defaultDeny;
  const canaryBucket = s.canaryBucket === true;
  const requireJitDekWrap = s.requireJitDekWrap === true;

  if (s.opsPerSec !== undefined && typeof s.opsPerSec !== 'number') {
    return { error: 'opsPerSec must be a number.' };
  }
  const opsPerSec = s.opsPerSec === undefined ? 0 : s.opsPerSec;
  if (
    !Number.isInteger(opsPerSec) ||
    opsPerSec < 0 ||
    opsPerSec > MAX_DATA_OPS_PER_SEC
  ) {
    return {
      error: `opsPerSec must be an integer between 0 and ${MAX_DATA_OPS_PER_SEC}.`,
    };
  }

  if (
    s.maxConcurrentStreams !== undefined &&
    typeof s.maxConcurrentStreams !== 'number'
  ) {
    return { error: 'maxConcurrentStreams must be a number.' };
  }
  const maxConcurrentStreams =
    s.maxConcurrentStreams === undefined ? 0 : s.maxConcurrentStreams;
  if (
    !Number.isInteger(maxConcurrentStreams) ||
    maxConcurrentStreams < 0 ||
    maxConcurrentStreams > MAX_DATA_CONCURRENT_STREAMS
  ) {
    return {
      error: `maxConcurrentStreams must be an integer between 0 and ${MAX_DATA_CONCURRENT_STREAMS}.`,
    };
  }

  const rawRules = s.rules === undefined ? [] : s.rules;
  if (!Array.isArray(rawRules)) return { error: 'rules must be an array.' };
  if (rawRules.length > MAX_DATA_ACL_RULES) {
    return { error: `rules count exceeds ${MAX_DATA_ACL_RULES}.` };
  }

  const rules: DataAclRule[] = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r: unknown = rawRules[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      return { error: `rule ${i} must be an object.` };
    }
    const rec = r as Record<string, unknown>;
    if (rec.id !== undefined && typeof rec.id !== 'string') {
      return { error: `rule ${i} id must be a string.` };
    }
    const rid = typeof rec.id === 'string' ? rec.id.trim() : '';
    const rIdErr = validateDataPolicyId(rid, `rule ${i} id`);
    if (rIdErr) return { error: rIdErr };

    const action = rec.action;
    if (action !== 'allow' && action !== 'deny') {
      return { error: `rule ${i}: action must be "allow" or "deny".` };
    }
    const peerKind = rec.peerKind;
    if (
      peerKind !== 'any' &&
      peerKind !== 'id' &&
      peerKind !== 'realm' &&
      peerKind !== 'taint'
    ) {
      return {
        error: `rule ${i}: peerKind must be any, id, realm, or taint.`,
      };
    }
    if (rec.peerId !== undefined && typeof rec.peerId !== 'string') {
      return { error: `rule ${i}: peerId must be a string.` };
    }
    if (rec.realmId !== undefined && typeof rec.realmId !== 'string') {
      return { error: `rule ${i}: realmId must be a string.` };
    }
    if (rec.taint !== undefined && typeof rec.taint !== 'string') {
      return { error: `rule ${i}: taint must be a string.` };
    }
    const peerId = typeof rec.peerId === 'string' ? rec.peerId.trim() : '';
    const realmId = typeof rec.realmId === 'string' ? rec.realmId.trim() : '';
    const taint = typeof rec.taint === 'string' ? rec.taint.trim() : '';

    if (peerKind === 'any' && (peerId || realmId || taint)) {
      return {
        error: `rule ${i}: peerKind "any" must not set peerId, realmId, or taint.`,
      };
    }
    if (peerKind === 'id') {
      if (!ANCHOR_ID.test(peerId) || realmId || taint) {
        return {
          error: `rule ${i}: peerKind "id" requires a valid peerId only.`,
        };
      }
    }
    if (peerKind === 'realm') {
      if (!REALM_ID.test(realmId) || peerId || taint) {
        return {
          error: `rule ${i}: peerKind "realm" requires a valid realmId only.`,
        };
      }
    }
    if (peerKind === 'taint') {
      if (
        !taint ||
        Buffer.byteLength(taint, 'utf8') > 64 ||
        !TAINT.test(taint) ||
        peerId ||
        realmId
      ) {
        return {
          error: `rule ${i}: peerKind "taint" requires a valid taint only.`,
        };
      }
    }

    if (rec.keyPrefix !== undefined && typeof rec.keyPrefix !== 'string') {
      return { error: `rule ${i}: keyPrefix must be a string.` };
    }
    const keyPrefix = typeof rec.keyPrefix === 'string' ? rec.keyPrefix : '';
    const kpErr = validateKeyPrefix(keyPrefix, false);
    if (kpErr) return { error: `rule ${i}: ${kpErr}` };

    const ops = parseDataOps(rec.ops);
    if (!ops) {
      return {
        error: `rule ${i}: ops must be a non-empty subset of get, put, delete, list, admin.`,
      };
    }

    if (rec.priority !== undefined && typeof rec.priority !== 'number') {
      return { error: `rule ${i}: priority must be a number.` };
    }
    const priority = rec.priority === undefined ? 0 : rec.priority;
    if (!Number.isInteger(priority) || priority < 0 || priority > 65_535) {
      return { error: `rule ${i}: priority must be an integer 0..65535.` };
    }

    rules.push({
      id: rid,
      action,
      peerKind,
      ...(peerId ? { peerId } : {}),
      ...(realmId ? { realmId } : {}),
      ...(taint ? { taint } : {}),
      ...(keyPrefix ? { keyPrefix } : {}),
      ops,
      priority,
    });
  }

  const rawTaints = s.residencyTaints === undefined ? [] : s.residencyTaints;
  if (!Array.isArray(rawTaints)) {
    return { error: 'residencyTaints must be an array.' };
  }
  if (rawTaints.length > MAX_DATA_RESIDENCY_TAINTS) {
    return {
      error: `residencyTaints count exceeds ${MAX_DATA_RESIDENCY_TAINTS}.`,
    };
  }
  const residencyTaints: string[] = [];
  for (let i = 0; i < rawTaints.length; i++) {
    const rawT: unknown = rawTaints[i];
    const t = typeof rawT === 'string' ? rawT.trim() : '';
    if (!t || Buffer.byteLength(t, 'utf8') > 64 || !TAINT.test(t)) {
      return { error: `residencyTaints[${i}] is invalid.` };
    }
    residencyTaints.push(t);
  }

  const rawRealms = s.residencyRealms === undefined ? [] : s.residencyRealms;
  if (!Array.isArray(rawRealms)) {
    return { error: 'residencyRealms must be an array.' };
  }
  if (rawRealms.length > MAX_DATA_RESIDENCY_REALMS) {
    return {
      error: `residencyRealms count exceeds ${MAX_DATA_RESIDENCY_REALMS}.`,
    };
  }
  const residencyRealms: string[] = [];
  for (let i = 0; i < rawRealms.length; i++) {
    const rawR: unknown = rawRealms[i];
    const r = typeof rawR === 'string' ? rawR.trim() : '';
    if (!REALM_ID.test(r)) {
      return { error: `residencyRealms[${i}] must be a valid realm ID.` };
    }
    residencyRealms.push(r);
  }

  const rawCanaries = s.canaryPrefixes === undefined ? [] : s.canaryPrefixes;
  if (!Array.isArray(rawCanaries)) {
    return { error: 'canaryPrefixes must be an array.' };
  }
  if (rawCanaries.length > MAX_DATA_CANARY_PREFIXES) {
    return {
      error: `canaryPrefixes count exceeds ${MAX_DATA_CANARY_PREFIXES}.`,
    };
  }
  const canaryPrefixes: string[] = [];
  for (let i = 0; i < rawCanaries.length; i++) {
    const cp: unknown = rawCanaries[i];
    if (typeof cp !== 'string' || !cp) {
      return {
        error: `canaryPrefixes[${i}] must be a non-empty prefix (use canaryBucket for whole bucket).`,
      };
    }
    const err = validateKeyPrefix(cp, true);
    if (err) return { error: `canaryPrefixes[${i}]: ${err}` };
    canaryPrefixes.push(cp);
  }

  const spec: DataAclSpec = {
    id,
    bucket,
    defaultDeny,
    rules,
    residencyTaints,
    residencyRealms,
    canaryBucket,
    canaryPrefixes,
    requireJitDekWrap,
    opsPerSec,
    maxConcurrentStreams,
  };

  if (
    Buffer.byteLength(JSON.stringify(spec), 'utf8') > MAX_DATA_ACL_SPEC_BYTES
  ) {
    return { error: `ACL spec exceeds ${MAX_DATA_ACL_SPEC_BYTES} bytes.` };
  }

  return { spec };
}

export class CreateDataBucketDto {
  @IsString()
  @Length(1, MAX_DATA_BUCKET_LEN)
  name!: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [256])
  description?: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [256])
  resilienceNote?: string;
}

export class UpdateDataBucketDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [256])
  description?: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [256])
  resilienceNote?: string;
}

export class CreateDataAclDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [128])
  name?: string;

  /** Full `DataAclSpec` object. */
  @IsObject()
  spec!: DataAclSpec;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Validate(Rfc3339Instant)
  notAfter?: string | null;
}

export class UpdateDataAclDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [128])
  name?: string;

  @IsOptional()
  @IsObject()
  spec?: DataAclSpec;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Validate(Rfc3339Instant)
  notAfter?: string | null;
}

export class CreateDataFreezeDto {
  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [64])
  id?: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_DATA_BUCKET_LEN])
  bucket?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== undefined && v !== null && v !== '')
  @IsString()
  @Matches(ANCHOR_ID, { message: 'suspect must be a valid AnchorID' })
  suspect?: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_DATA_REASON_BYTES])
  reason?: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_DATA_BUCKET_LEN])
  decoyBucket?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString()
  @Validate(Rfc3339Instant)
  notAfter?: string | null;
}

export class SimulateDataAclDto {
  @IsString()
  @Matches(ANCHOR_ID, { message: 'callerAnchorId must be a valid AnchorID' })
  callerAnchorId!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  callerRealmPath?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  callerTaints?: string[];

  @IsOptional()
  @IsBoolean()
  callerQuarantined?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  callerJitGrantIds?: string[];

  @IsString()
  @Length(1, MAX_DATA_BUCKET_LEN)
  bucket!: string;

  @IsOptional()
  @IsString()
  @Validate(Utf8Bytes, [MAX_DATA_KEY_BYTES])
  key?: string;

  @IsIn(DATA_OPS)
  op!: DataOpKind;

  /** Optional draft ACL spec to simulate without publishing. */
  @IsOptional()
  @IsObject()
  draftSpec?: DataAclSpec;
}

export class DataAuditQueryDto {
  @IsOptional()
  @IsString()
  @Length(1, MAX_DATA_BUCKET_LEN)
  bucket?: string;

  @IsOptional()
  @IsIn(DATA_AUDIT_OPS)
  op?: DataAuditOp;

  @IsOptional()
  @IsString()
  @Length(1, 64)
  outcome?: string;

  @IsOptional()
  @IsUUID()
  nodeId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 128)
  callerAnchorId?: string;

  @IsOptional()
  @IsString()
  @Validate(Rfc3339Instant)
  from?: string;

  @IsOptional()
  @IsString()
  @Validate(Rfc3339Instant)
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  @Matches(CURSOR_RE)
  cursor?: string;
}

export interface DataAclView {
  id: string;
  realmId: string;
  bucket: string;
  name: string;
  status: RealmPolicyStatus;
  spec: DataAclSpec;
  taintsRedacted: boolean;
  sourceIdpRuleId: string | null;
  idpProvenance: IdpPolicyProvenance[];
  notAfter: string | null;
  reached: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DataFreezeView {
  id: string;
  realmId: string;
  bucket: string;
  suspect: string;
  reason: string;
  decoyBucket: string;
  status: RealmPolicyStatus;
  notAfter: string | null;
  reached: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DataBucketView {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  lastKeyEpoch: number;
  resilienceNote: string | null;
  ops24h: number;
  refused24h: number;
  hasAcl: boolean;
  aclDefaultDeny: boolean | null;
  canaryEnabled: boolean;
  wormLocked: boolean;
  activeFreezes: number;
  createdAt: string;
  updatedAt: string;
}

export interface DataClusterNodeView {
  id: string;
  realmId: string;
  name: string;
  anchorId: string;
  role: string;
  dataNode: boolean;
  dataZone: string | null;
  dataS3Endpoint: string | null;
  dataMaxSize: string | null;
  address: string | null;
  overlayIpv6: string | null;
  dataS3AccessKeyId: string | null;
  hasSavedS3Credentials: boolean;
  status: string;
  online: boolean | null;
  lastSeen: string | null;
  compartments: string[];
  compartmentsRedacted: boolean;
  storedBytes: number | null;
  availableBytes: number | null;
  maxBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  objects: number | null;
  shards: number | null;
  buckets: number | null;
  activeStreams: number | null;
}

export interface DataClusterHealthView {
  prometheus: 'ok' | 'down' | 'none';
  dataNodes: number;
  zones: { zone: string; count: number }[];
  nodes: DataClusterNodeView[];
  metrics: {
    opsTotal: number | null;
    readBytesTotal: number | null;
    writtenBytesTotal: number | null;
    refusedTotal: number | null;
    repairsTotal: number | null;
    bitrotTotal: number | null;
    canaryHitsTotal: number | null;
    buckets: number | null;
    objects: number | null;
    shards: number | null;
    maxBytes: number | null;
    storedBytes: number | null;
    availableBytes: number | null;
    diskFreeBytes: number | null;
    diskTotalBytes: number | null;
    activeStreams: number | null;
  };
  activeFreezes: number;
  wormBuckets: number;
  buckets: number;
  events24h: {
    ops: number;
    refused: number;
    canaryHits: number;
    bitrot: number;
    repairs: number;
  };
}

export interface DataOpView {
  id: string;
  realmId: string;
  nodeId: string | null;
  op: string;
  outcome: string;
  callerAnchorId: string | null;
  callerRealmPath: string | null;
  bucket: string | null;
  objectId: string | null;
  manifestVersion: string | null;
  shardIndex: number | null;
  bytes: number;
  latencyMs: number | null;
  ruleId: string | null;
  grantId: string | null;
  pqcSuite: string | null;
  observedAt: string;
}

export interface DataSimulationResult {
  allowed: boolean;
  reason: string;
  ruleId: string;
  grantId: string;
  redirectBucket: string;
  canaryHit: boolean;
  requireJitDekWrap: boolean;
  opsPerSec: number;
  maxConcurrentStreams: number;
  taintsRedacted: boolean;
}

export function toDataAclView(
  row: RealmPolicyRow,
  includeTaints: boolean,
  idpProvenance: IdpPolicyProvenance[] = [],
  includeIdpProvenance = false,
): DataAclView {
  const raw = row.spec as unknown as DataAclSpec;
  const isObj = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object';
  const hasTaints =
    (Array.isArray(raw.residencyTaints) && raw.residencyTaints.length > 0) ||
    (Array.isArray(raw.rules) &&
      raw.rules.some(
        (r) =>
          isObj(r) &&
          (r.peerKind === 'taint' ||
            (typeof r.taint === 'string' && r.taint.length > 0)),
      ));
  const redact = hasTaints && !includeTaints;
  const spec: DataAclSpec = redact
    ? {
        ...raw,
        residencyTaints: [],
        rules: (raw.rules ?? []).map((r) => {
          if (
            !isObj(r) ||
            (r.peerKind !== 'taint' &&
              !(typeof r.taint === 'string' && r.taint.length > 0))
          ) {
            return r;
          }
          const copy = { ...r };
          delete copy.taint;
          return copy;
        }),
      }
    : raw;
  return {
    id: row.id,
    realmId: row.realmId,
    bucket: row.targetKey,
    name: row.name,
    status: row.status,
    spec,
    taintsRedacted: redact,
    sourceIdpRuleId: includeIdpProvenance
      ? (row.sourceIdpRuleId ?? null)
      : null,
    idpProvenance: includeIdpProvenance ? idpProvenance : [],
    notAfter: row.notAfter ? row.notAfter.toISOString() : null,
    reached: row.reached ?? 0,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDataFreezeView(row: RealmPolicyRow): DataFreezeView {
  const spec = row.spec as unknown as Partial<DataFreezeSpec>;
  return {
    id: row.id,
    realmId: row.realmId,
    bucket: row.targetKey,
    suspect: row.targetSecondary,
    reason: typeof spec.reason === 'string' ? spec.reason : '',
    decoyBucket: typeof spec.decoyBucket === 'string' ? spec.decoyBucket : '',
    status: row.status,
    notAfter: row.notAfter ? row.notAfter.toISOString() : null,
    reached: row.reached ?? 0,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDataOpView(row: DataOpRecordRow): DataOpView {
  return {
    id: row.id,
    realmId: row.realmId,
    nodeId: row.nodeId,
    op: row.op,
    outcome: row.outcome,
    callerAnchorId: row.callerAnchorId,
    callerRealmPath: row.callerRealmPath,
    bucket: row.bucket,
    objectId: row.objectId,
    manifestVersion: row.manifestVersion,
    shardIndex: row.shardIndex,
    bytes: Number(row.bytes),
    latencyMs: row.latencyMs,
    ruleId: row.ruleId,
    grantId: row.grantId,
    pqcSuite: row.pqcSuite,
    observedAt: row.observedAt.toISOString(),
  };
}

export function toDataBucketBase(row: DataBucketRow) {
  return {
    id: row.id,
    realmId: row.realmId,
    name: row.name,
    description: row.description,
    lastKeyEpoch: row.lastKeyEpoch,
    resilienceNote: row.resilienceNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
