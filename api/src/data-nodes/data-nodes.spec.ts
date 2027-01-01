import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  DENY_USER_ONLY_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../auth/decorators';
import type { Actor } from '../common/actor';
import { sealedAt } from '../crypto/seal';
import type { Database } from '../database/database.module';
import {
  controlEvents,
  idpConnectors,
  idpPolicyMappings,
  nodes,
  realmPolicies,
  type RealmPolicyRow,
} from '../database/schema';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { PrometheusClient } from '../observability/prometheus.client';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import {
  AllRealmsDataController,
  DataNodesController,
} from './data-nodes.controller';
import { DATA_AUDIT_OPS, type DataAclSpec } from './data-nodes.dto';
import {
  DATA_NODE_FRESH_MS,
  DataNodesService,
  evaluateDataAccess,
} from './data-nodes.service';

const REALM_ID = '22222222-2222-4222-8222-222222222222';
const PEER = `anchor${'a'.repeat(51)}q`;
const OTHER = `anchor${'b'.repeat(51)}q`;
const ACTOR: Actor = { subject: 'u1', username: 'alice', sourceAddr: null };

describe('evaluateDataAccess (mirrors anchor EvaluateAccess)', () => {
  const acl: DataAclSpec = {
    id: 'acl-backups',
    bucket: 'backups',
    defaultDeny: true,
    rules: [
      {
        id: 'allow-get',
        action: 'allow',
        peerKind: 'id',
        peerId: PEER,
        keyPrefix: 'daily/',
        ops: ['get', 'list'],
        priority: 10,
      },
      {
        id: 'deny-tie',
        action: 'deny',
        peerKind: 'any',
        keyPrefix: 'daily/locked/',
        ops: ['get'],
        priority: 10,
      },
      {
        id: 'allow-taint',
        action: 'allow',
        peerKind: 'taint',
        taint: 'ops',
        keyPrefix: '',
        ops: ['put'],
        priority: 5,
      },
    ],
    residencyTaints: [],
    residencyRealms: [],
    canaryBucket: false,
    canaryPrefixes: ['canary/'],
    requireJitDekWrap: true,
    opsPerSec: 250,
    maxConcurrentStreams: 16,
  };

  it('denies quarantined callers first while still flagging canary hits', () => {
    const res = evaluateDataAccess({
      callerAnchorId: PEER,
      callerRealmPath: [],
      callerTaints: [],
      callerQuarantined: true,
      callerJitGrantIds: ['jit-1'],
      bucket: 'backups',
      key: 'canary/keys.txt',
      op: 'get',
      acls: [acl],
      freezes: [],
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('quarantined');
    expect(res.canaryHit).toBe(true);
    expect(res.requireJitDekWrap).toBe(true);
  });

  it('enforces WORM freeze writes and suspect decoy redirects on reads', () => {
    const future = new Date(Date.now() + 3600_000);
    const writeBlocked = evaluateDataAccess({
      callerAnchorId: PEER,
      callerRealmPath: [],
      callerTaints: ['ops'],
      callerQuarantined: false,
      callerJitGrantIds: [],
      bucket: 'backups',
      key: 'daily/a.snap',
      op: 'put',
      acls: [acl],
      freezes: [
        {
          policy: {
            id: 'frz-1',
            bucket: 'backups',
            suspect: '',
            reason: 'worm',
            decoyBucket: '',
          },
          notAfter: null,
        },
      ],
    });
    expect(writeBlocked).toMatchObject({
      allowed: false,
      reason: 'data_freeze',
      ruleId: 'frz-1',
    });

    const redirected = evaluateDataAccess({
      callerAnchorId: PEER,
      callerRealmPath: [],
      callerTaints: [],
      callerQuarantined: false,
      callerJitGrantIds: [],
      bucket: 'backups',
      key: 'daily/a.snap',
      op: 'get',
      acls: [acl],
      freezes: [
        {
          policy: {
            id: 'frz-d',
            bucket: 'backups',
            suspect: PEER,
            reason: 'exfil',
            decoyBucket: 'decoy-backups',
          },
          notAfter: future,
        },
      ],
    });
    expect(redirected).toMatchObject({
      allowed: true,
      reason: 'decoy_redirect',
      redirectBucket: 'decoy-backups',
      ruleId: 'frz-d',
    });
  });

  it('breaks priority ties in favor of deny and falls back to JIT grant on default_deny', () => {
    const tie = evaluateDataAccess({
      callerAnchorId: PEER,
      callerRealmPath: [],
      callerTaints: [],
      callerQuarantined: false,
      callerJitGrantIds: [],
      bucket: 'backups',
      key: 'daily/locked/file',
      op: 'get',
      acls: [acl],
      freezes: [],
    });
    expect(tie).toMatchObject({
      allowed: false,
      reason: 'acl_denied',
      ruleId: 'deny-tie',
    });

    const jit = evaluateDataAccess({
      callerAnchorId: OTHER,
      callerRealmPath: [],
      callerTaints: [],
      callerQuarantined: false,
      callerJitGrantIds: ['jit-breakglass'],
      bucket: 'backups',
      key: 'other/file',
      op: 'get',
      acls: [acl],
      freezes: [],
    });
    expect(jit).toMatchObject({
      allowed: true,
      reason: 'jit_grant',
      grantId: 'jit-breakglass',
    });

    const denied = evaluateDataAccess({
      callerAnchorId: OTHER,
      callerRealmPath: [],
      callerTaints: [],
      callerQuarantined: false,
      callerJitGrantIds: [],
      bucket: 'backups',
      key: 'other/file',
      op: 'get',
      acls: [acl],
      freezes: [],
    });
    expect(denied).toMatchObject({
      allowed: false,
      reason: 'default_deny',
      ruleId: 'acl-backups',
    });
  });
});

describe('DataNodesService freeze RBAC and TTL rules', () => {
  const events = {
    record: jest.fn().mockResolvedValue(undefined),
  } as unknown as ControlEventsService;
  const adminNodes = {
    consoleActs: false,
    adminNodeFor: () => undefined,
    withPower: jest.fn().mockResolvedValue(1),
  } as unknown as AdminNodeService;
  const prometheus = { configured: () => false } as unknown as PrometheusClient;

  function makeService(existingRow: unknown = null) {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve(existingRow ? [existingRow] : []),
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          returning: () =>
            Promise.resolve([
              {
                id: '33333333-3333-4333-8333-333333333333',
                ...vals,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve(existingRow ? [existingRow] : []),
          }),
        }),
      }),
    } as unknown as Database;
    return new DataNodesService(
      db,
      adminNodes,
      events,
      prometheus,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
  }

  it('refuses decoyBucket without node-control:write on create and delete', async () => {
    const svc = makeService();
    await expect(
      svc.createFreeze(
        REALM_ID,
        {
          bucket: 'backups',
          suspect: PEER,
          decoyBucket: 'decoy-backups',
          notAfter: new Date(Date.now() + 3600_000).toISOString(),
        },
        ACTOR,
        { canDecoy: false, requireBoundedTtl: false },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const svcWithDecoy = makeService({
      id: '33333333-3333-4333-8333-333333333333',
      realmId: REALM_ID,
      kind: 'data-freeze',
      targetKey: 'backups',
      targetSecondary: PEER,
      spec: {
        id: 'f1',
        bucket: 'backups',
        suspect: PEER,
        reason: '',
        decoyBucket: 'decoy-backups',
      },
      status: 'active',
      notAfter: new Date(Date.now() + 3600_000),
    });
    await expect(
      svcWithDecoy.deleteFreeze(
        REALM_ID,
        '33333333-3333-4333-8333-333333333333',
        ACTOR,
        false,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows indefinite whole-bucket WORM hold for humans, refuses it for suspects and service accounts', async () => {
    const svc = makeService();
    const worm = await svc.createFreeze(
      REALM_ID,
      { bucket: 'backups', reason: 'legal hold', notAfter: null },
      ACTOR,
      { canDecoy: false, requireBoundedTtl: false },
    );
    expect(worm.notAfter).toBeNull();
    expect(worm.bucket).toBe('backups');

    await expect(
      svc.createFreeze(REALM_ID, { bucket: 'backups', notAfter: null }, ACTOR, {
        canDecoy: false,
        requireBoundedTtl: true,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createFreeze(
        REALM_ID,
        { bucket: 'backups', suspect: PEER, notAfter: null },
        ACTOR,
        { canDecoy: true, requireBoundedTtl: false },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('scopes simulateAccess taint check to the effective ACL for the target bucket', async () => {
    const rows = [
      {
        kind: 'data-acl',
        targetKey: 'restricted',
        status: 'active',
        notAfter: null,
        spec: {
          id: 'acl-r',
          bucket: 'restricted',
          defaultDeny: true,
          rules: [],
          residencyTaints: ['secret-zone'],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
      },
      {
        kind: 'data-acl',
        targetKey: 'public-data',
        status: 'active',
        notAfter: null,
        spec: {
          id: 'acl-p',
          bucket: 'public-data',
          defaultDeny: false,
          rules: [],
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
      },
    ];
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve(rows),
        }),
      }),
    } as unknown as Database;
    const svc = new DataNodesService(
      db,
      adminNodes,
      events,
      prometheus,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    const ok = await svc.simulateAccess(
      REALM_ID,
      { bucket: 'public-data', callerAnchorId: PEER, op: 'get' },
      false,
    );
    expect(ok.allowed).toBe(true);

    await expect(
      svc.simulateAccess(
        REALM_ID,
        { bucket: 'restricted', callerAnchorId: PEER, op: 'get' },
        false,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects notAfter past MAX_WIRE_TIME_MS on createAcl, updateAcl, and createFreeze and rejects backwards queryAudit periods', async () => {
    const beyondWire = '2200-01-01T00:00:00.000Z';
    const existingAcl = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId: REALM_ID,
      kind: 'data-acl',
      targetKey: 'backups',
      targetSecondary: '',
      name: 'backups ACL',
      status: 'active',
      notAfter: null,
      updatedAt: new Date(),
      spec: {
        id: 'acl-b',
        bucket: 'backups',
        defaultDeny: true,
        rules: [],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
    };
    const svc = makeService(existingAcl);

    await expect(
      svc.createAcl(
        REALM_ID,
        {
          name: 'Too far ACL',
          notAfter: beyondWire,
          spec: {
            id: 'acl-far',
            bucket: 'backups',
            defaultDeny: false,
            rules: [],
            residencyTaints: [],
            residencyRealms: [],
            canaryBucket: false,
            canaryPrefixes: [],
            requireJitDekWrap: false,
            opsPerSec: 0,
            maxConcurrentStreams: 0,
          },
        },
        ACTOR,
        true,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.updateAcl(
        REALM_ID,
        existingAcl.id,
        { notAfter: beyondWire },
        ACTOR,
        true,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createFreeze(
        REALM_ID,
        { bucket: 'backups', notAfter: beyondWire },
        ACTOR,
        { canDecoy: false, requireBoundedTtl: false },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.queryAudit(
        [REALM_ID],
        {
          from: '2026-12-27T12:00:00.000Z',
          to: '2026-12-27T11:00:00.000Z',
        },
        null,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.queryAudit(
        [REALM_ID],
        {
          from: '2026-12-27T12:00:00.000Z',
          to: '2026-12-27T12:00:00.000Z',
        },
        null,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces expectedUpdatedAt in deleteAcl (zero wire delete on mismatch, deletes on match)', async () => {
    const t0 = new Date('2026-12-27T10:00:00.000Z');
    const tStale = new Date('2026-12-27T09:00:00.000Z');
    const aclRow = {
      id: '33333333-3333-4333-8333-333333333333',
      realmId: REALM_ID,
      kind: 'data-acl',
      name: 'Backups ACL',
      targetKey: 'backups',
      targetSecondary: '',
      targetNodeId: null,
      spec: {
        id: 'acl-backups',
        bucket: 'backups',
        defaultDeny: false,
        rules: [],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      status: 'active',
      notAfter: null,
      publishedAt: t0,
      reached: 2,
      sourceIdpRuleId: null,
      createdBySubject: ACTOR.subject,
      createdByUsername: ACTOR.username,
      createdAt: t0,
      updatedBySubject: ACTOR.subject,
      updatedByUsername: ACTOR.username,
      updatedAt: t0,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const deleteDataAcl = jest.fn().mockResolvedValue({ reached: 2 });
    const adminNodes = {
      withPower: jest.fn(
        (
          _realmId: string,
          _power: string,
          fn: (client: { deleteDataAcl: typeof deleteDataAcl }) => unknown,
        ) => fn({ deleteDataAcl }),
      ),
    } as unknown as AdminNodeService;
    const events = {
      record: jest.fn(() => Promise.resolve()),
    } as unknown as ControlEventsService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([{ ...aclRow }]),
          }),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              Object.assign(aclRow, patch);
              return Promise.resolve([{ ...aclRow }]);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      adminNodes,
      events,
      {} as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    // Mismatched expectedUpdatedAt -> ConflictException with zero wire delete.
    await expect(
      svc.deleteAcl(REALM_ID, aclRow.id, ACTOR, tStale),
    ).rejects.toThrow(
      new ConflictException(
        'Data ACL changed concurrently; please reload and retry.',
      ),
    );
    expect(deleteDataAcl).not.toHaveBeenCalled();
    expect(aclRow.status).toBe('active');

    // Matching expectedUpdatedAt -> deletes on wire and marks row deleted.
    await expect(
      svc.deleteAcl(REALM_ID, aclRow.id, ACTOR, t0),
    ).resolves.toEqual({ id: aclRow.id, status: 'deleted', reached: 2 });
    expect(deleteDataAcl).toHaveBeenCalledTimes(1);
    expect(deleteDataAcl).toHaveBeenCalledWith('backups', expect.any(Number));
    expect(aclRow.status).toBe('deleted');
  });

  it('reconciles wire via publishDataAcl and throws ConflictException when deleteAcl loses post-wire CAS', async () => {
    const t0 = new Date('2026-12-27T12:00:00.000Z');
    const tConcurrent = new Date('2026-12-27T12:05:00.000Z');
    const aclRow = {
      id: '33333333-3333-4333-8333-333333333334',
      realmId: REALM_ID,
      kind: 'data-acl' as const,
      name: 'backups-acl',
      targetNodeId: null,
      targetKey: 'backups',
      targetSecondary: '',
      spec: {
        id: 'acl-backups',
        bucket: 'backups',
        defaultDeny: true,
        rules: [],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      status: 'active',
      notAfter: null,
      publishedAt: t0,
      reached: 2,
      sourceIdpRuleId: null,
      createdBySubject: ACTOR.subject,
      createdByUsername: ACTOR.username,
      createdAt: t0,
      updatedBySubject: ACTOR.subject,
      updatedByUsername: ACTOR.username,
      updatedAt: t0,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const deleteDataAcl = jest.fn(() => {
      // Concurrent writer bumps updatedAt while wire delete is in flight.
      aclRow.updatedAt = tConcurrent;
      return Promise.resolve({ reached: 2 });
    });
    const publishDataAcl = jest.fn().mockResolvedValue({ reached: 2 });
    const adminNodes = {
      withPower: jest.fn(
        (
          _realmId: string,
          _power: string,
          fn: (client: {
            deleteDataAcl: typeof deleteDataAcl;
            publishDataAcl: typeof publishDataAcl;
          }) => unknown,
        ) => fn({ deleteDataAcl, publishDataAcl }),
      ),
    } as unknown as AdminNodeService;
    const events = {
      record: jest.fn(() => Promise.resolve()),
    } as unknown as ControlEventsService;
    const dialect = new PgDialect();
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([{ ...aclRow }]),
          }),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: (whereExpr: SQL) => ({
            returning: () => {
              const rendered = dialect.sqlToQuery(whereExpr);
              expect(rendered.sql).toContain('"realm_policies"."updated_at" =');
              const expectedTs = rendered.params[2];
              const expectedIso =
                expectedTs instanceof Date
                  ? expectedTs.toISOString()
                  : String(expectedTs);
              if (aclRow.updatedAt.toISOString() !== expectedIso) {
                return Promise.resolve([]);
              }
              Object.assign(aclRow, patch);
              return Promise.resolve([{ ...aclRow }]);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      adminNodes,
      events,
      {} as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    await expect(svc.deleteAcl(REALM_ID, aclRow.id, ACTOR, t0)).rejects.toThrow(
      new ConflictException(
        'Data ACL changed concurrently; please refresh and retry.',
      ),
    );
    expect(deleteDataAcl).toHaveBeenCalledTimes(1);
    expect(publishDataAcl).toHaveBeenCalledTimes(1);
    expect(aclRow.status).toBe('active');
    expect(aclRow.updatedAt).toEqual(tConcurrent);
  });
});

describe('DataNodesService clusterHealth capacity metrics and audit ops', () => {
  it('queries maxBytes, availableBytes, diskFreeBytes, and diskTotalBytes from Prometheus', async () => {
    const NODE_ID = '44444444-4444-4444-8444-444444444444';
    const values: Record<string, number> = {
      anchor_data_max_bytes: 100_000,
      anchor_data_stored_bytes: 25_000,
      anchor_data_available_bytes: 75_000,
      anchor_data_disk_free_bytes: 500_000,
      anchor_data_disk_total_bytes: 1_000_000,
    };
    const instant = jest.fn((expr: string) => {
      if (expr.includes('timestamp(')) {
        return Promise.resolve([]);
      }
      return Promise.resolve(
        Object.entries(values).map(([name, value]) => ({
          labels: { __name__: name, guardian_node: NODE_ID },
          value,
        })),
      );
    });
    let selectCall = 0;
    const db = {
      select: () => ({
        from: () => ({
          limit: () => Promise.resolve([]),
          where: () => {
            selectCall += 1;
            if (selectCall === 1) {
              return {
                orderBy: () =>
                  Promise.resolve([
                    {
                      id: NODE_ID,
                      realmId: REALM_ID,
                      name: 'storage-1',
                      anchorId: PEER,
                      role: 'member',
                      dataNode: true,
                      dataZone: 'eu-west',
                      dataS3Endpoint: 'http://127.0.0.1:9000',
                      dataMaxSize: null,
                      address: null,
                      dataS3AccessKeyId: null,
                      status: 'active',
                    },
                  ]),
              };
            }
            if (selectCall === 4) {
              return { groupBy: () => Promise.resolve([]) };
            }
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as Database;
    const prometheus = {
      configured: () => true,
      instant,
    } as unknown as PrometheusClient;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      prometheus,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    const health = await svc.clusterHealth([REALM_ID]);
    expect(health.prometheus).toBe('ok');
    expect(health.metrics).toMatchObject({
      maxBytes: 100_000,
      storedBytes: 25_000,
      availableBytes: 75_000,
      diskFreeBytes: 500_000,
      diskTotalBytes: 1_000_000,
    });
  });

  it('includes DELETE_BUCKET and HEAD_BUCKET in DATA_AUDIT_OPS', () => {
    expect(DATA_AUDIT_OPS).toEqual(
      expect.arrayContaining(['DELETE_BUCKET', 'HEAD_BUCKET']),
    );
  });
});

describe('DataNodesService S3 credentials and cluster node view (Limit 3 controls)', () => {
  const NODE_ID = '44444444-4444-4444-8444-444444444444';
  const ACCESS_KEY = 'AKIA_STORAGE_01';
  const SECRET_KEY = 'S3cr3t!KeyWithEnoughEntropy12345';

  it('seals S3 secret with sealedAt(nodes.dataS3SecretSealed, anchorId), audits accessKeyId only, and clears both columns', async () => {
    const sealer = testSealer();
    const row: Record<string, unknown> = {
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'storage-1',
      anchorId: PEER,
      role: 'member',
      dataNode: true,
      dataZone: 'eu-west',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '100GiB',
      address: '10.9.0.5',
      dataS3AccessKeyId: null,
      dataS3SecretSealed: null,
      status: 'active',
    };
    const recorded: Array<Record<string, unknown>> = [];
    const events = {
      record: jest.fn((e: Record<string, unknown>) => {
        recorded.push(e);
        return Promise.resolve();
      }),
    } as unknown as ControlEventsService;
    const db = {
      transaction: (fn: (tx: unknown) => unknown) =>
        fn({
          select: () => ({
            from: () => ({
              where: () => ({
                limit: () => ({
                  for: () => Promise.resolve([{ ...row }]),
                }),
              }),
            }),
          }),
          update: () => ({
            set: (patch: Record<string, unknown>) => ({
              where: () => {
                Object.assign(row, patch);
                return Promise.resolve();
              },
            }),
          }),
          insert: (table: unknown) => ({
            values: (vals: Record<string, unknown>) => {
              if (table === controlEvents) recorded.push(vals);
              return Promise.resolve();
            },
          }),
        }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      events,
      { configured: () => false } as unknown as PrometheusClient,
      sealer,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    const saved = await svc.saveS3Credentials(
      REALM_ID,
      NODE_ID,
      { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
      ACTOR,
    );
    expect(saved).toMatchObject({
      hasSavedS3Credentials: true,
      dataS3AccessKeyId: ACCESS_KEY,
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET_KEY);
    expect('dataS3SecretSealed' in saved).toBe(false);

    // Real SealService round-trip proves AAD is bound to nodes.data_s3_secret_sealed/<anchorId>.
    const sealed = row.dataS3SecretSealed as Parameters<typeof sealer.open>[0];
    expect(
      sealer
        .open(sealed, sealedAt(nodes.dataS3SecretSealed, PEER))
        .toString('utf8'),
    ).toBe(SECRET_KEY);
    expect(() =>
      sealer.open(sealed, sealedAt(nodes.dataS3SecretSealed, OTHER)),
    ).toThrow();

    expect(recorded[0]).toMatchObject({
      action: 'data-s3-credentials-saved',
      outcome: 'done',
      nodeId: NODE_ID,
      details: { accessKeyId: ACCESS_KEY },
    });
    expect(JSON.stringify(recorded[0])).not.toContain(SECRET_KEY);

    const cleared = await svc.clearS3Credentials(REALM_ID, NODE_ID, ACTOR);
    expect(cleared).toMatchObject({
      hasSavedS3Credentials: false,
      dataS3AccessKeyId: null,
    });
    expect(row.dataS3AccessKeyId).toBeNull();
    expect(row.dataS3SecretSealed).toBeNull();
    expect(recorded[1]).toMatchObject({
      action: 'data-s3-credentials-cleared',
      outcome: 'done',
      nodeId: NODE_ID,
    });
  });

  it('allows clearS3Credentials on a revoked dataNode while keeping saveS3Credentials 409 and non-dataNode 409', async () => {
    const sealer = testSealer();
    const row: Record<string, unknown> = {
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'storage-revoked',
      anchorId: PEER,
      role: 'member',
      dataNode: true,
      dataZone: 'eu-west',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '100GiB',
      address: '10.9.0.5',
      dataS3AccessKeyId: ACCESS_KEY,
      dataS3SecretSealed: sealer.seal(
        Buffer.from(SECRET_KEY, 'utf8'),
        sealedAt(nodes.dataS3SecretSealed, PEER),
      ),
      status: 'revoked',
    };
    const txEvents: Array<Record<string, unknown>> = [];
    const makeTxDb = (target: Record<string, unknown>, failInsert = false) =>
      ({
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          const snapshot = { ...target };
          try {
            return await fn({
              select: () => ({
                from: () => ({
                  where: () => ({
                    limit: () => ({
                      for: () => Promise.resolve([{ ...target }]),
                    }),
                  }),
                }),
              }),
              update: () => ({
                set: (patch: Record<string, unknown>) => ({
                  where: () => {
                    Object.assign(target, patch);
                    return Promise.resolve();
                  },
                }),
              }),
              insert: (table: unknown) => ({
                values: (vals: Record<string, unknown>) => {
                  if (failInsert && table === controlEvents) {
                    return Promise.reject(new Error('audit write failed'));
                  }
                  if (table === controlEvents) txEvents.push(vals);
                  return Promise.resolve();
                },
              }),
            });
          } catch (err) {
            Object.assign(target, snapshot);
            throw err;
          }
        },
      }) as unknown as Database;

    const svc = new DataNodesService(
      makeTxDb(row),
      {} as AdminNodeService,
      { record: jest.fn() } as unknown as ControlEventsService,
      { configured: () => false } as unknown as PrometheusClient,
      sealer,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    await expect(
      svc.saveS3Credentials(
        REALM_ID,
        NODE_ID,
        { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      // Successful save logs AU-2 line with accessKeyId and never secretAccessKey.
      const activeRow: Record<string, unknown> = {
        ...row,
        status: 'active',
        dataS3AccessKeyId: null,
        dataS3SecretSealed: null,
      };
      const activeSvc = new DataNodesService(
        makeTxDb(activeRow),
        {} as AdminNodeService,
        { record: jest.fn() } as unknown as ControlEventsService,
        { configured: () => false } as unknown as PrometheusClient,
        sealer,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );
      await activeSvc.saveS3Credentials(
        REALM_ID,
        NODE_ID,
        { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
        ACTOR,
      );
      expect(logSpy).toHaveBeenCalledTimes(1);
      const saveLine = String(logSpy.mock.calls[0][0]);
      expect(saveLine).toContain('Control data-s3-credentials-saved done:');
      expect(saveLine).toContain(ACCESS_KEY);
      expect(saveLine).not.toContain(SECRET_KEY);

      logSpy.mockClear();

      // Successful clear logs AU-2 line.
      const cleared = await svc.clearS3Credentials(REALM_ID, NODE_ID, ACTOR);
      expect(cleared).toEqual({
        nodeId: NODE_ID,
        dataS3AccessKeyId: null,
        hasSavedS3Credentials: false,
      });
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(String(logSpy.mock.calls[0][0])).toContain(
        'Control data-s3-credentials-cleared done:',
      );
      expect(row.dataS3AccessKeyId).toBeNull();
      expect(row.dataS3SecretSealed).toBeNull();
      expect(txEvents).toHaveLength(2);
      expect(txEvents[1]).toMatchObject({
        action: 'data-s3-credentials-cleared',
        outcome: 'done',
        realmId: REALM_ID,
        nodeId: NODE_ID,
      });

      logSpy.mockClear();

      const nonDataRow: Record<string, unknown> = {
        ...row,
        dataNode: false,
        status: 'active',
      };
      const nonDataSvc = new DataNodesService(
        makeTxDb(nonDataRow),
        {} as AdminNodeService,
        { record: jest.fn() } as unknown as ControlEventsService,
        { configured: () => false } as unknown as PrometheusClient,
        sealer,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );
      await expect(
        nonDataSvc.clearS3Credentials(REALM_ID, NODE_ID, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);

      // Audit insert failure rolls back the node update atomically and logs nothing.
      const rollbackRow: Record<string, unknown> = {
        ...row,
        status: 'active',
        dataS3AccessKeyId: null,
        dataS3SecretSealed: null,
      };
      const failingSvc = new DataNodesService(
        makeTxDb(rollbackRow, true),
        {} as AdminNodeService,
        { record: jest.fn() } as unknown as ControlEventsService,
        { configured: () => false } as unknown as PrometheusClient,
        sealer,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );
      await expect(
        failingSvc.saveS3Credentials(
          REALM_ID,
          NODE_ID,
          { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
          ACTOR,
        ),
      ).rejects.toThrow('audit write failed');
      expect(rollbackRow.dataS3AccessKeyId).toBeNull();
      expect(rollbackRow.dataS3SecretSealed).toBeNull();
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it('Limit 3 control: DataNodesController restricts s3-credentials PUT/DELETE with @DenyUserOnly and data-nodes:write', () => {
    const proto = DataNodesController.prototype as unknown as Record<
      string,
      object | undefined
    >;
    for (const method of ['saveS3Credentials', 'clearS3Credentials']) {
      const fn = proto[method];
      expect(typeof fn).toBe('function');
      expect(Reflect.getMetadata(DENY_USER_ONLY_KEY, fn!)).toBe(true);
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, fn!)).toEqual([
        'data-nodes:write',
      ]);
    }
  });

  it('Limit 3 control: clusterHealth node view exposes address, dataMaxSize, overlayIpv6, hasSavedS3Credentials, and access key ID only', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () =>
              Promise.resolve([
                {
                  id: NODE_ID,
                  realmId: REALM_ID,
                  name: 'storage-1',
                  anchorId: PEER,
                  role: 'member',
                  dataNode: true,
                  dataZone: 'eu-west',
                  dataS3Endpoint: 'overlay:9000',
                  dataMaxSize: '100GiB',
                  address: '10.9.0.5',
                  dataS3AccessKeyId: ACCESS_KEY,
                  status: 'active',
                },
              ]),
            groupBy: () => Promise.resolve([]),
            then: (res: (v: unknown) => unknown) =>
              Promise.resolve([]).then(res),
          }),
          limit: () => Promise.resolve([]),
        }),
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      { configured: () => false } as unknown as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    const health = await svc.clusterHealth([REALM_ID]);
    expect(health.nodes[0]).toMatchObject({
      address: '10.9.0.5',
      dataMaxSize: '100GiB',
      overlayIpv6: null,
      dataS3AccessKeyId: ACCESS_KEY,
      hasSavedS3Credentials: true,
    });
    expect('dataS3SecretSealed' in health.nodes[0]).toBe(false);
    expect('secretAccessKey' in health.nodes[0]).toBe(false);
  });
});

describe('DataNodesService clusterHealth per-node metrics, liveness, and redacted compartments', () => {
  const NODE_A = '44444444-4444-4444-8444-444444444441';
  const NODE_B = '44444444-4444-4444-8444-444444444442';
  const NODE_C = '44444444-4444-4444-8444-444444444443';
  const REALM_B = '22222222-2222-4222-8222-222222222223';
  const PEER_C = `anchor${'c'.repeat(51)}q`;

  function makeClusterDb(rows: Array<Record<string, unknown>>) {
    let selectCall = 0;
    return {
      select: () => ({
        from: () => ({
          limit: () => Promise.resolve([]),
          where: () => {
            selectCall += 1;
            if (selectCall === 1) {
              return {
                orderBy: () => Promise.resolve(rows),
              };
            }
            if (selectCall === 4) {
              return { groupBy: () => Promise.resolve([]) };
            }
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as Database;
  }

  function makeNodeRow(overrides: Record<string, unknown>) {
    return {
      id: NODE_A,
      realmId: REALM_ID,
      name: 'storage-1',
      anchorId: PEER,
      role: 'member',
      dataNode: true,
      dataZone: 'eu-west',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '100GiB',
      address: '10.9.0.5',
      dataS3AccessKeyId: null,
      taints: null,
      taintGrant: null,
      taintsMovedAt: null,
      status: 'active',
      ...overrides,
    };
  }

  it('uses <= 2 batched PromQL queries, populates per-node storage metrics, sums cluster metrics, and computes online/lastSeen', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const freshSec = nowSec - 20;
    const staleSec = nowSec - 180;

    const instant = jest.fn((expr: string) => {
      if (expr.includes('timestamp(')) {
        return Promise.resolve([
          { labels: { guardian_node: NODE_A }, value: freshSec },
          { labels: { guardian_node: NODE_B }, value: staleSec },
        ]);
      }
      return Promise.resolve([
        {
          labels: {
            __name__: 'anchor_data_stored_bytes',
            guardian_node: NODE_A,
          },
          value: 20_000,
        },
        {
          labels: {
            __name__: 'anchor_data_stored_bytes',
            guardian_node: NODE_B,
          },
          value: 5_000,
        },
        {
          labels: {
            __name__: 'anchor_data_available_bytes',
            guardian_node: NODE_A,
          },
          value: 80_000,
        },
        {
          labels: {
            __name__: 'anchor_data_available_bytes',
            guardian_node: NODE_B,
          },
          value: 45_000,
        },
        {
          labels: {
            __name__: 'anchor_data_max_bytes',
            guardian_node: NODE_A,
          },
          value: 100_000,
        },
        {
          labels: {
            __name__: 'anchor_data_max_bytes',
            guardian_node: NODE_B,
          },
          value: 50_000,
        },
        {
          labels: {
            __name__: 'anchor_data_disk_free_bytes',
            guardian_node: NODE_A,
          },
          value: 400_000,
        },
        {
          labels: {
            __name__: 'anchor_data_disk_total_bytes',
            guardian_node: NODE_A,
          },
          value: 900_000,
        },
        {
          labels: { __name__: 'anchor_data_objects', guardian_node: NODE_A },
          value: 42,
        },
        {
          labels: { __name__: 'anchor_data_objects', guardian_node: NODE_B },
          value: 8,
        },
        {
          labels: { __name__: 'anchor_data_shards', guardian_node: NODE_A },
          value: 120,
        },
        {
          labels: { __name__: 'anchor_data_buckets', guardian_node: NODE_A },
          value: 3,
        },
        {
          labels: {
            __name__: 'anchor_data_active_streams',
            guardian_node: NODE_A,
          },
          value: 4,
        },
        {
          labels: {
            __name__: 'anchor_data_active_streams',
            guardian_node: NODE_B,
          },
          value: 2,
        },
        {
          labels: { __name__: 'anchor_data_ops_total', guardian_node: NODE_A },
          value: 100,
        },
        {
          labels: { __name__: 'anchor_data_ops_total', guardian_node: NODE_B },
          value: 50,
        },
      ]);
    });

    const svc = new DataNodesService(
      makeClusterDb([
        makeNodeRow({ id: NODE_A, anchorId: PEER, name: 'fresh' }),
        makeNodeRow({ id: NODE_B, anchorId: OTHER, name: 'stale' }),
        makeNodeRow({ id: NODE_C, anchorId: PEER_C, name: 'silent' }),
      ]),
      {} as AdminNodeService,
      {} as ControlEventsService,
      { configured: () => true, instant } as unknown as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );

    const health = await svc.clusterHealth([REALM_ID], 'all');
    expect(instant.mock.calls.length).toBeLessThanOrEqual(2);
    expect(health.prometheus).toBe('ok');

    expect(health.metrics).toMatchObject({
      opsTotal: 150,
      storedBytes: 25_000,
      availableBytes: 125_000,
      maxBytes: 150_000,
      diskFreeBytes: 400_000,
      diskTotalBytes: 900_000,
      objects: 50,
      shards: 120,
      buckets: 3,
      activeStreams: 6,
      refusedTotal: null,
    });

    const nodeA = health.nodes.find((n) => n.id === NODE_A)!;
    const nodeB = health.nodes.find((n) => n.id === NODE_B)!;
    const nodeC = health.nodes.find((n) => n.id === NODE_C)!;

    expect(nodeA).toMatchObject({
      online: true,
      lastSeen: new Date(freshSec * 1000).toISOString(),
      storedBytes: 20_000,
      availableBytes: 80_000,
      maxBytes: 100_000,
      diskFreeBytes: 400_000,
      diskTotalBytes: 900_000,
      objects: 42,
      shards: 120,
      buckets: 3,
      activeStreams: 4,
    });
    expect(nodeB).toMatchObject({
      online: false,
      lastSeen: new Date(staleSec * 1000).toISOString(),
      storedBytes: 5_000,
      availableBytes: 45_000,
      maxBytes: 50_000,
      diskFreeBytes: null,
      diskTotalBytes: null,
      objects: 8,
      shards: null,
      buckets: null,
      activeStreams: 2,
    });
    expect(nodeC).toMatchObject({
      online: null,
      lastSeen: null,
      storedBytes: null,
      availableBytes: null,
      maxBytes: null,
      diskFreeBytes: null,
      diskTotalBytes: null,
      objects: null,
      shards: null,
      buckets: null,
      activeStreams: null,
    });
  });

  it('sets online/lastSeen and per-node metrics to null when Prometheus is none or down', async () => {
    for (const mode of ['none', 'down'] as const) {
      const prometheus =
        mode === 'none'
          ? ({ configured: () => false } as unknown as PrometheusClient)
          : ({
              configured: () => true,
              instant: jest
                .fn()
                .mockRejectedValue(
                  new ServiceUnavailableException('prometheus down'),
                ),
            } as unknown as PrometheusClient);

      const svc = new DataNodesService(
        makeClusterDb([makeNodeRow({ id: NODE_A })]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        prometheus,
        testSealer(),
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );

      const health = await svc.clusterHealth([REALM_ID], 'all');
      expect(health.prometheus).toBe(mode);
      expect(health.nodes[0]).toMatchObject({
        online: null,
        lastSeen: null,
        storedBytes: null,
        availableBytes: null,
        maxBytes: null,
        diskFreeBytes: null,
        diskTotalBytes: null,
        objects: null,
        shards: null,
        buckets: null,
        activeStreams: null,
      });
    }
  });

  it('exposes unsealed compartments (including moved taintGrant) to operators and redacts for non-operators', async () => {
    const sealer = testSealer();
    const commissionedA = sealer.seal(
      Buffer.from(JSON.stringify(['eu', 'finance'])),
      sealedAt(nodes.taints, PEER),
    );
    const movedGrantA = sealer.seal(
      Buffer.from(JSON.stringify({ gen: '2', taints: ['eu-restricted'] })),
      sealedAt(nodes.taintGrant, PEER),
    );
    const commissionedB = sealer.seal(
      Buffer.from(JSON.stringify(['us'])),
      sealedAt(nodes.taints, OTHER),
    );
    const movedDefaultB = sealer.seal(
      Buffer.from(JSON.stringify({ gen: '3', taints: [] })),
      sealedAt(nodes.taintGrant, OTHER),
    );

    const rows = [
      makeNodeRow({
        id: NODE_A,
        realmId: REALM_ID,
        anchorId: PEER,
        taints: commissionedA,
        taintGrant: movedGrantA,
        taintsMovedAt: new Date('2026-12-27T09:00:00.000Z'),
      }),
      makeNodeRow({
        id: NODE_B,
        realmId: REALM_ID,
        anchorId: OTHER,
        taints: commissionedB,
        taintGrant: movedDefaultB,
        taintsMovedAt: new Date('2026-12-27T09:05:00.000Z'),
      }),
      makeNodeRow({
        id: NODE_C,
        realmId: REALM_B,
        anchorId: PEER_C,
        taints: null,
        taintGrant: null,
        taintsMovedAt: null,
      }),
    ];

    const prometheus = {
      configured: () => false,
    } as unknown as PrometheusClient;

    // Operator for REALM_ID only: sees NODE_A moved taint, NODE_B moved to default ([]), NODE_C (in REALM_B) redacted.
    const opHealth = await new DataNodesService(
      makeClusterDb(rows),
      {} as AdminNodeService,
      {} as ControlEventsService,
      prometheus,
      sealer,
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    ).clusterHealth([REALM_ID, REALM_B], new Set([REALM_ID]));

    expect(opHealth.nodes.find((n) => n.id === NODE_A)).toMatchObject({
      compartments: ['eu-restricted'],
      compartmentsRedacted: false,
    });
    expect(opHealth.nodes.find((n) => n.id === NODE_B)).toMatchObject({
      compartments: [],
      compartmentsRedacted: false,
    });
    expect(opHealth.nodes.find((n) => n.id === NODE_C)).toMatchObject({
      compartments: [],
      compartmentsRedacted: true,
    });

    // Non-operator (default empty set): all nodes fail closed to redacted without calling sealer.open.
    const openSpy = jest.spyOn(sealer, 'open');
    try {
      const viewerHealth = await new DataNodesService(
        makeClusterDb(rows),
        {} as AdminNodeService,
        {} as ControlEventsService,
        prometheus,
        sealer,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      ).clusterHealth([REALM_ID, REALM_B], new Set());

      expect(openSpy).not.toHaveBeenCalled();
      expect(viewerHealth.nodes.find((n) => n.id === NODE_A)).toMatchObject({
        compartments: [],
        compartmentsRedacted: true,
      });
      expect(viewerHealth.nodes.find((n) => n.id === NODE_B)).toMatchObject({
        compartments: [],
        compartmentsRedacted: true,
      });
      expect(viewerHealth.nodes.find((n) => n.id === NODE_C)).toMatchObject({
        compartments: [],
        compartmentsRedacted: true,
      });
    } finally {
      openSpy.mockRestore();
    }
  });

  it('degrades gracefully without logging secret details when sealed taints fail to open', async () => {
    const otherSealer = testSealer();
    const corrupt = otherSealer.seal(
      Buffer.from(JSON.stringify(['top-secret-compartment'])),
      sealedAt(nodes.taints, OTHER),
    );
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const svc = new DataNodesService(
        makeClusterDb([
          makeNodeRow({ id: NODE_A, anchorId: PEER, taints: corrupt }),
        ]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        { configured: () => false } as unknown as PrometheusClient,
        testSealer(),
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );

      const health = await svc.clusterHealth([REALM_ID], 'all');
      expect(health.nodes[0]).toMatchObject({
        compartments: [],
        compartmentsRedacted: true,
      });
      const logged = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).not.toContain('top-secret-compartment');
      expect(logged).not.toContain('Unsupported state');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('AllRealmsDataController and DataNodesController pass operatedRealmIds strictly from existing RBAC helpers', async () => {
    const clusterHealth = jest.fn().mockResolvedValue({});
    const dataNodes = { clusterHealth } as unknown as DataNodesService;

    const admin: GuardianPrincipal = {
      kind: 'human',
      subject: 'admin-1',
      username: 'admin',
      roles: [GuardianRole.Admin],
    };
    const auditor: GuardianPrincipal = {
      kind: 'human',
      subject: 'aud-1',
      username: 'auditor',
      roles: [GuardianRole.Auditor],
    };
    const scopedManager: GuardianPrincipal = {
      kind: 'human',
      subject: 'mgr-1',
      username: 'manager',
      roles: [GuardianRole.Manager],
    };
    const scopedManagerAuditor: GuardianPrincipal = {
      kind: 'human',
      subject: 'mgraud-1',
      username: 'mgraud',
      roles: [GuardianRole.Manager, GuardianRole.Auditor],
    };
    const scopedSa: GuardianPrincipal = {
      kind: 'service',
      subject: 'sa-1',
      username: 'sa',
      roles: [],
      serviceAccountId: 'sa-uuid',
      clientId: 'sa-client',
      realmScope: 'specific',
      scopes: ['data-nodes:read', 'data-nodes:write'],
    };
    const scopedOperatorSa: GuardianPrincipal = {
      kind: 'service',
      subject: 'sa-op-1',
      username: 'sa-op',
      roles: [],
      serviceAccountId: 'sa-op-uuid',
      clientId: 'sa-op-client',
      realmScope: 'specific',
      scopes: ['data-nodes:read', 'node-control:write'],
    };
    const allRealmOperatorSa: GuardianPrincipal = {
      kind: 'service',
      subject: 'sa-all-op-1',
      username: 'sa-all-op',
      roles: [],
      serviceAccountId: 'sa-all-op-uuid',
      clientId: 'sa-all-op-client',
      realmScope: 'all',
      scopes: ['data-nodes:read', 'node-control:write'],
    };
    const REALM_C = '22222222-2222-4222-8222-222222222224';
    const notFoundErr = new NotFoundException('realm not found');

    const realmAccess = {
      readableRealmIds: jest.fn((u: GuardianPrincipal) => {
        if (u === scopedManager) return Promise.resolve([REALM_ID, REALM_B]);
        if (u === scopedSa || u === scopedOperatorSa) {
          return Promise.resolve([REALM_ID]);
        }
        return Promise.resolve(null);
      }),
      operatedRealmIds: jest.fn((u: GuardianPrincipal) => {
        if (u === admin) return Promise.resolve(null);
        if (u === scopedManager || u === scopedManagerAuditor) {
          return Promise.resolve([REALM_ID]);
        }
        return Promise.resolve([]);
      }),
      isServiceAccount: jest.fn((u: GuardianPrincipal) => u.kind === 'service'),
      assertRealmAccess: jest.fn(
        (realmId: string, u: GuardianPrincipal, access: string) => {
          if (access === 'operator' && realmId === REALM_C) {
            return Promise.reject(notFoundErr);
          }
          if (access === 'operator' && (u === auditor || realmId === REALM_B)) {
            return Promise.reject(new ForbiddenException('read-only'));
          }
          return Promise.resolve();
        },
      ),
    } as unknown as RealmAccessService;

    const allCtrl = new AllRealmsDataController(dataNodes, realmAccess);
    await allCtrl.cluster(admin);
    expect(clusterHealth).toHaveBeenLastCalledWith(null, 'all');

    await allCtrl.cluster(auditor);
    expect(clusterHealth).toHaveBeenLastCalledWith(null, new Set());

    // Manager and data-nodes:write-only SA lack node-control:write -> redacted compartments.
    await allCtrl.cluster(scopedManager);
    expect(clusterHealth).toHaveBeenLastCalledWith(
      [REALM_ID, REALM_B],
      new Set(),
    );

    await allCtrl.cluster(scopedManagerAuditor);
    expect(clusterHealth).toHaveBeenLastCalledWith(null, new Set());

    await allCtrl.cluster(scopedSa);
    expect(clusterHealth).toHaveBeenLastCalledWith([REALM_ID], new Set());

    await allCtrl.cluster(scopedOperatorSa);
    expect(clusterHealth).toHaveBeenLastCalledWith(
      [REALM_ID],
      new Set([REALM_ID]),
    );

    await allCtrl.cluster(allRealmOperatorSa);
    expect(clusterHealth).toHaveBeenLastCalledWith(null, 'all');

    const realmCtrl = new DataNodesController(dataNodes, realmAccess);
    await realmCtrl.cluster(REALM_ID, admin);
    expect(clusterHealth).toHaveBeenLastCalledWith(
      [REALM_ID],
      new Set([REALM_ID]),
    );

    await realmCtrl.cluster(REALM_ID, auditor);
    expect(clusterHealth).toHaveBeenLastCalledWith([REALM_ID], new Set());

    await realmCtrl.cluster(REALM_ID, scopedManager);
    expect(clusterHealth).toHaveBeenLastCalledWith([REALM_ID], new Set());

    await realmCtrl.cluster(REALM_ID, scopedSa);
    expect(clusterHealth).toHaveBeenLastCalledWith([REALM_ID], new Set());

    await realmCtrl.cluster(REALM_ID, scopedOperatorSa);
    expect(clusterHealth).toHaveBeenLastCalledWith(
      [REALM_ID],
      new Set([REALM_ID]),
    );

    await realmCtrl.cluster(REALM_B, scopedManager);
    expect(clusterHealth).toHaveBeenLastCalledWith([REALM_B], new Set());

    await expect(realmCtrl.cluster(REALM_C, admin)).rejects.toBe(notFoundErr);
  });

  it('exposes sourceIdpRuleId and batched server-derived idpProvenance on DataAclView in listAcls and getAcl while preserving taintsRedacted', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const MAP_B = 'bbbbbbbb-2222-4222-8222-222222222222';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const baseSpec = {
      id: 'acl-1',
      bucket: 'backups',
      defaultDeny: true,
      rules: [],
      residencyTaints: ['eu-west'],
      residencyRealms: [],
      canaryBucket: false,
      canaryPrefixes: [],
      requireJitDekWrap: false,
      opsPerSec: 0,
      maxConcurrentStreams: 0,
    };
    const manualAcl: RealmPolicyRow = {
      id: '33333333-3333-4333-8333-333333333401',
      realmId: REALM_ID,
      kind: 'data-acl',
      name: 'Manual ACL',
      targetKey: 'manual-bucket',
      targetSecondary: '',
      targetNodeId: null,
      spec: { ...baseSpec, bucket: 'manual-bucket' },
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: null,
      createdBySubject: ACTOR.subject,
      createdByUsername: ACTOR.username,
      createdAt: now,
      updatedBySubject: ACTOR.subject,
      updatedByUsername: ACTOR.username,
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const mergedAcl: RealmPolicyRow = {
      ...manualAcl,
      id: '33333333-3333-4333-8333-333333333402',
      name: 'Merged ACL',
      targetKey: 'backups',
      sourceIdpRuleId: null,
      spec: {
        ...baseSpec,
        bucket: 'backups',
        rules: [
          {
            id: 'manual-rule',
            action: 'allow',
            peerKind: 'taint',
            taint: 'secret',
            ops: ['get'],
            priority: 5,
          },
          {
            id: 'idp-bbbbbbbb-1',
            action: 'allow',
            peerKind: 'id',
            peerId: PEER,
            ops: ['get'],
            priority: 10,
          },
          {
            id: 'idp-aaaaaaaa-1',
            action: 'allow',
            peerKind: 'id',
            peerId: OTHER,
            ops: ['list'],
            priority: 10,
          },
        ],
      },
    };

    let aclRows = [manualAcl, mergedAcl];
    let provenanceQueries = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: (joined: unknown) => {
                expect(joined).toBe(idpConnectors);
                return {
                  where: () => {
                    provenanceQueries++;
                    return Promise.resolve([
                      {
                        id: MAP_A,
                        realmId: REALM_ID,
                        targetKind: 'data-acl',
                        targetKey: 'backups',
                        groupName: 'secops',
                        connectorName: 'Okta',
                      },
                      {
                        id: MAP_B,
                        realmId: REALM_ID,
                        targetKind: 'data-acl',
                        targetKey: 'backups',
                        groupName: 'admins',
                        connectorName: 'Entra',
                      },
                    ]);
                  },
                };
              },
            };
          }
          expect(table).toBe(realmPolicies);
          return {
            where: () => ({
              orderBy: () => Promise.resolve(aclRows),
              limit: () => Promise.resolve(aclRows),
            }),
          };
        },
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    jest
      .spyOn(
        svc as unknown as { sweepExpired: () => Promise<number> },
        'sweepExpired',
      )
      .mockResolvedValue(0);

    // listAcls batches provenance in ONE query and keeps taintsRedacted intact when includeTaints=false and includeIdpProvenance=true.
    const listed = await svc.listAcls(REALM_ID, false, true);
    expect(provenanceQueries).toBe(1);
    expect(listed[0]).toMatchObject({
      id: manualAcl.id,
      sourceIdpRuleId: null,
      idpProvenance: [],
      taintsRedacted: true,
    });
    expect(listed[1]).toMatchObject({
      id: mergedAcl.id,
      sourceIdpRuleId: null,
      taintsRedacted: true,
      idpProvenance: [
        { mappingId: MAP_B, groupName: 'admins', connectorName: 'Entra' },
        { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
      ],
    });
    expect(
      (listed[1].spec.rules[0] as unknown as Record<string, unknown>).taint,
    ).toBeUndefined();

    // Default service calls (includeIdpProvenance omitted/false) fail closed with 0 DB queries.
    provenanceQueries = 0;
    const listedDefault = await svc.listAcls(REALM_ID, false);
    expect(provenanceQueries).toBe(0);
    expect(listedDefault[1]).toMatchObject({
      id: mergedAcl.id,
      sourceIdpRuleId: null,
      idpProvenance: [],
      taintsRedacted: true,
    });

    // getAcl on plain manual ACL performs 0 provenance queries.
    provenanceQueries = 0;
    aclRows = [manualAcl];
    const gotManual = await svc.getAcl(REALM_ID, manualAcl.id, true, true);
    expect(provenanceQueries).toBe(0);
    expect(gotManual.sourceIdpRuleId).toBeNull();
    expect(gotManual.idpProvenance).toEqual([]);
    expect(gotManual.taintsRedacted).toBe(false);
  });

  it('gates IdP provenance on idp-integrations:read in DataNodesController (admin & auditor see it; manager & SA do not)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const exactAcl: RealmPolicyRow = {
      id: '33333333-3333-4333-8333-333333333501',
      realmId: REALM_ID,
      kind: 'data-acl',
      name: 'IdP ACL',
      targetKey: 'backups',
      targetSecondary: '',
      targetNodeId: null,
      spec: {
        id: 'idp-aaaaaaaa',
        bucket: 'backups',
        defaultDeny: true,
        rules: [
          {
            id: 'idp-aaaaaaaa-1',
            action: 'allow',
            peerKind: 'id',
            peerId: PEER,
            ops: ['get'],
            priority: 10,
          },
        ],
        residencyTaints: [],
        residencyRealms: [],
        canaryBucket: false,
        canaryPrefixes: [],
        requireJitDekWrap: false,
        opsPerSec: 0,
        maxConcurrentStreams: 0,
      },
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: MAP_A,
      createdBySubject: ACTOR.subject,
      createdByUsername: ACTOR.username,
      createdAt: now,
      updatedBySubject: ACTOR.subject,
      updatedByUsername: ACTOR.username,
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };

    const admin: GuardianPrincipal = {
      kind: 'human',
      subject: 'admin-1',
      username: 'admin',
      roles: [GuardianRole.Admin],
    };
    const auditor: GuardianPrincipal = {
      kind: 'human',
      subject: 'aud-1',
      username: 'auditor',
      roles: [GuardianRole.Auditor],
    };
    const manager: GuardianPrincipal = {
      kind: 'human',
      subject: 'mgr-1',
      username: 'manager',
      roles: [GuardianRole.Manager],
    };
    const dataSa: GuardianPrincipal = {
      kind: 'service',
      subject: 'sa-1',
      username: 'sa',
      roles: [],
      serviceAccountId: 'sa-uuid',
      clientId: 'sa-client',
      realmScope: 'specific',
      scopes: ['data-nodes:read', 'data-nodes:write'],
    };

    let provenanceQueries = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: () => ({
                where: () => {
                  provenanceQueries++;
                  return Promise.resolve([
                    {
                      id: MAP_A,
                      realmId: REALM_ID,
                      targetKind: 'data-acl',
                      targetKey: 'backups',
                      groupName: 'secops',
                      connectorName: 'Okta',
                    },
                  ]);
                },
              }),
            };
          }
          expect(table).toBe(realmPolicies);
          return {
            where: () => ({
              orderBy: () => Promise.resolve([exactAcl]),
              limit: () => Promise.resolve([exactAcl]),
            }),
          };
        },
      }),
    } as unknown as Database;

    const svc = new DataNodesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    jest
      .spyOn(
        svc as unknown as { sweepExpired: () => Promise<number> },
        'sweepExpired',
      )
      .mockResolvedValue(0);

    const realmAccess = {
      assertRealmAccess: jest.fn(() => Promise.resolve()),
    } as unknown as RealmAccessService;
    const ctrl = new DataNodesController(svc, realmAccess);

    // Manager and service account: 0 DB queries, sourceIdpRuleId null, idpProvenance []
    provenanceQueries = 0;
    const mgrList = await ctrl.listAcls(REALM_ID, manager);
    const mgrGet = await ctrl.getAcl(REALM_ID, exactAcl.id, manager);
    const saList = await ctrl.listAcls(REALM_ID, dataSa);
    const saGet = await ctrl.getAcl(REALM_ID, exactAcl.id, dataSa);
    expect(provenanceQueries).toBe(0);
    for (const view of [...mgrList, mgrGet, ...saList, saGet]) {
      expect(view.sourceIdpRuleId).toBeNull();
      expect(view.idpProvenance).toEqual([]);
    }

    // Admin and auditor: receive provenance
    const adminList = await ctrl.listAcls(REALM_ID, admin);
    const audGet = await ctrl.getAcl(REALM_ID, exactAcl.id, auditor);
    expect(provenanceQueries).toBe(2);
    expect(adminList[0].sourceIdpRuleId).toBe(MAP_A);
    expect(adminList[0].idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
    ]);
    expect(audGet.sourceIdpRuleId).toBe(MAP_A);
    expect(audGet.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
    ]);
  });

  it('stores sourceIdpRuleId atomically on createAcl and clears it when updateAcl removes all matching rules', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const insertedValues: Array<Record<string, unknown>> = [];
    const updatedPatches: Array<Record<string, unknown>> = [];
    let currentRow: RealmPolicyRow | null = null;

    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: () => ({
                where: () => Promise.resolve([]),
              }),
            };
          }
          return {
            where: () => ({
              limit: () => Promise.resolve(currentRow ? [currentRow] : []),
            }),
          };
        },
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          insertedValues.push(vals);
          currentRow = {
            id: '33333333-3333-4333-8333-333333333999',
            realmId: REALM_ID,
            kind: 'data-acl',
            name: String(vals.name),
            targetKey: String(vals.targetKey),
            targetSecondary: '',
            targetNodeId: null,
            spec: vals.spec as Record<string, unknown>,
            status: 'active',
            notAfter: null,
            publishedAt: now,
            reached: 1,
            sourceIdpRuleId: (vals.sourceIdpRuleId as string | null) ?? null,
            createdBySubject: ACTOR.subject,
            createdByUsername: ACTOR.username,
            createdAt: now,
            updatedBySubject: ACTOR.subject,
            updatedByUsername: ACTOR.username,
            updatedAt: now,
            deletedBySubject: null,
            deletedByUsername: null,
            deletedAt: null,
          };
          return { returning: () => Promise.resolve([currentRow]) };
        },
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          updatedPatches.push(patch);
          return {
            where: () => ({
              returning: () => {
                if (currentRow) {
                  currentRow = {
                    ...currentRow,
                    ...patch,
                  };
                }
                return Promise.resolve(currentRow ? [currentRow] : []);
              },
            }),
          };
        },
      }),
    } as unknown as Database;

    const adminNodes = {
      withPower: jest.fn(
        (
          _realmId: string,
          _power: string,
          fn: (client: {
            publishDataAcl: () => Promise<{ reached: number }>;
          }) => Promise<number>,
        ) =>
          fn({
            publishDataAcl: () => Promise.resolve({ reached: 1 }),
          }),
      ),
    } as unknown as AdminNodeService;

    const svc = new DataNodesService(
      db,
      adminNodes,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
      { configured: () => false } as unknown as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    jest
      .spyOn(
        svc as unknown as { sweepExpired: () => Promise<number> },
        'sweepExpired',
      )
      .mockResolvedValue(0);

    const created = await svc.createAcl(
      REALM_ID,
      {
        name: 'IdP ACL',
        spec: {
          id: 'idp-aaaaaaaa',
          bucket: 'backups',
          defaultDeny: true,
          rules: [
            {
              id: 'idp-aaaaaaaa-1',
              action: 'allow',
              peerKind: 'id',
              peerId: PEER,
              ops: ['get'],
              priority: 10,
            },
          ],
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
      },
      ACTOR,
      true,
      true,
      MAP_A,
    );
    expect(insertedValues[0].sourceIdpRuleId).toBe(MAP_A);
    expect(created.sourceIdpRuleId).toBe(MAP_A);

    const updated = await svc.updateAcl(
      REALM_ID,
      created.id,
      {
        spec: {
          id: 'idp-aaaaaaaa',
          bucket: 'backups',
          defaultDeny: true,
          rules: [
            {
              id: 'manual-1',
              action: 'allow',
              peerKind: 'id',
              peerId: PEER,
              ops: ['get'],
              priority: 10,
            },
          ],
          residencyTaints: [],
          residencyRealms: [],
          canaryBucket: false,
          canaryPrefixes: [],
          requireJitDekWrap: false,
          opsPerSec: 0,
          maxConcurrentStreams: 0,
        },
      },
      ACTOR,
      true,
      undefined,
      true,
    );
    expect(updatedPatches[0].sourceIdpRuleId).toBeNull();
    expect(updated.sourceIdpRuleId).toBeNull();
  });

  it('deduplicates overlapping storage gauge and counter series by newest timestamp using per-metric label_replace', async () => {
    const NODE_ID = '44444444-4444-4444-8444-444444444441';
    const fixedNow = new Date('2027-01-01T12:00:00.000Z');
    const nowSec = fixedNow.getTime() / 1000;
    const oldSec = nowSec - 120;
    const newSec = nowSec - 15;
    const expectedTimestampMetrics = [
      'anchor_connections',
      'anchor_data_ops_total',
      'anchor_data_read_bytes_total',
      'anchor_data_written_bytes_total',
      'anchor_data_refused_total',
      'anchor_data_repairs_total',
      'anchor_data_bitrot_total',
      'anchor_data_canary_hits_total',
      'anchor_data_buckets',
      'anchor_data_objects',
      'anchor_data_shards',
      'anchor_data_max_bytes',
      'anchor_data_stored_bytes',
      'anchor_data_available_bytes',
      'anchor_data_disk_free_bytes',
      'anchor_data_disk_total_bytes',
      'anchor_data_active_streams',
    ];
    jest.useFakeTimers().setSystemTime(fixedNow);
    try {
      const instant = jest.fn((expr: string) => {
        if (expr.includes('timestamp(')) {
          // Real Prometheus rejects bare multi-metric timestamp() with 422
          // ("vector cannot contain metrics with the same labelset").
          if (/^timestamp\(\{__name__=~"/.test(expr)) {
            return Promise.reject(
              new Error(
                'Prometheus HTTP 422: vector cannot contain metrics with the same labelset',
              ),
            );
          }
          const branches = expr.split(' or ');
          const branchSpecs = branches.map((b) => {
            const match =
              /^label_replace\(timestamp\(([a-z0-9_]+)\{[^}]+\}\),\s*"([^"]+)",\s*"([^"]+)",\s*"",\s*""\)$/.exec(
                b,
              );
            return match
              ? { metric: match[1], label: match[2], value: match[3] }
              : null;
          });
          // Candidate timestamp series (including anchor_connections, which
          // comes first in DATA_TIMESTAMP_METRICS and shadows any branch whose
          // labelset matches modulo __name__ under Prometheus VectorOr).
          const connSamples = [
            {
              labels: {
                __name__: 'anchor_connections',
                guardian_node: NODE_ID,
                guardian_node_name: 'old-name',
              },
              value: oldSec,
            },
            {
              labels: {
                __name__: 'anchor_connections',
                guardian_node: NODE_ID,
                guardian_node_name: 'new-name',
              },
              value: newSec,
            },
          ];
          const dataSamples = [
            {
              labels: {
                __name__: 'anchor_data_stored_bytes',
                guardian_node: NODE_ID,
                guardian_node_name: 'old-name',
              },
              value: oldSec,
            },
            {
              labels: {
                __name__: 'anchor_data_stored_bytes',
                guardian_node: NODE_ID,
                guardian_node_name: 'new-name',
              },
              value: newSec,
            },
            {
              labels: {
                __name__: 'anchor_data_objects',
                guardian_node: NODE_ID,
                guardian_node_name: 'new-name',
              },
              value: newSec,
            },
            {
              labels: {
                __name__: 'anchor_data_objects',
                guardian_node: NODE_ID,
                guardian_node_name: 'old-name',
              },
              value: oldSec,
            },
            {
              labels: {
                __name__: 'anchor_data_ops_total',
                guardian_node: NODE_ID,
                guardian_node_name: 'old-name',
              },
              value: oldSec,
            },
            {
              labels: {
                __name__: 'anchor_data_ops_total',
                guardian_node: NODE_ID,
                guardian_node_name: 'new-name',
              },
              value: newSec,
            },
            {
              labels: {
                __name__: 'anchor_data_read_bytes_total',
                guardian_node: NODE_ID,
                guardian_node_name: 'new-name',
              },
              value: newSec,
            },
            {
              labels: {
                __name__: 'anchor_data_read_bytes_total',
                guardian_node: NODE_ID,
                guardian_node_name: 'old-name',
              },
              value: oldSec,
            },
            // Edge cases: <= 0, NaN, empty guardian_node
            { labels: { guardian_node: NODE_ID }, value: 0 },
            { labels: { guardian_node: NODE_ID }, value: -10 },
            { labels: { guardian_node: NODE_ID }, value: Number.NaN },
            { labels: { guardian_node: '' }, value: nowSec },
          ];
          const allTsSamples = [...connSamples, ...dataSamples];
          // Faithfully simulate Prometheus VectorOr: lhs/rhs labelset equality
          // ignores __name__ (default ignoring()), so a branch using
          // label_replace(..., "__name__", ...) is shadowed by earlier branches
          // with the same non-__name__ labels.
          const orKey = (labels: Record<string, string>) =>
            Object.keys(labels)
              .filter((k) => k !== '__name__')
              .sort()
              .map((k) => `${k}=${labels[k]}`)
              .join('\0');
          const seenOrKeys = new Set<string>();
          const result: Array<{
            labels: Record<string, string>;
            value: number;
          }> = [];
          for (const spec of branchSpecs) {
            if (!spec) continue;
            for (const s of allTsSamples) {
              if (s.labels.__name__ !== spec.metric) continue;
              const nextLabels: Record<string, string> = { ...s.labels };
              delete nextLabels.__name__;
              nextLabels[spec.label] = spec.value;
              const k = orKey(nextLabels);
              if (seenOrKeys.has(k)) continue;
              seenOrKeys.add(k);
              result.push({ labels: nextLabels, value: s.value });
            }
          }
          // Preserve edge-case samples when all branches are valid label_replace calls.
          if (branchSpecs.every((s) => s !== null)) {
            result.push(
              { labels: { guardian_node: NODE_ID }, value: 0 },
              { labels: { guardian_node: NODE_ID }, value: -10 },
              { labels: { guardian_node: NODE_ID }, value: Number.NaN },
              { labels: { guardian_node: '' }, value: nowSec },
            );
          }
          return Promise.resolve(result);
        }
        return Promise.resolve([
          // Gauge: older before newer
          {
            labels: {
              __name__: 'anchor_data_stored_bytes',
              guardian_node: NODE_ID,
              guardian_node_name: 'old-name',
            },
            value: 500,
          },
          {
            labels: {
              __name__: 'anchor_data_stored_bytes',
              guardian_node: NODE_ID,
              guardian_node_name: 'new-name',
            },
            value: 750,
          },
          // Gauge: newer before older (including zero)
          {
            labels: {
              __name__: 'anchor_data_objects',
              guardian_node: NODE_ID,
              guardian_node_name: 'new-name',
            },
            value: 0,
          },
          {
            labels: {
              __name__: 'anchor_data_objects',
              guardian_node: NODE_ID,
              guardian_node_name: 'old-name',
            },
            value: 19,
          },
          // Counter (label-free in anchor): older before newer — newest wins, no double-counting
          {
            labels: {
              __name__: 'anchor_data_ops_total',
              guardian_node: NODE_ID,
              guardian_node_name: 'old-name',
            },
            value: 40,
          },
          {
            labels: {
              __name__: 'anchor_data_ops_total',
              guardian_node: NODE_ID,
              guardian_node_name: 'new-name',
            },
            value: 65,
          },
          // Counter (label-free in anchor): newer before older — newest wins, no double-counting
          {
            labels: {
              __name__: 'anchor_data_read_bytes_total',
              guardian_node: NODE_ID,
              guardian_node_name: 'new-name',
            },
            value: 2048,
          },
          {
            labels: {
              __name__: 'anchor_data_read_bytes_total',
              guardian_node: NODE_ID,
              guardian_node_name: 'old-name',
            },
            value: 1024,
          },
          // Ignored malformed samples
          {
            labels: {
              __name__: 'anchor_data_unknown_metric',
              guardian_node: NODE_ID,
            },
            value: 999,
          },
          {
            labels: {
              __name__: 'anchor_data_stored_bytes',
              guardian_node: '',
            },
            value: 12345,
          },
        ]);
      });

      const svc = new DataNodesService(
        makeClusterDb([makeNodeRow({ id: NODE_ID })]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        { configured: () => true, instant } as unknown as PrometheusClient,
        testSealer(),
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );

      const health = await svc.clusterHealth([REALM_ID], 'all');
      expect(health.prometheus).toBe('ok');
      expect(instant).toHaveBeenCalledTimes(2);
      const queries = instant.mock.calls.map((c) => c[0]);
      expect(queries[0]).toMatch(
        /^\{__name__=~"anchor_data_\([^)]+\)",guardian_node=~"44444444-4444-4444-8444-444444444441"\}$/,
      );
      const branches = queries[1].split(' or ');
      expect(branches).toHaveLength(expectedTimestampMetrics.length);
      for (const metric of expectedTimestampMetrics) {
        expect(branches).toContain(
          `label_replace(timestamp(${metric}{guardian_node=~"44444444-4444-4444-8444-444444444441"}), "__guardian_metric", "${metric}", "", "")`,
        );
      }
      expect(health.metrics.storedBytes).toBe(750);
      expect(health.metrics.objects).toBe(0);
      expect(health.metrics.shards).toBeNull();
      expect(health.metrics.opsTotal).toBe(65);
      expect(health.metrics.readBytesTotal).toBe(2048);
      expect(health.nodes[0]).toMatchObject({
        online: true,
        lastSeen: new Date(newSec * 1000).toISOString(),
        storedBytes: 750,
        objects: 0,
        shards: null,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('breaks equal-timestamp ties deterministically regardless of Prometheus sample order', async () => {
    const NODE_ID = '44444444-4444-4444-8444-444444444441';
    const fixedNow = new Date('2027-01-01T12:00:00.000Z');
    const sameSec = fixedNow.getTime() / 1000 - 30;
    const sampleA = {
      labels: {
        __name__: 'anchor_data_stored_bytes',
        guardian_node: NODE_ID,
        guardian_node_name: 'alpha-name',
      },
      value: 111,
    };
    const sampleB = {
      labels: {
        __name__: 'anchor_data_stored_bytes',
        guardian_node: NODE_ID,
        guardian_node_name: 'zeta-name',
      },
      value: 999,
    };
    const runWithOrder = async (
      metricSamples: (typeof sampleA)[],
      tsSamples: Array<{ labels: Record<string, string>; value: number }>,
    ) => {
      const instant = jest.fn((expr: string) =>
        Promise.resolve(
          expr.includes('timestamp(') ? tsSamples : metricSamples,
        ),
      );
      const svc = new DataNodesService(
        makeClusterDb([makeNodeRow({ id: NODE_ID })]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        { configured: () => true, instant } as unknown as PrometheusClient,
        testSealer(),
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );
      return svc.clusterHealth([REALM_ID], 'all');
    };

    jest.useFakeTimers().setSystemTime(fixedNow);
    try {
      // Equal finite timestamps
      const equalTs = [
        {
          labels: {
            __guardian_metric: 'anchor_data_stored_bytes',
            guardian_node: NODE_ID,
            guardian_node_name: 'alpha-name',
          },
          value: sameSec,
        },
        {
          labels: {
            __guardian_metric: 'anchor_data_stored_bytes',
            guardian_node: NODE_ID,
            guardian_node_name: 'zeta-name',
          },
          value: sameSec,
        },
      ];
      const forward = await runWithOrder([sampleA, sampleB], equalTs);
      const reversed = await runWithOrder([sampleB, sampleA], equalTs);
      expect(forward.metrics.storedBytes).toBe(reversed.metrics.storedBytes);
      expect(forward.nodes[0].storedBytes).toBe(reversed.nodes[0].storedBytes);

      // Equal missing timestamps (-Infinity === -Infinity)
      const missingForward = await runWithOrder([sampleA, sampleB], []);
      const missingReversed = await runWithOrder([sampleB, sampleA], []);
      expect(missingForward.metrics.storedBytes).toBe(
        missingReversed.metrics.storedBytes,
      );
      expect(missingForward.nodes[0].storedBytes).toBe(
        missingReversed.nodes[0].storedBytes,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('enforces exact DATA_NODE_FRESH_MS boundary with pinned clock', async () => {
    const fixedNow = new Date('2027-01-01T12:00:00.000Z');
    const nowSec = fixedNow.getTime() / 1000;
    const atBoundarySec = nowSec - DATA_NODE_FRESH_MS / 1000;
    const pastBoundarySec = nowSec - (DATA_NODE_FRESH_MS + 1000) / 1000;
    jest.useFakeTimers().setSystemTime(fixedNow);
    try {
      const instant = jest.fn((expr: string) => {
        if (expr.includes('timestamp(')) {
          return Promise.resolve([
            { labels: { guardian_node: NODE_A }, value: atBoundarySec },
            { labels: { guardian_node: NODE_B }, value: pastBoundarySec },
          ]);
        }
        return Promise.resolve([]);
      });
      const svc = new DataNodesService(
        makeClusterDb([
          makeNodeRow({ id: NODE_A, anchorId: PEER }),
          makeNodeRow({ id: NODE_B, anchorId: OTHER }),
        ]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        { configured: () => true, instant } as unknown as PrometheusClient,
        testSealer(),
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );
      const health = await svc.clusterHealth([REALM_ID], 'all');
      expect(health.nodes.find((n) => n.id === NODE_A)?.online).toBe(true);
      expect(health.nodes.find((n) => n.id === NODE_B)?.online).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails closed on corrupt taintGrant (no fallback to taints) and malformed sealed JSON shapes', async () => {
    const sealer = testSealer();
    const otherSealer = testSealer();
    const validCommissioned = sealer.seal(
      Buffer.from(JSON.stringify(['fallback-must-not-leak'])),
      sealedAt(nodes.taints, PEER),
    );
    const corruptGrant = otherSealer.seal(
      Buffer.from(JSON.stringify({ taints: ['bad'] })),
      sealedAt(nodes.taintGrant, PEER),
    );
    const wrongShapeGrant = sealer.seal(
      Buffer.from(JSON.stringify({ taints: [123] })),
      sealedAt(nodes.taintGrant, OTHER),
    );
    const emptyObjGrant = sealer.seal(
      Buffer.from(JSON.stringify({})),
      sealedAt(nodes.taintGrant, PEER_C),
    );
    const NODE_D = '44444444-4444-4444-8444-444444444444';
    const PEER_D = `anchor${'d'.repeat(51)}q`;
    const wrongShapeTaints = sealer.seal(
      Buffer.from(JSON.stringify({ taints: ['wrong-envelope'] })),
      sealedAt(nodes.taints, PEER_D),
    );

    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const movedAt = new Date('2026-12-27T10:00:00.000Z');
      const svc = new DataNodesService(
        makeClusterDb([
          makeNodeRow({
            id: NODE_A,
            anchorId: PEER,
            taints: validCommissioned,
            taintGrant: corruptGrant,
            taintsMovedAt: movedAt,
          }),
          makeNodeRow({
            id: NODE_B,
            anchorId: OTHER,
            taints: null,
            taintGrant: wrongShapeGrant,
            taintsMovedAt: movedAt,
          }),
          makeNodeRow({
            id: NODE_C,
            anchorId: PEER_C,
            taints: null,
            taintGrant: emptyObjGrant,
            taintsMovedAt: movedAt,
          }),
          makeNodeRow({
            id: NODE_D,
            anchorId: PEER_D,
            taints: wrongShapeTaints,
            taintGrant: null,
            taintsMovedAt: null,
          }),
        ]),
        {} as AdminNodeService,
        {} as ControlEventsService,
        { configured: () => false } as unknown as PrometheusClient,
        sealer,
        {
          genesisOrNull: jest.fn().mockResolvedValue(null),
        } as unknown as RealmService,
      );

      const health = await svc.clusterHealth([REALM_ID], 'all');
      for (const n of health.nodes) {
        expect(n.compartments).toEqual([]);
        expect(n.compartmentsRedacted).toBe(true);
      }
      const logged = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).not.toContain('fallback-must-not-leak');
      expect(logged).not.toContain('wrong-envelope');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns idpProvenance on createAcl, updateAcl, and getAcl (including taintsRedacted=true with provenance)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    let currentRow: RealmPolicyRow | null = null;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: () => ({
                where: () =>
                  Promise.resolve([
                    {
                      id: MAP_A,
                      realmId: REALM_ID,
                      targetKind: 'data-acl',
                      targetKey: 'backups',
                      groupName: 'secops',
                      connectorName: 'Entra',
                    },
                  ]),
              }),
            };
          }
          return {
            where: () => ({
              limit: () => Promise.resolve(currentRow ? [currentRow] : []),
            }),
          };
        },
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          currentRow = {
            id: '33333333-3333-4333-8333-333333333888',
            realmId: REALM_ID,
            kind: 'data-acl',
            name: String(vals.name),
            targetKey: String(vals.targetKey),
            targetSecondary: '',
            targetNodeId: null,
            spec: vals.spec as Record<string, unknown>,
            status: 'active',
            notAfter: null,
            publishedAt: now,
            reached: 1,
            sourceIdpRuleId: (vals.sourceIdpRuleId as string | null) ?? null,
            createdBySubject: ACTOR.subject,
            createdByUsername: ACTOR.username,
            createdAt: now,
            updatedBySubject: ACTOR.subject,
            updatedByUsername: ACTOR.username,
            updatedAt: now,
            deletedBySubject: null,
            deletedByUsername: null,
            deletedAt: null,
          };
          return { returning: () => Promise.resolve([currentRow]) };
        },
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              if (currentRow) {
                currentRow = { ...currentRow, ...patch };
              }
              return Promise.resolve(currentRow ? [currentRow] : []);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const adminNodes = {
      withPower: jest.fn(
        (
          _realmId: string,
          _power: string,
          fn: (client: {
            publishDataAcl: () => Promise<{ reached: number }>;
          }) => Promise<number>,
        ) => fn({ publishDataAcl: () => Promise.resolve({ reached: 1 }) }),
      ),
    } as unknown as AdminNodeService;

    const svc = new DataNodesService(
      db,
      adminNodes,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
      { configured: () => false } as unknown as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    jest
      .spyOn(
        svc as unknown as { sweepExpired: () => Promise<number> },
        'sweepExpired',
      )
      .mockResolvedValue(0);

    const specWithTaint = {
      id: 'idp-aaaaaaaa',
      bucket: 'backups',
      defaultDeny: true,
      rules: [
        {
          id: 'idp-aaaaaaaa-1',
          action: 'allow' as const,
          peerKind: 'taint' as const,
          taint: 'secret',
          ops: ['get' as const],
          priority: 10,
        },
      ],
      residencyTaints: ['eu-west'],
      residencyRealms: [],
      canaryBucket: false,
      canaryPrefixes: [],
      requireJitDekWrap: false,
      opsPerSec: 0,
      maxConcurrentStreams: 0,
    };

    const created = await svc.createAcl(
      REALM_ID,
      { name: 'IdP ACL', spec: specWithTaint },
      ACTOR,
      true,
      true,
      MAP_A,
    );
    expect(created.sourceIdpRuleId).toBe(MAP_A);
    expect(created.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);

    const updated = await svc.updateAcl(
      REALM_ID,
      created.id,
      { name: 'Renamed ACL' },
      ACTOR,
      false,
      undefined,
      true,
    );
    expect(updated.taintsRedacted).toBe(true);
    expect(updated.sourceIdpRuleId).toBe(MAP_A);
    expect(updated.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);

    const got = await svc.getAcl(REALM_ID, created.id, false, true);
    expect(got.taintsRedacted).toBe(true);
    expect(got.sourceIdpRuleId).toBe(MAP_A);
    expect(got.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);
  });

  it('gates IdP provenance on write endpoints in DataNodesController (manager gets none with 0 queries; admin gets resolved provenance)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const manager: GuardianPrincipal = {
      kind: 'human',
      subject: 'mgr-1',
      username: 'manager',
      roles: [GuardianRole.Manager],
    };
    const admin: GuardianPrincipal = {
      kind: 'human',
      subject: 'admin-1',
      username: 'admin',
      roles: [GuardianRole.Admin],
    };
    let currentRow: RealmPolicyRow | null = null;
    let provenanceQueries = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: () => ({
                where: () => {
                  provenanceQueries++;
                  return Promise.resolve([
                    {
                      id: MAP_A,
                      realmId: REALM_ID,
                      targetKind: 'data-acl',
                      targetKey: 'backups',
                      groupName: 'secops',
                      connectorName: 'Entra',
                    },
                  ]);
                },
              }),
            };
          }
          return {
            where: () => ({
              limit: () => Promise.resolve(currentRow ? [currentRow] : []),
            }),
          };
        },
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          currentRow = {
            id: '33333333-3333-4333-8333-333333333889',
            realmId: REALM_ID,
            kind: 'data-acl',
            name: String(vals.name),
            targetKey: String(vals.targetKey),
            targetSecondary: '',
            targetNodeId: null,
            spec: vals.spec as Record<string, unknown>,
            status: 'active',
            notAfter: null,
            publishedAt: now,
            reached: 1,
            sourceIdpRuleId: MAP_A,
            createdBySubject: ACTOR.subject,
            createdByUsername: ACTOR.username,
            createdAt: now,
            updatedBySubject: ACTOR.subject,
            updatedByUsername: ACTOR.username,
            updatedAt: now,
            deletedBySubject: null,
            deletedByUsername: null,
            deletedAt: null,
          };
          return { returning: () => Promise.resolve([currentRow]) };
        },
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              if (currentRow) {
                currentRow = { ...currentRow, ...patch };
              }
              return Promise.resolve(currentRow ? [currentRow] : []);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const adminNodes = {
      withPower: jest.fn(
        (
          _realmId: string,
          _power: string,
          fn: (client: {
            publishDataAcl: () => Promise<{ reached: number }>;
          }) => Promise<number>,
        ) => fn({ publishDataAcl: () => Promise.resolve({ reached: 1 }) }),
      ),
    } as unknown as AdminNodeService;

    const svc = new DataNodesService(
      db,
      adminNodes,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
      { configured: () => false } as unknown as PrometheusClient,
      testSealer(),
      {
        genesisOrNull: jest.fn().mockResolvedValue(null),
      } as unknown as RealmService,
    );
    jest
      .spyOn(
        svc as unknown as { sweepExpired: () => Promise<number> },
        'sweepExpired',
      )
      .mockResolvedValue(0);

    const realmAccess = {
      assertRealmAccess: jest.fn(() => Promise.resolve()),
    } as unknown as RealmAccessService;
    const ctrl = new DataNodesController(svc, realmAccess);

    const spec = {
      id: 'idp-aaaaaaaa',
      bucket: 'backups',
      defaultDeny: true,
      rules: [
        {
          id: 'idp-aaaaaaaa-1',
          action: 'allow' as const,
          peerKind: 'id' as const,
          peerId: PEER,
          ops: ['get' as const],
          priority: 10,
        },
      ],
      residencyTaints: [],
      residencyRealms: [],
      canaryBucket: false,
      canaryPrefixes: [],
      requireJitDekWrap: false,
      opsPerSec: 0,
      maxConcurrentStreams: 0,
    };

    const mgrCreated = await ctrl.createAcl(
      REALM_ID,
      { name: 'IdP ACL', spec },
      manager,
      ACTOR,
    );
    const mgrUpdated = await ctrl.updateAcl(
      REALM_ID,
      mgrCreated.id,
      { name: 'Manager Renamed' },
      manager,
      ACTOR,
    );
    expect(provenanceQueries).toBe(0);
    for (const view of [mgrCreated, mgrUpdated]) {
      expect(view.sourceIdpRuleId).toBeNull();
      expect(view.idpProvenance).toEqual([]);
    }

    currentRow = null;
    const adminCreated = await ctrl.createAcl(
      REALM_ID,
      { name: 'Admin IdP ACL', spec },
      admin,
      ACTOR,
    );
    const adminUpdated = await ctrl.updateAcl(
      REALM_ID,
      adminCreated.id,
      { name: 'Admin Renamed' },
      admin,
      ACTOR,
    );
    expect(provenanceQueries).toBe(2);
    for (const view of [adminCreated, adminUpdated]) {
      expect(view.sourceIdpRuleId).toBe(MAP_A);
      expect(view.idpProvenance).toEqual([
        { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
      ]);
    }
  });
});
