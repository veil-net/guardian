import { status as grpcStatus } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';

import { AnchorBinary } from '../anchor/anchor.binary';
import { AnchorClient } from '../anchor/anchor.client';
import { assertSocketPath, type AnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { Tristate } from '../anchor/gen/anchor/v1/common';
import { Config } from '../anchor/gen/anchor/v1/lifecycle';
import type { Actor } from '../common/actor';
import { overlayIpv6FromGenesisHex } from '../common/overlay-ipv6';
import { TAINT } from '../conflux-node/conflux-node.dto';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { sealedAt } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import {
  dataBuckets,
  guardian,
  nodes,
  type GuardianRow,
} from '../database/schema';
import { GuardianService } from '../guardian/guardian.service';
import { AdminNodeClient } from '../observability/admin-node.client';
import { inline } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import type { GuardianPrincipal } from '../auth/roles';
import {
  MAX_DATA_BUCKET_LEN,
  validateBucketName,
  validateKeyPrefix,
  validateS3Credentials,
} from './data-nodes.dto';
import { DataNodesService } from './data-nodes.service';
import {
  buildCompleteMultipartUploadXml,
  MAX_S3_ERROR_XML_BYTES,
  parseCompleteMultipartUploadXml,
  parseInitiateMultipartUploadXml,
  parseListBucketsXml,
  parseListObjectsV2Xml,
  parseS3ErrorBody,
  signS3Request,
  UNSIGNED_PAYLOAD,
  type S3BucketSummary,
  type S3CompleteMultipartPart,
  type S3CompleteMultipartResult,
  type S3InitiateMultipartResult,
  type S3ListObjectsResult,
  type SignedS3Request,
} from './data-s3-sigv4';

export const DATA_S3_BRIDGE_FACTORY = 'DATA_S3_BRIDGE_FACTORY';

export const MAX_S3_SESSIONS = 16;
export const S3_SESSION_IDLE_MS = 15 * 60_000;
export const S3_SWEEP_INTERVAL_MS = 60_000;
export const S3_BRIDGE_DEFAULT_PORT = 9000;
export const S3_BRIDGE_CRED_MINUTES = 15;
export const S3_BRIDGE_READY_TIMEOUT_MS = 10_000;
const S3_BRIDGE_POLL_DELAYS_MS = [150, 300, 500] as const;
export const S3_CONTROL_TIMEOUT_MS = 30_000;
const S3_MAX_CONTROL_BODY_BYTES = 16 * 1024 * 1024;
const MAX_TEARDOWN_ABORT_CONCURRENCY = 4;
const MAX_BRIDGE_TAINTS = 16;
const MAX_USER_META_HEADERS = 32;
const MAX_USER_META_KEY_BYTES = 128;
const MAX_USER_META_VALUE_BYTES = 1024;
export const MAX_S3_MULTIPART_PARTS = 10_000;
const UPLOAD_ID_RE = /^[\x21-\x2e\x30-\x7e]{1,256}$/;

export interface S3BridgeHandle {
  localHost: string;
  localPort: number;
  notAfter: number;
  close(): Promise<void>;
}

export interface S3BridgeOpenInput {
  realmId: string;
  nodeId: string;
  anchorId: string;
  targetAddr: string;
  taints: string[];
  signal?: AbortSignal;
  guardian?: Pick<
    GuardianRow,
    'genesis' | 'bootstrap' | 'fallbackPeers'
  > | null;
}

export interface S3BridgeFactory {
  open(input: S3BridgeOpenInput): Promise<S3BridgeHandle>;
}

const STAGED_OBJECT_HEADERS = [
  'content-type',
  'content-length',
  'etag',
  'last-modified',
  'content-disposition',
  'x-content-type-options',
] as const;

function clearStagedObjectHeaders(res: Response): void {
  if (typeof res.removeHeader !== 'function') return;
  for (const header of STAGED_OBJECT_HEADERS) {
    res.removeHeader(header);
  }
}

export class CreateDataS3SessionDto {
  @IsUUID('4')
  nodeId!: string;

  @IsOptional()
  @IsString()
  @Length(4, 128)
  accessKeyId?: string;

  @IsOptional()
  @IsString()
  @Length(16, 256)
  secretAccessKey?: string;

  @IsOptional()
  @IsBoolean()
  save?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  taints?: string[];
}

export class CreateDataS3BucketDto {
  @IsString()
  @Length(1, MAX_DATA_BUCKET_LEN)
  name!: string;
}

export class CreateDataS3MultipartDto {
  @IsOptional()
  @IsString()
  @Length(1, 256)
  contentType?: string;
}

export class CompleteDataS3MultipartPartDto {
  @IsInt()
  @Min(1)
  @Max(MAX_S3_MULTIPART_PARTS)
  partNumber!: number;

  @IsString()
  @Length(1, 128)
  etag!: string;
}

export class CompleteDataS3MultipartDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_S3_MULTIPART_PARTS)
  @ValidateNested({ each: true })
  @Type(() => CompleteDataS3MultipartPartDto)
  parts!: CompleteDataS3MultipartPartDto[];
}

export interface DataS3SessionView {
  sessionId: string;
  realmId: string;
  nodeId: string;
  anchorId: string;
  targetAddr: string;
  accessKeyId: string;
  expiresAt: string;
  saved: boolean;
}

export interface DataS3BucketView extends S3BucketSummary {
  registered: boolean;
  bucketId: string | null;
}

export interface DataS3ObjectHeadView {
  bucket: string;
  key: string;
  contentType: string;
  contentLength: number;
  etag: string | null;
  lastModified: string | null;
  userMeta: Record<string, string>;
}

export interface ListS3ObjectsOptions {
  prefix?: string;
  delimiter?: string;
  maxKeys?: string;
  continuationToken?: string;
}

interface ActiveSession {
  sessionId: string;
  realmId: string;
  nodeId: string;
  anchorId: string;
  principalKey: string;
  targetAddr: string;
  accessKeyId: string;
  secretAccessKey: Buffer;
  bridge: S3BridgeHandle;
  activeUploads: Map<string, { bucket: string; key: string }>;
  inflightUploadOps: Set<Promise<unknown>>;
  lastUsedAt: number;
  credNotAfter: number;
  closed: boolean;
}

function sessionExpiresAt(session: {
  lastUsedAt: number;
  credNotAfter: number;
}): number {
  return Math.min(
    session.lastUsedAt + S3_SESSION_IDLE_MS,
    session.credNotAfter,
  );
}

export function validateBridgeTaints(taints: string[]): string | null {
  if (taints.length > MAX_BRIDGE_TAINTS) {
    return `At most ${MAX_BRIDGE_TAINTS} taints may be supplied.`;
  }
  for (let i = 0; i < taints.length; i++) {
    const t = taints[i];
    if (
      typeof t !== 'string' ||
      !t ||
      Buffer.byteLength(t, 'utf8') > 64 ||
      !TAINT.test(t)
    ) {
      return `taints[${i}] is invalid.`;
    }
  }
  return null;
}

export function validateUploadId(uploadId: string): string | null {
  if (
    typeof uploadId !== 'string' ||
    !UPLOAD_ID_RE.test(uploadId) ||
    uploadId === '.' ||
    uploadId === '..'
  ) {
    return 'Invalid multipart uploadId.';
  }
  return null;
}

export function parseMultipartPartNumber(raw: string): number {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new BadRequestException('partNumber must be an integer 1..10000.');
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1 || n > MAX_S3_MULTIPART_PARTS) {
    throw new BadRequestException('partNumber must be an integer 1..10000.');
  }
  return n;
}

