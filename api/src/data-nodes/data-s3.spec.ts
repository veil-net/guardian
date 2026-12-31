import {
  BadGatewayException,
  ForbiddenException,
  INestApplication,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { type NextFunction, type Request, type Response } from 'express';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';

import {
  DENY_USER_ONLY_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../auth/decorators';
import type { ConfigService } from '@nestjs/config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import type { AnchorClient } from '../anchor/anchor.client';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { GuardianService } from '../guardian/guardian.service';
import { AdminNodeClient } from '../observability/admin-node.client';
import { RealmAccessService } from '../auth/realm-access.service';
import { RealmService } from '../realm/realm.service';
import { RolesGuard } from '../auth/roles.guard';
import {
  GuardianRole,
  SERVICE_ACCOUNT_ROLE,
  type GuardianPrincipal,
} from '../auth/roles';
import { requestPipe } from '../common/dto';
import { sealedAt, unseal } from '../crypto/seal';
import { SealService } from '../crypto/seal.service';
import { DRIZZLE, type Database } from '../database/database.module';
import { dataBuckets, guardian, nodes } from '../database/schema';
import { testSealer } from '../testing/sealer';
import { DataNodesService } from './data-nodes.service';
import * as dataS3Sigv4 from './data-s3-sigv4';
import {
  isS3MultipartCompleteRequest,
  isS3ObjectPutRequest,
  s3AwareJsonParser,
  s3AwareUrlencodedParser,
  s3ObjectStreamBody,
} from './data-s3.body';
import { DataS3Controller } from './data-s3.controller';
import {
  createDefaultS3BridgeFactory,
  DATA_S3_BRIDGE_FACTORY,
  DataS3Service,
  mapS3HttpError,
  MAX_S3_SESSIONS,
  S3_CONTROL_TIMEOUT_MS,
  S3_SESSION_IDLE_MS,
  waitForBridgeTarget,
  type S3BridgeFactory,
} from './data-s3.service';

const platformExpressRequire = createRequire(
  require.resolve('@nestjs/platform-express'),
);
const express = platformExpressRequire('express') as typeof import('express');

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, rej) => {
        timer = realSetTimeout(() => rej(new Error(`${label} hung`)), ms);
      }),
    ]);
  } finally {
    if (timer) realClearTimeout(timer);
  }
}

const REALM_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_REALM_ID = '33333333-3333-4333-8333-333333333333';
const NODE_ID = '44444444-4444-4444-8444-444444444444';
const BUCKET_ID = '55555555-5555-4555-8555-555555555555';
const ANCHOR_ID = `anchor${'a'.repeat(51)}q`;
const SAVED_ACCESS_KEY = 'SAVED_AK_1234';
const SAVED_SECRET_KEY = 'saved-secret-key-0123456789abcdef';
const EPH_ACCESS_KEY = 'EPHEMERAL_AK_9999';
const EPH_SECRET_KEY = 'ephemeral-secret-0123456789abcdef';

const ADMIN_USER: GuardianPrincipal = {
  subject: 'admin-sub',
  username: 'admin',
  roles: [GuardianRole.Admin],
  kind: 'human',
};

const OTHER_OPERATOR: GuardianPrincipal = {
  subject: 'operator-2-sub',
  username: 'operator2',
  roles: [GuardianRole.Manager],
  kind: 'human',
};

const AUDITOR_USER: GuardianPrincipal = {
  subject: 'auditor-sub',
  username: 'auditor',
  roles: [GuardianRole.Auditor],
  kind: 'human',
};

const USER_ONLY: GuardianPrincipal = {
  subject: 'user-sub',
  username: 'user',
  roles: [GuardianRole.User],
  kind: 'human',
};

const SA_READ_ONLY: GuardianPrincipal = {
  subject: 'sa-ro-sub',
  username: 'guardian-sa-ro',
  clientId: 'guardian-sa-ro',
  serviceAccountId: '66666666-6666-4666-8666-666666666666',
  roles: [SERVICE_ACCOUNT_ROLE],
  kind: 'service',
  scopes: ['data-nodes:read'],
  realmScope: 'specific',
};

const TOKENS = new Map<string, GuardianPrincipal>([
  ['admin', ADMIN_USER],
  ['operator2', OTHER_OPERATOR],
  ['auditor', AUDITOR_USER],
  ['user', USER_ONLY],
  ['sa-ro', SA_READ_ONLY],
]);

function makeMockS3Server() {
  const objects = new Map<
    string,
    {
      body: Buffer;
      contentType: string;
      meta: Record<string, string>;
      etag: string;
    }
  >();
  const buckets = new Set<string>(['backups']);
  const uploads = new Map<
    string,
    {
      bucket: string;
      key: string;
      contentType: string;
      meta: Record<string, string>;
      parts: Map<number, { body: Buffer; etag: string }>;
    }
  >();
  let uploadSeq = 0;
  const requests: {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    bytes: number;
  }[] = [];
  let forcedError: { status: number; code: string; message: string } | null =
    null;

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = parsed.pathname;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        bytes: body.length,
      });

      if (forcedError) {
        const err = forcedError;
        forcedError = null;
        res.statusCode = err.status;
        res.setHeader('Content-Type', 'application/xml');
        res.end(
          `<Error><Code>${err.code}</Code><Message>${err.message}</Message></Error>`,
        );
        return;
      }

      if (req.method === 'GET' && path === '/') {
        const items = [...buckets]
          .sort()
          .map(
            (name) =>
              `<Bucket><Name>${name}</Name><CreationDate>2026-12-01T00:00:00.000Z</CreationDate></Bucket>`,
          )
          .join('');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/xml');
        res.end(
          `<?xml version="1.0"?><ListAllMyBucketsResult><Buckets>${items}</Buckets></ListAllMyBucketsResult>`,
        );
        return;
      }

      const segs = path.split('/').filter(Boolean);
      const bucket = decodeURIComponent(segs[0] ?? '');

      if (segs.length === 1) {
        if (req.method === 'PUT') {
          if (buckets.has(bucket)) {
            res.statusCode = 409;
            res.setHeader('Content-Type', 'application/xml');
            res.end(
              '<Error><Code>BucketAlreadyOwnedByYou</Code><Message>already exists</Message></Error>',
            );
            return;
          }
          buckets.add(bucket);
          res.statusCode = 200;
          res.end();
          return;
        }
        if (req.method === 'DELETE') {
          if (!buckets.has(bucket)) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/xml');
            res.end(
              '<Error><Code>NoSuchBucket</Code><Message>not found</Message></Error>',
            );
            return;
          }
          const hasObj = [...objects.keys()].some((k) =>
            k.startsWith(`${bucket}/`),
          );
          if (hasObj) {
            res.statusCode = 409;
            res.setHeader('Content-Type', 'application/xml');
            res.end(
              '<Error><Code>BucketNotEmpty</Code><Message>not empty</Message></Error>',
            );
            return;
          }
          buckets.delete(bucket);
          res.statusCode = 204;
          res.end();
          return;
        }
        if (
          req.method === 'GET' &&
          parsed.searchParams.get('list-type') === '2'
        ) {
          const prefix = parsed.searchParams.get('prefix') ?? '';
          const delimiter = parsed.searchParams.get('delimiter') ?? '';
          const maxKeys = Number(parsed.searchParams.get('max-keys') ?? '1000');
          const token = parsed.searchParams.get('continuation-token') ?? '';
          const allKeys = [...objects.keys()]
            .filter((k) => k.startsWith(`${bucket}/${prefix}`))
            .map((k) => k.slice(bucket.length + 1))
            .sort();
          const start = token ? Number(token) : 0;
          const slice = allKeys.slice(start, start + maxKeys);
          const isTruncated = start + maxKeys < allKeys.length;
          const nextToken = isTruncated ? String(start + maxKeys) : '';

          const contentsXml = slice
            .filter(
              (k) => !delimiter || !k.slice(prefix.length).includes(delimiter),
            )
            .map((k) => {
              const obj = objects.get(`${bucket}/${k}`)!;
              return `<Contents><Key>${k}</Key><LastModified>2026-12-20T00:00:00.000Z</LastModified><ETag>${obj.etag}</ETag><Size>${obj.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`;
            })
            .join('');
          const commonPrefixSet = new Set<string>();
          if (delimiter) {
            for (const k of slice) {
              const idx = k.indexOf(delimiter, prefix.length);
              if (idx >= 0) commonPrefixSet.add(k.slice(0, idx + 1));
            }
          }
          const prefixesXml = [...commonPrefixSet]
            .map(
              (p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`,
            )
            .join('');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            `<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><Prefix>${prefix}</Prefix><Delimiter>${delimiter}</Delimiter><KeyCount>${slice.length}</KeyCount><MaxKeys>${maxKeys}</MaxKeys><IsTruncated>${isTruncated}</IsTruncated>${nextToken ? `<NextContinuationToken>${nextToken}</NextContinuationToken>` : ''}${prefixesXml}${contentsXml}</ListBucketResult>`,
          );
          return;
        }
      }

      const key = segs
        .slice(1)
        .map((s) => decodeURIComponent(s))
        .join('/');
      const objKey = `${bucket}/${key}`;

      if (req.method === 'POST' && parsed.searchParams.has('uploads')) {
        const meta: Record<string, string> = {};
        for (const [h, v] of Object.entries(req.headers)) {
          if (h.startsWith('x-amz-meta-') && typeof v === 'string') {
            meta[h.slice('x-amz-meta-'.length)] = v;
          }
        }
        const uploadId = `up-${++uploadSeq}`;
        uploads.set(uploadId, {
          bucket,
          key,
          contentType: String(
            req.headers['content-type'] ?? 'application/octet-stream',
          ),
          meta,
          parts: new Map(),
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/xml');
        res.end(
          `<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
        );
        return;
      }

      if (
        req.method === 'PUT' &&
        parsed.searchParams.has('uploadId') &&
        parsed.searchParams.has('partNumber')
      ) {
        const uploadId = parsed.searchParams.get('uploadId') ?? '';
        const partNumber = Number(parsed.searchParams.get('partNumber') ?? '0');
        const up = uploads.get(uploadId);
        if (!up || up.bucket !== bucket || up.key !== key) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>NoSuchUpload</Code><Message>not found</Message></Error>',
          );
          return;
        }
        const etag = `"part-${partNumber}-${body.length}"`;
        up.parts.set(partNumber, { body, etag });
        res.statusCode = 200;
        res.setHeader('ETag', etag);
        res.end();
        return;
      }

      if (req.method === 'POST' && parsed.searchParams.has('uploadId')) {
        const uploadId = parsed.searchParams.get('uploadId') ?? '';
        const up = uploads.get(uploadId);
        if (!up || up.bucket !== bucket || up.key !== key) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>NoSuchUpload</Code><Message>not found</Message></Error>',
          );
          return;
        }
        const xmlText = body.toString('utf8');
        const partMatches = [
          ...xmlText.matchAll(
            /<Part><PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag><\/Part>/g,
          ),
        ];
        const partBufs: Buffer[] = [];
        for (const m of partMatches) {
          const pn = Number(m[1]);
          const et = m[2].replace(/&quot;/g, '"');
          const stored = up.parts.get(pn);
          if (!stored || stored.etag !== et) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/xml');
            res.end(
              '<Error><Code>InvalidPart</Code><Message>bad part</Message></Error>',
            );
            return;
          }
          partBufs.push(stored.body);
        }
        uploads.delete(uploadId);
        const combined = Buffer.concat(partBufs);
        const finalEtag = `"mp-${partMatches.length}-${combined.length}"`;
        objects.set(objKey, {
          body: combined,
          contentType: up.contentType,
          meta: up.meta,
          etag: finalEtag,
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/xml');
        res.end(
          `<?xml version="1.0"?><CompleteMultipartUploadResult><Location>/${bucket}/${key}</Location><Bucket>${bucket}</Bucket><Key>${key}</Key><ETag>${finalEtag.replace(/"/g, '&quot;')}</ETag></CompleteMultipartUploadResult>`,
        );
        return;
      }

      if (req.method === 'DELETE' && parsed.searchParams.has('uploadId')) {
        const uploadId = parsed.searchParams.get('uploadId') ?? '';
        const up = uploads.get(uploadId);
        if (!up || up.bucket !== bucket || up.key !== key) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>NoSuchUpload</Code><Message>not found</Message></Error>',
          );
          return;
        }
        uploads.delete(uploadId);
        res.statusCode = 204;
        res.end();
        return;
      }

      if (req.method === 'PUT') {
        const meta: Record<string, string> = {};
        for (const [h, v] of Object.entries(req.headers)) {
          if (h.startsWith('x-amz-meta-') && typeof v === 'string') {
            meta[h.slice('x-amz-meta-'.length)] = v;
          }
        }
        const etag = `"etag-${body.length}"`;
        objects.set(objKey, {
          body,
          contentType: String(
            req.headers['content-type'] ?? 'application/octet-stream',
          ),
          meta,
          etag,
        });
        res.statusCode = 200;
        res.setHeader('ETag', etag);
        res.end();
        return;
      }

      if (req.method === 'HEAD') {
        const obj = objects.get(objKey);
        if (!obj) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', obj.contentType);
        res.setHeader('Content-Length', String(obj.body.length));
        res.setHeader('ETag', obj.etag);
        res.setHeader('Last-Modified', 'Sun, 20 Dec 2026 00:00:00 GMT');
        for (const [mk, mv] of Object.entries(obj.meta)) {
          res.setHeader(`x-amz-meta-${mk}`, mv);
        }
        res.end();
        return;
      }

      if (req.method === 'GET') {
        const obj = objects.get(objKey);
        if (!obj) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>NoSuchKey</Code><Message>key missing</Message></Error>',
          );
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', obj.contentType);
        res.setHeader('Content-Length', String(obj.body.length));
        res.setHeader('ETag', obj.etag);
        res.setHeader('Last-Modified', 'Sun, 20 Dec 2026 00:00:00 GMT');
        res.end(obj.body);
        return;
      }

      if (req.method === 'DELETE') {
        objects.delete(objKey);
        res.statusCode = 204;
        res.end();
        return;
      }

      res.statusCode = 405;
      res.end();
    });
  });

  return {
    server,
    objects,
    buckets,
    uploads,
    requests,
    setNextError(status: number, code: string, message: string) {
      forcedError = { status, code, message };
    },
  };
}