function validateCompleteParts(
  parts: readonly S3CompleteMultipartPart[],
): S3CompleteMultipartPart[] {
  const raw: unknown = parts;
  if (
    !Array.isArray(raw) ||
    parts.length === 0 ||
    parts.length > MAX_S3_MULTIPART_PARTS
  ) {
    throw new BadRequestException(
      `multipart completion must list 1..${MAX_S3_MULTIPART_PARTS} parts.`,
    );
  }
  const out: S3CompleteMultipartPart[] = [];
  let prevNum = 0;
  for (const p of parts) {
    if (
      !Number.isInteger(p.partNumber) ||
      p.partNumber <= prevNum ||
      p.partNumber > MAX_S3_MULTIPART_PARTS
    ) {
      throw new BadRequestException(
        'parts must be listed in strictly ascending partNumber order (1..10000).',
      );
    }
    prevNum = p.partNumber;
    const rawETag = typeof p.etag === 'string' ? p.etag.trim() : '';
    if (!rawETag || rawETag.startsWith('W/')) {
      throw new BadRequestException(
        `part ${p.partNumber} missing or weak ETag.`,
      );
    }
    out.push({ partNumber: p.partNumber, etag: rawETag });
  }
  return out;
}

function validateObjectTarget(bucket: string, key: string): void {
  const bErr = validateBucketName(bucket);
  if (bErr) throw new BadRequestException(bErr);
  const kErr = validateKeyPrefix(key, true);
  if (kErr) throw new BadRequestException(kErr);
}

function extractUploadHeaders(
  req: Request,
  overrideContentType?: string,
): Record<string, string> {
  const contentType = String(
    overrideContentType ??
      req.headers['content-type'] ??
      'application/octet-stream',
  ).trim();
  if (
    Buffer.byteLength(contentType, 'utf8') > 256 ||
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f]/.test(contentType)
  ) {
    throw new BadRequestException('Invalid Content-Type header.');
  }

  const extraHeaders: Record<string, string> = {
    'content-type': contentType || 'application/octet-stream',
  };
  let metaCount = 0;
  for (const [h, v] of Object.entries(req.headers)) {
    if (!h.toLowerCase().startsWith('x-amz-meta-')) continue;
    const metaKey = h.slice('x-amz-meta-'.length);
    if (
      !/^x-amz-meta-[a-z0-9._-]+$/i.test(h) ||
      Buffer.byteLength(metaKey, 'utf8') > MAX_USER_META_KEY_BYTES
    ) {
      throw new BadRequestException(`Invalid metadata header "${h}".`);
    }
    if (metaCount >= MAX_USER_META_HEADERS) {
      throw new BadRequestException(
        `At most ${MAX_USER_META_HEADERS} x-amz-meta-* headers are allowed.`,
      );
    }
    const val = Array.isArray(v) ? v.join(',') : (v ?? '');
    if (
      Buffer.byteLength(val, 'utf8') > MAX_USER_META_VALUE_BYTES ||
      // eslint-disable-next-line no-control-regex
      /[\x00-\x1f\x7f]/.test(val)
    ) {
      throw new BadRequestException(`Invalid value for header "${h}".`);
    }
    extraHeaders[h.toLowerCase()] = val;
    metaCount += 1;
  }
  return extraHeaders;
}

/**
 * Resolves a node's `dataS3Endpoint` to an overlay `host:port` target for
 * `Node.StartForward`:
 * - unset / `overlay:<port>` -> `[<overlayIpv6>]:<port>` (or `<nodeAddress>:<port>` fallback)
 * - explicit `<ipv4>:<port>` or `[<ipv6>]:<port>` -> validated as-is
 */
export function resolveS3TargetAddr(
  endpoint: string | null | undefined,
  overlayIpv6: string | null,
  nodeAddress: string | null,
): string {
  const raw = endpoint?.trim() ?? '';
  if (!raw || raw.startsWith('overlay:')) {
    const portStr = raw
      ? raw.slice('overlay:'.length)
      : String(S3_BRIDGE_DEFAULT_PORT);
    const port = parsePort(portStr);
    if (port === null) {
      throw new BadRequestException(
        `Invalid dataS3Endpoint port "${portStr}". Expected 1..65535.`,
      );
    }
    if (overlayIpv6) return `[${overlayIpv6}]:${port}`;
    if (nodeAddress) {
      const host = nodeAddress.includes(':') ? `[${nodeAddress}]` : nodeAddress;
      return `${host}:${port}`;
    }
    throw new BadRequestException(
      'Data node has neither a derivable overlay IPv6 address nor a fallback address.',
    );
  }

  // Explicit [ipv6]:port or ipv4:port
  const bracketMatch = /^\[([0-9a-fA-F:]+)\]:(\d+)$/.exec(raw);
  if (bracketMatch) {
    const port = parsePort(bracketMatch[2]);
    if (port === null) {
      throw new BadRequestException(
        `Invalid dataS3Endpoint port "${bracketMatch[2]}".`,
      );
    }
    return `[${bracketMatch[1]}]:${port}`;
  }
  const v4Match = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(raw);
  if (v4Match) {
    const octets = v4Match[1].split('.').map(Number);
    const port = parsePort(v4Match[2]);
    if (octets.some((o) => o < 0 || o > 255) || port === null) {
      throw new BadRequestException(`Invalid dataS3Endpoint "${raw}".`);
    }
    return `${v4Match[1]}:${port}`;
  }
  throw new BadRequestException(
    `Invalid dataS3Endpoint "${raw}". Expected "overlay:<port>", "<ipv4>:<port>", or "[<ipv6>]:<port>".`,
  );
}

function parsePort(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

export function mapS3HttpError(
  status: number,
  code: string | null,
  message: string | null,
): HttpException {
  const detail =
    [code, message].filter(Boolean).join(': ') || `S3 error ${status}`;
  if (status === 507 || code === 'InsufficientStorage') {
    return new HttpException(detail, 507);
  }
  if (
    status === 403 ||
    code === 'AccessDenied' ||
    code === 'SignatureDoesNotMatch' ||
    code === 'InvalidAccessKeyId'
  ) {
    return new ForbiddenException(detail);
  }
  if (
    status === 404 ||
    code === 'NoSuchKey' ||
    code === 'NoSuchBucket' ||
    code === 'NoSuchUpload'
  ) {
    return new NotFoundException(detail);
  }
  if (
    status === 409 ||
    code === 'BucketNotEmpty' ||
    code === 'BucketAlreadyOwnedByYou' ||
    code === 'BucketAlreadyExists' ||
    code === 'OperationAborted'
  ) {
    return new ConflictException(detail);
  }
  if (
    status === 400 ||
    code === 'InvalidBucketName' ||
    code === 'InvalidArgument' ||
    code === 'InvalidPart' ||
    code === 'InvalidPartOrder' ||
    code === 'MalformedXML'
  ) {
    return new BadRequestException(detail);
  }
  if (status === 413 || code === 'EntityTooLarge') {
    return new HttpException(detail, 413);
  }
  if (status === 429) {
    return new HttpException(detail, 429);
  }
  if (status === 503 || code === 'SlowDown') {
    return new ServiceUnavailableException(detail);
  }
  if (status === 412 || status === 416) {
    return new HttpException(detail, status);
  }
  if (status >= 500) {
    return new BadGatewayException(detail);
  }
  return new HttpException(
    detail,
    status >= 400 && status < 600 ? status : 502,
  );
}

export function principalSessionKey(user: GuardianPrincipal): string {
  if (user.kind === 'service') {
    return `sa:${user.serviceAccountId ?? user.clientId ?? user.subject}`;
  }
  return `human:${user.subject}`;
}

function sanitizeContentDispositionFilename(key: string): string {
  const base = key.split('/').pop() ?? 'object';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
  return cleaned || 'object';
}

function parseForwardListenAddr(listenAddr: string): {
  host: string;
  port: number;
} {
  const match = /^(?:(\d+\.\d+\.\d+\.\d+)|\[([^\]]+)\]):(\d+)$/.exec(
    listenAddr.trim(),
  );
  if (!match) {
    throw new BadGatewayException(
      `anchord returned unexpected forward listen address "${listenAddr}".`,
    );
  }
  const host = match[1] ?? match[2];
  const port = Number.parseInt(match[3], 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BadGatewayException(
      `anchord returned invalid forward listen port in "${listenAddr}".`,
    );
  }
  return { host, port };
}