describe('DataS3Controller + DataS3Service + s3ObjectStreamBody', () => {
  const sealer = testSealer();
  let mockS3: ReturnType<typeof makeMockS3Server>;
  let mockPort = 0;
  let app: INestApplication;
  let service: DataS3Service;
  let bridgeCloses = 0;
  let nextBridgeNotAfter: number | null = null;
  let guardianSelectCount = 0;
  let guardianSelectCols: string[] | null = null;
  let guardianRowValue: Record<string, unknown> | null = null;
  let onOpenHook: (() => Promise<void>) | null = null;
  let onCloseHook: (() => Promise<void>) | null = null;
  let openCalls: {
    realmId: string;
    nodeId: string;
    anchorId: string;
    targetAddr: string;
    taints: string[];
    guardian?: unknown;
  }[] = [];
  let saveS3Credentials: jest.Mock;
  let nodeRow: Record<string, unknown>;

  async function withCustomServer(
    handler: http.RequestListener,
    run: () => Promise<void>,
  ): Promise<void> {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const savedPort = mockPort;
    mockPort = (server.address() as AddressInfo).port;
    try {
      await run();
    } finally {
      mockPort = savedPort;
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  beforeAll(async () => {
    mockS3 = makeMockS3Server();
    await new Promise<void>((resolve) =>
      mockS3.server.listen(0, '127.0.0.1', resolve),
    );
    mockPort = (mockS3.server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => mockS3.server.close(() => resolve()));
  });

  beforeEach(async () => {
    bridgeCloses = 0;
    nextBridgeNotAfter = null;
    guardianSelectCount = 0;
    guardianSelectCols = null;
    guardianRowValue = {
      genesis: 'ab'.repeat(2592),
      bootstrap: ['198.51.100.1:443'],
      fallbackPeers: ['198.51.100.2:443'],
      telemetrySecret: { v: 1, nonce: 'n', ct: 'c', tag: 't' },
      renewalToken: { v: 1, nonce: 'n', ct: 'c', tag: 't' },
      severedAt: null,
    };
    onOpenHook = null;
    onCloseHook = null;
    openCalls = [];
    mockS3.requests.length = 0;
    mockS3.objects.clear();
    mockS3.buckets.clear();
    mockS3.buckets.add('backups');

    nodeRow = {
      id: NODE_ID,
      realmId: REALM_ID,
      anchorId: ANCHOR_ID,
      status: 'active',
      dataNode: true,
      dataS3Endpoint: `127.0.0.1:${mockPort}`,
      address: '10.0.0.10',
      taints: sealer.seal(
        Buffer.from(JSON.stringify(['storage', 'zone-a'])),
        sealedAt(nodes.taints, ANCHOR_ID),
      ),
      taintGrant: null,
      taintsMovedAt: null,
      taintsMovedBy: null,
      dataS3AccessKeyId: SAVED_ACCESS_KEY,
      dataS3SecretSealed: sealer.seal(
        Buffer.from(SAVED_SECRET_KEY, 'utf8'),
        sealedAt(nodes.dataS3SecretSealed, ANCHOR_ID),
      ),
    };

    const mockDb = {
      select: (cols?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === nodes) {
            return {
              where: () => ({
                limit: () => Promise.resolve([nodeRow]),
              }),
            };
          }
          if (table === guardian) {
            guardianSelectCount += 1;
            guardianSelectCols = cols ? Object.keys(cols).sort() : null;
            const projected =
              guardianRowValue && cols
                ? Object.fromEntries(
                    Object.keys(cols)
                      .filter((k) => k in guardianRowValue!)
                      .map((k) => [k, guardianRowValue![k]]),
                  )
                : guardianRowValue;
            return {
              limit: () => Promise.resolve(projected ? [projected] : []),
            };
          }
          if (table === dataBuckets) {
            return {
              where: () =>
                Promise.resolve([{ id: BUCKET_ID, name: 'backups' }]),
            };
          }
          return { where: () => Promise.resolve([]) };
        },
      }),
    } as unknown as Database;

    saveS3Credentials = jest.fn().mockResolvedValue({
      nodeId: NODE_ID,
      dataS3AccessKeyId: EPH_ACCESS_KEY,
      hasSavedS3Credentials: true,
    });

    const bridgeFactory: S3BridgeFactory = {
      open: async (input) => {
        openCalls.push(input);
        if (onOpenHook) await onOpenHook();
        return {
          localHost: '127.0.0.1',
          localPort: mockPort,
          notAfter: nextBridgeNotAfter ?? Date.now() + 60 * 60_000,
          close: () => {
            bridgeCloses += 1;
            return onCloseHook ? onCloseHook() : Promise.resolve();
          },
        };
      },
    };

    const realmAccess = {
      isServiceAccount: (u: GuardianPrincipal) => u.kind === 'service',
      assertRealmAccess: (
        realmId: string,
        u: GuardianPrincipal,
        level: 'viewer' | 'operator',
      ) => {
        if (realmId === OTHER_REALM_ID) {
          return Promise.reject(new NotFoundException());
        }
        if (
          level === 'operator' &&
          (u.kind === 'service' || u.roles.includes(GuardianRole.Auditor)) &&
          !u.roles.includes(GuardianRole.Admin) &&
          !u.roles.includes(GuardianRole.Manager)
        ) {
          return Promise.reject(new ForbiddenException());
        }
        return Promise.resolve();
      },
    };

    const testAuthGuard = {
      canActivate(ctx: { switchToHttp: () => { getRequest: () => Request } }) {
        const req = ctx.switchToHttp().getRequest();
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer ')) return false;
        const user = TOKENS.get(header.slice('Bearer '.length));
        if (!user) return false;
        (req as Request & { user?: GuardianPrincipal }).user = user;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [DataS3Controller],
      providers: [
        DataS3Service,
        { provide: DRIZZLE, useValue: mockDb },
        { provide: SealService, useValue: sealer },
        { provide: DATA_S3_BRIDGE_FACTORY, useValue: bridgeFactory },
        {
          provide: DataNodesService,
          useValue: { saveS3Credentials },
        },
        {
          provide: RealmService,
          useValue: { genesisOrNull: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: ConfluxNodeService,
          useValue: new ConfluxNodeService(
            {} as Database,
            {} as AnchorClient,
            {} as RealmService,
            sealer,
            {} as ConfigService,
          ),
        },
        { provide: RealmAccessService, useValue: realmAccess },
        { provide: APP_GUARD, useValue: testAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.use(s3ObjectStreamBody());
    app.use(s3AwareJsonParser());
    app.use(s3AwareUrlencodedParser());
    app.useGlobalPipes(requestPipe());
    await app.init();
    service = moduleRef.get(DataS3Service);
  });

  afterEach(async () => {
    await app?.close();
  });

  it('decorates DataS3Controller with @DenyUserOnly() and expected @RequirePermission metadata', () => {
    expect(Reflect.getMetadata(DENY_USER_ONLY_KEY, DataS3Controller)).toBe(
      true,
    );
    const proto = DataS3Controller.prototype;
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(proto, 'createSession')?.value,
      ),
    ).toEqual(['data-nodes:read']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(proto, 'createBucket')?.value,
      ),
    ).toEqual(['data-nodes:write']);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        Object.getOwnPropertyDescriptor(proto, 'putObject')?.value,
      ),
    ).toEqual(['data-nodes:write']);
    for (const method of [
      'createMultipartUpload',
      'uploadPart',
      'completeMultipartUpload',
      'abortMultipartUpload',
    ]) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          Object.getOwnPropertyDescriptor(proto, method)?.value,
        ),
      ).toEqual(['data-nodes:write']);
    }
  });

  it('rejects PUT multipart part without Bearer header with 401 before reading body bytes', () => {
    const mw = s3ObjectStreamBody();
    let resumed = false;
    let dataListeners = 0;
    const req = {
      method: 'PUT',
      path: `/realms/${REALM_ID}/data/s3/sessions/sess-1/buckets/backups/uploads/up-1/parts/1`,
      headers: {},
      on: () => {
        dataListeners += 1;
      },
      resume: () => {
        resumed = true;
      },
    } as unknown as Request;
    let statusCode = 0;
    let connHeader = '';
    const res = {
      setHeader: (k: string, v: string) => {
        if (k.toLowerCase() === 'connection') connHeader = v;
      },
      status: (c: number) => {
        statusCode = c;
        return res;
      },
      json: () => res,
    } as unknown as Response;
    const next = jest.fn();
    mw(req, res, next);
    expect(statusCode).toBe(401);
    expect(connHeader).toBe('close');
    expect(resumed).toBe(true);
    expect(dataListeners).toBe(0);
    expect(next).not.toHaveBeenCalled();
  });

  it('completes multipart upload round-trip (>100KB part bypassing JSON limit), aborts cleanly, and validates partNumber/order/ETag/413', async () => {
    const httpSrv = app.getHttpServer() as http.Server;
    const sess = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({ nodeId: NODE_ID })
      .expect(201);
    const sid = (sess.body as { sessionId: string }).sessionId;

    const init = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('x-amz-meta-release', '1.2.3')
      .send({ contentType: 'application/x-msdownload' })
      .expect(201);
    const uploadId = (init.body as { uploadId: string }).uploadId;
    expect(uploadId).toBeTruthy();

    const part1Buf = Buffer.alloc(180_000, 'A');
    const part2Buf = Buffer.from(
      JSON.stringify({ payload: 'B'.repeat(120_000) }),
      'utf8',
    );
    const p1 = await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/parts/1?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/octet-stream')
      .send(part1Buf)
      .expect(200);
    const p2 = await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/parts/2?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .send(part2Buf.toString('utf8'))
      .expect(200);

    // Reject weak ETag and out-of-order parts
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({
        parts: [
          { partNumber: 1, etag: `W/${(p1.body as { etag: string }).etag}` },
        ],
      })
      .expect(400);
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({
        parts: [p2.body, p1.body],
      })
      .expect(400);
    // Reject invalid partNumber
    await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/parts/0?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('x'))
      .expect(400);

    // Complete multipart upload and verify GET round-trip
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ parts: [p1.body, p2.body] })
      .expect(200);

    const head = await request(httpSrv)
      .get(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/object/head?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(head.body).toMatchObject({
      contentType: 'application/x-msdownload',
      contentLength: part1Buf.length + part2Buf.length,
      userMeta: { release: '1.2.3' },
    });

    const got = await request(httpSrv)
      .get(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/object?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(
      Buffer.compare(got.body as Buffer, Buffer.concat([part1Buf, part2Buf])),
    ).toBe(0);

    // Abort flow + EntityTooLarge -> 413 mapping
    const init2 = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/aborted.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({})
      .expect(201);
    const up2 = (init2.body as { uploadId: string }).uploadId;
    const init2Req = mockS3.requests.find(
      (r) => r.method === 'POST' && r.url.includes('aborted.msi'),
    );
    expect(init2Req?.headers['content-length']).toBe('0');
    expect(init2Req?.headers['content-type']).toBe('application/octet-stream');
    expect(mockS3.uploads.has(up2)).toBe(true);

    mockS3.setNextError(413, 'EntityTooLarge', 'exceeds max object size');
    await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${up2}/parts/1?key=installers/aborted.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('big'))
      .expect(413);

    await request(httpSrv)
      .delete(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${up2}?key=installers/aborted.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(mockS3.uploads.has(up2)).toBe(false);

    // >100 KB POST .../complete body (1,600 parts with standard quoted MD5 ETags)
    const initBig = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/huge.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ contentType: 'application/octet-stream' })
      .expect(201);
    const upBig = (initBig.body as { uploadId: string }).uploadId;
    const bigEntry = mockS3.uploads.get(upBig)!;
    const fakeEtag = '"0123456789abcdef0123456789abcdef"';
    const manyParts = Array.from({ length: 1_600 }, (_, i) => {
      const pn = i + 1;
      bigEntry.parts.set(pn, { body: Buffer.alloc(1, 'x'), etag: fakeEtag });
      return { partNumber: pn, etag: fakeEtag };
    });
    expect(
      Buffer.byteLength(JSON.stringify({ parts: manyParts })),
    ).toBeGreaterThan(100_000);
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${upBig}/complete?key=installers/huge.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ parts: manyParts })
      .expect(200);

    // Duplicate partNumber, empty ETag, invalid uploadId, partNumber=10001
    const dupRes = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ parts: [p1.body, p1.body] })
      .expect(400);
    expect(String((dupRes.body as { message?: unknown }).message)).toMatch(
      /strictly ascending/,
    );
    const blankEtagRes = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ parts: [{ partNumber: 1, etag: '   ' }] })
      .expect(400);
    expect(
      String((blankEtagRes.body as { message?: unknown }).message),
    ).toMatch(/missing or weak ETag/);
    const longEtagRes = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/complete?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ parts: [{ partNumber: 1, etag: `"${'a'.repeat(127)}"` }] })
      .expect(400);
    expect(String((longEtagRes.body as { message?: unknown }).message)).toMatch(
      /128/,
    );
    const partRangeRes = await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/${uploadId}/parts/10001?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('x'))
      .expect(400);
    expect(
      String((partRangeRes.body as { message?: unknown }).message),
    ).toMatch(/1\.\.10000/);
    const badUpRes = await request(httpSrv)
      .delete(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads/up%2Fbad?key=installers/setup.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(400);
    expect(String((badUpRes.body as { message?: unknown }).message)).toMatch(
      /uploadId/,
    );

    // Byte-limit boundaries aligned to anchor: meta key 128 ok / 129 rejected, meta value 1024 ok / 1025 rejected, multibyte Content-Type > 256 bytes rejected
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/meta-ok.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .set(`x-amz-meta-${'k'.repeat(128)}`, 'v'.repeat(1024))
      .send({ contentType: 'application/octet-stream' })
      .expect(201);
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/meta-k129.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .set(`x-amz-meta-${'k'.repeat(129)}`, 'ok')
      .send({ contentType: 'application/octet-stream' })
      .expect(400);
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/meta-v1025.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .set('x-amz-meta-note', 'v'.repeat(1025))
      .send({ contentType: 'application/octet-stream' })
      .expect(400);
    // 130 2-byte UTF-8 chars plus "text/" prefix = 265 bytes (> 256 bytes), .length === 135
    await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/ct-utf8.bin`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ contentType: `text/${'é'.repeat(130)}` })
      .expect(400);

    // mapS3HttpError preserves 429 SlowDown vs 503 SlowDown and maps multipart codes
    expect(mapS3HttpError(429, 'SlowDown', 'rate limited').getStatus()).toBe(
      429,
    );
    expect(
      mapS3HttpError(503, 'SlowDown', 'too many uploads').getStatus(),
    ).toBe(503);
    expect(mapS3HttpError(404, 'NoSuchUpload', 'gone').getStatus()).toBe(404);
    expect(mapS3HttpError(409, 'OperationAborted', 'busy').getStatus()).toBe(
      409,
    );
    expect(mapS3HttpError(400, 'InvalidPart', 'bad').getStatus()).toBe(400);
    expect(mapS3HttpError(400, 'InvalidPartOrder', 'order').getStatus()).toBe(
      400,
    );
    expect(mapS3HttpError(400, 'MalformedXML', 'xml').getStatus()).toBe(400);
  });

  it('rejects PUT object without Bearer header with 401 before reading body bytes', () => {
    const mw = s3ObjectStreamBody();
    let resumed = false;
    let dataListeners = 0;
    const req = {
      method: 'PUT',
      path: `/realms/${REALM_ID}/data/s3/sessions/sess-1/buckets/backups/object`,
      headers: {},
      on: () => {
        dataListeners += 1;
      },
      resume: () => {
        resumed = true;
      },
    } as unknown as Request;
    let statusCode = 0;
    let connHeader = '';
    const res = {
      setHeader: (k: string, v: string) => {
        if (k.toLowerCase() === 'connection') connHeader = v;
      },
      status: (c: number) => {
        statusCode = c;
        return { json: () => undefined };
      },
    } as unknown as Response;
    let nextCalled = false;
    mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    expect(statusCode).toBe(401);
    expect(connHeader).toBe('close');
    expect(resumed).toBe(true);
    expect(dataListeners).toBe(0);
    expect(nextCalled).toBe(false);
  });

  it('enforces role, scope, and cross-principal session isolation', async () => {
    const httpSrv = app.getHttpServer() as http.Server;

    // User-only denied everywhere
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer user')
      .send({ nodeId: NODE_ID })
      .expect(403);

    // Human read-only auditor denied opening even with saved creds
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer auditor')
      .send({ nodeId: NODE_ID })
      .expect(403);

    // Service account with data-nodes:read CANNOT save creds or supply ephemeral creds
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer sa-ro')
      .send({
        nodeId: NODE_ID,
        accessKeyId: EPH_ACCESS_KEY,
        secretAccessKey: EPH_SECRET_KEY,
        save: true,
      })
      .expect(403);

    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer sa-ro')
      .send({
        nodeId: NODE_ID,
        accessKeyId: EPH_ACCESS_KEY,
        secretAccessKey: EPH_SECRET_KEY,
      })
      .expect(403);

    // Service account with data-nodes:read CANNOT supply arbitrary taints
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer sa-ro')
      .send({
        nodeId: NODE_ID,
        taints: ['other-compartment'],
      })
      .expect(403);

    // Service account with data-nodes:read CAN open session using saved creds
    const saSession = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer sa-ro')
      .send({ nodeId: NODE_ID })
      .expect(201);
    const sid = (saSession.body as { sessionId: string }).sessionId;
    expect(saSession.body).not.toHaveProperty('secretAccessKey');
    expect(openCalls[0].taints).toEqual(['storage', 'zone-a']);

    // Read works for owning service account
    const buckets = await request(httpSrv)
      .get(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets`)
      .set('Authorization', 'Bearer sa-ro')
      .expect(200);
    expect(buckets.body).toEqual([
      {
        name: 'backups',
        creationDate: '2026-12-01T00:00:00.000Z',
        registered: true,
        bucketId: BUCKET_ID,
      },
    ]);

    // Writes refused 403 for read-only service account
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets`)
      .set('Authorization', 'Bearer sa-ro')
      .send({ name: 'new-bucket' })
      .expect(403);
    await request(httpSrv)
      .delete(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups`)
      .set('Authorization', 'Bearer sa-ro')
      .expect(403);
    await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/object?key=a.txt`,
      )
      .set('Authorization', 'Bearer sa-ro')
      .set('Content-Type', 'text/plain')
      .send('hello')
      .expect(403);
    await request(httpSrv)
      .delete(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/object?key=a.txt`,
      )
      .set('Authorization', 'Bearer sa-ro')
      .expect(403);

    // Cross-principal isolation: another operator receives 404
    await request(httpSrv)
      .get(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets`)
      .set('Authorization', 'Bearer operator2')
      .expect(404);
    await request(httpSrv)
      .delete(`/realms/${REALM_ID}/data/s3/sessions/${sid}`)
      .set('Authorization', 'Bearer operator2')
      .expect(404);

    // Explicit close succeeds for owner and tears down bridge
    const closeRes = await request(httpSrv)
      .delete(`/realms/${REALM_ID}/data/s3/sessions/${sid}`)
      .set('Authorization', 'Bearer sa-ro')
      .expect(200);
    expect(
      Object.keys(closeRes.body as Record<string, unknown>).sort(),
    ).toEqual(['closed', 'sessionId']);
    expect(bridgeCloses).toBe(1);
  });

  it('streams >250KB application/json PUT without 413, round-trips GET/HEAD/LIST/DELETE, and supports save:true', async () => {
    const httpSrv = app.getHttpServer() as http.Server;

    const opened = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({
        nodeId: NODE_ID,
        accessKeyId: EPH_ACCESS_KEY,
        secretAccessKey: EPH_SECRET_KEY,
        save: true,
        taints: ['ops-override'],
      })
      .expect(201);
    expect(Object.keys(opened.body as Record<string, unknown>).sort()).toEqual([
      'accessKeyId',
      'anchorId',
      'expiresAt',
      'nodeId',
      'realmId',
      'saved',
      'sessionId',
      'targetAddr',
    ]);
    const sid = (opened.body as { sessionId: string }).sessionId;
    expect(saveS3Credentials).toHaveBeenCalledWith(
      REALM_ID,
      NODE_ID,
      { accessKeyId: EPH_ACCESS_KEY, secretAccessKey: EPH_SECRET_KEY },
      expect.objectContaining({ subject: 'admin-sub' }),
    );
    expect(openCalls[0].taints).toEqual(['ops-override']);

    // Create bucket
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets`)
      .set('Authorization', 'Bearer admin')
      .send({ name: 'reports' })
      .expect(201);

    const createReq = mockS3.requests.find(
      (r) => r.method === 'PUT' && r.url === '/reports',
    );
    expect(createReq?.headers['content-length']).toBe('0');
    expect(String(createReq?.headers.authorization ?? '')).toContain(
      'content-length',
    );

    // >250KB JSON payload bypasses Express 100KB JSON body parser
    const bigJson = JSON.stringify({ payload: 'x'.repeat(280_000) });
    expect(Buffer.byteLength(bigJson, 'utf8')).toBeGreaterThan(250_000);

    const putRes = await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object?key=daily/big.json`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .set('x-amz-meta-author', 'alice')
      .send(bigJson)
      .expect(200);
    expect((putRes.body as { etag: string }).etag).toBe(
      `"etag-${Buffer.byteLength(bigJson, 'utf8')}"`,
    );
    expect(Object.keys(putRes.body as Record<string, unknown>).sort()).toEqual([
      'bucket',
      'etag',
      'key',
    ]);

    // Verify SigV4 UNSIGNED-PAYLOAD used on streaming PUT
    const putReq = mockS3.requests.find(
      (r) => r.method === 'PUT' && r.url.includes('big.json'),
    );
    expect(putReq?.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
    expect(putReq?.bytes).toBe(Buffer.byteLength(bigJson, 'utf8'));

    // HEAD extracts x-amz-meta-*
    const headRes = await request(httpSrv)
      .get(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object/head?key=daily/big.json`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(headRes.body).toMatchObject({
      key: 'daily/big.json',
      contentType: 'application/json',
      contentLength: Buffer.byteLength(bigJson, 'utf8'),
      userMeta: { author: 'alice' },
    });
    expect(Object.keys(headRes.body as Record<string, unknown>).sort()).toEqual(
      [
        'bucket',
        'contentLength',
        'contentType',
        'etag',
        'key',
        'lastModified',
        'userMeta',
      ],
    );

    // LIST objects with prefix, delimiter, maxKeys
    const listRes = await request(httpSrv)
      .get(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/objects?prefix=&delimiter=/&maxKeys=10`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(
      (listRes.body as { commonPrefixes: string[] }).commonPrefixes,
    ).toEqual(['daily/']);
    expect(Object.keys(listRes.body as Record<string, unknown>).sort()).toEqual(
      [
        'commonPrefixes',
        'contents',
        'delimiter',
        'isTruncated',
        'keyCount',
        'maxKeys',
        'name',
        'nextContinuationToken',
        'prefix',
      ],
    );

    // GET streams full payload back with nosniff + attachment
    const getRes = await request(httpSrv)
      .get(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object?key=daily/big.json`,
      )
      .set('Authorization', 'Bearer admin')
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(getRes.headers['x-content-type-options']).toBe('nosniff');
    expect(getRes.headers['content-disposition']).toContain('attachment');
    expect((getRes.body as Buffer).toString('utf8')).toBe(bigJson);

    // DELETE object and bucket
    const delObjRes = await request(httpSrv)
      .delete(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object?key=daily/big.json`,
      )
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(
      Object.keys(delObjRes.body as Record<string, unknown>).sort(),
    ).toEqual(['bucket', 'deleted', 'key']);
    await request(httpSrv)
      .delete(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
  });

  it('maps S3 507, 403, 404, and 409 errors accurately', async () => {
    const httpSrv = app.getHttpServer() as http.Server;
    const opened = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({ nodeId: NODE_ID })
      .expect(201);
    const sid = (opened.body as { sessionId: string }).sessionId;

    const cases: [number, string, number][] = [
      [507, 'InsufficientStorage', 507],
      [403, 'AccessDenied', 403],
      [404, 'NoSuchKey', 404],
      [404, 'NoSuchBucket', 404],
      [409, 'BucketNotEmpty', 409],
      [409, 'BucketAlreadyOwnedByYou', 409],
    ];
    for (const [s3Status, code, httpStatus] of cases) {
      mockS3.setNextError(s3Status, code, `${code} detail`);
      const res = await request(httpSrv)
        .get(`/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets`)
        .set('Authorization', 'Bearer admin');
      expect(res.status).toBe(httpStatus);
    }
  });

  it('zeroes secret buffers on idle expiry and shutdown, and caps concurrent sessions', async () => {
    const now = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const opened = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        { subject: 'admin-sub', username: 'admin', sourceAddr: null },
      );

      // Grab internal session secret buffer reference for zeroing assertion
      const sessionsMap = (
        service as unknown as {
          sessions: Map<string, { secretAccessKey: Buffer }>;
        }
      ).sessions;
      const secretBuf = sessionsMap.get(opened.sessionId)!.secretAccessKey;
      expect(secretBuf.equals(Buffer.from(SAVED_SECRET_KEY, 'utf8'))).toBe(
        true,
      );

      // Advance past idle expiry -> sweep closes and zeroes buffer
      nowSpy.mockReturnValue(now + S3_SESSION_IDLE_MS + 1000);
      await service.sweepExpired();
      expect(bridgeCloses).toBe(1);
      expect(secretBuf.every((b) => b === 0)).toBe(true);

      // Fill to MAX_S3_SESSIONS and verify next open fails with 429/503 or evicts expired
      for (let i = 0; i < MAX_S3_SESSIONS; i++) {
        await service.createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, {
          subject: 'admin-sub',
          username: 'admin',
          sourceAddr: null,
        });
      }
      const activeSecrets = [...sessionsMap.values()].map(
        (s) => s.secretAccessKey,
      );
      await service.onApplicationShutdown();
      expect(bridgeCloses).toBe(1 + MAX_S3_SESSIONS);
      for (const buf of activeSecrets) {
        expect(buf.every((b) => b === 0)).toBe(true);
      }
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('matches trailing-slash and uppercase S3 PUT object routes, rejects unauth pre-body with 401, streams <=100KB and >100KB JSON, and keeps rawBody on non-S3 JSON and form POSTs', async () => {
    const httpSrv = app.getHttpServer() as http.Server;

    // Direct helper check for trailing slash & case-insensitivity matching Express 5 routing.
    for (const p of [
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/object`,
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/object/`,
      `/REALMS/${REALM_ID.toUpperCase()}/DATA/S3/SESSIONS/S1/BUCKETS/B1/OBJECT`,
      `/REALMS/${REALM_ID.toUpperCase()}/DATA/S3/SESSIONS/S1/BUCKETS/B1/OBJECT/`,
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/uploads/up-1/parts/1`,
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/uploads/up-1/parts/1/`,
      `/REALMS/${REALM_ID.toUpperCase()}/DATA/S3/SESSIONS/S1/BUCKETS/B1/UPLOADS/UP-1/PARTS/42/`,
    ]) {
      expect(isS3ObjectPutRequest({ method: 'PUT', path: p } as Request)).toBe(
        true,
      );
      expect(isS3ObjectPutRequest({ method: 'GET', path: p } as Request)).toBe(
        false,
      );
    }
    for (const bad of [
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/uploads/up-1/parts/abc`,
      `/realms/${REALM_ID}/data/s3/sessions/s1/buckets/b1/uploads/up/1/parts/1`,
    ]) {
      expect(
        isS3ObjectPutRequest({ method: 'PUT', path: bad } as Request),
      ).toBe(false);
    }

    // Open session for upload tests
    const opened = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({ nodeId: NODE_ID })
      .expect(201);
    const sid = (opened.body as { sessionId: string }).sessionId;

    // Unauthenticated PUT with trailing slash and uppercase path rejected pre-body with 401
    for (const p of [
      `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object/`,
      `/REALMS/${REALM_ID}/DATA/S3/SESSIONS/${sid}/BUCKETS/reports/OBJECT`,
    ]) {
      await request(httpSrv)
        .put(`${p}?key=unauth.json`)
        .set('Content-Type', 'application/json')
        .send('{"x":1}')
        .expect(401);
    }

    // Both <=100KB and >100KB JSON uploads succeed on trailing-slash and uppercase routes
    const smallJson = JSON.stringify({ hello: 'world' });
    await request(httpSrv)
      .put(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/reports/object/?key=small.json`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .send(smallJson)
      .expect(200);

    const largeJson = JSON.stringify({ pad: 'z'.repeat(160 * 1024) });
    await request(httpSrv)
      .put(
        `/REALMS/${REALM_ID}/DATA/S3/SESSIONS/${sid}/BUCKETS/reports/OBJECT?key=large.json`,
      )
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .send(largeJson)
      .expect(200);

    // Non-S3 JSON and form POSTs still populate req.rawBody via s3Aware* parsers.
    const expressApp = express();
    expressApp.use(s3ObjectStreamBody());
    expressApp.use(s3AwareJsonParser());
    expressApp.use(s3AwareUrlencodedParser());
    expressApp.post('/echo', (req: Request & { rawBody?: Buffer }, res) => {
      res.json({
        body: req.body as unknown,
        rawBody: req.rawBody?.toString('utf8') ?? null,
      });
    });

    const jsonRes = await request(expressApp)
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{"a":1}')
      .expect(200);
    expect(jsonRes.body).toEqual({ body: { a: 1 }, rawBody: '{"a":1}' });

    const formRes = await request(expressApp)
      .post('/echo')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('foo=bar&n=2')
      .expect(200);
    expect(formRes.body).toEqual({
      body: { foo: 'bar', n: '2' },
      rawBody: 'foo=bar&n=2',
    });

    // POST .../complete: matches uppercase + trailing slash, rejects missing Bearer pre-body with 401, omits req.rawBody, and rejects >2 MiB with 413.
    const completePath = `/realms/${REALM_ID}/data/s3/sessions/sess-1/buckets/backups/uploads/up-1/COMPLETE/`;
    expect(
      isS3MultipartCompleteRequest({
        method: 'POST',
        path: completePath,
      } as Request),
    ).toBe(true);

    expressApp.post(
      '/realms/:realmId/data/s3/sessions/:sessionId/buckets/:bucket/uploads/:uploadId/complete',
      (req: Request & { rawBody?: Buffer }, res) => {
        res.json({
          hasRawBody: req.rawBody !== undefined,
          bodyKeys: Object.keys((req.body ?? {}) as Record<string, unknown>),
        });
      },
    );

    const mw = s3ObjectStreamBody();
    let completeResumed = false;
    let completeDataListeners = 0;
    let completeStatus = 0;
    let completeConn = '';
    const completeReq = {
      method: 'POST',
      path: completePath,
      headers: {},
      on: () => {
        completeDataListeners += 1;
      },
      resume: () => {
        completeResumed = true;
      },
    } as unknown as Request;
    const completeRes = {
      setHeader: (k: string, v: string) => {
        if (k.toLowerCase() === 'connection') completeConn = v;
      },
      status: (c: number) => {
        completeStatus = c;
        return completeRes;
      },
      json: () => completeRes,
    } as unknown as Response;
    const completeNext = jest.fn();
    mw(completeReq, completeRes, completeNext);
    expect(completeStatus).toBe(401);
    expect(completeConn).toBe('close');
    expect(completeResumed).toBe(true);
    expect(completeDataListeners).toBe(0);
    expect(completeNext).not.toHaveBeenCalled();

    await request(expressApp)
      .post(completePath)
      .set('Content-Type', 'application/json')
      .send('{"broken":' + 'x'.repeat(150_000))
      .expect(401);

    const noRaw = await request(expressApp)
      .post(completePath)
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ parts: [{ partNumber: 1, etag: '"e1"' }] }))
      .expect(200);
    expect(noRaw.body).toEqual({ hasRawBody: false, bodyKeys: ['parts'] });

    await request(expressApp)
      .post(completePath)
      .set('Authorization', 'Bearer admin')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'a'.repeat(2 * 1024 * 1024 + 1024) }))
      .expect(413);
  });

  it('streamPutRequest drains req on early 403, preserves 413 on client reset after headers, and maps mid-body reset to 502', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const opened = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    const sessionsMap = (
      service as unknown as {
        sessions: Map<
          string,
          { bridge: { localHost: string; localPort: number } }
        >;
      }
    ).sessions;
    const session = sessionsMap.get(opened.sessionId)!;
    const origPort = session.bridge.localPort;

    // 1. Early 403 sets Connection: close and resumes req.
    const early403Server = http.createServer((_req, res) => {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/xml');
      res.end(
        '<Error><Code>AccessDenied</Code><Message>denied</Message></Error>',
      );
    });
    await new Promise<void>((r) => early403Server.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (early403Server.address() as AddressInfo).port;
    try {
      const reqStream = new PassThrough() as unknown as Request & PassThrough;
      const setHeaders: Record<string, string> = {};
      let resumed = false;
      Object.assign(reqStream, {
        headers: { 'content-type': 'application/octet-stream' },
        res: {
          headersSent: false,
          setHeader: (k: string, v: string) => {
            setHeaders[k.toLowerCase()] = v;
          },
        },
        resume: function () {
          resumed = true;
          return PassThrough.prototype.resume.call(this) as PassThrough;
        },
      });
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'early403.bin',
        ADMIN_USER,
        reqStream,
      );
      // Flush HTTP request headers over TCP while keeping the upload stream open.
      reqStream.write('chunk');
      await expect(putPromise).rejects.toMatchObject({ status: 403 });
      expect(setHeaders.connection).toBe('close');
      expect(resumed).toBe(true);
      reqStream.destroy();
    } finally {
      early403Server.closeAllConnections();
      await new Promise<void>((r) => early403Server.close(() => r()));
    }

    const makePutReq = () => {
      let sawHeaders!: () => void;
      const headersReceived = new Promise<void>((r) => {
        sawHeaders = r;
      });
      const reqStream = new PassThrough() as unknown as Request & PassThrough;
      Object.assign(reqStream, {
        headers: { 'content-type': 'application/octet-stream' },
        res: {
          headersSent: false,
          setHeader: (k: string, v: string) => {
            if (k.toLowerCase() === 'connection' && v === 'close') {
              sawHeaders();
            }
          },
        },
      });
      return { reqStream, headersReceived };
    };

    // 2. Client close/error after upstream 413 headers does NOT clobber 413 with 400 or throw unhandled error.
    let finish413Body!: () => void;
    const bodyGate = new Promise<void>((r) => {
      finish413Body = r;
    });
    const early413Server = http.createServer((_req, res) => {
      res.statusCode = 413;
      res.setHeader('Content-Type', 'application/xml');
      res.flushHeaders();
      res.write('<Error><Code>EntityTooLarge</Code>');
      void bodyGate.then(() => {
        res.end('<Message>too big</Message></Error>');
      });
    });
    await new Promise<void>((r) => early413Server.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (early413Server.address() as AddressInfo).port;
    try {
      const { reqStream, headersReceived } = makePutReq();
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'early413.bin',
        ADMIN_USER,
        reqStream,
      );
      // Flush HTTP request headers over TCP while keeping the upload stream open.
      reqStream.write('chunk');
      await headersReceived;
      // Simulate client error + close before upstream finishes sending the 413 XML body.
      reqStream.emit('error', new Error('aborted'));
      reqStream.emit('close');
      expect(reqStream.listenerCount('error')).toBe(0);
      expect(reqStream.listenerCount('close')).toBe(0);
      finish413Body();
      await expect(putPromise).rejects.toMatchObject({ status: 413 });
      reqStream.destroy();
    } finally {
      early413Server.closeAllConnections();
      await new Promise<void>((r) => early413Server.close(() => r()));
    }

    // 2b. Truncated error body after 413 headers preserves 413 (not 502), gated deterministically on headersReceived.
    const { reqStream: truncReq, headersReceived: truncHeadersReceived } =
      makePutReq();
    const trunc413Server = http.createServer((_req, res) => {
      res.statusCode = 413;
      res.setHeader('Content-Type', 'application/xml');
      res.setHeader('Content-Length', '500');
      res.flushHeaders();
      res.write('<Error><Code>EntityTooLarge</Code>');
      void truncHeadersReceived.then(() => {
        res.socket?.destroy();
      });
    });
    await new Promise<void>((r) => trunc413Server.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (trunc413Server.address() as AddressInfo).port;
    try {
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'trunc413.bin',
        ADMIN_USER,
        truncReq,
      );
      truncReq.write('chunk');
      await truncHeadersReceived;
      await expect(putPromise).rejects.toMatchObject({ status: 413 });
      truncReq.destroy();
    } finally {
      trunc413Server.closeAllConnections();
      await new Promise<void>((r) => trunc413Server.close(() => r()));
    }

    // 2c. Direct upstream.emit('error', EPIPE) after 413 headers preserves 413 (not 502).
    let finishEpipeBody!: () => void;
    const epipeBodyGate = new Promise<void>((r) => {
      finishEpipeBody = r;
    });
    const epipe413Server = http.createServer((_req, res) => {
      res.statusCode = 413;
      res.setHeader('Content-Type', 'application/xml');
      res.flushHeaders();
      res.write('<Error><Code>EntityTooLarge</Code>');
      void epipeBodyGate.then(() => {
        res.end('<Message>too big</Message></Error>');
      });
    });
    await new Promise<void>((r) => epipe413Server.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (epipe413Server.address() as AddressInfo).port;
    let capturedUpstream: http.ClientRequest | null = null;
    const origHttpRequest = http.request;
    const reqSpy = jest
      .spyOn(http, 'request')
      .mockImplementation((...args: Parameters<typeof http.request>) => {
        const reqObj = origHttpRequest(...args);
        capturedUpstream = reqObj;
        return reqObj;
      });
    try {
      const { reqStream, headersReceived } = makePutReq();
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'epipe413.bin',
        ADMIN_USER,
        reqStream,
      );
      reqStream.write('chunk');
      await headersReceived;
      (capturedUpstream as http.ClientRequest | null)?.emit(
        'error',
        Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
      );
      finishEpipeBody();
      await expect(putPromise).rejects.toMatchObject({ status: 413 });
      reqStream.destroy();
    } finally {
      reqSpy.mockRestore();
      epipe413Server.closeAllConnections();
      await new Promise<void>((r) => epipe413Server.close(() => r()));
    }

    // 2d. upstream error before headers drains req safely (502, no unhandled error on req emit('error')).
    const dropServer = http.createServer((req) => {
      req.socket?.destroy();
    });
    await new Promise<void>((r) => dropServer.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (dropServer.address() as AddressInfo).port;
    try {
      const { reqStream } = makePutReq();
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'drop.bin',
        ADMIN_USER,
        reqStream,
      );
      reqStream.write('chunk');
      await expect(putPromise).rejects.toBeInstanceOf(BadGatewayException);
      expect(() => reqStream.emit('error', new Error('aborted'))).not.toThrow();
      reqStream.emit('close');
      expect(reqStream.listenerCount('error')).toBe(0);
      expect(reqStream.listenerCount('close')).toBe(0);
      reqStream.destroy();
    } finally {
      dropServer.closeAllConnections();
      await new Promise<void>((r) => dropServer.close(() => r()));
    }

    // 2e. Already-closed req on status >= 400 attaches zero error/close listeners.
    let releaseLate413!: () => void;
    const reqClosedGate = new Promise<void>((r) => {
      releaseLate413 = r;
    });
    const { reqStream: closedReqStream } = makePutReq();
    closedReqStream.once('close', () => releaseLate413());
    let sawClosedTrue = false;
    const late413Server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        void reqClosedGate.then(() => {
          sawClosedTrue = closedReqStream.closed;
          res.statusCode = 413;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>EntityTooLarge</Code><Message>too big</Message></Error>',
          );
        });
      });
    });
    await new Promise<void>((r) => late413Server.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (late413Server.address() as AddressInfo).port;
    try {
      const putPromise = service.putObjectStream(
        REALM_ID,
        opened.sessionId,
        'backups',
        'closed413.bin',
        ADMIN_USER,
        closedReqStream,
      );
      closedReqStream.end('small');
      await expect(putPromise).rejects.toMatchObject({ status: 413 });
      expect(sawClosedTrue).toBe(true);
      expect(closedReqStream.listenerCount('error')).toBe(0);
      expect(closedReqStream.listenerCount('close')).toBe(0);
    } finally {
      releaseLate413();
      late413Server.closeAllConnections();
      await new Promise<void>((r) => late413Server.close(() => r()));
    }

    // 3. Mid-body upstream socket reset during readBounded returns 502 BadGatewayException (not 500).
    const resetServer = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/xml');
      res.setHeader('Content-Length', '500');
      res.flushHeaders();
      res.write('<ListAllMyBucketsResult>');
      realSetTimeout(() => {
        res.socket?.destroy();
      }, 10);
    });
    await new Promise<void>((r) => resetServer.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (resetServer.address() as AddressInfo).port;
    try {
      await expect(
        service.listBuckets(REALM_ID, opened.sessionId, ADMIN_USER),
      ).rejects.toBeInstanceOf(BadGatewayException);
    } finally {
      resetServer.closeAllConnections();
      await new Promise<void>((r) => resetServer.close(() => r()));
      session.bridge.localPort = origPort;
    }

    await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
  });

  it('aborts active multipart uploads on closeSession and wraps list XML errors / UTF-8 expansion in 502', async () => {
    const httpSrv = app.getHttpServer() as http.Server;
    const sess = await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({ nodeId: NODE_ID })
      .expect(201);
    const sid = (sess.body as { sessionId: string }).sessionId;

    const init = await request(httpSrv)
      .post(
        `/realms/${REALM_ID}/data/s3/sessions/${sid}/buckets/backups/uploads?key=installers/leaked.msi`,
      )
      .set('Authorization', 'Bearer admin')
      .send({ contentType: 'application/octet-stream' })
      .expect(201);
    const upId = (init.body as { uploadId: string }).uploadId;
    expect(mockS3.uploads.has(upId)).toBe(true);

    // Closing the session aborts the abandoned multipart upload on anchor before tearing down the bridge.
    await request(httpSrv)
      .delete(`/realms/${REALM_ID}/data/s3/sessions/${sid}`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(mockS3.uploads.has(upId)).toBe(false);

    // Mismatched (bucket, key) 404 NoSuchUpload preserves tracked upload; matching 200 / 404 NoSuchUpload removes it (parseS3ErrorBody called once per 404).
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sTrack = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    const dummyReq = {
      headers: { 'content-type': 'application/octet-stream' },
    } as Request;
    const upKeep = await service.createMultipartUpload(
      REALM_ID,
      sTrack.sessionId,
      'backups',
      'keep.bin',
      ADMIN_USER,
      dummyReq,
    );
    const upDone = await service.createMultipartUpload(
      REALM_ID,
      sTrack.sessionId,
      'backups',
      'done.bin',
      ADMIN_USER,
      dummyReq,
    );
    const upGone = await service.createMultipartUpload(
      REALM_ID,
      sTrack.sessionId,
      'backups',
      'gone.bin',
      ADMIN_USER,
      dummyReq,
    );
    const parseErrSpy = jest.spyOn(dataS3Sigv4, 'parseS3ErrorBody');
    try {
      await expect(
        service.abortMultipartUpload(
          REALM_ID,
          sTrack.sessionId,
          'backups',
          'wrong.bin',
          upKeep.uploadId,
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(parseErrSpy).toHaveBeenCalledTimes(1);
      parseErrSpy.mockClear();

      await expect(
        service.completeMultipartUpload(
          REALM_ID,
          sTrack.sessionId,
          'backups',
          'wrong.bin',
          upKeep.uploadId,
          [{ partNumber: 1, etag: '"e1"' }],
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(parseErrSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseErrSpy.mockRestore();
    }
    await service.abortMultipartUpload(
      REALM_ID,
      sTrack.sessionId,
      'backups',
      'done.bin',
      upDone.uploadId,
      ADMIN_USER,
    );
    mockS3.uploads.delete(upGone.uploadId);
    await expect(
      service.abortMultipartUpload(
        REALM_ID,
        sTrack.sessionId,
        'backups',
        'gone.bin',
        upGone.uploadId,
        ADMIN_USER,
      ),
    ).rejects.toMatchObject({ status: 404 });
    mockS3.requests.length = 0;
    await service.closeSession(REALM_ID, sTrack.sessionId, ADMIN_USER);
    const abortDeletes = mockS3.requests.filter((r) => r.method === 'DELETE');
    expect(abortDeletes.map((r) => r.url)).toEqual([
      expect.stringContaining(upKeep.uploadId),
    ]);
    expect(mockS3.uploads.has(upKeep.uploadId)).toBe(false);

    // teardownSession zeroes secretAccessKey synchronously before a hung DELETE finishes and warns on HTTP 500 abort responses.
    const warnSpy = jest.spyOn(Logger.prototype, 'warn');
    let releaseHungDelete!: () => void;
    const hungDeleteGate = new Promise<void>((r) => {
      releaseHungDelete = r;
    });
    const hungDelServer = http.createServer((req, res) => {
      req.resume();
      if (req.method === 'DELETE') {
        void hungDeleteGate.then(() => {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<Error><Code>InternalError</Code><Message>disk offline</Message></Error>',
          );
        });
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/xml');
      res.end(
        '<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>backups</Bucket><Key>hung.bin</Key><UploadId>up-hung-500</UploadId></InitiateMultipartUploadResult>',
      );
    });
    await new Promise<void>((r) => hungDelServer.listen(0, '127.0.0.1', r));
    const sHung = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    const sessionsRef = (
      service as unknown as {
        sessions: Map<
          string,
          {
            bridge: { localHost: string; localPort: number };
            secretAccessKey: Buffer;
            credNotAfter: number;
          }
        >;
      }
    ).sessions;
    const sHungEntry = sessionsRef.get(sHung.sessionId)!;
    sHungEntry.bridge.localPort = (hungDelServer.address() as AddressInfo).port;
    const secretRef = sHungEntry.secretAccessKey;
    try {
      await service.createMultipartUpload(
        REALM_ID,
        sHung.sessionId,
        'backups',
        'hung.bin',
        ADMIN_USER,
        dummyReq,
      );
      const closingHung = service.closeSession(
        REALM_ID,
        sHung.sessionId,
        ADMIN_USER,
      );
      // secretAccessKey is zeroed synchronously before the hanging DELETE resolves.
      expect(secretRef.every((b) => b === 0)).toBe(true);
      releaseHungDelete();
      await closingHung;
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('HTTP 500: InternalError: disk offline'),
      );
    } finally {
      warnSpy.mockRestore();
      hungDelServer.closeAllConnections();
      await new Promise<void>((r) => hungDelServer.close(() => r()));
    }

    // Expired sweep skips remote DELETE aborts and zeroes secretAccessKey immediately.
    const sExp = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    const sExpEntry = sessionsRef.get(sExp.sessionId)!;
    const expUp = await service.createMultipartUpload(
      REALM_ID,
      sExp.sessionId,
      'backups',
      'exp.bin',
      ADMIN_USER,
      dummyReq,
    );
    mockS3.requests.length = 0;
    await service.sweepExpired(sExpEntry.credNotAfter + 1);
    expect(mockS3.requests.filter((r) => r.method === 'DELETE')).toHaveLength(
      0,
    );
    expect(sExpEntry.secretAccessKey.every((b) => b === 0)).toBe(true);
    mockS3.uploads.delete(expUp.uploadId);

    // createMultipartUpload racing with closeSession rejects 404 and leaves 0 orphaned uploads.
    let initEntered!: () => void;
    const initEnteredGate = new Promise<void>((r) => {
      initEntered = r;
    });
    let releaseInit!: () => void;
    const initGate = new Promise<void>((r) => {
      releaseInit = r;
    });
    const raceServer = http.createServer((req, res) => {
      req.resume();
      if (req.method === 'POST' && req.url?.includes('uploads=')) {
        initEntered();
        void initGate.then(() => {
          mockS3.uploads.set('up-race-1', {
            bucket: 'backups',
            key: 'race.bin',
            contentType: 'application/octet-stream',
            meta: {},
            parts: new Map(),
          });
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/xml');
          res.end(
            '<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>backups</Bucket><Key>race.bin</Key><UploadId>up-race-1</UploadId></InitiateMultipartUploadResult>',
          );
        });
        return;
      }
      if (req.method === 'DELETE' && req.url?.includes('uploadId=up-race-1')) {
        mockS3.uploads.delete('up-race-1');
        res.statusCode = 204;
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => raceServer.listen(0, '127.0.0.1', r));
    const sRace = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    sessionsRef.get(sRace.sessionId)!.bridge.localPort = (
      raceServer.address() as AddressInfo
    ).port;
    try {
      const initPromise = service.createMultipartUpload(
        REALM_ID,
        sRace.sessionId,
        'backups',
        'race.bin',
        ADMIN_USER,
        dummyReq,
      );
      await initEnteredGate;
      const closePromise = service.closeSession(
        REALM_ID,
        sRace.sessionId,
        ADMIN_USER,
      );
      releaseInit();
      await expect(initPromise).rejects.toBeInstanceOf(NotFoundException);
      await closePromise;
      expect(mockS3.uploads.has('up-race-1')).toBe(false);
    } finally {
      raceServer.closeAllConnections();
      await new Promise<void>((r) => raceServer.close(() => r()));
    }

    // HTTP 200 <Error> XML and 16 MiB invalid UTF-8 (0xff -> 48 MiB U+FFFD) both reject with 502 BadGatewayException.
    const opened = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    const sessionsMap = (
      service as unknown as {
        sessions: Map<
          string,
          { bridge: { localHost: string; localPort: number } }
        >;
      }
    ).sessions;
    const session = sessionsMap.get(opened.sessionId)!;
    const origPort = session.bridge.localPort;
    let mode: 'errorXml' | 'badUtf8' = 'errorXml';
    const badXmlServer = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/xml');
      if (mode === 'errorXml') {
        res.end(
          '<Error><Code>InternalError</Code><Message>disk offline</Message></Error>',
        );
        return;
      }
      res.end(Buffer.alloc(16 * 1024 * 1024, 0xff));
    });
    await new Promise<void>((r) => badXmlServer.listen(0, '127.0.0.1', r));
    session.bridge.localPort = (badXmlServer.address() as AddressInfo).port;
    try {
      mode = 'errorXml';
      await expect(
        service.listBuckets(REALM_ID, opened.sessionId, ADMIN_USER),
      ).rejects.toBeInstanceOf(BadGatewayException);
      await expect(
        service.listObjects(
          REALM_ID,
          opened.sessionId,
          'backups',
          {},
          ADMIN_USER,
        ),
      ).rejects.toBeInstanceOf(BadGatewayException);

      mode = 'badUtf8';
      await expect(
        service.listBuckets(REALM_ID, opened.sessionId, ADMIN_USER),
      ).rejects.toBeInstanceOf(BadGatewayException);
      await expect(
        service.listObjects(
          REALM_ID,
          opened.sessionId,
          'backups',
          {},
          ADMIN_USER,
        ),
      ).rejects.toBeInstanceOf(BadGatewayException);
    } finally {
      badXmlServer.closeAllConnections();
      await new Promise<void>((r) => badXmlServer.close(() => r()));
      session.bridge.localPort = origPort;
    }
    await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
  });

  it('createDefaultS3BridgeFactory aborts cleanly pre-connect, post-connect/pre-start, and post-waitForBridgeTarget', async () => {
    const connectSpy = jest.spyOn(AdminNodeClient.prototype, 'connect');
    const startSpy = jest.spyOn(AdminNodeClient.prototype, 'start');
    const startForwardSpy = jest.spyOn(
      AdminNodeClient.prototype,
      'startForward',
    );
    const closeSpy = jest
      .spyOn(AdminNodeClient.prototype, 'close')
      .mockImplementation(() => undefined);
    const listPeersSpy = jest.spyOn(AdminNodeClient.prototype, 'listPeers');
    const connectPeerSpy = jest.spyOn(AdminNodeClient.prototype, 'connectPeer');
    const shutdownSpy = jest
      .spyOn(AnchorDaemon.prototype, 'onApplicationShutdown')
      .mockResolvedValue(undefined);

    try {
      const genIdSpy = jest.fn(() =>
        Promise.resolve({ id: ANCHOR_ID, identity: Buffer.alloc(32, 1) }),
      );
      const findActiveSpy = jest.fn(() => Promise.resolve({ id: REALM_ID }));
      const issueCredSpy = jest.fn(() =>
        Promise.resolve({
          chain: Buffer.from('cred').toString('base64'),
          notAfter: new Date(Date.now() + 60_000),
        }),
      );
      const fleetPeersSpy = jest.fn(() =>
        Promise.resolve({ bootstrap: [], fallbackPeers: [] }),
      );
      const factory = createDefaultS3BridgeFactory({
        baseConfig: {
          name: 'test-base',
          runtimeDir: '/tmp',
          credentialsDir: '/tmp',
          socketPath: '/tmp/S.anchord',
          tokenFile: '/tmp/token',
          pidFile: '/tmp/pid',
          allowCredentials: false,
          startTimeoutMs: 1_000,
        } as unknown as Parameters<
          typeof createDefaultS3BridgeFactory
        >[0]['baseConfig'],
        binary: { liveAnchord: () => '/bin/true' } as unknown as Parameters<
          typeof createDefaultS3BridgeFactory
        >[0]['binary'],
        anchorClient: {
          generateIdentity: genIdSpy,
        } as unknown as AnchorClient,
        realms: {
          findActive: findActiveSpy,
          issueBridgeCred: issueCredSpy,
        } as unknown as RealmService,
        confluxNodes: {
          fleetPeers: fleetPeersSpy,
        } as unknown as ConfluxNodeService,
        guardian: {} as unknown as GuardianService,
      });

      const baseInput = {
        realmId: REALM_ID,
        nodeId: NODE_ID,
        anchorId: ANCHOR_ID,
        targetAddr: '[fd32::1]:9000',
        taints: ['storage'],
        guardian: {
          genesis: '00'.repeat(32),
          bootstrap: [],
          fallbackPeers: [],
        },
      };

      // (a) Pre-connect abort skips findActive, fleetPeers, identity, cred mint, connect, start, and startForward.
      const ac1 = new AbortController();
      ac1.abort();
      await expect(
        factory.open({ ...baseInput, signal: ac1.signal }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(findActiveSpy).not.toHaveBeenCalled();
      expect(fleetPeersSpy).not.toHaveBeenCalled();
      expect(genIdSpy).not.toHaveBeenCalled();
      expect(issueCredSpy).not.toHaveBeenCalled();
      expect(connectSpy).not.toHaveBeenCalled();
      expect(startSpy).not.toHaveBeenCalled();
      expect(startForwardSpy).not.toHaveBeenCalled();

      // (b) Post-connect / pre-start abort skips start/startForward and runs teardown.
      closeSpy.mockClear();
      shutdownSpy.mockClear();
      const ac2 = new AbortController();
      connectSpy.mockImplementationOnce(() => {
        ac2.abort();
        return Promise.resolve();
      });
      await expect(
        factory.open({ ...baseInput, signal: ac2.signal }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).not.toHaveBeenCalled();
      expect(startForwardSpy).not.toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(shutdownSpy).toHaveBeenCalledTimes(1);

      // (c) Abort during waitForBridgeTarget skips connectPeer/startForward and runs teardown.
      closeSpy.mockClear();
      shutdownSpy.mockClear();
      connectPeerSpy.mockClear();
      const ac3 = new AbortController();
      connectSpy.mockResolvedValueOnce(undefined);
      startSpy.mockResolvedValueOnce(undefined as never);
      listPeersSpy.mockImplementationOnce(() => {
        ac3.abort();
        return Promise.resolve({ peers: [] });
      });
      connectPeerSpy.mockResolvedValue(undefined as never);
      await expect(
        factory.open({ ...baseInput, signal: ac3.signal }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(connectPeerSpy).not.toHaveBeenCalled();
      expect(startForwardSpy).not.toHaveBeenCalled();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(shutdownSpy).toHaveBeenCalledTimes(1);
    } finally {
      connectSpy.mockRestore();
      startSpy.mockRestore();
      startForwardSpy.mockRestore();
      closeSpy.mockRestore();
      listPeersSpy.mockRestore();
      connectPeerSpy.mockRestore();
      shutdownSpy.mockRestore();
    }
  });

  it('fails closed with 500 and opens no bridge when taintGrant cannot be unsealed', async () => {
    nodeRow.taintGrant = {
      v: 1,
      nonce: 'bad',
      ct: 'corrupted',
      tag: 'bad',
    };
    nodeRow.taintsMovedAt = new Date('2026-01-01T00:00:00Z');
    nodeRow.taintsMovedBy = 'admin-sub';

    const httpSrv = app.getHttpServer() as http.Server;
    await request(httpSrv)
      .post(`/realms/${REALM_ID}/data/s3/sessions`)
      .set('Authorization', 'Bearer admin')
      .send({ nodeId: NODE_ID })
      .expect(500);
    expect(openCalls).toHaveLength(0);
  });

  it('prevents concurrent MAX_S3_SESSIONS TOCTOU, zeroes secrets on refusal/taintGrant error, handles shutdown mid-open, and queries guardian once', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };

    // 1. Single guardian SELECT and passed into bridgeFactory.open
    const first = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    expect(guardianSelectCount).toBe(1);
    expect(guardianSelectCols).toEqual([
      'bootstrap',
      'fallbackPeers',
      'genesis',
    ]);
    expect(openCalls[0].guardian).toEqual({
      genesis: guardianRowValue!.genesis,
      bootstrap: guardianRowValue!.bootstrap,
      fallbackPeers: guardianRowValue!.fallbackPeers,
    });
    expect(openCalls[0].guardian).not.toHaveProperty('telemetrySecret');
    expect(openCalls[0].guardian).not.toHaveProperty('renewalToken');
    await service.closeSession(REALM_ID, first.sessionId, ADMIN_USER);

    // 2. Concurrent MAX_S3_SESSIONS + 4 opens -> exactly MAX_S3_SESSIONS succeed, rest 503
    openCalls = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    onOpenHook = () => gate;
    const opens = Array.from({ length: MAX_S3_SESSIONS + 4 }, () =>
      service.createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, actor),
    );
    const settledPromise = Promise.allSettled(opens);
    await new Promise((r) => setImmediate(r));
    release();
    const settled = await settledPromise;
    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(MAX_S3_SESSIONS);
    expect(rejected).toHaveLength(4);
    for (const r of rejected) {
      expect((r.reason as { getStatus?: () => number }).getStatus?.()).toBe(
        503,
      );
    }

    // 3. (MAX_S3_SESSIONS + 1)-th refusal zeroes secretBuf
    onOpenHook = null;
    onCloseHook = null;
    const sealerKey = (
      sealer as unknown as { key: Parameters<typeof unseal>[1] }
    ).key;
    const capturedBufs: Buffer[] = [];
    const openSpy = jest
      .spyOn(sealer, 'open')
      .mockImplementation((sealed, aad) => {
        const buf = unseal(sealed, sealerKey, aad);
        if (aad === sealedAt(nodes.dataS3SecretSealed, ANCHOR_ID)) {
          capturedBufs.push(buf);
        }
        return buf;
      });
    try {
      await expect(
        service.createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, actor),
      ).rejects.toMatchObject({ status: 503 });
      expect(capturedBufs).toHaveLength(1);
      expect(capturedBufs[0].every((b) => b === 0)).toBe(true);

      // Clean up active sessions
      await service.onApplicationShutdown();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('zeroes secretBuf on corrupted taintGrant and tears down bridge if shutdown happens mid-open', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sealerKey = (
      sealer as unknown as { key: Parameters<typeof unseal>[1] }
    ).key;
    const capturedBufs: Buffer[] = [];
    const openSpy = jest
      .spyOn(sealer, 'open')
      .mockImplementation((sealed, aad) => {
        const buf = unseal(sealed, sealerKey, aad);
        if (aad === sealedAt(nodes.dataS3SecretSealed, ANCHOR_ID)) {
          capturedBufs.push(buf);
        }
        return buf;
      });
    try {
      // Corrupted taintGrant zeroes secretBuf
      nodeRow.taintGrant = { v: 1, nonce: 'bad', ct: 'bad', tag: 'bad' };
      nodeRow.taintsMovedAt = new Date('2026-01-01T00:00:00Z');
      nodeRow.taintsMovedBy = 'admin-sub';
      await expect(
        service.createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, actor),
      ).rejects.toMatchObject({ status: 500 });
      expect(capturedBufs).toHaveLength(1);
      expect(capturedBufs[0].every((b) => b === 0)).toBe(true);

      // Shutdown mid-open closes newly opened bridge, zeroes secretBuf, and leaves sessions empty
      nodeRow.taintGrant = null;
      nodeRow.taintsMovedAt = null;
      nodeRow.taintsMovedBy = null;
      let openEntered!: () => void;
      const openEnteredGate = new Promise<void>((r) => {
        openEntered = r;
      });
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      onOpenHook = () => {
        openEntered();
        return gate;
      };
      const pending = service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      await openEnteredGate;
      const shutdownPromise = service.onApplicationShutdown();
      release();
      await expect(pending).rejects.toMatchObject({ status: 503 });
      await shutdownPromise;
      expect(bridgeCloses).toBe(1);
      expect(capturedBufs).toHaveLength(2);
      expect(capturedBufs[1].every((b) => b === 0)).toBe(true);
      const sessionsMap = (
        service as unknown as { sessions: Map<string, unknown> }
      ).sessions;
      expect(sessionsMap.size).toBe(0);
    } finally {
      openSpy.mockRestore();
    }
  });

  it('enforces hard credNotAfter ceiling even when session stays active every 5 minutes', async () => {
    const start = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(start);
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    try {
      // Short ceiling (< 15m idle) clamps DataS3SessionView.expiresAt
      const shortNotAfter = start + 10 * 60_000;
      nextBridgeNotAfter = shortNotAfter;
      const shortSession = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      expect(shortSession.expiresAt).toBe(
        new Date(shortNotAfter).toISOString(),
      );
      await service.closeSession(REALM_ID, shortSession.sessionId, ADMIN_USER);

      // Longer ceiling (30m): keep active in 5m steps -> expires & tears down at 30m
      const hardCeiling = start + 30 * 60_000;
      nextBridgeNotAfter = hardCeiling;
      const longSession = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      expect(longSession.expiresAt).toBe(
        new Date(start + S3_SESSION_IDLE_MS).toISOString(),
      );
      const sessionsMap = (
        service as unknown as {
          sessions: Map<string, { secretAccessKey: Buffer }>;
        }
      ).sessions;
      const secretBuf = sessionsMap.get(longSession.sessionId)!.secretAccessKey;

      for (let m = 5; m <= 25; m += 5) {
        nowSpy.mockReturnValue(start + m * 60_000);
        await expect(
          service.listBuckets(REALM_ID, longSession.sessionId, ADMIN_USER),
        ).resolves.toBeDefined();
      }

      nowSpy.mockReturnValue(hardCeiling);
      await expect(
        service.listBuckets(REALM_ID, longSession.sessionId, ADMIN_USER),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(secretBuf.every((b) => b === 0)).toBe(true);
      expect(sessionsMap.has(longSession.sessionId)).toBe(false);

      // Direct sweepExpired() evicts a session kept active past credNotAfter - S3_SESSION_IDLE_MS
      const sweepStart = hardCeiling + 60_000;
      const sweepCeiling = sweepStart + 30 * 60_000;
      nowSpy.mockReturnValue(sweepStart);
      nextBridgeNotAfter = sweepCeiling;
      const sweptSession = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const sweptSecret = sessionsMap.get(
        sweptSession.sessionId,
      )!.secretAccessKey;
      // Keep session active past credNotAfter - S3_SESSION_IDLE_MS without hitting idle timeout
      for (let m = 10; m <= 20; m += 10) {
        nowSpy.mockReturnValue(sweepStart + m * 60_000);
        await expect(
          service.listBuckets(REALM_ID, sweptSession.sessionId, ADMIN_USER),
        ).resolves.toBeDefined();
      }
      nowSpy.mockReturnValue(sweepCeiling - 60_000);
      await expect(
        service.listBuckets(REALM_ID, sweptSession.sessionId, ADMIN_USER),
      ).resolves.toBeDefined();
      expect(await service.sweepExpired(sweepCeiling - 1)).toBe(0);
      expect(await service.sweepExpired(sweepCeiling)).toBe(1);
      expect(sweptSecret.every((b) => b === 0)).toBe(true);
      expect(sessionsMap.has(sweptSession.sessionId)).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('cleans up GET/PUT streams on pre-header disconnect, mid-stream abort, and early 403 reply', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    let onReqArrived: (() => void) | null = null;
    let onReqClosed: (() => void) | null = null;
    let dropNow: (() => void) | null = null;
    let upstreamMode: 'slow-get' | 'drop-get' | 'early-403' | 'hang-put' =
      'slow-get';

    await withCustomServer(
      (req, res) => {
        onReqArrived?.();
        onReqArrived = null;
        req.on('close', () => {
          onReqClosed?.();
          onReqClosed = null;
        });
        if (upstreamMode === 'slow-get') {
          // Hold headers until client disconnects pre-header.
          return;
        }
        if (upstreamMode === 'drop-get') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '100',
          });
          res.write('partial');
          dropNow = () => res.destroy();
          return;
        }
        if (upstreamMode === 'early-403') {
          // Reply immediately without draining request body.
          const body =
            '<Error><Code>AccessDenied</Code><Message>no</Message></Error>';
          res.writeHead(403, {
            'Content-Type': 'application/xml',
            'Content-Length': String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }
        // hang-put: wait for client abort
      },
      async () => {
        const opened = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );

        // 1. GET pre-header disconnect destroys upstream and resolves
        upstreamMode = 'slow-get';
        const preArrived = new Promise<void>((r) => {
          onReqArrived = r;
        });
        const preClosed = new Promise<void>((r) => {
          onReqClosed = r;
        });
        const preRes = new EventEmitter() as unknown as Response & {
          headersSent: boolean;
          writableEnded: boolean;
          destroy: jest.Mock;
        };
        preRes.headersSent = false;
        preRes.writableEnded = false;
        preRes.destroy = jest.fn();
        const getPre = service.getObjectStream(
          REALM_ID,
          opened.sessionId,
          'backups',
          'slow.bin',
          ADMIN_USER,
          preRes,
        );
        await withTimeout(preArrived, 500, 'preArrived');
        preRes.emit('close');
        await expect(
          withTimeout(getPre, 500, 'getPre'),
        ).resolves.toBeUndefined();
        await expect(
          withTimeout(preClosed, 500, 'preClosed'),
        ).resolves.toBeUndefined();

        // 2. GET upstream mid-stream drop destroys res and settles (does not hang)
        upstreamMode = 'drop-get';
        const midRes = Object.assign(new PassThrough(), {
          headersSent: true,
          status: () => midRes,
          setHeader: () => midRes,
        }) as unknown as Response;
        midRes.on('error', () => undefined);
        const midChunk = new Promise<void>((r) => {
          midRes.once('data', () => r());
        });
        const destroySpy = jest.spyOn(midRes, 'destroy');
        const getMid = service.getObjectStream(
          REALM_ID,
          opened.sessionId,
          'backups',
          'drop.bin',
          ADMIN_USER,
          midRes,
        );
        await withTimeout(midChunk, 500, 'midChunk');
        dropNow!();
        await expect(
          withTimeout(getMid, 500, 'getMid'),
        ).resolves.toBeUndefined();
        expect(destroySpy).toHaveBeenCalled();

        // 3. PUT early 403 unpipes req and rejects ForbiddenException immediately
        upstreamMode = 'early-403';
        const reqEarlyStream = new PassThrough();
        const reqEarly = Object.assign(reqEarlyStream, {
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1048576',
          },
        }) as unknown as Request;
        const unpipeSpy = jest.spyOn(reqEarlyStream, 'unpipe');
        reqEarlyStream.write(Buffer.alloc(1024, 0x41));
        await expect(
          withTimeout(
            service.putObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'denied.bin',
              ADMIN_USER,
              reqEarly,
            ),
            500,
            'putEarly',
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(unpipeSpy).toHaveBeenCalled();

        // 4. PUT client req abort mid-upload destroys upstream and rejects
        upstreamMode = 'hang-put';
        const putArrived = new Promise<void>((r) => {
          onReqArrived = r;
        });
        const putClosed = new Promise<void>((r) => {
          onReqClosed = r;
        });
        const reqAbortStream = new PassThrough();
        const reqAbort = Object.assign(reqAbortStream, {
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '1048576',
          },
        }) as unknown as Request;
        const putAbort = service.putObjectStream(
          REALM_ID,
          opened.sessionId,
          'backups',
          'abort.bin',
          ADMIN_USER,
          reqAbort,
        );
        reqAbortStream.write(Buffer.alloc(1024, 0x42));
        await withTimeout(putArrived, 500, 'putArrived');
        reqAbortStream.emit('close');
        await expect(withTimeout(putAbort, 500, 'putAbort')).rejects.toThrow();
        await expect(
          withTimeout(putClosed, 500, 'putClosed'),
        ).resolves.toBeUndefined();

        await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
      },
    );
  });

  it('resolves and destroys res on upstream error/timeout after headersSent', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    await withCustomServer(
      (_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': '100',
        });
        res.write('partial');
      },
      async () => {
        const origRequest = http.request.bind(http) as (
          options: http.RequestOptions,
          cb?: (res: http.IncomingMessage) => void,
        ) => http.ClientRequest;
        const captured: {
          upstream: http.ClientRequest | null;
          upRes: http.IncomingMessage | null;
        } = { upstream: null, upRes: null };
        const reqSpy = jest
          .spyOn(http, 'request')
          .mockImplementation((...args: unknown[]): http.ClientRequest => {
            const userCb = args[1] as
              ((res: http.IncomingMessage) => void) | undefined;
            const clientReq = origRequest(
              args[0] as http.RequestOptions,
              (res: http.IncomingMessage) => {
                captured.upRes = res;
                userCb?.(res);
              },
            );
            captured.upstream = clientReq;
            return clientReq;
          });

        try {
          const opened = await service.createSession(
            REALM_ID,
            { nodeId: NODE_ID },
            ADMIN_USER,
            actor,
          );

          const runStreamCase = async (
            key: string,
            useFakeTimers: boolean,
            trigger: () => Promise<void> | void,
          ) => {
            let chunkSeen!: () => void;
            const chunkGate = new Promise<void>((r) => {
              chunkSeen = r;
            });
            const caseRes = Object.assign(new PassThrough(), {
              headersSent: true,
              status: () => caseRes,
              setHeader: () => caseRes,
              removeHeader: () => caseRes,
            }) as unknown as Response;
            caseRes.on('error', () => undefined);
            caseRes.once('data', () => chunkSeen());
            const destroySpy = jest.spyOn(caseRes, 'destroy');
            if (useFakeTimers) {
              jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
            }
            try {
              const streamPromise = service.getObjectStream(
                REALM_ID,
                opened.sessionId,
                'backups',
                key,
                ADMIN_USER,
                caseRes,
              );
              await withTimeout(chunkGate, 500, `chunkGate:${key}`);
              await trigger();
              await expect(
                withTimeout(streamPromise, 500, `streamPromise:${key}`),
              ).resolves.toBeUndefined();
              expect(destroySpy).toHaveBeenCalled();
              if (useFakeTimers) {
                expect(jest.getTimerCount()).toBe(0);
                expect(caseRes.listenerCount('drain')).toBe(0);
              }
            } finally {
              if (useFakeTimers) jest.useRealTimers();
            }
          };

          // (a) Real idleTimer firing after headersSent
          await runStreamCase('timeout.bin', true, async () => {
            await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
          });

          // (b) Direct upstream ClientRequest 'error' after headersSent
          await runStreamCase('upstream-err.bin', false, () => {
            captured.upstream!.emit('error', new Error('upstream boom'));
          });

          // (c) Direct upRes IncomingMessage 'error' after headersSent
          await runStreamCase('upres-err.bin', false, () => {
            captured.upRes!.emit('error', new Error('upres boom'));
          });

          await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
        } finally {
          reqSpy.mockRestore();
        }
      },
    );
  });

  it('clears staged S3 object headers on 502 JSON response when upstream closes prematurely before headersSent', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    let resolveStaged!: () => void;
    const stagedGate = new Promise<void>((r) => {
      resolveStaged = r;
    });
    const proto = http.ServerResponse.prototype as {
      setHeader: (
        this: http.ServerResponse,
        name: string,
        value: number | string | readonly string[],
      ) => http.ServerResponse;
    };
    const origSetHeader = proto.setHeader;
    const setHeaderSpy = jest
      .spyOn(http.ServerResponse.prototype, 'setHeader')
      .mockImplementation(function (
        this: http.ServerResponse,
        name: string,
        value: number | string | readonly string[],
      ) {
        origSetHeader.call(this, name, value);
        if (name.toLowerCase() === 'x-content-type-options') {
          resolveStaged();
        }
        return this;
      });
    try {
      await withCustomServer(
        (_req, res) => {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '100',
            ETag: '"obj-etag"',
            'Last-Modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
          });
          res.flushHeaders();
          void withTimeout(stagedGate, 500, 'stagedGate').then(() =>
            res.destroy(),
          );
        },
        async () => {
          const opened = await service.createSession(
            REALM_ID,
            { nodeId: NODE_ID },
            ADMIN_USER,
            actor,
          );
          const httpSrv = app.getHttpServer() as http.Server;
          const dropResp = await request(httpSrv)
            .get(
              `/realms/${REALM_ID}/data/s3/sessions/${opened.sessionId}/buckets/backups/object?key=drop.bin`,
            )
            .set('Authorization', 'Bearer admin')
            .expect(502);
          expect(dropResp.headers['content-type']).toMatch(
            /application\/json/i,
          );
          expect(dropResp.headers['x-content-type-options']).toBeUndefined();
          expect(dropResp.headers['content-disposition']).toBeUndefined();
          expect(dropResp.headers.etag).not.toBe('"obj-etag"');
          expect(dropResp.headers['last-modified']).toBeUndefined();
          await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
        },
      );
    } finally {
      setHeaderSpy.mockRestore();
    }
  });

  it('preserves healthy downloads across idle timeout while downstream waits for drain and destroys on post-drain stall', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const serverResRef: { current: http.ServerResponse | null } = {
      current: null,
    };
    const payload = Buffer.alloc(64 * 1024, 0x58);

    const makeBpRes = (
      received: Buffer[],
      onPaused: () => void,
    ): {
      res: Response & { writableNeedDrain: boolean; destroyed: boolean };
      destroySpy: jest.Mock;
    } => {
      let firstWrite = true;
      const destroySpy = jest.fn(() => {
        if (!resObj.destroyed) {
          resObj.destroyed = true;
          process.nextTick(() => resObj.emit('close'));
        }
        return resObj;
      });
      const resObj = Object.assign(new EventEmitter(), {
        headersSent: false,
        writableEnded: false,
        writableNeedDrain: false,
        destroyed: false,
        status: () => resObj,
        setHeader: () => resObj,
        removeHeader: () => resObj,
        write: (chunk: Buffer) => {
          received.push(Buffer.from(chunk));
          resObj.headersSent = true;
          if (firstWrite) {
            firstWrite = false;
            resObj.writableNeedDrain = true;
            setImmediate(onPaused);
            return false;
          }
          return true;
        },
        end: (chunk?: Buffer) => {
          if (chunk) received.push(Buffer.from(chunk));
          (resObj as { writableEnded: boolean }).writableEnded = true;
          resObj.emit('finish');
          resObj.emit('close');
          return resObj;
        },
        destroy: destroySpy,
      }) as unknown as Response & {
        writableNeedDrain: boolean;
        destroyed: boolean;
      };
      return { res: resObj, destroySpy };
    };

    await withCustomServer(
      (_req, res) => {
        serverResRef.current = res;
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(payload.length),
        });
        res.write(payload.subarray(0, 32 * 1024));
      },
      async () => {
        const opened = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );

        // (a) & (b): timeout #1 while backpressured does NOT destroy res;
        // after drain and remaining bytes arrive, download completes cleanly.
        const received: Buffer[] = [];
        let pausedResolve!: () => void;
        const pausedGate = new Promise<void>((r) => {
          pausedResolve = r;
        });
        const { res: bpRes, destroySpy: bpDestroy } = makeBpRes(
          received,
          pausedResolve,
        );
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          let settled1 = false;
          const bpPromise = service
            .getObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'bp.bin',
              ADMIN_USER,
              bpRes,
            )
            .finally(() => {
              settled1 = true;
            });
          await withTimeout(pausedGate, 500, 'pausedGate');
          await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
          await new Promise((r) => setImmediate(r));
          expect(bpDestroy).not.toHaveBeenCalled();
          expect(settled1).toBe(false);
          bpRes.writableNeedDrain = false;
          bpRes.emit('drain');
          serverResRef.current!.end(payload.subarray(32 * 1024));
          await expect(
            withTimeout(bpPromise, 500, 'bpPromise'),
          ).resolves.toBeUndefined();
          expect(Buffer.concat(received)).toEqual(payload);
          expect(jest.getTimerCount()).toBe(0);
          expect(bpRes.listenerCount('drain')).toBe(0);
        } finally {
          serverResRef.current?.destroy();
          jest.useRealTimers();
        }

        // (c): post-drain stall: timeout #1 while backpressured is suppressed,
        // then after drain while upstream stays silent, timeout #2 fires and
        // destroys res and settles getObjectStream.
        const received2: Buffer[] = [];
        let pausedResolve2!: () => void;
        const pausedGate2 = new Promise<void>((r) => {
          pausedResolve2 = r;
        });
        const { res: bpRes2, destroySpy: bpDestroy2 } = makeBpRes(
          received2,
          pausedResolve2,
        );
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          let settled2 = false;
          const bpPromise2 = service
            .getObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'bp-stall.bin',
              ADMIN_USER,
              bpRes2,
            )
            .finally(() => {
              settled2 = true;
            });
          await withTimeout(pausedGate2, 500, 'pausedGate2');
          // Timeout #1 while writableNeedDrain === true -> suppressed
          await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
          await new Promise((r) => setImmediate(r));
          expect(bpDestroy2).not.toHaveBeenCalled();

          // Drain happens, upstream stays silent -> timeout #2 MUST fire and destroy res
          bpRes2.writableNeedDrain = false;
          bpRes2.emit('drain');
          await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
          await new Promise((r) => setImmediate(r));
          expect(bpDestroy2).toHaveBeenCalled();
          expect(settled2).toBe(true);
          await expect(
            withTimeout(bpPromise2, 500, 'bpPromise2'),
          ).resolves.toBeUndefined();
          expect(jest.getTimerCount()).toBe(0);
          expect(bpRes2.listenerCount('drain')).toBe(0);
        } finally {
          serverResRef.current?.destroy();
          jest.useRealTimers();
        }

        await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
      },
    );
  });

  it('keeps active downloads alive past S3_CONTROL_TIMEOUT_MS without re-arming setTimeout per chunk', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const chunk1 = Buffer.from('chunk-1:');
    const chunk2 = Buffer.from('chunk-2:');
    const chunk3 = Buffer.from('chunk-3');
    const expected = Buffer.concat([chunk1, chunk2, chunk3]);
    const serverResRef: { current: http.ServerResponse | null } = {
      current: null,
    };

    await withCustomServer(
      (_req, res) => {
        serverResRef.current = res;
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(expected.length),
        });
        res.write(chunk1);
      },
      async () => {
        const opened = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );

        const makeChunkRes = (
          received: Buffer[],
          onChunk: () => void,
          headersSent = false,
        ) => {
          const streamRes = Object.assign(new PassThrough(), {
            headersSent,
            status: () => streamRes,
            setHeader: () => streamRes,
            removeHeader: () => streamRes,
          }) as unknown as Response;
          streamRes.on('error', () => undefined);
          streamRes.on('data', (c: Buffer) => {
            received.push(Buffer.from(c));
            onChunk();
          });
          return streamRes;
        };

        // (a) Healthy active stream survives past S3_CONTROL_TIMEOUT_MS and reschedules once for remaining 20_000ms.
        const received: Buffer[] = [];
        let nextChunkResolve: (() => void) | null = null;
        const waitNextChunk = () =>
          new Promise<void>((r) => {
            nextChunkResolve = r;
          });
        const streamRes = makeChunkRes(received, () => {
          const r = nextChunkResolve;
          nextChunkResolve = null;
          r?.();
        });

        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
        try {
          const c1 = waitNextChunk();
          const dlPromise = service.getObjectStream(
            REALM_ID,
            opened.sessionId,
            'backups',
            'keepalive.bin',
            ADMIN_USER,
            streamRes,
          );
          await withTimeout(c1, 500, 'chunk1');
          expect(setTimeoutSpy.mock.calls.length).toBe(1);

          // t = 20_000: second chunk arrives — no new setTimeout call for data event.
          await jest.advanceTimersByTimeAsync(20_000);
          const c2 = waitNextChunk();
          serverResRef.current!.write(chunk2);
          await withTimeout(c2, 500, 'chunk2');
          expect(setTimeoutSpy.mock.calls.length).toBe(1);

          // t = 40_000: past S3_CONTROL_TIMEOUT_MS, third chunk arrives — still alive and rescheduled for remaining 20_000ms.
          await jest.advanceTimersByTimeAsync(20_000);
          const c3 = waitNextChunk();
          serverResRef.current!.write(chunk3);
          await withTimeout(c3, 500, 'chunk3');
          expect(setTimeoutSpy.mock.calls.length).toBe(2);
          expect(setTimeoutSpy.mock.calls[1][1]).toBe(20_000);

          // t = 50_000: finish stream cleanly with zero timeout.
          await jest.advanceTimersByTimeAsync(10_000);
          serverResRef.current!.end();
          await expect(
            withTimeout(dlPromise, 500, 'dlPromise'),
          ).resolves.toBeUndefined();
          expect(Buffer.concat(received)).toEqual(expected);
          expect(jest.getTimerCount()).toBe(0);
          expect(streamRes.listenerCount('drain')).toBe(0);
        } finally {
          setTimeoutSpy.mockRestore();
          serverResRef.current?.destroy();
          jest.useRealTimers();
        }

        // (b) Post-data stall fires at lastActivityAt + S3_CONTROL_TIMEOUT_MS + 50 (t = 50_050), not t = 60_000.
        const receivedStall: Buffer[] = [];
        let stallChunkResolve: (() => void) | null = null;
        const waitStallChunk = () =>
          new Promise<void>((r) => {
            stallChunkResolve = r;
          });
        const stallRes = makeChunkRes(
          receivedStall,
          () => {
            const r = stallChunkResolve;
            stallChunkResolve = null;
            r?.();
          },
          true,
        );
        const stallDestroySpy = jest.spyOn(stallRes, 'destroy');

        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
        try {
          let stallSettled = false;
          const c1 = waitStallChunk();
          const stallPromise = service
            .getObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'keepalive-stall.bin',
              ADMIN_USER,
              stallRes,
            )
            .finally(() => {
              stallSettled = true;
            });
          await withTimeout(c1, 500, 'stallChunk1');

          // t = 20_000: chunk2 updates lastActivityAt to 20_000.
          await jest.advanceTimersByTimeAsync(20_000);
          const c2 = waitStallChunk();
          serverResRef.current!.write(chunk2);
          await withTimeout(c2, 500, 'stallChunk2');

          // t = 30_050: first timer woke and rescheduled for 20_000ms — still alive.
          await jest.advanceTimersByTimeAsync(10_050);
          await new Promise((r) => setImmediate(r));
          expect(stallSettled).toBe(false);
          expect(stallDestroySpy).not.toHaveBeenCalled();

          // t = 49_950: still alive just before lastActivityAt + S3_CONTROL_TIMEOUT_MS.
          await jest.advanceTimersByTimeAsync(19_900);
          await new Promise((r) => setImmediate(r));
          expect(stallSettled).toBe(false);
          expect(stallDestroySpy).not.toHaveBeenCalled();

          // t = 50_050: fires at lastActivityAt + S3_CONTROL_TIMEOUT_MS + 50 (not t = 60_000).
          await jest.advanceTimersByTimeAsync(100);
          await new Promise((r) => setImmediate(r));
          expect(stallDestroySpy).toHaveBeenCalled();
          expect(stallSettled).toBe(true);
          await expect(
            withTimeout(stallPromise, 500, 'stallPromise'),
          ).resolves.toBeUndefined();
          expect(jest.getTimerCount()).toBe(0);
          expect(stallRes.listenerCount('drain')).toBe(0);
        } finally {
          serverResRef.current?.destroy();
          jest.useRealTimers();
        }

        await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
      },
    );
  });

  it('rejects pre-header and post-200 0-byte stalls with 502 and clears staged headers', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    let mode: 'pre-header' | 'post-200-empty' | 'delayed-200-empty' =
      'pre-header';
    let onReqArrived: (() => void) | null = null;
    let onHeadersFlushed: (() => void) | null = null;
    const serverResponses: http.ServerResponse[] = [];

    const makeHeaderTrackingRes = (onSetHeader?: (k: string) => void) => {
      const headers = new Map<string, string>();
      const resObj = Object.assign(new EventEmitter(), {
        headersSent: false,
        writableEnded: false,
        writableNeedDrain: false,
        destroyed: false,
        status: () => resObj,
        setHeader: (k: string, v: string) => {
          headers.set(k.toLowerCase(), String(v));
          onSetHeader?.(k.toLowerCase());
          return resObj;
        },
        removeHeader: (k: string) => {
          headers.delete(k.toLowerCase());
          return resObj;
        },
        write: () => true,
        end: () => {
          (resObj as { writableEnded: boolean }).writableEnded = true;
          return resObj;
        },
        destroy: jest.fn(() => {
          resObj.destroyed = true;
          return resObj;
        }),
      }) as unknown as Response;
      return { res: resObj, headers };
    };

    const expectAllStagedHeadersCleared = (headers: Map<string, string>) => {
      for (const h of [
        'content-type',
        'content-length',
        'etag',
        'last-modified',
        'content-disposition',
        'x-content-type-options',
      ]) {
        expect(headers.has(h)).toBe(false);
      }
    };

    await withCustomServer(
      (_req, res) => {
        serverResponses.push(res);
        onReqArrived?.();
        if (mode === 'post-200-empty') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '128',
            ETag: '"stall-etag"',
            'Last-Modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
          });
          res.flushHeaders();
          onHeadersFlushed?.();
        }
        // pre-header and delayed-200-empty leave response headers unsent initially.
      },
      async () => {
        try {
          const opened = await service.createSession(
            REALM_ID,
            { nodeId: NODE_ID },
            ADMIN_USER,
            actor,
          );

          // (a) Pre-response-header stall rejects 502 BadGatewayException after S3_CONTROL_TIMEOUT_MS + 50
          mode = 'pre-header';
          const preArrived = new Promise<void>((r) => {
            onReqArrived = r;
          });
          const { res: preRes } = makeHeaderTrackingRes();
          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
          try {
            const prePromise = service.getObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'pre-stall.bin',
              ADMIN_USER,
              preRes,
            );
            prePromise.catch(() => undefined);
            await withTimeout(preArrived, 500, 'preArrived');
            await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
            await expect(
              withTimeout(prePromise, 500, 'prePromise'),
            ).rejects.toBeInstanceOf(BadGatewayException);
            expect(jest.getTimerCount()).toBe(0);
            expect(preRes.listenerCount('drain')).toBe(0);
          } finally {
            jest.useRealTimers();
          }

          // (b) Post-200-headers / 0-byte stall rejects 502 with STAGED_OBJECT_HEADERS cleared
          mode = 'post-200-empty';
          let resolveStaged!: () => void;
          const stagedGate = new Promise<void>((r) => {
            resolveStaged = r;
          });
          const headersFlushed = new Promise<void>((r) => {
            onHeadersFlushed = r;
          });
          const { res: postRes, headers: stagedHeaders } =
            makeHeaderTrackingRes((k) => {
              if (k === 'x-content-type-options') resolveStaged();
            });

          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
          try {
            const postPromise = service.getObjectStream(
              REALM_ID,
              opened.sessionId,
              'backups',
              'post-stall.bin',
              ADMIN_USER,
              postRes,
            );
            postPromise.catch(() => undefined);
            await withTimeout(headersFlushed, 500, 'headersFlushed');
            await withTimeout(stagedGate, 500, 'stagedGate');
            expect(stagedHeaders.get('content-type')).toBe(
              'application/octet-stream',
            );
            expect(stagedHeaders.get('content-length')).toBe('128');
            expect(stagedHeaders.get('etag')).toBe('"stall-etag"');
            expect(stagedHeaders.get('last-modified')).toBeDefined();
            expect(stagedHeaders.get('content-disposition')).toBeDefined();
            expect(stagedHeaders.get('x-content-type-options')).toBe('nosniff');

            await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
            await expect(
              withTimeout(postPromise, 500, 'postPromise'),
            ).rejects.toBeInstanceOf(BadGatewayException);
            expectAllStagedHeadersCleared(stagedHeaders);
            expect(jest.getTimerCount()).toBe(0);
            expect(postRes.listenerCount('drain')).toBe(0);
          } finally {
            jest.useRealTimers();
          }

          // (c) Delayed 200-headers at t = 20_000 refresh lastActivityAt: not settled at 30_050 or 49_950, rejects 502 at 50_050.
          mode = 'delayed-200-empty';
          const delayedArrived = new Promise<void>((r) => {
            onReqArrived = r;
          });
          let resolveDelayedStaged!: () => void;
          const delayedStagedGate = new Promise<void>((r) => {
            resolveDelayedStaged = r;
          });
          const { res: delayedRes, headers: delayedHeaders } =
            makeHeaderTrackingRes((k) => {
              if (k === 'x-content-type-options') resolveDelayedStaged();
            });

          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
          try {
            let delayedSettled = false;
            const delayedPromise = service
              .getObjectStream(
                REALM_ID,
                opened.sessionId,
                'backups',
                'delayed-stall.bin',
                ADMIN_USER,
                delayedRes,
              )
              .finally(() => {
                delayedSettled = true;
              });
            delayedPromise.catch(() => undefined);
            await withTimeout(delayedArrived, 500, 'delayedArrived');
            const delayedSrvRes = serverResponses[serverResponses.length - 1];

            await jest.advanceTimersByTimeAsync(20_000);
            delayedSrvRes.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': '128',
              ETag: '"delayed-etag"',
              'Last-Modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
            });
            delayedSrvRes.flushHeaders();
            await withTimeout(delayedStagedGate, 500, 'delayedStagedGate');
            expect(delayedHeaders.get('x-content-type-options')).toBe(
              'nosniff',
            );

            await jest.advanceTimersByTimeAsync(10_050);
            await new Promise((r) => setImmediate(r));
            expect(delayedSettled).toBe(false);

            await jest.advanceTimersByTimeAsync(19_900);
            await new Promise((r) => setImmediate(r));
            expect(delayedSettled).toBe(false);

            await jest.advanceTimersByTimeAsync(100);
            await expect(
              withTimeout(delayedPromise, 500, 'delayedPromise'),
            ).rejects.toBeInstanceOf(BadGatewayException);
            expectAllStagedHeadersCleared(delayedHeaders);
            expect(jest.getTimerCount()).toBe(0);
            expect(delayedRes.listenerCount('drain')).toBe(0);
          } finally {
            jest.useRealTimers();
          }

          await service.closeSession(REALM_ID, opened.sessionId, ADMIN_USER);
        } finally {
          for (const r of serverResponses) r.destroy();
        }
      },
    );
  });

  it('waits for in-flight createSession open/close and teardownSession close before onApplicationShutdown resolves', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };

    // (a) In-flight createSession paused in onOpenHook whose close() waits on deferred gate
    let openEntered!: () => void;
    const openEnteredGate = new Promise<void>((r) => {
      openEntered = r;
    });
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((r) => {
      releaseOpen = r;
    });
    let closeEntered!: () => void;
    const closeEnteredGate = new Promise<void>((r) => {
      closeEntered = r;
    });
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });
    onOpenHook = () => {
      openEntered();
      return openGate;
    };
    onCloseHook = () => {
      closeEntered();
      return closeGate;
    };

    const pendingOpen = service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    await openEnteredGate;

    let shutdownDone = false;
    const shutdownPromise = service.onApplicationShutdown().then(() => {
      shutdownDone = true;
    });
    releaseOpen();
    await closeEnteredGate;
    await new Promise((r) => setImmediate(r));
    expect(shutdownDone).toBe(false);
    releaseClose();
    await expect(pendingOpen).rejects.toMatchObject({ status: 503 });
    await shutdownPromise;
    expect(shutdownDone).toBe(true);
    expect(bridgeCloses).toBe(1);
  });

  it('waits for in-flight closeSession teardownSession bridge.close before onApplicationShutdown resolves', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const opened = await service.createSession(
      REALM_ID,
      { nodeId: NODE_ID },
      ADMIN_USER,
      actor,
    );
    let closeEntered!: () => void;
    const closeEnteredGate = new Promise<void>((r) => {
      closeEntered = r;
    });
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });
    onCloseHook = () => {
      closeEntered();
      return closeGate;
    };

    const closingPromise = service.closeSession(
      REALM_ID,
      opened.sessionId,
      ADMIN_USER,
    );
    await closeEnteredGate;

    let shutdownDone = false;
    const shutdownPromise = service.onApplicationShutdown().then(() => {
      shutdownDone = true;
    });
    await new Promise((r) => setImmediate(r));
    expect(shutdownDone).toBe(false);
    releaseClose();
    await shutdownPromise;
    await closingPromise;
    expect(shutdownDone).toBe(true);
    expect(bridgeCloses).toBe(1);
  });

  it('rejects with 503, closes bridge, and zeroes secretBuf when bridge.notAfter is already expired at session creation', async () => {
    const start = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(start);
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sealerKey = (
      sealer as unknown as { key: Parameters<typeof unseal>[1] }
    ).key;
    const capturedBufs: Buffer[] = [];
    const openSpy = jest
      .spyOn(sealer, 'open')
      .mockImplementation((sealed, aad) => {
        const buf = unseal(sealed, sealerKey, aad);
        if (aad === sealedAt(nodes.dataS3SecretSealed, ANCHOR_ID)) {
          capturedBufs.push(buf);
        }
        return buf;
      });
    try {
      nextBridgeNotAfter = start + 2_000;
      onOpenHook = () => {
        nowSpy.mockReturnValue(start + 3_000);
        return Promise.resolve();
      };
      await expect(
        service.createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, actor),
      ).rejects.toMatchObject({ status: 503 });
      expect(bridgeCloses).toBe(1);
      expect(capturedBufs).toHaveLength(1);
      expect(capturedBufs[0].every((b) => b === 0)).toBe(true);
      const sessionsMap = (
        service as unknown as { sessions: Map<string, unknown> }
      ).sessions;
      expect(sessionsMap.size).toBe(0);
    } finally {
      openSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('rejects save:true sessions with 503, closes bridge, and zeroes secretBuf when bridge.notAfter expires during open or save', async () => {
    const start = Date.now();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(start);
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const origBufferFrom = Buffer.from.bind(Buffer) as (
      ...args: unknown[]
    ) => Buffer<ArrayBuffer>;
    const capturedEphBufs: Buffer<ArrayBuffer>[] = [];
    const fromSpy = jest
      .spyOn(Buffer, 'from')
      .mockImplementation((...args: unknown[]) => {
        const out = origBufferFrom(...args);
        if (args[0] === EPH_SECRET_KEY && args[1] === 'utf8') {
          capturedEphBufs.push(out);
        }
        return out;
      });
    const sessionsMap = (
      service as unknown as { sessions: Map<string, unknown> }
    ).sessions;
    const saveDto = {
      nodeId: NODE_ID,
      accessKeyId: EPH_ACCESS_KEY,
      secretAccessKey: EPH_SECRET_KEY,
      save: true,
    };

    try {
      // (a) Expiry during onOpenHook skips saveS3Credentials, closes bridge, zeroes secretBuf, rejects 503
      nextBridgeNotAfter = start + 2_000;
      onOpenHook = () => {
        nowSpy.mockReturnValue(start + 3_000);
        return Promise.resolve();
      };
      await expect(
        service.createSession(REALM_ID, saveDto, ADMIN_USER, actor),
      ).rejects.toMatchObject({ status: 503 });
      expect(saveS3Credentials).not.toHaveBeenCalled();
      expect(bridgeCloses).toBe(1);
      expect(capturedEphBufs).toHaveLength(1);
      expect(capturedEphBufs[0].every((b) => b === 0)).toBe(true);
      expect(sessionsMap.size).toBe(0);

      // (b) Expiry during saveS3Credentials closes bridge, zeroes secretBuf, leaves sessions.size === 0, rejects 503
      nowSpy.mockReturnValue(start);
      onOpenHook = null;
      nextBridgeNotAfter = start + 2_000;
      saveS3Credentials.mockImplementationOnce(() => {
        nowSpy.mockReturnValue(start + 3_000);
        return Promise.resolve({
          nodeId: NODE_ID,
          dataS3AccessKeyId: EPH_ACCESS_KEY,
          hasSavedS3Credentials: true,
        });
      });
      await expect(
        service.createSession(REALM_ID, saveDto, ADMIN_USER, actor),
      ).rejects.toMatchObject({ status: 503 });
      expect(saveS3Credentials).toHaveBeenCalledTimes(1);
      expect(bridgeCloses).toBe(2);
      expect(capturedEphBufs).toHaveLength(2);
      expect(capturedEphBufs[1].every((b) => b === 0)).toBe(true);
      expect(sessionsMap.size).toBe(0);
    } finally {
      fromSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('aborts hung multipart ops on shutdown promptly', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const dummyReq = {
      headers: { 'content-type': 'application/octet-stream' },
    } as Request;
    const sessionsRef = (
      service as unknown as {
        sessions: Map<
          string,
          {
            bridge: { localHost: string; localPort: number };
            secretAccessKey: Buffer;
            activeUploads: Map<string, { bucket: string; key: string }>;
          }
        >;
      }
    ).sessions;

    // Hung createMultipartUpload + completeMultipartUpload + abortMultipartUpload abort promptly on onApplicationShutdown.
    let initStarted!: () => void;
    const initStartedGate = new Promise<void>((r) => {
      initStarted = r;
    });
    let completeStarted!: () => void;
    const completeStartedGate = new Promise<void>((r) => {
      completeStarted = r;
    });
    let abortStarted!: () => void;
    const abortStartedGate = new Promise<void>((r) => {
      abortStarted = r;
    });
    const hungServer = http.createServer((req) => {
      req.resume();
      if (req.method === 'POST' && req.url?.includes('uploads=')) {
        initStarted();
      } else if (req.method === 'POST' && req.url?.includes('uploadId=')) {
        completeStarted();
      } else if (req.method === 'DELETE' && req.url?.includes('uploadId=')) {
        abortStarted();
      }
      // Deliberately leave response open until client aborts.
    });
    await new Promise<void>((r) => hungServer.listen(0, '127.0.0.1', r));
    try {
      const sHung = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const entry = sessionsRef.get(sHung.sessionId)!;
      entry.bridge.localPort = (hungServer.address() as AddressInfo).port;
      const secretRef = entry.secretAccessKey;
      entry.activeUploads.set('up-hung-comp', {
        bucket: 'backups',
        key: 'comp.bin',
      });
      entry.activeUploads.set('up-hung-abort', {
        bucket: 'backups',
        key: 'abort.bin',
      });
      const initPromise = service
        .createMultipartUpload(
          REALM_ID,
          sHung.sessionId,
          'backups',
          'hung-init.bin',
          ADMIN_USER,
          dummyReq,
        )
        .catch(() => 'aborted');
      const completePromise = service
        .completeMultipartUpload(
          REALM_ID,
          sHung.sessionId,
          'backups',
          'comp.bin',
          'up-hung-comp',
          [{ partNumber: 1, etag: '"e1"' }],
          ADMIN_USER,
        )
        .catch(() => 'aborted');
      const abortPromise = service
        .abortMultipartUpload(
          REALM_ID,
          sHung.sessionId,
          'backups',
          'abort.bin',
          'up-hung-abort',
          ADMIN_USER,
        )
        .catch(() => 'aborted');
      await Promise.all([
        initStartedGate,
        completeStartedGate,
        abortStartedGate,
      ]);
      const t0 = Date.now();
      const closePromise = service.closeSession(
        REALM_ID,
        sHung.sessionId,
        ADMIN_USER,
      );
      await service.onApplicationShutdown();
      const [, initRes, compRes, abortRes] = await Promise.all([
        closePromise,
        initPromise,
        completePromise,
        abortPromise,
      ]);
      expect(initRes).toBe('aborted');
      expect(compRes).toBe('aborted');
      expect(abortRes).toBe('aborted');
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(secretRef.every((b) => b === 0)).toBe(true);
      expect(bridgeCloses).toBe(1);
    } finally {
      hungServer.closeAllConnections();
      await new Promise<void>((r) => hungServer.close(() => r()));
    }
  });

  it('isolates sendBuffered !signal.aborted guards (:2104/:2087) and teardownSession shutdown guards (:934/:943)', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sessionsRef = (
      service as unknown as {
        sessions: Map<
          string,
          {
            bridge: { localHost: string; localPort: number };
            activeUploads: Map<string, { bucket: string; key: string }>;
          }
        >;
      }
    ).sessions;
    let delHeadersSent!: () => void;
    const delHeadersGate = new Promise<void>((r) => {
      delHeadersSent = r;
    });
    let releaseDel404!: () => void;
    const del404Gate = new Promise<void>((r) => {
      releaseDel404 = r;
    });
    const del404Server = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/xml');
      res.setHeader('Content-Length', '100');
      res.flushHeaders();
      res.write('<Error><Co', () => delHeadersSent());
      void del404Gate.then(() => res.destroy());
    });
    await new Promise<void>((r) => del404Server.listen(0, '127.0.0.1', r));
    const origHttpReq = http.request;
    const delResReady: Promise<void>[] = [];
    const reqSpy = jest
      .spyOn(http, 'request')
      .mockImplementation((...args: Parameters<typeof http.request>) => {
        const r = origHttpReq(...args);
        delResReady.push(
          new Promise<void>((res) =>
            r.once('response', () => setImmediate(res)),
          ),
        );
        return r;
      });
    const shutdownWarnSpy = jest.spyOn(Logger.prototype, 'warn');
    try {
      const sAbort = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const eAbort = sessionsRef.get(sAbort.sessionId)!;
      eAbort.bridge.localPort = (del404Server.address() as AddressInfo).port;
      // (a) req.on('error') !signal.aborted guard (data-s3.service.ts:2104): direct caller
      // abortMultipartUpload rejects with 502 ('S3 bridge request failed:') when shutdown aborts mid-error-body.
      const abortOp = service.abortMultipartUpload(
        REALM_ID,
        sAbort.sessionId,
        'backups',
        's.bin',
        'up-shutdown-404',
        ADMIN_USER,
      );
      abortOp.catch(() => undefined);
      await delHeadersGate;
      await Promise.all(delResReady);
      await service.onApplicationShutdown();
      const abortErr = await abortOp.catch((e: unknown) => e);
      expect(abortErr).toBeInstanceOf(BadGatewayException);
      expect((abortErr as Error).message).toContain(
        'S3 bridge request failed:',
      );

      const svcAny = service as unknown as {
        shuttingDown: boolean;
        sendBuffered: (
          session?: unknown,
          input?: {
            method: 'DELETE';
            path: string;
            query?: Record<string, string | undefined>;
            signal?: AbortSignal;
          },
        ) => Promise<{
          status: number;
          headers: http.IncomingHttpHeaders;
          body: Buffer;
        }>;
      };

      // (a2) readBounded catch !signal.aborted guard (data-s3.service.ts:2087): response stream
      // error after signal.abort() (without req.on('error')) rejects with 502 instead of synthetic 404.
      const fakeRes = new PassThrough() as PassThrough & {
        statusCode?: number;
        headers?: http.IncomingHttpHeaders;
      };
      fakeRes.statusCode = 404;
      fakeRes.headers = {};
      const fakeReq = Object.assign(new EventEmitter(), {
        write: () => true,
        end: () => undefined,
        destroy: () => fakeReq,
      });
      reqSpy.mockImplementationOnce(((
        _opts: http.RequestOptions,
        cb?: (res: http.IncomingMessage) => void,
      ) => {
        cb?.(fakeRes as unknown as http.IncomingMessage);
        return fakeReq as unknown as http.ClientRequest;
      }) as typeof http.request);
      const ac = new AbortController();
      const rbOp = svcAny.sendBuffered(eAbort, {
        method: 'DELETE',
        path: '/backups/s.bin',
        query: { uploadId: 'up-readbounded' },
        signal: ac.signal,
      });
      ac.abort();
      fakeRes.destroy(new Error('stream aborted'));
      const rbErr = await rbOp.catch((e: unknown) => e);
      expect(rbErr).toBeInstanceOf(BadGatewayException);
      expect((rbErr as Error).message).toContain(
        'S3 bridge response stream failed:',
      );

      // (b) Post-resolve guard (data-s3.service.ts:934): complete 404 NoSuchKey resolving after shuttingDown=true does not warn.
      svcAny.shuttingDown = false;
      const sendSpy = jest
        .spyOn(svcAny, 'sendBuffered')
        .mockImplementationOnce(() => {
          svcAny.shuttingDown = true;
          return Promise.resolve({
            status: 404,
            headers: {},
            body: Buffer.from('<Error><Code>NoSuchKey</Code></Error>'),
          });
        });
      try {
        const sPost = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );
        const ePost = sessionsRef.get(sPost.sessionId)!;
        ePost.activeUploads.set('up-post-resolve', {
          bucket: 'backups',
          key: 'p.bin',
        });
        await service.closeSession(REALM_ID, sPost.sessionId, ADMIN_USER);
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(shutdownWarnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('Failed to abort abandoned upload'),
        );

        // Positive control for teardownSession catch warning (data-s3.service.ts:944-946).
        svcAny.shuttingDown = false;
        sendSpy.mockRejectedValueOnce(new BadGatewayException('boom'));
        const sCatchWarn = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );
        const eCatchWarn = sessionsRef.get(sCatchWarn.sessionId)!;
        eCatchWarn.activeUploads.set('up-catch-warn', {
          bucket: 'backups',
          key: 'w.bin',
        });
        await service.closeSession(REALM_ID, sCatchWarn.sessionId, ADMIN_USER);
        expect(sendSpy).toHaveBeenCalledTimes(2);
        expect(shutdownWarnSpy).toHaveBeenCalledWith(
          expect.stringMatching(/Failed to abort abandoned upload.*boom/),
        );
        shutdownWarnSpy.mockClear();

        // (c) Catch-path guard (data-s3.service.ts:943): abort rejection after shuttingDown=true does not warn.
        svcAny.shuttingDown = false;
        sendSpy.mockImplementationOnce(() => {
          svcAny.shuttingDown = true;
          return Promise.reject(new BadGatewayException('aborted'));
        });
        const sCatch = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );
        const eCatch = sessionsRef.get(sCatch.sessionId)!;
        eCatch.activeUploads.set('up-catch-shutdown', {
          bucket: 'backups',
          key: 'c.bin',
        });
        await service.closeSession(REALM_ID, sCatch.sessionId, ADMIN_USER);
        expect(sendSpy).toHaveBeenCalledTimes(3);
        expect(shutdownWarnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('Failed to abort abandoned upload'),
        );
      } finally {
        sendSpy.mockRestore();
      }
    } finally {
      shutdownWarnSpy.mockRestore();
      reqSpy.mockRestore();
      releaseDel404();
      del404Server.closeAllConnections();
      await new Promise<void>((r) => del404Server.close(() => r()));
    }
  });

  it('deduplicates abortMultipartUpload and completeMultipartUpload races with closeSession', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sessionsRef = (
      service as unknown as {
        sessions: Map<
          string,
          {
            bridge: { localHost: string; localPort: number };
            activeUploads: Map<string, { bucket: string; key: string }>;
          }
        >;
      }
    ).sessions;

    const makeRaceServer = () => {
      const deletes: string[] = [];
      let reqEntered!: () => void;
      const enteredGate = new Promise<void>((r) => {
        reqEntered = r;
      });
      let release!: () => void;
      let gate = new Promise<void>((r) => {
        release = r;
      });
      let completeStatus = 200;
      const server = http.createServer((req, res) => {
        req.resume();
        if (req.method === 'DELETE' && req.url?.includes('uploadId=')) {
          deletes.push(req.url);
          if (req.url.includes('up-abort-race')) {
            const activeGate = gate;
            reqEntered();
            void activeGate.then(() => {
              res.statusCode = 204;
              res.end();
            });
            return;
          }
          res.statusCode = 204;
          res.end();
          return;
        }
        if (req.method === 'POST' && req.url?.includes('uploadId=')) {
          const activeGate = gate;
          reqEntered();
          void activeGate.then(() => {
            res.statusCode = completeStatus;
            res.setHeader('Content-Type', 'application/xml');
            if (completeStatus === 200) {
              res.end(
                '<CompleteMultipartUploadResult><Bucket>backups</Bucket><Key>c.bin</Key><ETag>"final"</ETag></CompleteMultipartUploadResult>',
              );
            } else {
              res.end(
                '<Error><Code>InternalError</Code><Message>boom</Message></Error>',
              );
            }
          });
          return;
        }
        res.statusCode = 404;
        res.end();
      });
      return {
        server,
        deletes,
        resetGates: () => {
          const entered = new Promise<void>((r) => {
            reqEntered = r;
          });
          gate = new Promise<void>((r) => {
            release = r;
          });
          return { entered, release: () => release() };
        },
        setCompleteStatus: (s: number) => {
          completeStatus = s;
        },
        enteredGate,
        releaseFirst: () => release(),
      };
    };

    const rs = makeRaceServer();
    await new Promise<void>((r) => rs.server.listen(0, '127.0.0.1', r));
    const port = (rs.server.address() as AddressInfo).port;
    try {
      // (a) abortMultipartUpload racing with closeSession sends only 1 DELETE.
      const sAbort = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const eAbort = sessionsRef.get(sAbort.sessionId)!;
      eAbort.bridge.localPort = port;
      eAbort.activeUploads.set('up-abort-race', {
        bucket: 'backups',
        key: 'a.bin',
      });
      const abortOp = service.abortMultipartUpload(
        REALM_ID,
        sAbort.sessionId,
        'backups',
        'a.bin',
        'up-abort-race',
        ADMIN_USER,
      );
      await rs.enteredGate;
      const closeAbort = service.closeSession(
        REALM_ID,
        sAbort.sessionId,
        ADMIN_USER,
      );
      rs.releaseFirst();
      await expect(abortOp).resolves.toMatchObject({ aborted: true });
      await closeAbort;
      expect(rs.deletes).toHaveLength(1);

      // (b) completeMultipartUpload returning 200 while racing closeSession sends 0 DELETE aborts.
      rs.deletes.length = 0;
      const g200 = rs.resetGates();
      rs.setCompleteStatus(200);
      const sCompOk = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const eCompOk = sessionsRef.get(sCompOk.sessionId)!;
      eCompOk.bridge.localPort = port;
      eCompOk.activeUploads.set('up-comp-200', {
        bucket: 'backups',
        key: 'c.bin',
      });
      const compOkOp = service.completeMultipartUpload(
        REALM_ID,
        sCompOk.sessionId,
        'backups',
        'c.bin',
        'up-comp-200',
        [{ partNumber: 1, etag: '"e1"' }],
        ADMIN_USER,
      );
      await g200.entered;
      const closeCompOk = service.closeSession(
        REALM_ID,
        sCompOk.sessionId,
        ADMIN_USER,
      );
      g200.release();
      await expect(compOkOp).resolves.toMatchObject({ etag: '"final"' });
      await closeCompOk;
      expect(rs.deletes).toHaveLength(0);

      // (c) completeMultipartUpload returning 500 while racing closeSession sends 1 DELETE abort after settle.
      rs.deletes.length = 0;
      const g500 = rs.resetGates();
      rs.setCompleteStatus(500);
      const sCompErr = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const eCompErr = sessionsRef.get(sCompErr.sessionId)!;
      eCompErr.bridge.localPort = port;
      eCompErr.activeUploads.set('up-comp-500', {
        bucket: 'backups',
        key: 'c.bin',
      });
      const compErrOp = service.completeMultipartUpload(
        REALM_ID,
        sCompErr.sessionId,
        'backups',
        'c.bin',
        'up-comp-500',
        [{ partNumber: 1, etag: '"e1"' }],
        ADMIN_USER,
      );
      await g500.entered;
      const closeCompErr = service.closeSession(
        REALM_ID,
        sCompErr.sessionId,
        ADMIN_USER,
      );
      await new Promise((r) => setImmediate(r));
      expect(rs.deletes).toHaveLength(0);
      g500.release();
      await expect(compErrOp).rejects.toBeInstanceOf(BadGatewayException);
      await closeCompErr;
      expect(rs.deletes).toHaveLength(1);
    } finally {
      rs.releaseFirst();
      rs.server.closeAllConnections();
      await new Promise<void>((r) => rs.server.close(() => r()));
    }
  });

  it('truncates oversized error bodies in sendBuffered, preserves 4xx on oversized/truncated error bodies across GET/PUT/control, bounds abort concurrency, isolates teardown signing/logger failures, warns selectively, and gates sweepExpired', async () => {
    const actor = { subject: 'admin-sub', username: 'admin', sourceAddr: null };
    const sessionsRef = (
      service as unknown as {
        sessions: Map<
          string,
          {
            bridge: { localHost: string; localPort: number };
            activeUploads: Map<string, { bucket: string; key: string }>;
          }
        >;
      }
    ).sessions;

    // 1. Oversized HTTP 500 body is truncated to empty buffer in sendBuffered (preserving 502 "S3 error 500").
    const bigErrBuf = Buffer.alloc(16 * 1024 * 1024, 0xff);
    Buffer.from('<Error><Code>InternalError</Code></Error>').copy(bigErrBuf);
    const bigErrServer = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/xml');
      res.end(bigErrBuf);
    });
    await new Promise<void>((r) => bigErrServer.listen(0, '127.0.0.1', r));
    const parseErrSpy = jest.spyOn(dataS3Sigv4, 'parseS3ErrorBody');
    const origBufToString = Object.getOwnPropertyDescriptor(
      Buffer.prototype,
      'toString',
    )!.value as Buffer['toString'];
    let oversizedDecodeCalls = 0;
    const toStringSpy = jest
      .spyOn(Buffer.prototype, 'toString')
      .mockImplementation(function (this: Buffer, ...args: unknown[]) {
        if (this.length > dataS3Sigv4.MAX_S3_ERROR_XML_BYTES) {
          oversizedDecodeCalls += 1;
        }
        return origBufToString.call(
          this,
          ...(args as [BufferEncoding?, number?, number?]),
        ) as string;
      });
    try {
      const sBig = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      sessionsRef.get(sBig.sessionId)!.bridge.localPort = (
        bigErrServer.address() as AddressInfo
      ).port;
      const bigErr = await service
        .listBuckets(REALM_ID, sBig.sessionId, ADMIN_USER)
        .catch((e: unknown) => e);
      expect(bigErr).toMatchObject({ status: 502 });
      expect((bigErr as Error).message).toMatch(/S3 error 500/);
      expect(parseErrSpy).toHaveBeenCalledWith(Buffer.alloc(0));
      expect(oversizedDecodeCalls).toBe(0);
      await service.closeSession(REALM_ID, sBig.sessionId, ADMIN_USER);
    } finally {
      toStringSpy.mockRestore();
      parseErrSpy.mockRestore();
      bigErrServer.closeAllConnections();
      await new Promise<void>((r) => bigErrServer.close(() => r()));
    }

    // 1b. getObjectStream and putObjectStream preserve HTTP 403 when error body exceeds MAX_S3_ERROR_XML_BYTES.
    const big403Server = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/xml');
      res.end(Buffer.alloc(dataS3Sigv4.MAX_S3_ERROR_XML_BYTES + 1, 0x61));
    });
    await new Promise<void>((r) => big403Server.listen(0, '127.0.0.1', r));
    try {
      const s403 = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      sessionsRef.get(s403.sessionId)!.bridge.localPort = (
        big403Server.address() as AddressInfo
      ).port;
      const fakeRes = Object.assign(new PassThrough(), {
        headersSent: false,
        status: () => fakeRes,
        setHeader: () => fakeRes,
        removeHeader: () => undefined,
      }) as unknown as Response;
      await expect(
        service.getObjectStream(
          REALM_ID,
          s403.sessionId,
          'backups',
          'secret.bin',
          ADMIN_USER,
          fakeRes,
        ),
      ).rejects.toMatchObject({ status: 403 });
      const putReq = Object.assign(new PassThrough(), {
        headers: { 'content-type': 'application/octet-stream' },
        res: { headersSent: false, setHeader: () => undefined },
      }) as unknown as Request & PassThrough;
      const put403 = service.putObjectStream(
        REALM_ID,
        s403.sessionId,
        'backups',
        'secret.bin',
        ADMIN_USER,
        putReq,
      );
      putReq.write('chunk');
      await expect(put403).rejects.toMatchObject({ status: 403 });
      putReq.destroy();
      await service.closeSession(REALM_ID, s403.sessionId, ADMIN_USER);
    } finally {
      big403Server.closeAllConnections();
      await new Promise<void>((r) => big403Server.close(() => r()));
    }

    // 1c. Truncated HTTP 403 error body preserves 403 on both getObjectStream and sendBuffered.
    const trunc403Server = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/xml');
      res.setHeader('Content-Length', '100');
      res.flushHeaders();
      res.write('<Error><Co', () => {
        req.socket?.end();
      });
    });
    await new Promise<void>((r) => trunc403Server.listen(0, '127.0.0.1', r));
    try {
      const sTrunc = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      sessionsRef.get(sTrunc.sessionId)!.bridge.localPort = (
        trunc403Server.address() as AddressInfo
      ).port;
      const fakeRes = Object.assign(new PassThrough(), {
        headersSent: false,
        status: () => fakeRes,
        setHeader: () => fakeRes,
        removeHeader: () => undefined,
      }) as unknown as Response;
      await expect(
        service.getObjectStream(
          REALM_ID,
          sTrunc.sessionId,
          'backups',
          'secret.bin',
          ADMIN_USER,
          fakeRes,
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        service.listBuckets(REALM_ID, sTrunc.sessionId, ADMIN_USER),
      ).rejects.toMatchObject({ status: 403 });
      await service.closeSession(REALM_ID, sTrunc.sessionId, ADMIN_USER);
    } finally {
      trunc403Server.closeAllConnections();
      await new Promise<void>((r) => trunc403Server.close(() => r()));
    }

    // 1d. Stalled HTTP 403 error body hitting timeout preserves 403 on getObjectStream and sendBuffered.
    let releaseStall403!: () => void;
    const stall403Gate = new Promise<void>((r) => {
      releaseStall403 = r;
    });
    let wroteCount = 0;
    let bothWrote!: () => void;
    const bothWroteGate = new Promise<void>((r) => {
      bothWrote = r;
    });
    const stall403Server = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/xml');
      res.setHeader('Content-Length', '100');
      res.flushHeaders();
      res.write('<Error><Co', () => {
        wroteCount += 1;
        if (wroteCount === 2) bothWrote();
      });
      void stall403Gate.then(() => {
        res.destroy();
      });
    });
    await new Promise<void>((r) => stall403Server.listen(0, '127.0.0.1', r));
    const origHttpReqForStall = http.request;
    const capturedReqs: http.ClientRequest[] = [];
    const responsesReady: Promise<void>[] = [];
    const reqSpyStall = jest
      .spyOn(http, 'request')
      .mockImplementation((...args: Parameters<typeof http.request>) => {
        const r = origHttpReqForStall(...args);
        capturedReqs.push(r);
        responsesReady.push(
          new Promise<void>((res) =>
            r.once('response', () => setImmediate(res)),
          ),
        );
        return r;
      });
    try {
      const sStall = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      sessionsRef.get(sStall.sessionId)!.bridge.localPort = (
        stall403Server.address() as AddressInfo
      ).port;
      const fakeRes = Object.assign(new PassThrough(), {
        headersSent: false,
        status: () => fakeRes,
        setHeader: () => fakeRes,
        removeHeader: () => undefined,
      }) as unknown as Response;
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const getStall = service.getObjectStream(
          REALM_ID,
          sStall.sessionId,
          'backups',
          'secret.bin',
          ADMIN_USER,
          fakeRes,
        );
        const listStall = service.listBuckets(
          REALM_ID,
          sStall.sessionId,
          ADMIN_USER,
        );
        getStall.catch(() => undefined);
        listStall.catch(() => undefined);
        await Promise.all([bothWroteGate, ...responsesReady]);
        await jest.advanceTimersByTimeAsync(S3_CONTROL_TIMEOUT_MS + 50);
        for (const r of capturedReqs) r.emit('timeout');
        await expect(getStall).rejects.toMatchObject({ status: 403 });
        await expect(listStall).rejects.toMatchObject({ status: 403 });
      } finally {
        jest.useRealTimers();
      }
      await service.closeSession(REALM_ID, sStall.sessionId, ADMIN_USER);
    } finally {
      reqSpyStall.mockRestore();
      releaseStall403();
      stall403Server.closeAllConnections();
      await new Promise<void>((r) => stall403Server.close(() => r()));
    }

    // 2. teardownSession abort: 404 NoSuchUpload does not warn; 404 NoSuchKey does warn.
    let abortCode = 'NoSuchUpload';
    const abortCodeServer = http.createServer((req, res) => {
      req.resume();
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/xml');
      res.end(
        `<Error><Code>${abortCode}</Code><Message>detail</Message></Error>`,
      );
    });
    await new Promise<void>((r) => abortCodeServer.listen(0, '127.0.0.1', r));
    const warnSpy = jest.spyOn(Logger.prototype, 'warn');
    try {
      const port = (abortCodeServer.address() as AddressInfo).port;
      const sNoSuchUpload = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const e1 = sessionsRef.get(sNoSuchUpload.sessionId)!;
      e1.bridge.localPort = port;
      e1.activeUploads.set('up-gone-ok', { bucket: 'backups', key: 'g.bin' });
      await service.closeSession(REALM_ID, sNoSuchUpload.sessionId, ADMIN_USER);
      expect(warnSpy).not.toHaveBeenCalled();

      abortCode = 'NoSuchKey';
      const sNoSuchKey = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      const e2 = sessionsRef.get(sNoSuchKey.sessionId)!;
      e2.bridge.localPort = port;
      e2.activeUploads.set('up-gone-key', { bucket: 'backups', key: 'k.bin' });
      await service.closeSession(REALM_ID, sNoSuchKey.sessionId, ADMIN_USER);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('HTTP 404: NoSuchKey: detail'),
      );
      // 2b. Bound teardown DELETE abort concurrency to <= 4 concurrent requests and abort all 10 uploads.
      let activeDels = 0;
      let maxActiveDels = 0;
      const seenUploadIds = new Set<string>();
      const concServer = http.createServer((req, res) => {
        req.resume();
        const uid = new URL(
          req.url ?? '/',
          'http://127.0.0.1',
        ).searchParams.get('uploadId');
        if (uid) seenUploadIds.add(uid);
        activeDels += 1;
        if (activeDels > maxActiveDels) maxActiveDels = activeDels;
        setTimeout(() => {
          activeDels -= 1;
          res.statusCode = 204;
          res.end();
        }, 25);
      });
      await new Promise<void>((r) => concServer.listen(0, '127.0.0.1', r));
      try {
        const sConc = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );
        const eConc = sessionsRef.get(sConc.sessionId)!;
        eConc.bridge.localPort = (concServer.address() as AddressInfo).port;
        for (let i = 0; i < 10; i += 1) {
          eConc.activeUploads.set(`up-conc-${i}`, {
            bucket: 'backups',
            key: `k-${i}.bin`,
          });
        }
        await service.closeSession(REALM_ID, sConc.sessionId, ADMIN_USER);
        expect(maxActiveDels).toBeGreaterThan(0);
        expect(maxActiveDels).toBeLessThanOrEqual(4);
        expect(seenUploadIds.size).toBe(10);

        // 2c. Signing failure on one upload skips it, aborts the rest, zeroes secret, and closes bridge.
        seenUploadIds.clear();
        const closesBefore = bridgeCloses;
        const origSign = dataS3Sigv4.signS3Request;
        const signSpy = jest
          .spyOn(dataS3Sigv4, 'signS3Request')
          .mockImplementation((input) => {
            if (input.query?.uploadId === 'up-bad-sign') {
              throw new URIError('URI malformed');
            }
            return origSign(input);
          });
        try {
          const sBadSign = await service.createSession(
            REALM_ID,
            { nodeId: NODE_ID },
            ADMIN_USER,
            actor,
          );
          const eBad = (
            service as unknown as {
              sessions: Map<
                string,
                {
                  bridge: { localHost: string; localPort: number };
                  secretAccessKey: Buffer;
                  activeUploads: Map<string, { bucket: string; key: string }>;
                }
              >;
            }
          ).sessions.get(sBadSign.sessionId)!;
          eBad.bridge.localPort = (concServer.address() as AddressInfo).port;
          const secretRef = eBad.secretAccessKey;
          eBad.activeUploads.set('up-bad-sign', {
            bucket: 'backups',
            key: 'bad.bin',
          });
          eBad.activeUploads.set('up-good-sign', {
            bucket: 'backups',
            key: 'good.bin',
          });
          await service.closeSession(REALM_ID, sBadSign.sessionId, ADMIN_USER);
          expect(seenUploadIds).toEqual(new Set(['up-good-sign']));
          expect(secretRef.every((b) => b === 0)).toBe(true);
          expect(bridgeCloses).toBe(closesBefore + 1);
          expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining(
              'Skipping teardown abort for upload up-bad-sign',
            ),
          );

          // 2d. Synchronous logger failure during !waitInflight dispatchAbortsAndZero still closes bridge and zeroes secret.
          const closesBeforeLogThrow = bridgeCloses;
          const sLogThrow = await service.createSession(
            REALM_ID,
            { nodeId: NODE_ID },
            ADMIN_USER,
            actor,
          );
          const eLog = (
            service as unknown as {
              sessions: Map<
                string,
                {
                  bridge: { localHost: string; localPort: number };
                  secretAccessKey: Buffer;
                  activeUploads: Map<string, { bucket: string; key: string }>;
                }
              >;
            }
          ).sessions.get(sLogThrow.sessionId)!;
          eLog.bridge.localPort = (concServer.address() as AddressInfo).port;
          const logSecretRef = eLog.secretAccessKey;
          eLog.activeUploads.set('up-bad-sign', {
            bucket: 'backups',
            key: 'bad.bin',
          });
          warnSpy.mockImplementationOnce(() => {
            throw new Error('logger boom');
          });
          await expect(
            service.closeSession(REALM_ID, sLogThrow.sessionId, ADMIN_USER),
          ).rejects.toThrow('logger boom');
          expect(logSecretRef.every((b) => b === 0)).toBe(true);
          expect(bridgeCloses).toBe(closesBeforeLogThrow + 1);
        } finally {
          signSpy.mockRestore();
        }
      } finally {
        concServer.closeAllConnections();
        await new Promise<void>((r) => concServer.close(() => r()));
      }
    } finally {
      warnSpy.mockRestore();
      abortCodeServer.closeAllConnections();
      await new Promise<void>((r) => abortCodeServer.close(() => r()));
    }

    // 3. createSession calls sweepExpired non-blocking when < MAX_S3_SESSIONS, blocking when >= MAX_S3_SESSIONS.
    let releaseSweep!: () => void;
    const sweepGate = new Promise<number>((r) => {
      releaseSweep = () => r(0);
    });
    const sweepSpy = jest
      .spyOn(service, 'sweepExpired')
      .mockReturnValue(sweepGate);
    try {
      const opened: string[] = [];
      // First session (< MAX_S3_SESSIONS) resolves without waiting for sweepGate.
      const s1 = await service.createSession(
        REALM_ID,
        { nodeId: NODE_ID },
        ADMIN_USER,
        actor,
      );
      opened.push(s1.sessionId);
      while (opened.length < MAX_S3_SESSIONS) {
        const s = await service.createSession(
          REALM_ID,
          { nodeId: NODE_ID },
          ADMIN_USER,
          actor,
        );
        opened.push(s.sessionId);
      }
      expect(sweepSpy).toHaveBeenCalledTimes(MAX_S3_SESSIONS);

      // Next session (>= MAX_S3_SESSIONS) waits for sweepExpired to resolve before completing.
      let fullSettled = false;
      const fullOpen = service
        .createSession(REALM_ID, { nodeId: NODE_ID }, ADMIN_USER, actor)
        .finally(() => {
          fullSettled = true;
        });
      fullOpen.catch(() => undefined);
      await new Promise((r) => setImmediate(r));
      expect(sweepSpy).toHaveBeenCalledTimes(MAX_S3_SESSIONS + 1);
      expect(fullSettled).toBe(false);
      releaseSweep();
      await expect(fullOpen).rejects.toMatchObject({ status: 503 });
      for (const sid of opened) {
        await service.closeSession(REALM_ID, sid, ADMIN_USER);
      }
    } finally {
      releaseSweep();
      sweepSpy.mockRestore();
    }
  });
});

describe('waitForBridgeTarget', () => {
  it('retries through NOT_FOUND / unknown peer until target appears and connectPeer succeeds', async () => {
    let t = 1_000;
    const sleeps: number[] = [];
    let listCalls = 0;
    let connectCalls = 0;
    const ready = await waitForBridgeTarget(
      {
        listPeers: () => {
          listCalls += 1;
          return Promise.resolve({
            peers: listCalls >= 3 ? [{ id: ANCHOR_ID }] : [],
          });
        },
        connectPeer: () => {
          connectCalls += 1;
          if (connectCalls === 1) {
            return Promise.reject(
              Object.assign(new Error('5 NOT_FOUND: unknown peer'), {
                code: 5,
              }),
            );
          }
          return Promise.resolve({ direct: true });
        },
      },
      ANCHOR_ID,
      {
        timeoutMs: 5_000,
        now: () => t,
        sleep: (ms) => {
          sleeps.push(ms);
          t += ms;
          return Promise.resolve();
        },
      },
    );
    expect(ready).toBe(true);
    expect(listCalls).toBe(3);
    expect(connectCalls).toBe(2);
    expect(sleeps).toEqual([150, 300]);
  });

  it('aborts immediately on permanent gRPC errors without sleeping', async () => {
    const warn = jest.fn();
    const sleep = jest.fn(() => Promise.resolve());
    const ready = await waitForBridgeTarget(
      {
        listPeers: () => Promise.resolve({ peers: [{ id: ANCHOR_ID }] }),
        connectPeer: () =>
          Promise.reject(
            Object.assign(new Error('7 PERMISSION_DENIED'), { code: 7 }),
          ),
      },
      ANCHOR_ID,
      {
        timeoutMs: 5_000,
        sleep,
        logger: { debug: jest.fn(), warn },
      },
    );
    expect(ready).toBe(false);
    expect(sleep).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns false and logs a warning when target never becomes ready before timeout', async () => {
    let t = 0;
    const warn = jest.fn();
    const sleeps: number[] = [];
    const ready = await waitForBridgeTarget(
      {
        listPeers: () => Promise.resolve({ peers: [] }),
        connectPeer: () =>
          Promise.reject(
            Object.assign(new Error('5 NOT_FOUND: unknown peer'), { code: 5 }),
          ),
      },
      ANCHOR_ID,
      {
        timeoutMs: 1_000,
        now: () => t,
        sleep: (ms) => {
          sleeps.push(ms);
          t += ms;
          return Promise.resolve();
        },
        logger: { debug: jest.fn(), warn },
      },
    );
    expect(ready).toBe(false);
    expect(sleeps).toEqual([150, 300, 500, 50]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('was not ready within 1000ms'),
    );
  });

  it('falls back to connectPeer when listPeers fails', async () => {
    let t = 0;
    let connectCalls = 0;
    const ready = await waitForBridgeTarget(
      {
        listPeers: () => Promise.reject(new Error('12 UNIMPLEMENTED')),
        connectPeer: () => {
          connectCalls += 1;
          if (connectCalls < 2) {
            return Promise.reject(
              Object.assign(new Error('14 UNAVAILABLE'), { code: 14 }),
            );
          }
          return Promise.resolve({ direct: false });
        },
      },
      ANCHOR_ID,
      {
        timeoutMs: 2_000,
        now: () => t,
        sleep: (ms) => {
          t += ms;
          return Promise.resolve();
        },
      },
    );
    expect(ready).toBe(true);
    expect(connectCalls).toBe(2);
  });

  it('aborts immediately on FAILED_PRECONDITION and on AbortSignal cancellation', async () => {
    const sleep = jest.fn(() => Promise.resolve());
    const warn = jest.fn();
    const fp = await waitForBridgeTarget(
      {
        listPeers: () => Promise.resolve({ peers: [{ id: ANCHOR_ID }] }),
        connectPeer: () =>
          Promise.reject(
            Object.assign(
              new Error('9 FAILED_PRECONDITION: no anchor is running'),
              { code: 9 },
            ),
          ),
      },
      ANCHOR_ID,
      { timeoutMs: 5_000, sleep, logger: { debug: jest.fn(), warn } },
    );
    expect(fp).toBe(false);
    expect(sleep).not.toHaveBeenCalled();

    const ac = new AbortController();
    ac.abort();
    const listPeers = jest.fn(() => Promise.resolve({ peers: [] }));
    const aborted = await waitForBridgeTarget(
      {
        listPeers,
        connectPeer: () => Promise.resolve({ direct: true }),
      },
      ANCHOR_ID,
      { timeoutMs: 5_000, signal: ac.signal },
    );
    expect(aborted).toBe(false);
    expect(listPeers).not.toHaveBeenCalled();

    // Mid-sleep AbortSignal cancels default sleepAbortable immediately without waiting 5s.
    const midAc = new AbortController();
    const started = Date.now();
    const midList = jest.fn(() => Promise.resolve({ peers: [] }));
    const midTimer = realSetTimeout(() => midAc.abort(), 30);
    try {
      const midAborted = await waitForBridgeTarget(
        {
          listPeers: midList,
          connectPeer: () =>
            Promise.reject(
              Object.assign(new Error('5 NOT_FOUND: unknown peer'), {
                code: 5,
              }),
            ),
        },
        ANCHOR_ID,
        {
          timeoutMs: 10_000,
          delaysMs: [5_000],
          signal: midAc.signal,
        },
      );
      expect(midAborted).toBe(false);
      expect(Date.now() - started).toBeLessThan(1_000);
    } finally {
      realClearTimeout(midTimer);
    }
  });
});