export interface BridgeReadyClient {
  listPeers(timeoutMs?: number): Promise<{ peers: { id: string }[] }>;
  connectPeer(peer: string, timeoutMs: number): Promise<unknown>;
}

const PERMANENT_CONNECT_CODES = new Set<number>([
  grpcStatus.INVALID_ARGUMENT,
  grpcStatus.FAILED_PRECONDITION,
  grpcStatus.PERMISSION_DENIED,
  grpcStatus.UNIMPLEMENTED,
  grpcStatus.UNAUTHENTICATED,
]);

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((r) => setTimeout(r, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isPermanentConnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object' || !('code' in err)) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'number' && PERMANENT_CONNECT_CODES.has(code);
}

/**
 * Waits for the ephemeral S3 bridge's anchor to discover and connect to the
 * target storage node before opening a loopback forwarder. Right after
 * `Lifecycle.Start`, bootstrap takes ~0.3–1.5s, so an immediate `connectPeer`
 * fails with `NOT_FOUND: unknown peer` and the first S3 HTTP request dies with
 * `network is unreachable` (502).
 *
 * Returns `true` when `connectPeer` succeeds, or `false` on timeout, abort, or
 * a permanent gRPC error (logging a warning so callers still degrade cleanly).
 */
export async function waitForBridgeTarget(
  client: BridgeReadyClient,
  targetAnchorId: string,
  opts?: {
    timeoutMs?: number;
    delaysMs?: readonly number[];
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    now?: () => number;
    signal?: AbortSignal;
    logger?: Pick<Logger, 'debug' | 'warn'>;
  },
): Promise<boolean> {
  const timeoutMs = opts?.timeoutMs ?? S3_BRIDGE_READY_TIMEOUT_MS;
  const delays = opts?.delaysMs ?? S3_BRIDGE_POLL_DELAYS_MS;
  const sleep = opts?.sleep ?? sleepAbortable;
  const now = opts?.now ?? (() => Date.now());
  const signal = opts?.signal;
  const deadline = now() + timeoutMs;
  let attempt = 0;
  let lastError: string | null = null;

  while (now() < deadline) {
    if (signal?.aborted) return false;
    const remaining = deadline - now();
    const callTimeout = Math.max(1, Math.min(5_000, remaining));
    let known = false;
    let listFailed = false;
    try {
      const res = await client.listPeers(callTimeout);
      known = res.peers.some((p) => p.id === targetAnchorId);
    } catch (err) {
      listFailed = true;
      lastError = err instanceof Error ? err.message : String(err);
      opts?.logger?.debug(
        `bridge listPeers(${targetAnchorId.slice(0, 16)}…) failed: ${lastError}`,
      );
    }
    if (signal?.aborted) return false;

    if (known || listFailed || attempt === 0) {
      const connectRemaining = deadline - now();
      if (connectRemaining <= 0) break;
      try {
        await client.connectPeer(
          targetAnchorId,
          Math.max(1, Math.min(5_000, connectRemaining)),
        );
        return true;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (isPermanentConnectError(err)) {
          opts?.logger?.warn(
            `S3 bridge connectPeer(${targetAnchorId.slice(0, 16)}…) failed permanently: ${lastError}`,
          );
          return false;
        }
        opts?.logger?.debug(
          `bridge connectPeer(${targetAnchorId.slice(0, 16)}…) retrying: ${lastError}`,
        );
      }
    }
    if (signal?.aborted) return false;

    const leftAfter = deadline - now();
    if (leftAfter <= 0) break;
    const delay = delays[Math.min(attempt, delays.length - 1)];
    attempt += 1;
    await sleep(Math.min(delay, leftAfter), signal);
  }

  if (signal?.aborted) return false;
  opts?.logger?.warn(
    `S3 bridge target ${targetAnchorId.slice(0, 16)}… was not ready within ${timeoutMs}ms${lastError ? `: ${lastError}` : ''}`,
  );
  return false;
}

/**
 * Default production bridge factory: spawns a short-lived userspace `anchord`
 * (`-allow-credentials=false`, `-allow-observability=false`, socket under
 * `/tmp/gs3-<short>/S.anchord`), starts an ephemeral outbound-only anchor with
 * zero control powers bound to the target node's compartments, connects to the
 * target peer best-effort, and opens a loopback TCP forwarder via
 * `Node.StartForward`.
 */
export function createDefaultS3BridgeFactory(deps: {
  baseConfig: AnchorConfig;
  binary: AnchorBinary;
  anchorClient: AnchorClient;
  realms: RealmService;
  confluxNodes: ConfluxNodeService;
  guardian: GuardianService;
}): S3BridgeFactory {
  const logger = new Logger('DataS3Bridge');

  return {
    async open(input: S3BridgeOpenInput): Promise<S3BridgeHandle> {
      if (input.signal?.aborted) {
        throw new ServiceUnavailableException('S3 bridge is shutting down.');
      }
      const short = randomBytes(6).toString('hex');
      const runtimeDir = join('/tmp', `gs3-${short}`);
      const socketPath = join(runtimeDir, 'S.anchord');
      assertSocketPath(socketPath, 'Data S3 bridge socket');
      mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

      const config: AnchorConfig = {
        ...deps.baseConfig,
        name: `data-s3-${short}`,
        runtimeDir,
        credentialsDir: join(runtimeDir, 'creds'),
        socketPath,
        tokenFile: join(runtimeDir, 'token'),
        pidFile: join(runtimeDir, 'anchord.pid'),
        allowCredentials: false,
      };

      const daemon = new AnchorDaemon(config, deps.binary.liveAnchord);
      const client = new AdminNodeClient(daemon, config);
      let forwardListenAddr: string | null = null;
      let identitySeed: Buffer | null = null;
      let credBuf: Buffer | null = null;

      const teardown = async (): Promise<void> => {
        if (forwardListenAddr) {
          await client.stopForward(forwardListenAddr).catch((err) => {
            logger.warn(
              `stopForward(${forwardListenAddr}) failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
          forwardListenAddr = null;
        }
        client.close();
        await daemon.onApplicationShutdown().catch((err) => {
          logger.warn(
            `bridge anchord shutdown failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
        rmSync(runtimeDir, { recursive: true, force: true });
      };

      try {
        const [realm, guardianRow, identity] = await Promise.all([
          deps.realms.findActive(input.realmId),
          input.guardian
            ? Promise.resolve(input.guardian)
            : deps.guardian.row(),
          deps.anchorClient.generateIdentity(),
        ]);
        const [{ bootstrap, fallbackPeers }, cred] = await Promise.all([
          deps.confluxNodes.fleetPeers(guardianRow),
          deps.realms.issueBridgeCred(realm, {
            anchorId: identity.id,
            taints: input.taints,
            minutes: S3_BRIDGE_CRED_MINUTES,
          }),
        ]);

        identitySeed = Buffer.from(identity.identity);
        credBuf = Buffer.from(cred.chain, 'base64');

        if (input.signal?.aborted) {
          throw new ServiceUnavailableException('S3 bridge is shutting down.');
        }
        await client.connect(() => undefined);
        if (input.signal?.aborted) {
          throw new ServiceUnavailableException('S3 bridge is shutting down.');
        }
        await client.start(
          Config.fromPartial({
            identity: inline(identitySeed),
            realmRoot: inline(Buffer.from(guardianRow.genesis, 'hex')),
            realmCred: inline(credBuf),
            listenPort: 0,
            bootstrap,
            fallbackPeers,
            taints: input.taints,
            dir: 'state',
            outboundOnly: true,
            enableTun: false,
            relay: Tristate.TRISTATE_NO,
            portMapping: Tristate.TRISTATE_NO,
            holePunch: Tristate.TRISTATE_NO,
            lanDiscovery: Tristate.TRISTATE_NO,
            learnRoutes: Tristate.TRISTATE_NO,
          }),
        );

        await waitForBridgeTarget(client, input.anchorId, {
          signal: input.signal,
          logger,
        });
        if (input.signal?.aborted) {
          throw new ServiceUnavailableException('S3 bridge is shutting down.');
        }

        const forward = await client.startForward(
          '127.0.0.1:0',
          input.targetAddr,
        );
        const listenAddr = forward.forward?.listenAddr ?? '';
        if (!listenAddr) {
          throw new BadGatewayException(
            'anchord did not return a forward listen address.',
          );
        }
        forwardListenAddr = listenAddr;
        const { host, port } = parseForwardListenAddr(listenAddr);

        return {
          localHost: host,
          localPort: port,
          notAfter: cred.notAfter.getTime(),
          close: teardown,
        };
      } catch (err) {
        await teardown();
        throw err;
      } finally {
        identitySeed?.fill(0);
        credBuf?.fill(0);
      }
    },
  };
}

@Injectable()
export class DataS3Service implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DataS3Service.name);
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly inflightLifecycles = new Set<Promise<void>>();
  private readonly shutdownController = new AbortController();
  private inflightOpens = 0;
  private shuttingDown = false;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly sealer: SealService,
    private readonly dataNodes: DataNodesService,
    private readonly confluxNodes: ConfluxNodeService,
    @Inject(DATA_S3_BRIDGE_FACTORY)
    private readonly bridgeFactory: S3BridgeFactory,
  ) {}

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired();
    }, S3_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    this.shutdownController.abort();
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    while (this.sessions.size > 0 || this.inflightLifecycles.size > 0) {
      const pending: Promise<unknown>[] = [
        ...[...this.sessions.values()].map((s) => this.teardownSession(s)),
        ...this.inflightLifecycles,
      ];
      await Promise.allSettled(pending);
    }
  }

  /** Closes and removes any sessions past idle expiry or their credNotAfter ceiling, zeroing secret buffers. */
  async sweepExpired(now = Date.now()): Promise<number> {
    const expired: ActiveSession[] = [];
    for (const s of this.sessions.values()) {
      if (now >= sessionExpiresAt(s)) {
        expired.push(s);
      }
    }
    await Promise.all(expired.map((s) => this.teardownSession(s, now)));
    return expired.length;
  }

  private async teardownSession(
    session: ActiveSession,
    now = Date.now(),
  ): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.sessionId);

    const dispatchAbortsAndZero = (): Promise<void>[] => {
      const pendingUploads = [...session.activeUploads.entries()];
      session.activeUploads.clear();
      const prepared: Array<{ uploadId: string; signed: SignedS3Request }> = [];
      try {
        for (const [uploadId, { bucket, key }] of pendingUploads) {
          try {
            prepared.push({
              uploadId,
              signed: this.signControlRequest(session, {
                method: 'DELETE',
                path: `/${bucket}/${key}`,
                query: { uploadId },
              }),
            });
          } catch (err) {
            this.logger.warn(
              `Skipping teardown abort for upload ${uploadId.slice(0, 12)} on session ${session.sessionId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      } finally {
        // Zero secretAccessKey synchronously before any async abort I/O starts.
        session.secretAccessKey.fill(0);
      }
      if (prepared.length === 0) return [];
      let next = 0;
      const workerCount = Math.min(
        MAX_TEARDOWN_ABORT_CONCURRENCY,
        prepared.length,
      );
      const runWorker = async () => {
        while (next < prepared.length) {
          if (this.shuttingDown) return;
          const item = prepared[next++];
          try {
            const res = await this.sendBuffered(session, {
              method: 'DELETE',
              preSigned: item.signed,
              signal: this.shutdownController.signal,
            });
            if (this.shuttingDown) return;
            if (res.status < 400) continue;
            const err = parseS3ErrorBody(res.body);
            if (res.status === 404 && err.code === 'NoSuchUpload') continue;
            const detail = [err.code, err.message].filter(Boolean).join(': ');
            this.logger.warn(
              `Failed to abort abandoned upload ${item.uploadId.slice(0, 12)} on session ${session.sessionId.slice(0, 8)} (HTTP ${res.status}${detail ? `: ${detail}` : ''})`,
            );
          } catch (err) {
            if (this.shuttingDown) return;
            this.logger.warn(
              `Failed to abort abandoned upload ${item.uploadId.slice(0, 12)} on session ${session.sessionId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      };
      return Array.from({ length: workerCount }, () => runWorker());
    };

    const skipAborts = this.shuttingDown || now >= session.credNotAfter;
    const waitInflight = !skipAborts && session.inflightUploadOps.size > 0;
    if (skipAborts) {
      session.activeUploads.clear();
      session.secretAccessKey.fill(0);
    }

    const closeTask = (async () => {
      try {
        if (waitInflight) {
          await Promise.allSettled([...session.inflightUploadOps]);
          if (this.shuttingDown || Date.now() >= session.credNotAfter) {
            session.activeUploads.clear();
            session.secretAccessKey.fill(0);
          } else {
            await Promise.allSettled(dispatchAbortsAndZero());
          }
        } else if (!skipAborts) {
          await Promise.allSettled(dispatchAbortsAndZero());
        }
      } finally {
        await session.bridge.close().catch((err) => {
          this.logger.warn(
            `Error tearing down S3 bridge session ${session.sessionId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    })().finally(() => {
      this.inflightLifecycles.delete(closeTask);
    });
    this.inflightLifecycles.add(closeTask);
    await closeTask;
    this.logger.log(
      `Closed data S3 session ${session.sessionId.slice(0, 8)} for node ${session.nodeId} (accessKeyId=${session.accessKeyId})`,
    );
  }

  private requireSession(
    realmId: string,
    sessionId: string,
    user: GuardianPrincipal,
  ): ActiveSession {
    const session = this.sessions.get(sessionId);
    if (
      !session ||
      session.closed ||
      session.realmId !== realmId ||
      session.principalKey !== principalSessionKey(user)
    ) {
      throw new NotFoundException('S3 session not found.');
    }
    const now = Date.now();
    if (now >= sessionExpiresAt(session)) {
      void this.teardownSession(session);
      throw new NotFoundException('S3 session expired.');
    }
    session.lastUsedAt = now;
    return session;
  }

  async createSession(
    realmId: string,
    dto: CreateDataS3SessionDto,
    user: GuardianPrincipal,
    actor: Actor,
  ): Promise<DataS3SessionView> {
    const hasEphemeral =
      dto.accessKeyId !== undefined || dto.secretAccessKey !== undefined;
    if (hasEphemeral) {
      if (!dto.accessKeyId || !dto.secretAccessKey) {
        throw new BadRequestException(
          'Both accessKeyId and secretAccessKey must be provided together.',
        );
      }
      const credErr = validateS3Credentials(
        dto.accessKeyId,
        dto.secretAccessKey,
      );
      if (credErr) throw new BadRequestException(credErr);
    }
    if (dto.save && !hasEphemeral) {
      throw new BadRequestException(
        'save: true requires explicit accessKeyId and secretAccessKey.',
      );
    }
    if (dto.taints !== undefined) {
      const tErr = validateBridgeTaints(dto.taints);
      if (tErr) throw new BadRequestException(tErr);
    }

    if (this.shuttingDown) {
      throw new ServiceUnavailableException('S3 bridge is shutting down.');
    }

    const [[node], [guardianRow]] = await Promise.all([
      this.db
        .select({
          id: nodes.id,
          realmId: nodes.realmId,
          anchorId: nodes.anchorId,
          status: nodes.status,
          dataNode: nodes.dataNode,
          dataS3Endpoint: nodes.dataS3Endpoint,
          address: nodes.address,
          taints: nodes.taints,
          taintGrant: nodes.taintGrant,
          taintsMovedAt: nodes.taintsMovedAt,
          taintsMovedBy: nodes.taintsMovedBy,
          dataS3AccessKeyId: nodes.dataS3AccessKeyId,
          dataS3SecretSealed: nodes.dataS3SecretSealed,
        })
        .from(nodes)
        .where(and(eq(nodes.realmId, realmId), eq(nodes.id, dto.nodeId)))
        .limit(1),
      this.db
        .select({
          genesis: guardian.genesis,
          bootstrap: guardian.bootstrap,
          fallbackPeers: guardian.fallbackPeers,
        })
        .from(guardian)
        .limit(1),
    ]);

    if (!node) throw new NotFoundException('Node not found.');
    if (node.status !== 'active') {
      throw new ConflictException('Node is revoked; cannot open S3 session.');
    }
    if (!node.dataNode) {
      throw new ConflictException(
        'S3 sessions require a node commissioned with dataNode: true.',
      );
    }

    const overlayIpv6 = overlayIpv6FromGenesisHex(
      guardianRow?.genesis ?? null,
      node.anchorId,
    );
    const targetAddr = resolveS3TargetAddr(
      node.dataS3Endpoint,
      overlayIpv6,
      node.address,
    );

    let accessKeyId: string;
    let secretBuf: Buffer;
    if (hasEphemeral) {
      accessKeyId = dto.accessKeyId!;
      secretBuf = Buffer.from(dto.secretAccessKey!, 'utf8');
    } else {
      if (!node.dataS3AccessKeyId || !node.dataS3SecretSealed) {
        throw new BadRequestException(
          'This data node has no saved S3 credentials. Supply accessKeyId and secretAccessKey.',
        );
      }
      accessKeyId = node.dataS3AccessKeyId;
      try {
        secretBuf = this.sealer.open(
          node.dataS3SecretSealed,
          sealedAt(nodes.dataS3SecretSealed, node.anchorId),
        );
      } catch (err) {
        this.logger.error(
          `Failed to unseal saved S3 credentials for node ${node.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw new InternalServerErrorException(
          'Saved S3 credentials could not be unsealed.',
        );
      }
    }

    // Evict expired sessions before enforcing the concurrent cap without blocking when slots are free.
    if (this.sessions.size + this.inflightOpens >= MAX_S3_SESSIONS) {
      await this.sweepExpired();
    } else {
      void this.sweepExpired();
    }
    if (this.shuttingDown) {
      secretBuf.fill(0);
      throw new ServiceUnavailableException('S3 bridge is shutting down.');
    }
    if (this.sessions.size + this.inflightOpens >= MAX_S3_SESSIONS) {
      secretBuf.fill(0);
      throw new ServiceUnavailableException(
        `Maximum concurrent S3 sessions (${MAX_S3_SESSIONS}) reached. Close an existing session and try again.`,
      );
    }

    // Reserve the slot synchronously before any async open/save work.
    this.inflightOpens += 1;
    let finishLifecycle!: () => void;
    const lifecycle = new Promise<void>((resolve) => {
      finishLifecycle = resolve;
    });
    this.inflightLifecycles.add(lifecycle);
    let bridge: S3BridgeHandle | null = null;
    let now: number;
    try {
      let taints: string[];
      if (dto.taints !== undefined) {
        taints = [...dto.taints];
      } else {
        try {
          const compartments = this.confluxNodes.compartmentsOf(node);
          taints = compartments.moved?.taints ?? compartments.commissioned;
        } catch (err) {
          this.logger.error(
            `Could not unseal compartments for node ${node.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
          throw new InternalServerErrorException(
            'This node’s compartments could not be read.',
          );
        }
      }

      bridge = await this.bridgeFactory.open({
        realmId,
        nodeId: node.id,
        anchorId: node.anchorId,
        targetAddr,
        taints,
        signal: this.shutdownController.signal,
        guardian: guardianRow ?? null,
      });

      if (this.shuttingDown) {
        throw new ServiceUnavailableException('S3 bridge is shutting down.');
      }

      if (Date.now() >= bridge.notAfter) {
        throw new ServiceUnavailableException(
          'S3 bridge credential expired before the session could open.',
        );
      }

      if (dto.save) {
        await this.dataNodes.saveS3Credentials(
          realmId,
          node.id,
          {
            accessKeyId: dto.accessKeyId!,
            secretAccessKey: dto.secretAccessKey!,
          },
          actor,
        );
      }

      if (this.shuttingDown) {
        throw new ServiceUnavailableException('S3 bridge is shutting down.');
      }

      now = Date.now();
      if (now >= bridge.notAfter) {
        throw new ServiceUnavailableException(
          'S3 bridge credential expired before the session could open.',
        );
      }
    } catch (err) {
      secretBuf.fill(0);
      if (bridge) await bridge.close().catch(() => undefined);
      throw err;
    } finally {
      this.inflightOpens -= 1;
      this.inflightLifecycles.delete(lifecycle);
      finishLifecycle();
    }

    const sessionId = randomBytes(16).toString('hex');
    const active: ActiveSession = {
      sessionId,
      realmId,
      nodeId: node.id,
      anchorId: node.anchorId,
      principalKey: principalSessionKey(user),
      targetAddr,
      accessKeyId,
      secretAccessKey: secretBuf,
      bridge,
      activeUploads: new Map(),
      inflightUploadOps: new Set(),
      lastUsedAt: now,
      credNotAfter: bridge.notAfter,
      closed: false,
    };
    this.sessions.set(sessionId, active);

    this.logger.log(
      `Opened data S3 session ${sessionId.slice(0, 8)} for node ${node.id} (accessKeyId=${accessKeyId}, saved=${Boolean(dto.save)})`,
    );

    return {
      sessionId,
      realmId,
      nodeId: node.id,
      anchorId: node.anchorId,
      targetAddr,
      accessKeyId,
      expiresAt: new Date(sessionExpiresAt(active)).toISOString(),
      saved: Boolean(dto.save),
    };
  }

  async closeSession(
    realmId: string,
    sessionId: string,
    user: GuardianPrincipal,
  ): Promise<{ sessionId: string; closed: true }> {
    const session = this.requireSession(realmId, sessionId, user);
    await this.teardownSession(session);
    return { sessionId, closed: true };
  }

  async listBuckets(
    realmId: string,
    sessionId: string,
    user: GuardianPrincipal,
  ): Promise<DataS3BucketView[]> {
    const session = this.requireSession(realmId, sessionId, user);
    const res = await this.sendBuffered(session, {
      method: 'GET',
      path: '/',
    });
    if (res.status >= 400) {
      throw this.toHttpError(res.status, res.body);
    }
    let remote: S3BucketSummary[];
    try {
      remote = parseListBucketsXml(res.body.toString('utf8'));
    } catch (err) {
      throw new BadGatewayException(
        err instanceof Error ? err.message : 'Invalid ListBuckets XML.',
      );
    }
    const registeredRows = await this.db
      .select({ id: dataBuckets.id, name: dataBuckets.name })
      .from(dataBuckets)
      .where(eq(dataBuckets.realmId, realmId));
    const byName = new Map(registeredRows.map((r) => [r.name, r.id]));
    return remote.map((b) => {
      const id = byName.get(b.name) ?? null;
      return {
        ...b,
        registered: id !== null,
        bucketId: id,
      };
    });
  }

  async createBucket(
    realmId: string,
    sessionId: string,
    bucket: string,
    user: GuardianPrincipal,
  ): Promise<{ name: string; created: true }> {
    const err = validateBucketName(bucket);
    if (err) throw new BadRequestException(err);
    const session = this.requireSession(realmId, sessionId, user);
    const res = await this.sendBuffered(session, {
      method: 'PUT',
      path: `/${bucket}`,
    });
    if (res.status >= 400) {
      throw this.toHttpError(res.status, res.body);
    }
    return { name: bucket, created: true };
  }

  async deleteBucket(
    realmId: string,
    sessionId: string,
    bucket: string,
    user: GuardianPrincipal,
  ): Promise<{ name: string; deleted: true }> {
    const err = validateBucketName(bucket);
    if (err) throw new BadRequestException(err);
    const session = this.requireSession(realmId, sessionId, user);
    const res = await this.sendBuffered(session, {
      method: 'DELETE',
      path: `/${bucket}`,
    });
    if (res.status >= 400) {
      throw this.toHttpError(res.status, res.body);
    }
    return { name: bucket, deleted: true };
  }

  async listObjects(
    realmId: string,
    sessionId: string,
    bucket: string,
    opts: ListS3ObjectsOptions,
    user: GuardianPrincipal,
  ): Promise<S3ListObjectsResult> {
    const bErr = validateBucketName(bucket);
    if (bErr) throw new BadRequestException(bErr);
    const session = this.requireSession(realmId, sessionId, user);

    let maxKeys: string | undefined;
    if (opts.maxKeys !== undefined && opts.maxKeys !== '') {
      const n = Number.parseInt(opts.maxKeys, 10);
      if (!/^\d+$/.test(opts.maxKeys) || n < 1 || n > 1000) {
        throw new BadRequestException('maxKeys must be an integer 1..1000.');
      }
      maxKeys = String(n);
    }

    const res = await this.sendBuffered(session, {
      method: 'GET',
      path: `/${bucket}`,
      query: {
        'list-type': '2',
        prefix: opts.prefix,
        delimiter: opts.delimiter || undefined,
        'max-keys': maxKeys,
        'continuation-token': opts.continuationToken || undefined,
      },
    });
    if (res.status >= 400) {
      throw this.toHttpError(res.status, res.body);
    }
    try {
      return parseListObjectsV2Xml(res.body.toString('utf8'));
    } catch (err) {
      throw new BadGatewayException(
        err instanceof Error ? err.message : 'Invalid ListObjectsV2 XML.',
      );
    }
  }

  async headObject(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    user: GuardianPrincipal,
  ): Promise<DataS3ObjectHeadView> {
    validateObjectTarget(bucket, key);
    const session = this.requireSession(realmId, sessionId, user);

    const res = await this.sendBuffered(session, {
      method: 'HEAD',
      path: `/${bucket}/${key}`,
    });
    if (res.status >= 400) {
      throw mapS3HttpError(res.status, null, null);
    }

    const userMeta: Record<string, string> = {};
    for (const [h, v] of Object.entries(res.headers)) {
      if (h.startsWith('x-amz-meta-') && typeof v === 'string') {
        userMeta[h.slice('x-amz-meta-'.length)] = v;
      }
    }
    const contentLengthRaw = res.headers['content-length'];
    const contentLength =
      typeof contentLengthRaw === 'string'
        ? Number.parseInt(contentLengthRaw, 10) || 0
        : 0;
    return {
      bucket,
      key,
      contentType:
        typeof res.headers['content-type'] === 'string'
          ? res.headers['content-type']
          : 'application/octet-stream',
      contentLength,
      etag: typeof res.headers.etag === 'string' ? res.headers.etag : null,
      lastModified:
        typeof res.headers['last-modified'] === 'string'
          ? res.headers['last-modified']
          : null,
      userMeta,
    };
  }

  async deleteObject(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; deleted: true }> {
    validateObjectTarget(bucket, key);
    const session = this.requireSession(realmId, sessionId, user);

    const res = await this.sendBuffered(session, {
      method: 'DELETE',
      path: `/${bucket}/${key}`,
    });
    if (res.status >= 400) {
      throw this.toHttpError(res.status, res.body);
    }
    return { bucket, key, deleted: true };
  }

  /** Streams an S3 object body directly from the loopback `anchord` forwarder. */
  async getObjectStream(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    user: GuardianPrincipal,
    res: Response,
  ): Promise<void> {
    validateObjectTarget(bucket, key);
    const session = this.requireSession(realmId, sessionId, user);

    const host = `${session.bridge.localHost}:${session.bridge.localPort}`;
    const signed = signS3Request({
      method: 'GET',
      host,
      path: `/${bucket}/${key}`,
      accessKeyId: session.accessKeyId,
      secretAccessKey: session.secretAccessKey,
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let upResRef: http.IncomingMessage | null = null;
      let upstreamRef: http.ClientRequest | null = null;
      let drainListener: (() => void) | null = null;
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      let lastActivityAt = performance.now();

      const clearIdleTimer = () => {
        if (idleTimer !== null) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };
      const clearDrainListener = () => {
        if (drainListener) {
          res.off('drain', drainListener);
          drainListener = null;
        }
      };
      const armIdleTimer = (delayMs = S3_CONTROL_TIMEOUT_MS) => {
        clearIdleTimer();
        if (settled) return;
        idleTimer = setTimeout(() => {
          idleTimer = null;
          if (settled) return;
          if (res.writableNeedDrain) {
            if (!drainListener) {
              drainListener = () => {
                drainListener = null;
                lastActivityAt = performance.now();
                if (settled || !upstreamRef || upstreamRef.destroyed) return;
                armIdleTimer();
              };
              res.once('drain', drainListener);
            }
            return;
          }
          const remaining = Math.ceil(
            S3_CONTROL_TIMEOUT_MS - (performance.now() - lastActivityAt),
          );
          if (remaining > 0) {
            armIdleTimer(remaining);
            return;
          }
          upstreamRef?.destroy(new Error('S3 bridge stream timed out.'));
        }, delayMs);
      };
      const settleResolve = () => {
        if (settled) return;
        settled = true;
        clearIdleTimer();
        clearDrainListener();
        res.off('close', onResClose);
        resolve();
      };
      const settleReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearIdleTimer();
        clearDrainListener();
        res.off('close', onResClose);
        if (!res.headersSent) {
          clearStagedObjectHeaders(res);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      let errorStatus: number | null = null;
      const onResClose = () => {
        if (settled || res.writableEnded) return;
        if (upResRef && !upResRef.destroyed) upResRef.destroy();
        if (upstreamRef && !upstreamRef.destroyed) upstreamRef.destroy();
        settleResolve();
      };

      res.once('close', onResClose);

      const upstream = http.request(
        {
          hostname: session.bridge.localHost,
          port: session.bridge.localPort,
          method: 'GET',
          path: signed.pathWithQuery,
          headers: signed.headers,
        },
        (upRes) => {
          upResRef = upRes;
          if (settled) {
            upRes.destroy();
            return;
          }
          lastActivityAt = performance.now();
          const status = upRes.statusCode ?? 502;
          if (status >= 400) {
            errorStatus = status;
            void readBounded(upRes, MAX_S3_ERROR_XML_BYTES).then(
              (buf) => settleReject(this.toHttpError(status, buf)),
              () => settleReject(mapS3HttpError(status, null, null)),
            );
            return;
          }

          res.status(200);
          res.setHeader(
            'Content-Type',
            typeof upRes.headers['content-type'] === 'string'
              ? upRes.headers['content-type']
              : 'application/octet-stream',
          );
          if (typeof upRes.headers['content-length'] === 'string') {
            res.setHeader('Content-Length', upRes.headers['content-length']);
          }
          if (typeof upRes.headers.etag === 'string') {
            res.setHeader('ETag', upRes.headers.etag);
          }
          if (typeof upRes.headers['last-modified'] === 'string') {
            res.setHeader('Last-Modified', upRes.headers['last-modified']);
          }
          const fname = sanitizeContentDispositionFilename(key);
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${fname}"`,
          );
          res.setHeader('X-Content-Type-Options', 'nosniff');

          upRes.on('data', () => {
            lastActivityAt = performance.now();
          });
          upRes.on('error', (err) => {
            if (settled) return;
            if (!res.headersSent) {
              settleReject(new BadGatewayException(err.message));
            } else {
              if (!res.destroyed) res.destroy(err);
              settleResolve();
            }
          });
          upRes.once('close', () => {
            if (settled) return;
            if (!upRes.complete) {
              if (!res.headersSent) {
                settleReject(
                  new BadGatewayException(
                    'S3 bridge stream closed prematurely.',
                  ),
                );
              } else {
                if (!res.destroyed) {
                  res.destroy(
                    new Error('S3 bridge stream closed prematurely.'),
                  );
                }
                settleResolve();
              }
              return;
            }
            settleResolve();
          });
          upRes.on('end', () => {
            settleResolve();
          });
          upRes.pipe(res);
        },
      );
      upstreamRef = upstream;
      armIdleTimer();
      upstream.on('error', (err) => {
        if (settled) return;
        if (res.headersSent) {
          if (!res.destroyed) res.destroy(err);
          settleResolve();
          return;
        }
        if (errorStatus !== null) {
          settleReject(mapS3HttpError(errorStatus, null, null));
          return;
        }
        settleReject(
          new BadGatewayException(`S3 bridge request failed: ${err.message}`),
        );
      });
      upstream.end();
    });
  }

  /**
   * Streams an S3 `PUT` body directly from the Express `Request` to the
   * loopback `anchord` forwarder with `UNSIGNED-PAYLOAD` and zero payload size
   * cap (no buffering in memory).
   */
  async putObjectStream(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    user: GuardianPrincipal,
    req: Request,
  ): Promise<{ bucket: string; key: string; etag: string | null }> {
    validateObjectTarget(bucket, key);
    const session = this.requireSession(realmId, sessionId, user);
    const extraHeaders = extractUploadHeaders(req);
    const rawLen = req.headers['content-length'];
    if (typeof rawLen === 'string' && /^\d+$/.test(rawLen.trim())) {
      extraHeaders['content-length'] = rawLen.trim();
    }
    const { etag } = await this.streamPutRequest(session, {
      path: `/${bucket}/${key}`,
      headers: extraHeaders,
      req,
    });
    return { bucket, key, etag };
  }

  async createMultipartUpload(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    user: GuardianPrincipal,
    req: Request,
    dto?: CreateDataS3MultipartDto,
  ): Promise<{ bucket: string; key: string; uploadId: string }> {
    validateObjectTarget(bucket, key);
    const session = this.requireSession(realmId, sessionId, user);
    const rawHeaderCt = String(req.headers['content-type'] ?? '').trim();
    const fallbackCt = /^application\/json(?:\s*;|$)/i.test(rawHeaderCt)
      ? 'application/octet-stream'
      : rawHeaderCt || 'application/octet-stream';
    const headers = extractUploadHeaders(req, dto?.contentType ?? fallbackCt);
    return this.trackUploadOp(session, async () => {
      const res = await this.sendBuffered(session, {
        method: 'POST',
        path: `/${bucket}/${key}`,
        query: { uploads: '' },
        headers,
        signal: this.shutdownController.signal,
      });
      if (res.status >= 400) {
        throw this.toHttpError(res.status, res.body);
      }
      let parsed: S3InitiateMultipartResult;
      try {
        parsed = parseInitiateMultipartUploadXml(res.body.toString('utf8'));
      } catch (err) {
        throw new BadGatewayException(
          err instanceof Error
            ? err.message
            : 'Invalid InitiateMultipartUpload XML.',
        );
      }
      if (!this.shuttingDown) {
        session.activeUploads.set(parsed.uploadId, { bucket, key });
      }
      if (session.closed) {
        throw new NotFoundException('S3 session closed.');
      }
      return {
        bucket: parsed.bucket || bucket,
        key: parsed.key || key,
        uploadId: parsed.uploadId,
      };
    });
  }

  async uploadPartStream(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    uploadId: string,
    partNumberRaw: string,
    user: GuardianPrincipal,
    req: Request,
  ): Promise<{ partNumber: number; etag: string }> {
    validateObjectTarget(bucket, key);
    const uErr = validateUploadId(uploadId);
    if (uErr) throw new BadRequestException(uErr);
    const partNumber = parseMultipartPartNumber(partNumberRaw);
    const session = this.requireSession(realmId, sessionId, user);

    const extraHeaders: Record<string, string> = {};
    const rawLen = req.headers['content-length'];
    if (typeof rawLen === 'string' && /^\d+$/.test(rawLen.trim())) {
      extraHeaders['content-length'] = rawLen.trim();
    }
    const { etag } = await this.streamPutRequest(session, {
      path: `/${bucket}/${key}`,
      query: { partNumber: String(partNumber), uploadId },
      headers: extraHeaders,
      req,
    });
    if (!etag) {
      throw new BadGatewayException(
        `S3 gateway did not return an ETag for part ${partNumber}.`,
      );
    }
    return { partNumber, etag };
  }

  async completeMultipartUpload(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    uploadId: string,
    parts: readonly S3CompleteMultipartPart[],
    user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; etag: string | null }> {
    validateObjectTarget(bucket, key);
    const uErr = validateUploadId(uploadId);
    if (uErr) throw new BadRequestException(uErr);
    const validParts = validateCompleteParts(parts);
    const session = this.requireSession(realmId, sessionId, user);
    const xmlBody = Buffer.from(
      buildCompleteMultipartUploadXml(validParts),
      'utf8',
    );
    return this.trackUploadOp(session, async () => {
      const res = await this.sendBuffered(session, {
        method: 'POST',
        path: `/${bucket}/${key}`,
        query: { uploadId },
        headers: { 'content-type': 'application/xml' },
        body: xmlBody,
        signal: this.shutdownController.signal,
      });
      if (res.status >= 400) {
        this.throwUploadHttpError(
          session,
          res.status,
          res.body,
          bucket,
          key,
          uploadId,
        );
      }
      let parsed: S3CompleteMultipartResult;
      try {
        parsed = parseCompleteMultipartUploadXml(res.body.toString('utf8'));
      } catch (err) {
        throw new BadGatewayException(
          err instanceof Error
            ? err.message
            : 'Invalid CompleteMultipartUpload XML.',
        );
      }
      session.activeUploads.delete(uploadId);
      return {
        bucket: parsed.bucket || bucket,
        key: parsed.key || key,
        etag: parsed.etag,
      };
    });
  }

  async abortMultipartUpload(
    realmId: string,
    sessionId: string,
    bucket: string,
    key: string,
    uploadId: string,
    user: GuardianPrincipal,
  ): Promise<{ bucket: string; key: string; uploadId: string; aborted: true }> {
    validateObjectTarget(bucket, key);
    const uErr = validateUploadId(uploadId);
    if (uErr) throw new BadRequestException(uErr);
    const session = this.requireSession(realmId, sessionId, user);
    return this.trackUploadOp(session, async () => {
      const res = await this.sendBuffered(session, {
        method: 'DELETE',
        path: `/${bucket}/${key}`,
        query: { uploadId },
        signal: this.shutdownController.signal,
      });
      if (res.status >= 400) {
        this.throwUploadHttpError(
          session,
          res.status,
          res.body,
          bucket,
          key,
          uploadId,
        );
      }
      session.activeUploads.delete(uploadId);
      return { bucket, key, uploadId, aborted: true as const };
    });
  }

  private async trackUploadOp<T>(
    session: ActiveSession,
    fn: () => Promise<T>,
  ): Promise<T> {
    const task = fn();
    session.inflightUploadOps.add(task);
    try {
      return await task;
    } finally {
      session.inflightUploadOps.delete(task);
    }
  }

  private async streamPutRequest(
    session: ActiveSession,
    input: {
      path: string;
      query?: Record<string, string | undefined>;
      headers: Record<string, string>;
      req: Request;
    },
  ): Promise<{ etag: string | null }> {
    const { req } = input;
    const host = `${session.bridge.localHost}:${session.bridge.localPort}`;
    const signed = signS3Request({
      method: 'PUT',
      host,
      path: input.path,
      query: input.query,
      headers: input.headers,
      payloadHash: UNSIGNED_PAYLOAD,
      accessKeyId: session.accessKeyId,
      secretAccessKey: session.secretAccessKey,
    });

    return await new Promise<{ etag: string | null }>((resolve, reject) => {
      let settled = false;
      let upstreamRejected = false;
      let upstreamRef: http.ClientRequest | null = null;

      const cleanupReq = () => {
        req.off('error', onReqError);
        req.off('close', onReqClose);
      };
      const settleResolve = (val: { etag: string | null }) => {
        if (settled) return;
        settled = true;
        cleanupReq();
        resolve(val);
      };
      const settleReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanupReq();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const onReqError = (err: Error) => {
        if (settled) return;
        if (upstreamRef && !upstreamRef.destroyed) upstreamRef.destroy(err);
        settleReject(
          new BadRequestException(`Upload stream error: ${err.message}`),
        );
      };
      const onReqClose = () => {
        if (settled || req.readableEnded) return;
        if (upstreamRef && !upstreamRef.destroyed) upstreamRef.destroy();
        settleReject(new BadRequestException('Upload aborted by client.'));
      };
      const drainErrorNoop = () => undefined;
      let reqReleased = false;

      const releaseReq = () => {
        if (reqReleased) return;
        reqReleased = true;
        cleanupReq();
        if (!req.closed) {
          req.on('error', drainErrorNoop);
          req.once('close', () => req.off('error', drainErrorNoop));
        }
        if (req.destroyed) return;
        req.unpipe(upstream);
        if (req.res && !req.res.headersSent) {
          req.res.setHeader('Connection', 'close');
        }
        req.resume();
      };

      const upstream = http.request(
        {
          hostname: session.bridge.localHost,
          port: session.bridge.localPort,
          method: 'PUT',
          path: signed.pathWithQuery,
          headers: signed.headers,
          timeout: S3_CONTROL_TIMEOUT_MS,
        },
        (upRes) => {
          const status = upRes.statusCode ?? 502;
          if (status >= 400) {
            upstreamRejected = true;
            releaseReq();
          }
          void readBounded(upRes, MAX_S3_ERROR_XML_BYTES).then(
            (buf) => {
              if (status >= 400) {
                if (!upstream.destroyed) upstream.destroy();
                settleReject(this.toHttpError(status, buf));
                return;
              }
              settleResolve({
                etag:
                  typeof upRes.headers.etag === 'string'
                    ? upRes.headers.etag
                    : null,
              });
            },
            (err) => {
              if (status >= 400) {
                if (!upstream.destroyed) upstream.destroy();
                settleReject(mapS3HttpError(status, null, null));
                return;
              }
              releaseReq();
              settleReject(err);
            },
          );
        },
      );
      upstreamRef = upstream;

      upstream.on('timeout', () => {
        releaseReq();
        upstream.destroy(new Error('S3 bridge upload timed out.'));
      });
      upstream.on('error', (err) => {
        if (settled || upstreamRejected) return;
        releaseReq();
        settleReject(
          new BadGatewayException(`S3 bridge upload failed: ${err.message}`),
        );
      });
      req.once('error', onReqError);
      req.once('close', onReqClose);
      req.pipe(upstream);
    });
  }

  private signControlRequest(
    session: ActiveSession,
    input: {
      method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';
      path: string;
      query?: Record<string, string | undefined>;
      headers?: Record<string, string>;
      body?: Buffer;
    },
  ): SignedS3Request {
    const host = `${session.bridge.localHost}:${session.bridge.localPort}`;
    const headers: Record<string, string> = { ...input.headers };
    if (input.body) {
      headers['content-length'] = String(input.body.length);
    } else if (input.method === 'PUT' || input.method === 'POST') {
      headers['content-length'] = '0';
    }
    return signS3Request({
      method: input.method,
      host,
      path: input.path,
      query: input.query,
      body: input.body,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      accessKeyId: session.accessKeyId,
      secretAccessKey: session.secretAccessKey,
    });
  }

  private async sendBuffered(
    session: ActiveSession,
    input:
      | {
          method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';
          path: string;
          query?: Record<string, string | undefined>;
          headers?: Record<string, string>;
          body?: Buffer;
          signal?: AbortSignal;
          preSigned?: undefined;
        }
      | {
          method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';
          preSigned: SignedS3Request;
          signal?: AbortSignal;
        },
  ): Promise<{
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }> {
    const signed = input.preSigned ?? this.signControlRequest(session, input);

    return await new Promise((resolve, reject) => {
      let errorStatus: number | null = null;
      let errorHeaders: http.IncomingHttpHeaders = {};
      const req = http.request(
        {
          hostname: session.bridge.localHost,
          port: session.bridge.localPort,
          method: input.method,
          path: signed.pathWithQuery,
          headers: signed.headers,
          timeout: S3_CONTROL_TIMEOUT_MS,
          signal: input.signal,
        },
        (res) => {
          const status = res.statusCode ?? 502;
          if (status >= 400) {
            errorStatus = status;
            errorHeaders = res.headers;
          }
          const cap =
            status >= 400 ? MAX_S3_ERROR_XML_BYTES : S3_MAX_CONTROL_BODY_BYTES;
          void readBounded(res, cap).then(
            (body) =>
              resolve({
                status,
                headers: res.headers,
                body,
              }),
            (err: unknown) => {
              if (status >= 400 && !input.signal?.aborted) {
                resolve({
                  status,
                  headers: res.headers,
                  body: Buffer.alloc(0),
                });
                return;
              }
              reject(err instanceof Error ? err : new Error(String(err)));
            },
          );
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('S3 bridge request timed out'));
      });
      req.on('error', (err) => {
        if (errorStatus !== null && !input.signal?.aborted) {
          resolve({
            status: errorStatus,
            headers: errorHeaders,
            body: Buffer.alloc(0),
          });
          return;
        }
        reject(
          new BadGatewayException(`S3 bridge request failed: ${err.message}`),
        );
      });
      if (!input.preSigned && input.body) req.write(input.body);
      req.end();
    });
  }

  private toHttpError(status: number, body: Buffer): HttpException {
    const parsed = parseS3ErrorBody(body);
    return mapS3HttpError(status, parsed.code, parsed.message);
  }

  private throwUploadHttpError(
    session: ActiveSession,
    status: number,
    body: Buffer,
    bucket: string,
    key: string,
    uploadId: string,
  ): never {
    const err = parseS3ErrorBody(body);
    if (status === 404 && err.code === 'NoSuchUpload') {
      const tracked = session.activeUploads.get(uploadId);
      if (tracked && tracked.bucket === bucket && tracked.key === key) {
        session.activeUploads.delete(uploadId);
      }
    }
    throw mapS3HttpError(status, err.code, err.message);
  }
}

async function readBounded(
  stream: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      total += buf.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new BadGatewayException(
          `S3 response exceeded maximum size (${maxBytes} bytes).`,
        );
      }
      chunks.push(buf);
    }
  } catch (err) {
    if (err instanceof HttpException) throw err;
    throw new BadGatewayException(
      `S3 bridge response stream failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return Buffer.concat(chunks);
}
