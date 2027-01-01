import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Metadata,
  status as GrpcStatus,
  type ServiceError,
} from '@grpc/grpc-js';
import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { is, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Actor } from '../common/actor';
import { Reason, reasonToJSON } from '../anchor/gen/anchor/v1/common';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import {
  idpConnectors,
  idpPolicyMappings,
  nodes,
  realms,
  type RealmPolicyRow,
  type RealmPolicyStatus,
} from '../database/schema';
import type { AdminNodeClient } from '../observability/admin-node.client';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmControlService } from '../realm-control/realm-control.service';
import * as idpProvenance from './idp-provenance';
import { PoliciesController } from './policies.controller';
import { ACTIVE_DEFENSE_KINDS, validatePolicySpec } from './policies.dto';
import {
  ACTIVE_DEFENSE_RENEW_AFTER_MS,
  ACTIVE_DEFENSE_WIRE_LEASE_MS,
  PoliciesService,
} from './policies.service';
import type { RealmAccessService } from '../auth/realm-access.service';

const REALM_ID = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE_A = '6f1c2a5e-0000-4000-8000-000000000001';
const NODE_B = '6f1c2a5e-0000-4000-8000-000000000002';
const POLICY_ID = '7f1c2a5e-0000-4000-8000-000000000010';
const ANCHOR_A = `anchor${'a'.repeat(51)}a`;
const ANCHOR_B = `anchor${'b'.repeat(51)}q`;

const ADMIN: GuardianPrincipal = {
  subject: 'sub-admin',
  username: 'admin',
  roles: [GuardianRole.Admin],
  clientId: 'guardian-console',
  scopes: [],
  realmScope: 'all',
};
const MANAGER: GuardianPrincipal = {
  subject: 'sub-mgr',
  username: 'mgr',
  roles: [GuardianRole.Manager],
  clientId: 'guardian-console',
  scopes: [],
  realmScope: 'specific',
};
const AUDITOR: GuardianPrincipal = {
  subject: 'sub-aud',
  username: 'aud',
  roles: [GuardianRole.Auditor],
  clientId: 'guardian-console',
  scopes: [],
  realmScope: 'all',
};
const ACTOR: Actor = {
  subject: 'sub-mgr',
  username: 'mgr',
  sourceAddr: '127.0.0.1',
};

function makeHarness(
  nodeOverrides: Partial<
    Record<
      string,
      Partial<{
        defense: boolean;
        address: string | null;
        status: string;
      }>
    >
  > = {},
) {
  let nextRowSeq = 0;
  const rows: RealmPolicyRow[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const nodeMap = new Map<
    string,
    {
      id: string;
      realmId: string;
      name: string;
      anchorId: string;
      address: string | null;
      status: string;
      defense: boolean;
    }
  >([
    [
      NODE_A,
      {
        id: NODE_A,
        realmId: REALM_ID,
        name: 'ws-1',
        anchorId: ANCHOR_A,
        address: '10.20.0.10',
        status: 'active',
        defense: true,
        ...nodeOverrides[NODE_A],
      },
    ],
    [
      NODE_B,
      {
        id: NODE_B,
        realmId: REALM_ID,
        name: 'honeypot-1',
        anchorId: ANCHOR_B,
        address: '10.20.0.99/24',
        status: 'active',
        defense: true,
        ...nodeOverrides[NODE_B],
      },
    ],
  ]);

  const adminClient = {
    publishPolicyRules: jest.fn().mockResolvedValue({ reached: 2 }),
    deletePolicyRules: jest.fn().mockResolvedValue({ reached: 2 }),
    publishRateLimit: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteRateLimit: jest.fn().mockResolvedValue({ reached: 2 }),
    publishResidency: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteResidency: jest.fn().mockResolvedValue({ reached: 2 }),
    publishCanary: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteCanary: jest.fn().mockResolvedValue({ reached: 2 }),
    publishTarpit: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteTarpit: jest.fn().mockResolvedValue({ reached: 2 }),
    publishMirage: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteMirage: jest.fn().mockResolvedValue({ reached: 2 }),
    publishFreezeEgress: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteFreezeEgress: jest.fn().mockResolvedValue({ reached: 2 }),
    publishRedirect: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteRedirect: jest.fn().mockResolvedValue({ reached: 2 }),
    publishCryptoGate: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteCryptoGate: jest.fn().mockResolvedValue({ reached: 2 }),
    publishDns: jest.fn().mockResolvedValue({ reached: 2 }),
    deleteDns: jest.fn().mockResolvedValue({ reached: 2 }),
  } as unknown as jest.Mocked<AdminNodeClient>;

  const withPower = jest.fn(
    async (
      _realmId: string,
      _power: string,
      fn: (c: AdminNodeClient) => Promise<unknown>,
    ) => fn(adminClient),
  );
  const connectPeer = jest.fn(() => Promise.resolve({}));
  const adminNodes = {
    consoleActs: true,
    adminNodeFor: jest.fn(() => ({ connectPeer })),
    withPower,
  } as unknown as AdminNodeService;

  const events = {
    record: jest.fn((entry: Record<string, unknown>) => {
      recorded.push(entry);
      return Promise.resolve();
    }),
  } as unknown as ControlEventsService;

  const realmControl = {
    block: jest.fn().mockResolvedValue({
      nodeId: NODE_A,
      anchorId: ANCHOR_A,
      reason: 'promoted',
      until: null,
      reached: 2,
    }),
  } as unknown as jest.Mocked<RealmControlService>;

  const realmAccess = {
    assertRealmAccess: jest.fn().mockResolvedValue(undefined),
  } as unknown as RealmAccessService;

  // Lightweight in-memory DB stub tailored to PoliciesService queries
  const service = new PoliciesService(
    {} as Database,
    adminNodes,
    events,
    realmControl,
  );
  // Spy on repository helpers so unit tests focus on policy logic, RBAC, wire marshalling, redaction, and audit events
  const repo = service as unknown as {
    sweepExpiredInDb: (now: Date, realmId?: string) => Promise<number>;
    findNode: (
      realmId: string,
      nodeId: string,
    ) => Promise<{
      id: string;
      realmId: string;
      name: string;
      anchorId: string;
      address: string | null;
      status: string;
      defense: boolean;
    } | null>;
    listRows: (
      realmId: string,
      filter?: { kind?: string; status?: string },
    ) => Promise<RealmPolicyRow[]>;
    findRow: (
      realmId: string,
      policyId: string,
    ) => Promise<RealmPolicyRow | null>;
    findLiveRowByTarget: (
      realmId: string,
      kind: string,
      targetKey: string,
    ) => Promise<RealmPolicyRow | null>;
    upsertActiveRow: (
      values: Partial<RealmPolicyRow>,
      createOnly?: boolean,
    ) => Promise<RealmPolicyRow>;
    updateRow: (
      policyId: string,
      patch: Partial<RealmPolicyRow>,
      allowedStatuses?: readonly RealmPolicyStatus[],
      expectedUpdatedAt?: Date,
      extraWhere?: SQL,
    ) => Promise<RealmPolicyRow | null>;
  };
  jest.spyOn(repo, 'sweepExpiredInDb').mockResolvedValue(0);
  jest.spyOn(repo, 'findNode').mockImplementation((realmId, nodeId) => {
    const n = nodeMap.get(nodeId);
    return Promise.resolve(n && n.realmId === realmId ? n : null);
  });
  jest
    .spyOn(repo, 'listRows')
    .mockImplementation((realmId, filter) =>
      Promise.resolve(
        rows.filter(
          (r) =>
            r.realmId === realmId &&
            (!filter?.kind || r.kind === filter.kind) &&
            (filter?.status
              ? r.status === filter.status
              : r.status === 'active' || r.status === 'paused'),
        ),
      ),
    );
  const findRowSpy = jest
    .spyOn(repo, 'findRow')
    .mockImplementation((realmId, policyId) =>
      Promise.resolve(
        rows.find((r) => r.realmId === realmId && r.id === policyId) ?? null,
      ),
    );
  jest
    .spyOn(repo, 'findLiveRowByTarget')
    .mockImplementation((realmId, kind, targetKey) =>
      Promise.resolve(
        rows.find(
          (r) =>
            r.realmId === realmId &&
            r.kind === kind &&
            r.targetKey === targetKey &&
            r.targetSecondary === '' &&
            (r.status === 'active' || r.status === 'paused'),
        ) ?? null,
      ),
    );
  jest
    .spyOn(repo, 'upsertActiveRow')
    .mockImplementation((values, createOnly) => {
      const now = new Date();
      const existingIdx = rows.findIndex(
        (r) =>
          r.realmId === values.realmId &&
          r.kind === values.kind &&
          r.targetKey === values.targetKey &&
          r.targetSecondary === (values.targetSecondary ?? '') &&
          (r.status === 'active' || r.status === 'paused'),
      );
      if (createOnly && existingIdx >= 0) {
        return Promise.reject(
          Object.assign(new Error('duplicate key'), { code: '23505' }),
        );
      }
      const row: RealmPolicyRow = {
        id:
          existingIdx >= 0
            ? rows[existingIdx].id
            : nextRowSeq++ === 0
              ? POLICY_ID
              : `00000000-0000-4000-8000-0000000000${String(10 + nextRowSeq).padStart(2, '0')}`,
        realmId: values.realmId!,
        kind: values.kind!,
        name: values.name!,
        targetKey: values.targetKey ?? '',
        targetSecondary: values.targetSecondary ?? '',
        targetNodeId: values.targetNodeId ?? null,
        spec: values.spec!,
        status: 'active',
        notAfter: values.notAfter ?? null,
        publishedAt: now,
        reached: values.reached ?? 0,
        sourceIdpRuleId: values.sourceIdpRuleId ?? null,
        createdBySubject: values.createdBySubject ?? ACTOR.subject,
        createdByUsername: values.createdByUsername ?? ACTOR.username,
        createdAt: existingIdx >= 0 ? rows[existingIdx].createdAt : now,
        updatedBySubject: values.updatedBySubject ?? ACTOR.subject,
        updatedByUsername: values.updatedByUsername ?? ACTOR.username,
        updatedAt: now,
        deletedBySubject: null,
        deletedByUsername: null,
        deletedAt: null,
      };
      if (existingIdx >= 0) rows[existingIdx] = row;
      else rows.push(row);
      return Promise.resolve(row);
    });
  const dialect = new PgDialect();
  jest
    .spyOn(repo, 'updateRow')
    .mockImplementation(
      (policyId, patch, allowedStatuses, expectedUpdatedAt, extraWhere) => {
        const idx = rows.findIndex((r) => r.id === policyId);
        if (idx < 0) return Promise.resolve(null);
        const allowed = allowedStatuses ?? ['active', 'paused', 'expired'];
        if (!allowed.includes(rows[idx].status)) return Promise.resolve(null);
        if (
          expectedUpdatedAt &&
          rows[idx].updatedAt instanceof Date &&
          rows[idx].updatedAt.getTime() !== expectedUpdatedAt.getTime()
        ) {
          return Promise.resolve(null);
        }
        if (extraWhere) {
          const query = dialect.sqlToQuery(extraWhere);
          // Match removeUnlocked's CAS predicate: status = 'expired' OR (status = $2 AND updated_at = $3)
          if (
            query.sql ===
            '("realm_policies"."status" = $1 or ("realm_policies"."status" = $2 and "realm_policies"."updated_at" = $3))'
          ) {
            const [expiredStatus, expectedStatus, expectedTs] = query.params;
            const row = rows[idx];
            const rowTs =
              row.updatedAt instanceof Date
                ? row.updatedAt.toISOString()
                : String(row.updatedAt);
            const expectedTsStr =
              expectedTs instanceof Date
                ? expectedTs.toISOString()
                : String(expectedTs);
            const ok =
              row.status === expiredStatus ||
              (row.status === expectedStatus && rowTs === expectedTsStr);
            if (!ok) return Promise.resolve(null);
          } else {
            throw new Error(
              `Unhandled extraWhere SQL in harness: ${query.sql}`,
            );
          }
        }
        rows[idx] = { ...rows[idx], ...patch, updatedAt: new Date() };
        return Promise.resolve(rows[idx]);
      },
    );

  const controller = new PoliciesController(service, realmAccess);
  return {
    rows,
    recorded,
    adminClient,
    connectPeer,
    findRowSpy,
    withPower,
    realmControl,
    realmAccess,
    controller,
    service,
  };
}

describe('PoliciesController & PoliciesService', () => {
  it('allows manager to publish rules and logs zero raw taint labels in control_events', async () => {
    const h = makeHarness();
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Compartment policy',
        spec: {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'r1',
              action: 'allow',
              peerKind: 'taint',
              taint: 'ultra-secret',
              dstKind: 'self',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 50,
            },
          ],
        },
      },
      MANAGER,
      ACTOR,
    );

    expect(created.status).toBe('active');
    expect(h.withPower).toHaveBeenCalledWith(
      REALM_ID,
      'policy',
      expect.any(Function),
    );
    expect(h.adminClient.publishPolicyRules.mock.calls).toHaveLength(1);
    expect(h.recorded).toHaveLength(1);
    expect(h.recorded[0].action).toBe('policy-published');
    expect(JSON.stringify(h.recorded[0].details)).not.toContain('ultra-secret');
  });

  it('redacts taint labels on GET for auditor without policies:write', async () => {
    const h = makeHarness();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Secret rule',
        spec: {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'r1',
              action: 'allow',
              peerKind: 'taint',
              taint: 'alpha-compartment',
              dstKind: 'self',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 50,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );

    const asAuditor = await h.controller.list(REALM_ID, {}, AUDITOR);
    expect(asAuditor).toHaveLength(1);
    expect(JSON.stringify(asAuditor[0].spec)).not.toContain(
      'alpha-compartment',
    );

    const asAdmin = await h.controller.list(REALM_ID, {}, ADMIN);
    expect(JSON.stringify(asAdmin[0].spec)).toContain('alpha-compartment');
  });

  it('persists active defense policies with notAfter: null using a rolling wire lease and allows manager tarpit but blocks manager redirect', async () => {
    const h = makeHarness();
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const farFuture = new Date(Date.now() + 30 * 86_400_000).toISOString();

    const persistentTarpit = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Persistent tarpit',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: {
          id: 't-persist',
          reason: 'scan',
          windowSize: 0,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      MANAGER,
      ACTOR,
    );
    expect(persistentTarpit.notAfter).toBeNull();
    const firstLease = h.adminClient.publishTarpit.mock.calls[0]?.[2];
    const nowNs = BigInt(Date.now()) * 1_000_000n;
    expect(firstLease).toBeGreaterThan(nowNs);
    expect(firstLease).toBeLessThanOrEqual(
      nowNs + BigInt(7 * 86_400_000) * 1_000_000n,
    );

    const longMirage = await h.controller.create(
      REALM_ID,
      {
        kind: 'mirage',
        name: 'Long mirage',
        targetNodeId: NODE_A,
        notAfter: farFuture,
        spec: { id: 'm-long', prefixes: ['10.20.0.240/28'] },
      },
      MANAGER,
      ACTOR,
    );
    expect(longMirage.notAfter).toBe(farFuture);
    const mirageLease = h.adminClient.publishMirage.mock.calls[0]?.[2];
    expect(mirageLease).toBeLessThanOrEqual(
      nowNs + BigInt(7 * 86_400_000) * 1_000_000n,
    );

    // Canary supports persistent notAfterUnixNanos = 0n natively on the wire.
    const persistentCanary = await h.controller.create(
      REALM_ID,
      {
        kind: 'canary',
        name: 'Persistent canary',
        notAfter: null,
        spec: {
          rules: [
            {
              id: 'c-persist',
              dstPrefix: '10.20.0.250/32',
              proto: 6,
              portMin: 445,
              portMax: 445,
              action: 'blackhole',
            },
          ],
        },
      },
      MANAGER,
      ACTOR,
    );
    expect(persistentCanary.notAfter).toBeNull();
    expect(h.adminClient.publishCanary.mock.calls[0]?.[2]).toBe(0n);

    // Manager allowed for tarpit with explicit finite TTL too
    const tp = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Slow scanner',
        targetNodeId: NODE_A,
        notAfter: soon,
        spec: {
          id: 't1',
          reason: 'scan',
          windowSize: 0,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      MANAGER,
      ACTOR,
    );
    expect(tp.kind).toBe('tarpit');
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(2);

    // Deleting a persistent protection stops it on the wire immediately.
    await h.controller.remove(REALM_ID, persistentTarpit.id, MANAGER, ACTOR);
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(1);

    // Manager forbidden for redirect
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'redirect',
          name: 'Honeypot',
          targetNodeId: NODE_A,
          notAfter: soon,
          spec: {
            id: 'rd1',
            reason: 'intrusion',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
        },
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Admin allowed for redirect
    const rd = await h.controller.create(
      REALM_ID,
      {
        kind: 'redirect',
        name: 'Honeypot',
        targetNodeId: NODE_A,
        notAfter: soon,
        spec: {
          id: 'rd1',
          reason: 'intrusion',
          proto: 6,
          portMin: 443,
          portMax: 443,
          honeypotNodeId: NODE_B,
          honeypotPort: 8443,
        },
      },
      ADMIN,
      ACTOR,
    );
    expect(rd.kind).toBe('redirect');
    expect(h.adminClient.publishRedirect.mock.calls).toHaveLength(1);
    const sentRule = h.adminClient.publishRedirect.mock.calls[0]?.[1].rules[0];
    expect(sentRule?.honeypotAddr).toBe('10.20.0.99');
  });

  it('rejects redirect when honeypot node has no overlay IP address', async () => {
    const h = makeHarness();
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const repo = h.service as unknown as {
      findNode: (
        realmId: string,
        nodeId: string,
      ) => Promise<{
        id: string;
        realmId: string;
        name: string;
        anchorId: string;
        address: string | null;
        status: string;
        defense: boolean;
      } | null>;
    };
    jest.spyOn(repo, 'findNode').mockImplementation((realmId, nodeId) => {
      if (nodeId === NODE_A) {
        return Promise.resolve({
          id: NODE_A,
          realmId,
          name: 'ws-1',
          anchorId: ANCHOR_A,
          address: '10.20.0.10',
          status: 'active',
          defense: true,
        });
      }
      if (nodeId === NODE_B) {
        return Promise.resolve({
          id: NODE_B,
          realmId,
          name: 'gateway-no-ip',
          anchorId: ANCHOR_B,
          address: null,
          status: 'active',
          defense: true,
        });
      }
      return Promise.resolve(null);
    });
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'redirect',
          name: 'Bad honeypot',
          targetNodeId: NODE_A,
          notAfter: soon,
          spec: {
            id: 'rd-bad',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(/overlay IP address/);
  });

  it('rejects tarpit, canary, and redirect targeting or redirecting to nodes without defence capability', async () => {
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const noTargetDefense = makeHarness({ [NODE_A]: { defense: false } });
    await expect(
      noTargetDefense.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'No-def tarpit',
          targetNodeId: NODE_A,
          notAfter: soon,
          spec: {
            id: 'tp-no-def',
            dstPrefix: '10.20.0.10/32',
            portMin: 22,
            portMax: 22,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Target node "ws-1" does not have the defence capability enabled.',
      ),
    );
    await expect(
      noTargetDefense.controller.create(
        REALM_ID,
        {
          kind: 'canary',
          name: 'No-def canary',
          targetNodeId: NODE_A,
          notAfter: null,
          spec: {
            rules: [
              {
                id: 'c-1',
                dstPrefix: '10.20.0.250/32',
                proto: 6,
                portMin: 445,
                portMax: 445,
                action: 'banner',
              },
            ],
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Target node "ws-1" does not have the defence capability enabled.',
      ),
    );
    await expect(
      noTargetDefense.controller.create(
        REALM_ID,
        {
          kind: 'redirect',
          name: 'No-def redirect target',
          targetNodeId: NODE_A,
          notAfter: soon,
          spec: {
            id: 'rd-no-def-tgt',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Target node "ws-1" does not have the defence capability enabled.',
      ),
    );

    const noHoneypotDefense = makeHarness({ [NODE_B]: { defense: false } });
    await expect(
      noHoneypotDefense.controller.create(
        REALM_ID,
        {
          kind: 'redirect',
          name: 'No-def redirect honeypot',
          targetNodeId: NODE_A,
          notAfter: soon,
          spec: {
            id: 'rd-no-def-hp',
            proto: 6,
            portMin: 443,
            portMax: 443,
            honeypotNodeId: NODE_B,
            honeypotPort: 8443,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Honeypot node "honeypot-1" does not have the defence capability enabled.',
      ),
    );
  });

  it('rejects invalid active-defense and DNS canary spec fields at DTO validation', () => {
    expect(
      validatePolicySpec('tarpit', { id: 'tp1', jitterPct: 76 }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('tarpit', { id: 'tp1', mode: 'bogus' }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('mirage', {
        id: 'mg1',
        prefixes: ['10.20.99.0/24'],
        densityPct: 101,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('mirage', {
        id: 'mg1',
        prefixes: ['10.20.99.0/24'],
        personaMix: 'solaris',
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('mirage', {
        id: 'mg1',
        prefixes: ['10.20.99.0/24'],
        dnsZone: 'bad zone',
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('mirage', {
        id: 'mg1',
        prefixes: ['10.20.99.0/24'],
        dnsZone: 'CORP.INTERNAL.',
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('redirect', {
        id: 'rd1',
        proto: 6,
        honeypotNodeId: NODE_B,
        honeypotPort: 2222,
        fallback: 'reset',
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('dns', {
        id: 'dns1',
        records: [
          {
            name: 'canary.internal',
            targetAnchorId: ANCHOR_A,
            ttl: 60,
            canary: 'true',
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('dns', {
        id: 'dns1',
        records: [
          {
            name: 'canary.internal',
            targetAnchorId: ANCHOR_A,
            ttl: 60,
            autoQuarantine: true,
            autoQuarantineTtlSec: 604_800,
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('dns', {
        id: 'dns1',
        records: [
          {
            name: 'canary.internal',
            targetAnchorId: ANCHOR_A,
            ttl: 60,
            canary: false,
            autoQuarantine: true,
            autoQuarantineTtlSec: 60,
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePolicySpec('dns', {
        id: 'dns1',
        records: [
          {
            name: 'canary.internal',
            targetAnchorId: ANCHOR_A,
            ttl: 60,
            autoQuarantine: false,
            autoQuarantineTtlSec: 60,
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
  });

  it('retains existing canary defense power during failed update reconciliation', async () => {
    const h = makeHarness();
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'dns',
        name: 'DNS canary',
        spec: {
          id: 'dns-rec',
          records: [
            {
              name: 'canary.internal',
              targetAnchorId: ANCHOR_A,
              ttl: 60,
              canary: true,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );
    h.withPower.mockClear();
    const repo = h.service as unknown as {
      updateRow: () => Promise<RealmPolicyRow | null>;
      findLiveRowByTarget: () => Promise<RealmPolicyRow | null>;
    };
    jest
      .spyOn(repo, 'updateRow')
      .mockRejectedValueOnce(new Error('db write failed'));
    jest.spyOn(repo, 'findLiveRowByTarget').mockResolvedValueOnce(null);

    await expect(
      h.controller.update(
        REALM_ID,
        created.id,
        {
          spec: {
            id: 'dns-rec',
            records: [
              {
                name: 'canary.internal',
                targetAnchorId: ANCHOR_A,
                ttl: 60,
                canary: false,
              },
            ],
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow('db write failed');

    const lastCallPowers = h.withPower.mock.calls.at(-1)?.[1];
    expect(lastCallPowers).toEqual(
      expect.arrayContaining(['policy', 'defense']),
    );
  });

  it('scrubs sensitive taint names from anchor errors before logging', async () => {
    const h = makeHarness();
    h.adminClient.publishPolicyRules.mockRejectedValueOnce(
      new Error('invalid taint name "super-secret-zone"'),
    );

    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'rules',
          name: 'Bad taint',
          spec: {
            defaultDeny: false,
            outboundOnly: false,
            rules: [
              {
                id: 'r1',
                action: 'allow',
                peerKind: 'taint',
                taint: 'super-secret-zone',
                dstKind: 'self',
                proto: 6,
                portMin: 443,
                portMax: 443,
                priority: 1,
              },
            ],
          },
        },
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow();

    expect(JSON.stringify(h.recorded[0])).not.toContain('super-secret-zone');
  });

  it('supports pause, resume, extend, promote-to-block (admin), and delete', async () => {
    const h = makeHarness();
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const later = new Date(Date.now() + 90 * 60_000).toISOString();

    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Slowdown',
        targetNodeId: NODE_A,
        notAfter: soon,
        spec: {
          id: 't1',
          reason: 'scan',
          windowSize: 0,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ADMIN,
      ACTOR,
    );

    const paused = await h.controller.update(
      REALM_ID,
      created.id,
      { status: 'paused' },
      ADMIN,
      ACTOR,
    );
    expect(paused.status).toBe('paused');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(1);

    const resumed = await h.controller.update(
      REALM_ID,
      created.id,
      { status: 'active' },
      ADMIN,
      ACTOR,
    );
    expect(resumed.status).toBe('active');
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(2);

    const extended = await h.controller.extend(
      REALM_ID,
      created.id,
      { notAfter: later },
      ADMIN,
      ACTOR,
    );
    expect(extended.notAfter).toBe(later);

    const promoted = await h.controller.promoteToBlock(
      REALM_ID,
      created.id,
      { reason: 'confirmed attacker' },
      ADMIN,
      ACTOR,
    );
    expect(h.realmControl.block.mock.calls[0]).toEqual([
      REALM_ID,
      NODE_A,
      expect.objectContaining({ reason: 'confirmed attacker' }),
      ACTOR,
    ]);
    expect(promoted.blocked.nodeId).toBe(NODE_A);
    expect(promoted.policy.status).toBe('deleted');
  });

  it('simulates rule evaluation (priority desc, Deny beats Allow on tie, shadow detection, taint redaction)', async () => {
    const h = makeHarness();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Realm rules',
        spec: {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'allow-all-web',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/8',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
            {
              id: 'deny-same-prio',
              action: 'deny',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/24',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
            {
              id: 'shadowed-allow',
              action: 'allow',
              peerKind: 'taint',
              taint: 'secret-team',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/24',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 50,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );

    const res = await h.controller.simulate(
      REALM_ID,
      {
        sourceKind: 'any',
        dstIp: '10.0.0.5',
        proto: 6,
        port: 443,
      },
      AUDITOR,
    );
    expect(res.verdict).toBe('deny');
    expect(res.matchedRuleId).toBe('deny-same-prio');
    expect(res.shadowedRules.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(res)).not.toContain('secret-team');
  });

  it('rejects taint source probing in simulator without policies:write', async () => {
    const h = makeHarness();
    await expect(
      h.controller.simulate(
        REALM_ID,
        {
          sourceKind: 'taint',
          sourceValue: 'secret-team',
          dstIp: '10.0.0.5',
          proto: 6,
          port: 443,
        },
        AUDITOR,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('detects every shadowed rule when multiple lower-priority rules are covered', async () => {
    const h = makeHarness();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Multi-shadow rules',
        spec: {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'top-deny',
              action: 'deny',
              peerKind: 'any',
              dstKind: 'any',
              proto: 0,
              portMin: 0,
              portMax: 0,
              priority: 200,
            },
            {
              id: 'shadowed-1',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/24',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
            {
              id: 'shadowed-2',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.1.0/24',
              proto: 6,
              portMin: 80,
              portMax: 80,
              priority: 50,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );

    const res = await h.controller.simulate(
      REALM_ID,
      { sourceKind: 'any', dstIp: '10.0.0.5', proto: 6, port: 443 },
      ADMIN,
    );
    expect(res.shadowedRules.map((s) => s.ruleId)).toEqual([
      'shadowed-1',
      'shadowed-2',
    ]);
  });

  it('preserves HTTP status and records failed outcome on non-409 wire errors', async () => {
    const h = makeHarness();
    h.adminClient.publishPolicyRules.mockRejectedValueOnce(
      new ServiceUnavailableException(
        'no route while reaching super-secret-zone',
      ),
    );

    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'rules',
          name: 'Unreachable',
          spec: {
            defaultDeny: false,
            outboundOnly: false,
            rules: [
              {
                id: 'r1',
                action: 'allow',
                peerKind: 'taint',
                taint: 'super-secret-zone',
                dstKind: 'self',
                proto: 6,
                portMin: 443,
                portMax: 443,
                priority: 1,
              },
            ],
          },
        },
        MANAGER,
        ACTOR,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(h.recorded[0]).toMatchObject({ outcome: 'failed' });
    expect(JSON.stringify(h.recorded[0])).not.toContain('super-secret-zone');
  });

  function policyRefusal(details: string): ServiceError {
    const info = new BinaryWriter()
      .uint32(10)
      .string(reasonToJSON(Reason.REASON_POLICY_REFUSED))
      .uint32(18)
      .string('anchor.v1')
      .finish();
    const any = new BinaryWriter()
      .uint32(10)
      .string('type.googleapis.com/google.rpc.ErrorInfo')
      .uint32(18)
      .bytes(info)
      .finish();
    const statusBytes = new BinaryWriter()
      .uint32(8)
      .int32(GrpcStatus.PERMISSION_DENIED)
      .uint32(18)
      .string(details)
      .uint32(26)
      .bytes(any)
      .finish();
    const metadata = new Metadata();
    metadata.set('grpc-status-details-bin', Buffer.from(statusBytes));
    return Object.assign(new Error(details), {
      code: GrpcStatus.PERMISSION_DENIED,
      details,
      metadata,
    });
  }

  it('requires policies:write alongside node-control:write on promoteToBlock and rejects expired policies', async () => {
    const h = makeHarness();
    const nodeControlOnly: GuardianPrincipal = {
      subject: 'sa-nc',
      username: 'sa-nc',
      roles: [],
      clientId: 'guardian-sa-nc',
      scopes: ['node-control:write'],
      realmScope: 'all',
    };
    await expect(
      h.controller.promoteToBlock(
        REALM_ID,
        POLICY_ID,
        { reason: 'promote' },
        nodeControlOnly,
        ACTOR,
      ),
    ).rejects.toThrow(ForbiddenException);

    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Slow',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3600_000).toISOString(),
        spec: { id: 't1', windowSize: 16, banner: '', trickleIntervalMs: 0 },
      },
      ADMIN,
      ACTOR,
    );
    h.rows[0].status = 'expired';
    await expect(
      h.controller.promoteToBlock(
        REALM_ID,
        created.id,
        { reason: 'late' },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.controller.update(
        REALM_ID,
        created.id,
        { status: 'paused' },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.controller.extend(
        REALM_ID,
        created.id,
        { notAfter: new Date(Date.now() + 7200_000).toISOString() },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
  });

  it('does not swallow capability refusals on deleteOnWire, while tolerating missing wire policy', async () => {
    const h = makeHarness();
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Realm rules',
        spec: { rules: [] },
      },
      ADMIN,
      ACTOR,
    );
    h.adminClient.deletePolicyRules.mockRejectedValueOnce(
      policyRefusal("this anchor's realm credential does not grant policy"),
    );
    await expect(
      h.controller.remove(REALM_ID, created.id, ADMIN, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(h.rows[0].status).toBe('active');

    h.adminClient.deletePolicyRules.mockRejectedValueOnce(
      policyRefusal('no policy rules held for realm'),
    );
    await expect(
      h.controller.remove(REALM_ID, created.id, ADMIN, ACTOR),
    ).resolves.toMatchObject({ status: 'deleted', reached: 0 });
  });

  it('calls connectPeer before withPower on node-targeted policy publish and masks raw non-HttpException 500s', async () => {
    const h = makeHarness();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Slow',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3600_000).toISOString(),
        spec: { id: 't1', windowSize: 16, banner: '', trickleIntervalMs: 0 },
      },
      ADMIN,
      ACTOR,
    );
    expect(h.connectPeer).toHaveBeenCalledWith(ANCHOR_A, 10_000);
    expect(h.connectPeer.mock.invocationCallOrder[0]).toBeLessThan(
      h.withPower.mock.invocationCallOrder[0],
    );

    h.adminClient.publishTarpit.mockRejectedValueOnce(
      new Error('SELECT secret_col FROM internal_tbl'),
    );
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Boom',
          targetNodeId: NODE_A,
          notAfter: new Date(Date.now() + 3600_000).toISOString(),
          spec: { id: 't2', windowSize: 16, banner: '', trickleIntervalMs: 0 },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(
      new InternalServerErrorException('Policy operation failed.'),
    );
  });

  it('fixes simulateRules id tie-break, CIDR containment shadowing, unknown target 404, taint-oracle closure, and taintsRedacted', async () => {
    const h = makeHarness();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Simulator rules',
        spec: {
          rules: [
            {
              id: 'z-allow',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/24',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
            {
              id: 'a-allow',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'prefix',
              dstPrefix: '10.0.0.0/8',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
            {
              id: 'taint-1',
              action: 'allow',
              peerKind: 'taint',
              taint: 'alpha',
              dstKind: 'prefix',
              dstPrefix: '10.1.0.0/24',
              proto: 6,
              portMin: 80,
              portMax: 80,
              priority: 50,
            },
            {
              id: 'taint-2',
              action: 'allow',
              peerKind: 'taint',
              taint: 'alpha',
              dstKind: 'prefix',
              dstPrefix: '10.1.0.0/24',
              proto: 6,
              portMin: 80,
              portMax: 80,
              priority: 40,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );

    const [viewAsAuditor] = await h.controller.list(REALM_ID, {}, AUDITOR);
    expect(viewAsAuditor.taintsRedacted).toBe(true);
    const [viewAsAdmin] = await h.controller.list(REALM_ID, {}, ADMIN);
    expect(viewAsAdmin.taintsRedacted).toBe(false);

    const asAdmin = await h.controller.simulate(
      REALM_ID,
      { sourceKind: 'any', dstIp: '10.0.0.5', proto: 6, port: 443 },
      ADMIN,
    );
    expect(asAdmin.matchedRuleId).toBe('a-allow');
    expect(asAdmin.shadowedRules.map((s) => s.ruleId)).toEqual([
      'z-allow',
      'taint-2',
    ]);

    const asAuditor = await h.controller.simulate(
      REALM_ID,
      { sourceKind: 'any', dstIp: '10.0.0.5', proto: 6, port: 443 },
      AUDITOR,
    );
    expect(asAuditor.shadowedRules.map((s) => s.ruleId)).toEqual(['z-allow']);

    await expect(
      h.controller.simulate(
        REALM_ID,
        {
          sourceKind: 'any',
          dstIp: '10.0.0.5',
          proto: 6,
          port: 443,
          targetNodeId: '6f1c2a5e-0000-4000-8000-0000000000ff',
        },
        ADMIN,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('skips wire delete for unswept expired policy on remove and returns deleted view in promoteToBlock without redundant final lookup', async () => {
    const h = makeHarness();
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Expiring',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3600_000).toISOString(),
        spec: { id: 't-exp', windowSize: 16, banner: '', trickleIntervalMs: 0 },
      },
      ADMIN,
      ACTOR,
    );
    h.rows[0].notAfter = new Date(Date.now() - 1000);
    h.withPower.mockClear();
    await h.controller.remove(REALM_ID, created.id, ADMIN, ACTOR);
    expect(h.withPower).not.toHaveBeenCalled();

    h.rows.length = 0;
    const p2 = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Promote',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3600_000).toISOString(),
        spec: { id: 't-pro', windowSize: 16, banner: '', trickleIntervalMs: 0 },
      },
      ADMIN,
      ACTOR,
    );
    h.findRowSpy.mockClear();
    const promoted = await h.controller.promoteToBlock(
      REALM_ID,
      p2.id,
      { reason: 'escalate' },
      ADMIN,
      ACTOR,
    );
    expect(promoted.policy.status).toBe('deleted');
    // 1 initial load + 1 reload inside KeyedTurns lock (no 3rd reload after remove)
    expect(h.findRowSpy).toHaveBeenCalledTimes(2);
  });

  it('redacts taints and refuses taint simulation for viewer-only managers', async () => {
    const h = makeHarness();
    const policy = await h.controller.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Tainted rules',
        spec: {
          defaultDeny: true,
          outboundOnly: false,
          rules: [
            {
              id: 'r-secret',
              action: 'allow',
              peerKind: 'taint',
              taint: 'finance-secret',
              dstKind: 'self',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 100,
            },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );

    jest
      .spyOn(h.realmAccess, 'assertRealmAccess')
      .mockImplementation(
        (_realm: string, _user: GuardianPrincipal, access?: string) => {
          if (access === 'operator') {
            return Promise.reject(new ForbiddenException('viewer only'));
          }
          return Promise.resolve();
        },
      );

    const listed = await h.controller.list(REALM_ID, {}, MANAGER);
    expect(listed[0].taintsRedacted).toBe(true);
    expect(JSON.stringify(listed)).not.toContain('finance-secret');

    const single = await h.controller.get(REALM_ID, policy.id, MANAGER);
    expect(single.taintsRedacted).toBe(true);
    expect(JSON.stringify(single)).not.toContain('finance-secret');

    await expect(
      h.controller.simulate(
        REALM_ID,
        {
          sourceKind: 'taint',
          sourceValue: 'finance-secret',
          dstIp: '10.0.0.1',
          proto: 6,
          port: 443,
        },
        MANAGER,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('connects honeypot peer for redirects and compensates wire deletes on create 23505 and updateLoaded null', async () => {
    const h = makeHarness();

    const notAfter = new Date(Date.now() + 3600_000).toISOString();
    await h.controller.create(
      REALM_ID,
      {
        kind: 'redirect',
        name: 'Redirect test',
        targetNodeId: NODE_A,
        notAfter,
        spec: {
          id: 'rd-conn',
          proto: 6,
          portMin: 22,
          portMax: 22,
          honeypotNodeId: NODE_B,
          honeypotPort: 2222,
        },
      },
      ADMIN,
      ACTOR,
    );
    expect(h.connectPeer).toHaveBeenCalledWith(ANCHOR_A, expect.any(Number));
    expect(h.connectPeer).toHaveBeenCalledWith(ANCHOR_B, expect.any(Number));

    // Branch 1: create fails with 23505 when NO live row exists -> deleteTarpit cleans up wire
    h.adminClient.deleteTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          upsertActiveRow: () => Promise<RealmPolicyRow>;
        },
        'upsertActiveRow',
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Race tarpit',
          targetNodeId: NODE_A,
          notAfter,
          spec: {
            id: 'tp-race',
            windowSize: 16,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.deleteTarpit.mock.calls).toContainEqual([
      ANCHOR_A,
      expect.any(Number),
    ]);

    // Branch 2: create hits 23505 while winning live row exists -> re-publish winner, do NOT deleteTarpit
    const existing = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Winning tarpit',
        targetNodeId: NODE_A,
        notAfter,
        spec: {
          id: 'tp-win',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ADMIN,
      ACTOR,
    );
    h.adminClient.deleteTarpit.mockClear();
    h.adminClient.publishTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          upsertActiveRow: () => Promise<RealmPolicyRow>;
        },
        'upsertActiveRow',
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('duplicate key'), { code: '23505' }),
      );
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Losing tarpit',
          targetNodeId: NODE_A,
          notAfter,
          spec: {
            id: 'tp-lose',
            windowSize: 32,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(2);
    expect(h.adminClient.publishTarpit.mock.calls[1][1].id).toBe('tp-win');

    // Branch 3: updateLoaded DB throw while row remains active -> re-publish existing spec, do NOT deleteTarpit
    h.adminClient.deleteTarpit.mockClear();
    h.adminClient.publishTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          updateRow: () => Promise<RealmPolicyRow | null>;
        },
        'updateRow',
      )
      .mockRejectedValueOnce(new Error('db write lost'));
    await expect(
      h.controller.update(
        REALM_ID,
        existing.id,
        {
          spec: {
            id: 'tp-bad-update',
            windowSize: 24,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(2);
    expect(h.adminClient.publishTarpit.mock.calls[1][1].id).toBe('tp-win');

    // Branch 4: updateLoaded returns null after row was deleted in DB -> deleteTarpit cleans up wire (no re-publish)
    h.adminClient.deleteTarpit.mockClear();
    h.adminClient.publishTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          findLiveRowByTarget: () => Promise<RealmPolicyRow | null>;
        },
        'findLiveRowByTarget',
      )
      .mockResolvedValueOnce(null);
    jest
      .spyOn(
        h.service as unknown as {
          updateRow: () => Promise<RealmPolicyRow | null>;
        },
        'updateRow',
      )
      .mockResolvedValueOnce(null);
    await expect(
      h.controller.update(
        REALM_ID,
        existing.id,
        { name: 'Renamed' },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(1);
    expect(h.adminClient.deleteTarpit.mock.calls).toContainEqual([
      ANCHOR_A,
      expect.any(Number),
    ]);

    // Branch 5: re-publish fails with gRPC INVALID_ARGUMENT (400) -> fall back to deleteTarpit
    h.adminClient.deleteTarpit.mockClear();
    h.adminClient.publishTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          updateRow: () => Promise<RealmPolicyRow | null>;
        },
        'updateRow',
      )
      .mockRejectedValueOnce(new Error('db write lost'));
    const invalidErr: ServiceError = Object.assign(
      new Error('it would end before now'),
      {
        code: GrpcStatus.INVALID_ARGUMENT,
        details: 'it would end before now',
        metadata: new Metadata(),
      },
    );
    h.adminClient.publishTarpit
      .mockResolvedValueOnce({ reached: 2 })
      .mockRejectedValueOnce(invalidErr);
    await expect(
      h.controller.update(
        REALM_ID,
        existing.id,
        { name: 'Trigger fallback' },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.deleteTarpit.mock.calls).toContainEqual([
      ANCHOR_A,
      expect.any(Number),
    ]);

    // Branch 6: re-publish fails with gRPC NOT_FOUND (404 peer unknown) -> do NOT delete active policy
    h.adminClient.deleteTarpit.mockClear();
    h.adminClient.publishTarpit.mockClear();
    jest
      .spyOn(
        h.service as unknown as {
          updateRow: () => Promise<RealmPolicyRow | null>;
        },
        'updateRow',
      )
      .mockRejectedValueOnce(new Error('db write lost'));
    const notFoundErr: ServiceError = Object.assign(new Error('peer unknown'), {
      code: GrpcStatus.NOT_FOUND,
      details: 'peer unknown',
      metadata: new Metadata(),
    });
    h.adminClient.publishTarpit
      .mockResolvedValueOnce({ reached: 2 })
      .mockRejectedValueOnce(notFoundErr);
    await expect(
      h.controller.update(
        REALM_ID,
        existing.id,
        { name: 'Keep enforcement' },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
  });

  it('holds the policy turn lock across re-read, block, and remove in promoteToBlock so a concurrent delete prevents blocking', async () => {
    const h = makeHarness();
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Race tarpit',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: {
          id: 'tp-race',
          proto: 6,
          portMin: 22,
          portMax: 22,
          delayMs: 200,
        },
      },
      ADMIN,
      ACTOR,
    );
    const lockKey = `${REALM_ID}:tarpit:${ANCHOR_A}`;
    let releaseLock!: () => void;
    const held = (
      h.service as unknown as {
        turns: { run: <T>(k: string, fn: () => Promise<T>) => Promise<T> };
      }
    ).turns.run(
      lockKey,
      () => new Promise<void>((resolve) => (releaseLock = resolve)),
    );

    const blockSpy = jest.spyOn(h.realmControl, 'block');
    const promote = h.controller.promoteToBlock(
      REALM_ID,
      created.id,
      { reason: 'race-promote' },
      ADMIN,
      ACTOR,
    );
    // Wait a tick for promoteToBlock to load the row and queue behind the lock.
    await new Promise((resolve) => setImmediate(resolve));
    // While the lock is held, mark the policy deleted (simulating a concurrent delete).
    h.rows[0].status = 'deleted';
    releaseLock();
    await held;

    await expect(promote).rejects.toBeInstanceOf(ConflictException);
    expect(blockSpy).not.toHaveBeenCalled();
  });

  it('requests policy+defense powers when clearing canary DNS or rolling back a canary DNS create', async () => {
    const h = makeHarness();
    const withPower = jest.spyOn(
      (h.service as unknown as { adminNodes: { withPower: jest.Mock } })
        .adminNodes,
      'withPower',
    );
    const created = await h.controller.create(
      REALM_ID,
      {
        kind: 'dns',
        name: 'Canary DNS',
        spec: {
          id: 'dns-canary-1',
          records: [
            { name: 'trap.internal', targetAnchorId: ANCHOR_A, canary: true },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );
    expect(withPower).toHaveBeenLastCalledWith(
      REALM_ID,
      ['policy', 'defense'],
      expect.any(Function),
    );

    // Clearing canary still requires defense because the live wire entry carries canary: true.
    withPower.mockClear();
    await h.controller.update(
      REALM_ID,
      created.id,
      {
        spec: {
          id: 'dns-canary-1',
          records: [
            { name: 'trap.internal', targetAnchorId: ANCHOR_A, canary: false },
          ],
        },
      },
      ADMIN,
      ACTOR,
    );
    expect(withPower).toHaveBeenCalledWith(
      REALM_ID,
      ['policy', 'defense'],
      expect.any(Function),
    );

    // Create rollback of a canary DNS entry also requires defense to delete the orphaned wire policy.
    withPower.mockClear();
    h.rows.length = 0;
    jest
      .spyOn(
        h.service as unknown as { upsertActiveRow: () => Promise<unknown> },
        'upsertActiveRow',
      )
      .mockRejectedValueOnce(new Error('db unavailable'));
    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'dns',
          name: 'Rollback Canary DNS',
          spec: {
            id: 'dns-canary-2',
            records: [
              {
                name: 'trap2.internal',
                targetAnchorId: ANCHOR_A,
                canary: true,
              },
            ],
          },
        },
        ADMIN,
        ACTOR,
      ),
    ).rejects.toThrow('db unavailable');
    expect(withPower).toHaveBeenLastCalledWith(
      REALM_ID,
      ['policy', 'defense'],
      expect.any(Function),
    );
  });

  it('renews rolling wire leases for stale persistent active-defense policies and skips deleted or fresh rows', async () => {
    const h = makeHarness();
    const now = new Date();
    const stalePublishedAt = new Date(
      now.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS - 60_000,
    );
    const freshPublishedAt = new Date(now.getTime() - 60_000);

    const staleTarpit = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Stale persistent tarpit',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: {
          id: 'tp-stale',
          reason: 'scan',
          windowSize: 0,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ADMIN,
      ACTOR,
    );
    const staleRow = h.rows.find((r) => r.id === staleTarpit.id)!;
    staleRow.publishedAt = stalePublishedAt;

    const freshMirage = await h.controller.create(
      REALM_ID,
      {
        kind: 'mirage',
        name: 'Fresh persistent mirage',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: { id: 'mir-fresh', prefixes: ['10.20.0.240/28'] },
      },
      ADMIN,
      ACTOR,
    );
    h.rows.find((r) => r.id === freshMirage.id)!.publishedAt = freshPublishedAt;

    const deletedFreeze = await h.controller.create(
      REALM_ID,
      {
        kind: 'freeze-egress',
        name: 'Deleted freeze',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: { id: 'fe-del', reason: 'investigating' },
      },
      ADMIN,
      ACTOR,
    );
    const deletedRow = h.rows.find((r) => r.id === deletedFreeze.id)!;
    deletedRow.publishedAt = stalePublishedAt;
    deletedRow.status = 'deleted';

    h.adminClient.publishTarpit.mockClear();
    h.adminClient.publishMirage.mockClear();
    h.adminClient.publishFreezeEgress.mockClear();

    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: (at: Date) => Promise<RealmPolicyRow[]>;
    };
    jest
      .spyOn(repo, 'findDueActiveDefenseLeases')
      .mockImplementation((at) =>
        Promise.resolve(
          h.rows.filter(
            (r) =>
              r.status === 'active' &&
              (r.notAfter === null || r.notAfter.getTime() > at.getTime()) &&
              (!r.publishedAt ||
                r.publishedAt.getTime() <=
                  at.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS),
          ),
        ),
      );

    const count = await h.service.renewActiveDefenseLeases(now);
    expect(count).toBe(1);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(1);
    const renewedLease = h.adminClient.publishTarpit.mock.calls[0]?.[2];
    expect(renewedLease).toBeGreaterThanOrEqual(
      BigInt(
        Math.floor(Date.now() / 1000) * 1000 +
          ACTIVE_DEFENSE_WIRE_LEASE_MS -
          5000,
      ) * 1_000_000n,
    );
    expect(h.adminClient.publishMirage.mock.calls).toHaveLength(0);
    expect(h.adminClient.publishFreezeEgress.mock.calls).toHaveLength(0);
    expect(
      h.rows.find((r) => r.id === staleTarpit.id)!.publishedAt!.getTime(),
    ).toBeGreaterThan(stalePublishedAt.getTime());

    // Overlapping renewal calls share one in-flight pass and never double-publish.
    h.rows.find((r) => r.id === staleTarpit.id)!.publishedAt = stalePublishedAt;
    h.adminClient.publishTarpit.mockClear();
    const [r1, r2] = await Promise.all([
      h.service.renewActiveDefenseLeases(now),
      h.service.renewActiveDefenseLeases(now),
    ]);
    expect(r1).toBe(1);
    expect(r2).toBe(1);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(1);
  });
});

describe('PoliciesService lease renewal lifecycle, mid-pass expiry, and SQL narrowing', () => {
  const makeLifecycleHarness = (options?: {
    firstRound?: Promise<void>;
    consoleActs?: boolean;
    db?: Database;
  }) => {
    const adminClient = {
      publishTarpit: jest.fn().mockResolvedValue({ reached: 1 }),
      publishMirage: jest.fn().mockResolvedValue({ reached: 1 }),
      publishFreezeEgress: jest.fn().mockResolvedValue({ reached: 1 }),
      publishRedirect: jest.fn().mockResolvedValue({ reached: 1 }),
    } as unknown as jest.Mocked<AdminNodeClient>;
    const withPower = jest.fn(
      async (
        _realmId: string,
        _power: unknown,
        fn: (c: AdminNodeClient) => Promise<unknown>,
      ) => fn(adminClient),
    );
    const adminNodes = {
      consoleActs: options?.consoleActs ?? true,
      firstRound: options?.firstRound,
      adminNodeFor: jest.fn(() => ({
        connectPeer: jest.fn().mockResolvedValue({}),
      })),
      withPower,
    } as unknown as AdminNodeService;
    const events = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as ControlEventsService;
    const service = new PoliciesService(
      options?.db ?? ({} as Database),
      adminNodes,
      events,
      {} as RealmControlService,
    );
    return { service, adminClient, withPower, adminNodes };
  };

  it('waits for adminNodes.firstRound before running startup lease renewal', async () => {
    let resolveFirstRound!: () => void;
    const firstRound = new Promise<void>((resolve) => {
      resolveFirstRound = resolve;
    });
    const staleRow: RealmPolicyRow = {
      id: POLICY_ID,
      realmId: REALM_ID,
      kind: 'tarpit',
      name: 'Persistent tarpit',
      targetKey: ANCHOR_A,
      targetSecondary: '',
      targetNodeId: NODE_A,
      spec: { id: 'tp-1', mode: 'slow', ports: [22] },
      status: 'active',
      notAfter: null,
      publishedAt: new Date(
        Date.now() - ACTIVE_DEFENSE_RENEW_AFTER_MS - 60_000,
      ),
      reached: 1,
      sourceIdpRuleId: null,
      createdBySubject: 'sub',
      createdByUsername: 'admin',
      createdAt: new Date(),
      updatedBySubject: 'sub',
      updatedByUsername: 'admin',
      updatedAt: new Date(),
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const h = makeLifecycleHarness({ firstRound });
    const repo = h.service as unknown as {
      sweepExpiredInDb: () => Promise<number>;
      findDueActiveDefenseLeases: () => Promise<RealmPolicyRow[]>;
      findNode: () => Promise<unknown>;
      findRow: () => Promise<RealmPolicyRow | null>;
      updateRow: () => Promise<RealmPolicyRow | null>;
    };
    const sweepSpy = jest.spyOn(repo, 'sweepExpiredInDb').mockResolvedValue(0);
    jest.spyOn(repo, 'findNode').mockResolvedValue({
      id: NODE_A,
      realmId: REALM_ID,
      name: 'ws-1',
      anchorId: ANCHOR_A,
      address: '10.20.0.10',
      status: 'active',
      defense: true,
    });
    jest
      .spyOn(repo, 'findDueActiveDefenseLeases')
      .mockResolvedValue([staleRow]);
    jest.spyOn(repo, 'findRow').mockResolvedValue(staleRow);
    jest.spyOn(repo, 'updateRow').mockResolvedValue(staleRow);

    h.service.onApplicationBootstrap();
    // Wait for any premature immediate everyHour renewal to settle.
    await new Promise((r) => setImmediate(r));
    expect(sweepSpy).toHaveBeenCalledTimes(1);
    expect(h.withPower).not.toHaveBeenCalled();

    resolveFirstRound();
    await firstRound;
    // Wait for the .then renewal continuation.
    await new Promise((r) => setImmediate(r));
    expect(h.withPower).toHaveBeenCalledTimes(1);

    await h.service.onApplicationShutdown();
  });

  it('onApplicationShutdown awaits an in-flight lease renewal', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = makeLifecycleHarness();
    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: () => Promise<RealmPolicyRow[]>;
    };
    jest
      .spyOn(repo, 'findDueActiveDefenseLeases')
      .mockImplementation(async () => {
        await gate;
        return [];
      });

    const renewal = h.service.renewActiveDefenseLeases(new Date());
    let shutdownDone = false;
    const shutdownPromise = Promise.resolve(
      h.service.onApplicationShutdown(),
    ).then(() => {
      shutdownDone = true;
    });
    await Promise.resolve();
    expect(shutdownDone).toBe(false);

    release();
    await renewal;
    await shutdownPromise;
    expect(shutdownDone).toBe(true);
  });

  it('skips renewing a policy that expires mid-pass before its lock turn', async () => {
    const passStart = new Date(Date.now() - 10_000);
    const expiredMidPass: RealmPolicyRow = {
      id: POLICY_ID,
      realmId: REALM_ID,
      kind: 'tarpit',
      name: 'Expires mid-pass',
      targetKey: ANCHOR_A,
      targetSecondary: '',
      targetNodeId: NODE_A,
      spec: { id: 'tp-mid', mode: 'slow', ports: [22] },
      status: 'active',
      // Future relative to passStart (T-10s), already past relative to Date.now().
      notAfter: new Date(Date.now() - 1_000),
      // Older than ACTIVE_DEFENSE_WIRE_LEASE_MS so it passes the short-TTL guard.
      publishedAt: new Date(Date.now() - 8 * 86_400_000),
      reached: 1,
      sourceIdpRuleId: null,
      createdBySubject: 'sub',
      createdByUsername: 'admin',
      createdAt: new Date(),
      updatedBySubject: 'sub',
      updatedByUsername: 'admin',
      updatedAt: new Date(),
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const h = makeLifecycleHarness();
    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: () => Promise<RealmPolicyRow[]>;
      findNode: () => Promise<unknown>;
      findRow: () => Promise<RealmPolicyRow | null>;
      updateRow: () => Promise<RealmPolicyRow | null>;
    };
    jest.spyOn(repo, 'findNode').mockResolvedValue({
      id: NODE_A,
      realmId: REALM_ID,
      name: 'ws-1',
      anchorId: ANCHOR_A,
      address: '10.20.0.10',
      status: 'active',
      defense: true,
    });
    jest
      .spyOn(repo, 'findDueActiveDefenseLeases')
      .mockResolvedValue([expiredMidPass]);
    jest.spyOn(repo, 'findRow').mockResolvedValue(expiredMidPass);
    jest.spyOn(repo, 'updateRow').mockResolvedValue(expiredMidPass);

    const renewed = await h.service.renewActiveDefenseLeases(passStart);
    expect(renewed).toBe(0);
    expect(h.withPower).not.toHaveBeenCalled();
  });

  it('findDueActiveDefenseLeases narrows select columns (omits spec) and joins active realms and nodes', async () => {
    const innerJoin = jest.fn().mockReturnThis();
    const where = jest.fn().mockResolvedValue([]);
    const from = jest.fn().mockReturnValue({ innerJoin, where });
    const select = jest.fn().mockReturnValue({ from });
    const db = { select } as unknown as Database;

    const now = new Date('2026-12-27T12:00:00.000Z');
    const h = makeLifecycleHarness({ db });
    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: (now: Date) => Promise<unknown[]>;
    };
    await repo.findDueActiveDefenseLeases(now);

    expect(select).toHaveBeenCalledTimes(1);
    const selectArg = (select.mock.calls as unknown[][])[0]?.[0] as
      Record<string, unknown> | undefined;
    expect(selectArg).toBeDefined();
    expect(Object.keys(selectArg!).sort()).toEqual([
      'id',
      'kind',
      'realmId',
      'targetKey',
    ]);
    expect(selectArg).not.toHaveProperty('spec');
    expect(selectArg).not.toHaveProperty('notAfter');
    expect(selectArg).not.toHaveProperty('publishedAt');
    expect(innerJoin).toHaveBeenCalledTimes(2);
    expect(where).toHaveBeenCalledTimes(1);

    const dialect = new PgDialect();
    const joinCalls = innerJoin.mock.calls as unknown[][];
    expect(joinCalls[0]?.[0]).toBe(realms);
    const join1 = dialect.sqlToQuery(joinCalls[0]?.[1] as SQL);
    expect(join1.sql).toBe(
      '("realms"."id" = "realm_policies"."realm_id" and "realms"."status" = $1)',
    );
    expect(join1.params).toEqual(['active']);

    expect(joinCalls[1]?.[0]).toBe(nodes);
    const join2 = dialect.sqlToQuery(joinCalls[1]?.[1] as SQL);
    expect(join2.sql).toBe(
      '("nodes"."id" = "realm_policies"."target_node_id" and "nodes"."status" = $1)',
    );
    expect(join2.params).toEqual(['active']);

    const whereQuery = dialect.sqlToQuery(
      (where.mock.calls as unknown[][])[0]?.[0] as SQL,
    );
    const kindPlaceholders = ACTIVE_DEFENSE_KINDS.map(
      (_, i) => `$${i + 2}`,
    ).join(', ');
    const nowIdx = ACTIVE_DEFENSE_KINDS.length + 2;
    const staleIdx = nowIdx + 1;
    const leaseIdx = nowIdx + 2;
    const staleBefore = new Date(now.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS);
    expect(whereQuery.sql).toBe(
      `("realm_policies"."status" = $1 and "realm_policies"."kind" in (${kindPlaceholders}) and ("realm_policies"."not_after" is null or "realm_policies"."not_after" > $${nowIdx}) and ("realm_policies"."published_at" is null or "realm_policies"."published_at" <= $${staleIdx}) and ("realm_policies"."not_after" is null or "realm_policies"."published_at" is null or "realm_policies"."not_after" > "realm_policies"."published_at" + ($${leaseIdx} * interval '1 millisecond')))`,
    );
    expect(whereQuery.params).toEqual([
      'active',
      ...ACTIVE_DEFENSE_KINDS,
      now.toISOString(),
      staleBefore.toISOString(),
      ACTIVE_DEFENSE_WIRE_LEASE_MS,
    ]);
  });

  it('handles legacy short-TTL skip, publishedAt null, per-row isolation, !consoleActs, stopping, and PUT clearing notAfter', async () => {
    const h = makeHarness();
    const now = new Date();
    const stalePublishedAt = new Date(
      now.getTime() - ACTIVE_DEFENSE_RENEW_AFTER_MS - 60_000,
    );

    const shortTtl = await h.controller.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Legacy short TTL',
        targetNodeId: NODE_A,
        notAfter: new Date(now.getTime() + 2 * 24 * 3_600_000).toISOString(),
        spec: { id: 'tp-short', mode: 'labrea', ports: [22] },
      },
      ADMIN,
      ACTOR,
    );
    const shortRow = h.rows.find((r) => r.id === shortTtl.id)!;
    shortRow.publishedAt = stalePublishedAt;
    shortRow.notAfter = new Date(
      stalePublishedAt.getTime() + ACTIVE_DEFENSE_WIRE_LEASE_MS - 60_000,
    );

    const nullPub = await h.controller.create(
      REALM_ID,
      {
        kind: 'mirage',
        name: 'Never published',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: { id: 'mir-null', prefixes: ['10.20.0.240/28'] },
      },
      ADMIN,
      ACTOR,
    );
    h.rows.find((r) => r.id === nullPub.id)!.publishedAt = null;

    const brokenRedirect = await h.controller.create(
      REALM_ID,
      {
        kind: 'redirect',
        name: 'Broken redirect',
        targetNodeId: NODE_A,
        notAfter: null,
        spec: {
          id: 'rd-broken',
          honeypotNodeId: NODE_B,
          proto: 6,
          ports: [22],
          fallback: 'drop',
        },
      },
      ADMIN,
      ACTOR,
    );
    const brokenRow = h.rows.find((r) => r.id === brokenRedirect.id)!;
    brokenRow.publishedAt = stalePublishedAt;
    brokenRow.spec = {
      id: 'rd-broken',
      honeypotNodeId: '00000000-0000-4000-8000-000000000099',
      proto: 6,
      ports: [22],
      fallback: 'drop',
    };

    h.adminClient.publishTarpit.mockClear();
    h.adminClient.publishMirage.mockClear();
    h.adminClient.publishRedirect.mockClear();

    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: () => Promise<RealmPolicyRow[]>;
    };
    jest
      .spyOn(repo, 'findDueActiveDefenseLeases')
      .mockResolvedValue([
        brokenRow,
        shortRow,
        h.rows.find((r) => r.id === nullPub.id)!,
      ]);

    const renewed = await h.service.renewActiveDefenseLeases(now);
    expect(renewed).toBe(1);
    expect(h.adminClient.publishMirage.mock.calls).toHaveLength(1);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(0);
    expect(h.adminClient.publishRedirect.mock.calls).toHaveLength(0);

    // PUT clearing notAfter sets notAfter: null (persistent).
    const cleared = await h.controller.update(
      REALM_ID,
      shortTtl.id,
      { notAfter: null },
      ADMIN,
      ACTOR,
    );
    expect(cleared.notAfter).toBeNull();

    // !consoleActs returns 0 immediately.
    const disabled = makeLifecycleHarness({ consoleActs: false });
    expect(await disabled.service.renewActiveDefenseLeases(now)).toBe(0);
    expect(disabled.withPower).not.toHaveBeenCalled();

    // stopping returns 0 immediately.
    await h.service.onApplicationShutdown();
    expect(await h.service.renewActiveDefenseLeases(now)).toBe(0);
  });

  it('captures publishedAt BEFORE wireNotAfter/RPC so finite windows just over ACTIVE_DEFENSE_WIRE_LEASE_MS still renew', async () => {
    jest.useFakeTimers();
    try {
      const t0 = new Date('2026-06-01T00:00:00.000Z');
      jest.setSystemTime(t0);

      let storedRow: RealmPolicyRow | null = null;
      const db = {
        transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
          const tx = {
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: () => Promise.resolve([]),
                  }),
                }),
              }),
            }),
            insert: () => ({
              values: (vals: Record<string, unknown>) => ({
                returning: () => {
                  storedRow = {
                    id: POLICY_ID,
                    realmId: String(vals.realmId),
                    kind: vals.kind as RealmPolicyRow['kind'],
                    name: String(vals.name),
                    targetKey: String(vals.targetKey),
                    targetSecondary:
                      typeof vals.targetSecondary === 'string'
                        ? vals.targetSecondary
                        : '',
                    targetNodeId: (vals.targetNodeId as string | null) ?? null,
                    spec: vals.spec as Record<string, unknown>,
                    status: 'active',
                    notAfter: (vals.notAfter as Date | null) ?? null,
                    publishedAt: (vals.publishedAt as Date | null) ?? null,
                    reached: Number(vals.reached ?? 0),
                    sourceIdpRuleId:
                      (vals.sourceIdpRuleId as string | null | undefined) ??
                      null,
                    createdBySubject: String(vals.createdBySubject),
                    createdByUsername:
                      (vals.createdByUsername as string | null) ?? null,
                    createdAt: new Date(),
                    updatedBySubject: String(vals.updatedBySubject),
                    updatedByUsername:
                      (vals.updatedByUsername as string | null) ?? null,
                    updatedAt: new Date(),
                    deletedBySubject: null,
                    deletedByUsername: null,
                    deletedAt: null,
                  };
                  return Promise.resolve([storedRow]);
                },
              }),
            }),
          };
          return fn(tx);
        },
      } as unknown as Database;

      const h = makeLifecycleHarness({ db });
      const repo = h.service as unknown as {
        sweepExpiredInDb: () => Promise<number>;
        findNode: () => Promise<unknown>;
        findRow: () => Promise<RealmPolicyRow | null>;
        findDueActiveDefenseLeases: () => Promise<RealmPolicyRow[]>;
        updateRow: (
          id: string,
          patch: Partial<RealmPolicyRow>,
        ) => Promise<RealmPolicyRow | null>;
      };
      jest.spyOn(repo, 'sweepExpiredInDb').mockResolvedValue(0);
      jest.spyOn(repo, 'findNode').mockResolvedValue({
        id: NODE_A,
        realmId: REALM_ID,
        name: 'ws-1',
        anchorId: ANCHOR_A,
        address: '10.20.0.10',
        status: 'active',
        defense: true,
      });

      // Simulate a 20s RPC round trip during publishTarpit.
      h.adminClient.publishTarpit.mockImplementation(() => {
        jest.advanceTimersByTime(20_000);
        return Promise.resolve({ reached: 1 });
      });

      // Finite window 10s past ACTIVE_DEFENSE_WIRE_LEASE_MS (inside SPREAD_MS).
      const notAfter = new Date(
        t0.getTime() + ACTIVE_DEFENSE_WIRE_LEASE_MS + 10_000,
      );
      await h.service.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Borderline window',
          targetNodeId: NODE_A,
          notAfter: notAfter.toISOString(),
          spec: {
            id: 'tp-border',
            reason: 'scan',
            windowSize: 0,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        ACTOR,
        true,
        true,
      );

      expect(storedRow).not.toBeNull();
      expect(storedRow!.publishedAt?.getTime()).toBe(t0.getTime());

      // Advance past ACTIVE_DEFENSE_RENEW_AFTER_MS and confirm lease renews.
      jest.advanceTimersByTime(ACTIVE_DEFENSE_RENEW_AFTER_MS + 60_000);
      jest
        .spyOn(repo, 'findRow')
        .mockImplementation(() => Promise.resolve(storedRow));
      jest
        .spyOn(repo, 'findDueActiveDefenseLeases')
        .mockImplementation(() =>
          Promise.resolve(storedRow ? [storedRow] : []),
        );
      jest.spyOn(repo, 'updateRow').mockImplementation((_id, patch) => {
        if (storedRow) Object.assign(storedRow, patch);
        return Promise.resolve(storedRow);
      });

      const renewStart = Date.now();
      const renewed = await h.service.renewActiveDefenseLeases(new Date());
      expect(renewed).toBe(1);
      expect(storedRow!.publishedAt?.getTime()).toBe(renewStart);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reconciles wire and reports concurrent change when removeUnlocked loses CAS after deleteOnWire, and tolerates sweepExpiredInDb when wireDeleted is false', async () => {
    const h = makeHarness();
    const created = await h.service.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Race delete tarpit',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: {
          id: 'tp-del-race',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ACTOR,
      true,
      true,
    );

    const repo = h.service as unknown as {
      updateRow: (
        policyId: string,
        patch: Partial<RealmPolicyRow>,
        allowedStatuses?: readonly RealmPolicyStatus[],
        expectedUpdatedAt?: Date,
        extraWhere?: SQL,
      ) => Promise<RealmPolicyRow | null>;
    };
    const dialect = new PgDialect();
    const reconcileSpy = jest.spyOn(
      h.service as unknown as { reconcileWireToDb: () => Promise<void> },
      'reconcileWireToDb',
    );
    const baseUpdate = repo.updateRow;
    const updateSpy = jest.spyOn(repo, 'updateRow');
    updateSpy.mockResolvedValueOnce(null);

    await expect(
      h.service.remove(REALM_ID, created.id, ACTOR, true),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy.mock.calls[0]?.[3]).toBeUndefined();
    const casWhere = updateSpy.mock.calls[0]?.[4];
    expect(is(casWhere, SQL)).toBe(true);
    expect(dialect.sqlToQuery(casWhere!).sql).toBe(
      `("realm_policies"."status" = $1 or ("realm_policies"."status" = $2 and "realm_policies"."updated_at" = $3))`,
    );

    // updateRow throwing after wireDeleted must reconcile wire before rethrowing.
    reconcileSpy.mockClear();
    updateSpy.mockRejectedValueOnce(new Error('db write failed'));
    await expect(
      h.service.remove(REALM_ID, created.id, ACTOR, true),
    ).rejects.toThrow('db write failed');
    expect(reconcileSpy).toHaveBeenCalledTimes(1);

    // Expired row (wireDeleted === false) with no expectedUpdatedAt: sweepExpiredInDb
    // bumps updatedAt and sets status='expired', which must NOT fail remove().
    const row = h.rows.find((r) => r.id === created.id)!;
    const expiredAt = new Date(Date.now() - 60_000);
    row.notAfter = expiredAt;
    row.status = 'expired';
    row.updatedAt = new Date(row.updatedAt.getTime() + 5_000);
    updateSpy.mockImplementationOnce(baseUpdate);
    await expect(
      h.service.remove(REALM_ID, created.id, ACTOR, true),
    ).resolves.toMatchObject({ id: created.id, status: 'deleted', reached: 0 });
    expect(updateSpy.mock.calls[2]?.[3]).toBeUndefined();
    expect(is(updateSpy.mock.calls[2]?.[4], SQL)).toBe(true);
  });

  it('enforces createOnly pre-check/upsertActiveRow race, remove expectedUpdatedAt mismatch/CAS failure, and promoteToBlock concurrent-edit reconcileWireToDb', async () => {
    const h = makeHarness();
    const first = await h.service.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Initial rules',
        targetNodeId: null,
        notAfter: null,
        spec: {
          defaultDeny: false,
          rules: [],
        },
      },
      ACTOR,
      true,
      true,
    );

    // 1. create(..., createOnly=true) pre-check rejects existing live row with zero extra wire publish.
    // Wire a tiny db.select stub backed by h.rows for create()'s direct pre-check query.
    let precheckMiss = false;
    (
      h.service as unknown as {
        db: {
          select: () => {
            from: () => {
              where: () => {
                limit: () => Promise<RealmPolicyRow[]>;
              };
            };
          };
        };
      }
    ).db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              if (precheckMiss) {
                precheckMiss = false;
                return Promise.resolve([]);
              }
              return Promise.resolve(
                h.rows.filter(
                  (r) =>
                    r.realmId === REALM_ID &&
                    r.kind === 'rules' &&
                    r.targetKey === '' &&
                    (r.status === 'active' || r.status === 'paused'),
                ),
              );
            },
          }),
        }),
      }),
    };
    h.adminClient.publishPolicyRules.mockClear();
    await expect(
      h.service.create(
        REALM_ID,
        {
          kind: 'rules',
          name: 'Duplicate rules',
          targetNodeId: null,
          notAfter: null,
          spec: { defaultDeny: false, rules: [] },
        },
        ACTOR,
        true,
        true,
        true,
      ),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.publishPolicyRules.mock.calls).toHaveLength(0);

    // 2. create(..., createOnly=true) race: pre-check misses, concurrent writer inserts before upsertActiveRow -> 23505 triggers reconcileWireToDb.
    const reconcileSpy = jest.spyOn(
      h.service as unknown as { reconcileWireToDb: () => Promise<void> },
      'reconcileWireToDb',
    );
    precheckMiss = true;
    await expect(
      h.service.create(
        REALM_ID,
        {
          kind: 'rules',
          name: 'Racing rules',
          targetNodeId: null,
          notAfter: null,
          spec: { defaultDeny: false, rules: [] },
        },
        ACTOR,
        true,
        true,
        true,
      ),
    ).rejects.toThrow(ConflictException);
    expect(reconcileSpy).toHaveBeenCalledTimes(1);

    // 3. remove(..., expectedUpdatedAt) mismatch rejects with zero wire delete.
    h.adminClient.deletePolicyRules.mockClear();
    const stale = new Date(new Date(first.updatedAt).getTime() - 10_000);
    await expect(
      h.service.remove(REALM_ID, first.id, ACTOR, true, stale),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(h.adminClient.deletePolicyRules.mock.calls).toHaveLength(0);

    // 4. remove(..., expectedUpdatedAt) CAS miss after deleteOnWire reconciles wire and throws conflict.
    reconcileSpy.mockClear();
    const row = h.rows.find((r) => r.id === first.id)!;
    const expectedTs = new Date(row.updatedAt.getTime());
    h.adminClient.deletePolicyRules.mockImplementationOnce(() => {
      // Simulate concurrent edit bumping updatedAt while deleteOnWire is in flight.
      row.updatedAt = new Date(row.updatedAt.getTime() + 5_000);
      return Promise.resolve({ reached: 1 });
    });
    await expect(
      h.service.remove(REALM_ID, first.id, ACTOR, true, expectedTs),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(reconcileSpy).toHaveBeenCalledTimes(1);

    // 5. promoteToBlock concurrent edit during deleteOnWire reconciles wire and throws conflict.
    const tarpit = await h.service.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Promote race tarpit',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: {
          id: 'tp-promote-race',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ACTOR,
      true,
      true,
    );
    reconcileSpy.mockClear();
    const tarpitIdx = h.rows.findIndex((r) => r.id === tarpit.id);
    h.adminClient.deleteTarpit.mockImplementationOnce(() => {
      const cur = h.rows[tarpitIdx];
      h.rows[tarpitIdx] = {
        ...cur,
        updatedAt: new Date(cur.updatedAt.getTime() + 5_000),
      };
      return Promise.resolve({ reached: 1 });
    });
    await expect(
      h.service.promoteToBlock(
        REALM_ID,
        tarpit.id,
        { reason: 'lateral scan' },
        ACTOR,
        true,
      ),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
  });

  it('renews and reconciles pre-patch active-defense and redirect policies targeting defense: false nodes', async () => {
    const h = makeHarness({
      [NODE_A]: { defense: false },
      [NODE_B]: { defense: false },
    });
    const stale = new Date(Date.now() - 8 * 86_400_000);
    const redirectRow: RealmPolicyRow = {
      id: '00000000-0000-4000-8000-000000000099',
      realmId: REALM_ID,
      kind: 'redirect',
      name: 'Pre-patch redirect',
      targetNodeId: NODE_A,
      targetKey: ANCHOR_A,
      targetSecondary: '',
      spec: {
        id: 'rd-prepatch',
        dstPrefix: '10.0.0.0/24',
        proto: 6,
        portMin: 80,
        portMax: 80,
        honeypotNodeId: NODE_B,
        honeypotPort: 8080,
        fallback: 'drop',
      },
      status: 'active',
      notAfter: null,
      publishedAt: stale,
      reached: 1,
      sourceIdpRuleId: null,
      createdBySubject: ACTOR.subject,
      createdByUsername: ACTOR.username,
      createdAt: stale,
      updatedBySubject: ACTOR.subject,
      updatedByUsername: ACTOR.username,
      updatedAt: stale,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    h.rows.push(redirectRow);

    const repo = h.service as unknown as {
      findDueActiveDefenseLeases: () => Promise<
        { id: string; realmId: string; kind: string; targetKey: string }[]
      >;
      reconcileWireToDb: (
        realmId: string,
        kind: string,
        targetKey: string,
      ) => Promise<void>;
    };
    jest.spyOn(repo, 'findDueActiveDefenseLeases').mockResolvedValueOnce([
      {
        id: redirectRow.id,
        realmId: REALM_ID,
        kind: 'redirect',
        targetKey: ANCHOR_A,
      },
    ]);

    const renewed = await h.service.renewActiveDefenseLeases();
    expect(renewed).toBe(1);
    expect(h.adminClient.publishRedirect.mock.calls).toHaveLength(1);

    h.adminClient.publishRedirect.mockClear();
    h.adminClient.deleteRedirect.mockClear();
    await repo.reconcileWireToDb(REALM_ID, 'redirect', ANCHOR_A);
    expect(h.adminClient.publishRedirect.mock.calls).toHaveLength(1);
    expect(h.adminClient.deleteRedirect.mock.calls).toHaveLength(0);
  });

  it('guards paused and unswept-expired deletes via CAS, tolerates mid-delete sweepExpiredInDb, reconciles with publish counts on updateRow throw, and rejects real upsertActiveRow(createOnly=true)', async () => {
    const h = makeHarness();

    // 1. Paused row concurrently resumed (status -> active, updatedAt bumped) loses CAS with ConflictException.
    const paused = await h.service.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Paused CAS tarpit',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: {
          id: 'tp-paused-cas',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ACTOR,
      true,
      true,
    );
    const pausedRow = h.rows.find((r) => r.id === paused.id)!;
    pausedRow.status = 'paused';
    const pausedUpdatedAt = new Date(pausedRow.updatedAt.getTime());
    const repo = h.service as unknown as {
      updateRow: (
        policyId: string,
        patch: Partial<RealmPolicyRow>,
        allowedStatuses?: readonly RealmPolicyStatus[],
        expectedUpdatedAt?: Date,
        extraWhere?: SQL,
      ) => Promise<RealmPolicyRow | null>;
      upsertActiveRow: (
        values: Partial<RealmPolicyRow>,
        createOnly?: boolean,
      ) => Promise<RealmPolicyRow>;
    };
    const origUpdateRow = repo.updateRow;
    const updateRowSpy = jest.spyOn(repo, 'updateRow');
    updateRowSpy.mockImplementationOnce(
      (id, patch, allowed, expTs, extraWhere) => {
        pausedRow.status = 'active';
        pausedRow.updatedAt = new Date(pausedUpdatedAt.getTime() + 5_000);
        return origUpdateRow(id, patch, allowed, expTs, extraWhere);
      },
    );
    h.adminClient.deleteTarpit.mockClear();
    await expect(
      h.service.remove(REALM_ID, paused.id, ACTOR, true),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
    expect(pausedRow.status).toBe('active');

    // 2. Unswept-expired row concurrently upserted to active loses CAS with ConflictException.
    pausedRow.status = 'active';
    pausedRow.notAfter = new Date(Date.now() - 60_000);
    const unsweptUpdatedAt = new Date(pausedRow.updatedAt.getTime());
    updateRowSpy.mockImplementationOnce(
      (id, patch, allowed, expTs, extraWhere) => {
        pausedRow.notAfter = new Date(Date.now() + 3_600_000);
        pausedRow.updatedAt = new Date(unsweptUpdatedAt.getTime() + 5_000);
        return origUpdateRow(id, patch, allowed, expTs, extraWhere);
      },
    );
    await expect(
      h.service.remove(REALM_ID, paused.id, ACTOR, true),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(0);
    expect(pausedRow.status).toBe('active');

    // 3. Mid-deleteOnWire sweepExpiredInDb sets status='expired' and bumps updatedAt -> resolves deleted with 0 redundant delete.
    const live = await h.service.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Sweep mid-delete rules',
        targetNodeId: null,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: { defaultDeny: false, rules: [] },
      },
      ACTOR,
      true,
      true,
    );
    const liveRow = h.rows.find((r) => r.id === live.id)!;
    h.adminClient.deletePolicyRules.mockClear();
    h.adminClient.deletePolicyRules.mockImplementationOnce(() => {
      liveRow.status = 'expired';
      liveRow.updatedAt = new Date(liveRow.updatedAt.getTime() + 10_000);
      return Promise.resolve({ reached: 2 });
    });
    await expect(
      h.service.remove(REALM_ID, live.id, ACTOR, true),
    ).resolves.toMatchObject({ id: live.id, status: 'deleted', reached: 2 });
    expect(h.adminClient.deletePolicyRules.mock.calls).toHaveLength(1);

    // 4. updateRow throwing after wireDeleted runs real reconcileWireToDb and re-publishes live active policy on wire.
    const tarpit = await h.service.create(
      REALM_ID,
      {
        kind: 'tarpit',
        name: 'Throw reconcile tarpit',
        targetNodeId: NODE_A,
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        spec: {
          id: 'tp-throw-reconcile',
          windowSize: 16,
          banner: '',
          trickleIntervalMs: 0,
        },
      },
      ACTOR,
      true,
      true,
    );
    h.adminClient.publishTarpit.mockClear();
    h.adminClient.deleteTarpit.mockClear();
    updateRowSpy.mockRejectedValueOnce(new Error('db write boom'));
    await expect(
      h.service.remove(REALM_ID, tarpit.id, ACTOR, true),
    ).rejects.toThrow('db write boom');
    expect(h.adminClient.deleteTarpit.mock.calls).toHaveLength(1);
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(1);

    const rules = await h.service.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Throw reconcile rules',
        targetNodeId: null,
        notAfter: null,
        spec: { defaultDeny: false, rules: [] },
      },
      ACTOR,
      true,
      true,
    );
    h.adminClient.publishPolicyRules.mockClear();
    h.adminClient.deletePolicyRules.mockClear();
    updateRowSpy.mockRejectedValueOnce(new Error('db rules boom'));
    await expect(
      h.service.remove(REALM_ID, rules.id, ACTOR, true),
    ).rejects.toThrow('db rules boom');
    expect(h.adminClient.deletePolicyRules.mock.calls).toHaveLength(1);
    expect(h.adminClient.publishPolicyRules.mock.calls).toHaveLength(1);

    // 5. Real upsertActiveRow(..., true) throws ConflictException against an existing live row.
    const realSvc = new PoliciesService(
      {
        transaction: <T>(
          fn: (tx: {
            select: () => {
              from: () => {
                where: () => {
                  for: () => { limit: () => Promise<RealmPolicyRow[]> };
                };
              };
            };
          }) => Promise<T>,
        ) =>
          fn({
            select: () => ({
              from: () => ({
                where: () => ({
                  for: () => ({
                    limit: () => Promise.resolve([liveRow]),
                  }),
                }),
              }),
            }),
          }),
      } as unknown as Database,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as RealmControlService,
    );
    await expect(
      (
        realSvc as unknown as {
          upsertActiveRow: (
            values: Partial<RealmPolicyRow>,
            createOnly?: boolean,
          ) => Promise<RealmPolicyRow>;
        }
      ).upsertActiveRow(
        {
          realmId: REALM_ID,
          kind: 'rules',
          name: 'Duplicate',
          targetKey: '',
          targetSecondary: '',
          spec: { defaultDeny: false, rules: [] },
          createdBySubject: ACTOR.subject,
          createdByUsername: ACTOR.username,
          updatedBySubject: ACTOR.subject,
          updatedByUsername: ACTOR.username,
        },
        true,
      ),
    ).rejects.toThrow('Policy changed concurrently; please reload and retry.');
  });

  it('exposes sourceIdpRuleId and batched server-derived idpProvenance on PolicyView across list and get', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const MAP_B = 'bbbbbbbb-2222-4222-8222-222222222222';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const manualRow: RealmPolicyRow = {
      id: '7f1c2a5e-0000-4000-8000-000000000101',
      realmId: REALM_ID,
      kind: 'rules',
      name: 'Manual',
      targetKey: 'anchor-manual',
      targetSecondary: '',
      targetNodeId: null,
      spec: { defaultDeny: true, rules: [{ id: 'manual-1' }] },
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
    const mergedRow: RealmPolicyRow = {
      ...manualRow,
      id: '7f1c2a5e-0000-4000-8000-000000000102',
      name: 'Merged',
      targetKey: '',
      sourceIdpRuleId: null,
      spec: {
        defaultDeny: true,
        rules: [
          { id: 'manual-1' },
          { id: 'idp-bbbbbbbb-1' },
          { id: 'idp-aaaaaaaa-1' },
        ],
      },
    };
    const exactRow: RealmPolicyRow = {
      ...manualRow,
      id: '7f1c2a5e-0000-4000-8000-000000000103',
      name: 'Exact',
      targetKey: '',
      sourceIdpRuleId: MAP_A,
      spec: { defaultDeny: true, rules: [{ id: 'idp-aaaaaaaa-1' }] },
    };

    let provenanceQueries = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          expect(table).toBe(idpPolicyMappings);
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
                      targetKind: 'network-rules',
                      targetKey: '',
                      groupName: 'secops',
                      connectorName: 'Okta',
                    },
                    {
                      id: MAP_B,
                      realmId: REALM_ID,
                      targetKind: 'network-rules',
                      targetKey: '',
                      groupName: 'admins',
                      connectorName: 'Entra',
                    },
                  ]);
                },
              };
            },
          };
        },
      }),
    } as unknown as Database;

    const svc = new PoliciesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as RealmControlService,
    );
    const repo = svc as unknown as {
      sweepExpiredInDb: () => Promise<number>;
      listRows: () => Promise<RealmPolicyRow[]>;
      findRow: (realmId: string, id: string) => Promise<RealmPolicyRow | null>;
    };
    jest.spyOn(repo, 'sweepExpiredInDb').mockResolvedValue(0);
    jest
      .spyOn(repo, 'listRows')
      .mockResolvedValue([manualRow, mergedRow, exactRow]);
    jest
      .spyOn(repo, 'findRow')
      .mockImplementation((_r, id) =>
        Promise.resolve(
          [manualRow, mergedRow, exactRow].find((r) => r.id === id) ?? null,
        ),
      );

    // 3 rows (1 manual, 1 merged prefix, 1 exact) -> ONE batched provenance query
    const listed = await svc.list(REALM_ID, {}, true, true);
    expect(provenanceQueries).toBe(1);
    expect(listed[0]).toMatchObject({
      id: manualRow.id,
      sourceIdpRuleId: null,
      idpProvenance: [],
    });
    expect(listed[1]).toMatchObject({
      id: mergedRow.id,
      sourceIdpRuleId: null,
      idpProvenance: [
        { mappingId: MAP_B, groupName: 'admins', connectorName: 'Entra' },
        { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
      ],
    });
    expect(listed[2]).toMatchObject({
      id: exactRow.id,
      sourceIdpRuleId: MAP_A,
      idpProvenance: [
        { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
      ],
    });

    // get() on plain manual row -> 0 extra DB queries
    provenanceQueries = 0;
    const gotManual = await svc.get(REALM_ID, manualRow.id, true, true);
    expect(provenanceQueries).toBe(0);
    expect(gotManual.sourceIdpRuleId).toBeNull();
    expect(gotManual.idpProvenance).toEqual([]);

    // get() on merged row -> resolves provenance via prefix
    const gotMerged = await svc.get(REALM_ID, mergedRow.id, true, true);
    expect(provenanceQueries).toBe(1);
    expect(gotMerged.sourceIdpRuleId).toBeNull();
    expect(gotMerged.idpProvenance).toEqual([
      { mappingId: MAP_B, groupName: 'admins', connectorName: 'Entra' },
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Okta' },
    ]);

    // Default service calls (includeIdpProvenance omitted/false) fail closed with 0 DB queries
    provenanceQueries = 0;
    const listedDefault = await svc.list(REALM_ID, {}, true);
    expect(provenanceQueries).toBe(0);
    expect(listedDefault[1]).toMatchObject({
      id: mergedRow.id,
      sourceIdpRuleId: null,
      idpProvenance: [],
    });
    expect(listedDefault[2]).toMatchObject({
      id: exactRow.id,
      sourceIdpRuleId: null,
      idpProvenance: [],
    });
    const gotExactDefault = await svc.get(REALM_ID, exactRow.id, true);
    expect(provenanceQueries).toBe(0);
    expect(gotExactDefault.sourceIdpRuleId).toBeNull();
    expect(gotExactDefault.idpProvenance).toEqual([]);
  });

  it('gates IdP provenance on idp-integrations:read in PoliciesController (admin & auditor see it; manager & SA do not)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const exactRow: RealmPolicyRow = {
      id: '7f1c2a5e-0000-4000-8000-000000000201',
      realmId: REALM_ID,
      kind: 'rules',
      name: 'Exact',
      targetKey: '',
      targetSecondary: '',
      targetNodeId: null,
      spec: { defaultDeny: true, rules: [{ id: 'idp-aaaaaaaa-1' }] },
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

    const saPoliciesRead: GuardianPrincipal = {
      kind: 'service',
      subject: 'sa-pol',
      username: 'sa-pol',
      roles: [],
      serviceAccountId: 'sa-uuid',
      clientId: 'sa-pol',
      realmScope: 'specific',
      scopes: ['policies:read', 'policies:write'],
    };

    let provenanceQueries = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          expect(table).toBe(idpPolicyMappings);
          return {
            innerJoin: () => ({
              where: () => {
                provenanceQueries++;
                return Promise.resolve([
                  {
                    id: MAP_A,
                    realmId: REALM_ID,
                    targetKind: 'network-rules',
                    targetKey: '',
                    groupName: 'secops',
                    connectorName: 'Okta',
                  },
                ]);
              },
            }),
          };
        },
      }),
    } as unknown as Database;

    const svc = new PoliciesService(
      db,
      {} as AdminNodeService,
      {} as ControlEventsService,
      {} as RealmControlService,
    );
    const repo = svc as unknown as {
      sweepExpiredInDb: () => Promise<number>;
      listRows: () => Promise<RealmPolicyRow[]>;
      findRow: () => Promise<RealmPolicyRow | null>;
    };
    jest.spyOn(repo, 'sweepExpiredInDb').mockResolvedValue(0);
    jest.spyOn(repo, 'listRows').mockResolvedValue([exactRow]);
    jest.spyOn(repo, 'findRow').mockResolvedValue(exactRow);

    const realmAccess = {
      assertRealmAccess: jest.fn(() => Promise.resolve()),
    } as unknown as RealmAccessService;
    const ctrl = new PoliciesController(svc, realmAccess);

    // Manager and service account: 0 provenance queries, sourceIdpRuleId null, idpProvenance []
    provenanceQueries = 0;
    const mgrList = await ctrl.list(REALM_ID, {}, MANAGER);
    const mgrGet = await ctrl.get(REALM_ID, exactRow.id, MANAGER);
    const saList = await ctrl.list(REALM_ID, {}, saPoliciesRead);
    const saGet = await ctrl.get(REALM_ID, exactRow.id, saPoliciesRead);
    expect(provenanceQueries).toBe(0);
    for (const view of [...mgrList, mgrGet, ...saList, saGet]) {
      expect(view.sourceIdpRuleId).toBeNull();
      expect(view.idpProvenance).toEqual([]);
    }

    // Admin and auditor: receive provenance
    const adminList = await ctrl.list(REALM_ID, {}, ADMIN);
    const audGet = await ctrl.get(REALM_ID, exactRow.id, AUDITOR);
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

  it('clears sourceIdpRuleId atomically when update removes all idp-<8hex>-* rules for that mapping', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const h = makeHarness();
    const created = await h.service.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'IdP rules',
        spec: {
          defaultDeny: true,
          rules: [
            {
              id: 'idp-aaaaaaaa-1',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'any',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 10,
            },
          ],
        },
      },
      ACTOR,
      true,
      false,
      false,
      false,
      MAP_A,
    );
    expect(h.rows[0].sourceIdpRuleId).toBe(MAP_A);

    await h.service.update(
      REALM_ID,
      created.id,
      {
        spec: {
          defaultDeny: true,
          rules: [
            {
              id: 'manual-1',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'any',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 10,
            },
          ],
        },
      },
      ACTOR,
      true,
      false,
      undefined,
      false,
    );
    expect(h.rows[0].sourceIdpRuleId).toBeNull();
  });

  it('returns idpProvenance on create and update including taintsRedacted=true with provenance', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const h = makeHarness();
    const db = (h.service as unknown as { db: Database }).db;
    (db as unknown as { select: unknown }).select = () => ({
      from: (table: unknown) => {
        expect(table).toBe(idpPolicyMappings);
        return {
          innerJoin: () => ({
            where: () =>
              Promise.resolve([
                {
                  id: MAP_A,
                  realmId: REALM_ID,
                  targetKind: 'network-rules',
                  targetKey: '',
                  groupName: 'secops',
                  connectorName: 'Entra',
                },
              ]),
          }),
        };
      },
    });

    const created = await h.service.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'IdP taint rules',
        spec: {
          defaultDeny: true,
          rules: [
            {
              id: 'idp-aaaaaaaa-1',
              action: 'allow',
              peerKind: 'taint',
              taint: 'finance',
              dstKind: 'any',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 10,
            },
          ],
        },
      },
      ACTOR,
      true,
      false,
      false,
      true,
      MAP_A,
    );
    expect(created.taintsRedacted).toBe(false);
    expect(created.sourceIdpRuleId).toBe(MAP_A);
    expect(created.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);

    const updated = await h.service.update(
      REALM_ID,
      created.id,
      { name: 'Renamed' },
      ACTOR,
      false,
      false,
      undefined,
      true,
    );
    expect(updated.taintsRedacted).toBe(true);
    expect(updated.sourceIdpRuleId).toBe(MAP_A);
    expect(updated.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);
  });

  it('gates IdP provenance on write endpoints in PoliciesController (manager gets none with 0 queries; admin gets resolved provenance)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const h = makeHarness();
    let provenanceQueries = 0;
    const db = (h.service as unknown as { db: Database }).db;
    (db as unknown as { select: unknown }).select = () => ({
      from: (table: unknown) => {
        expect(table).toBe(idpPolicyMappings);
        return {
          innerJoin: () => ({
            where: () => {
              provenanceQueries++;
              return Promise.resolve([
                {
                  id: MAP_A,
                  realmId: REALM_ID,
                  targetKind: 'network-rules',
                  targetKey: '',
                  groupName: 'secops',
                  connectorName: 'Entra',
                },
              ]);
            },
          }),
        };
      },
    });

    const dto = {
      kind: 'rules' as const,
      name: 'IdP rules',
      spec: {
        defaultDeny: true,
        rules: [
          {
            id: 'idp-aaaaaaaa-1',
            action: 'allow',
            peerKind: 'any',
            dstKind: 'any',
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 10,
          },
        ],
      },
    };
    const later = new Date(Date.now() + 3_600_000).toISOString();

    const mgrCreated = await h.controller.create(REALM_ID, dto, MANAGER, ACTOR);
    // Simulate an IdP-linked row persisted in Postgres (e.g. compiled mapping).
    h.rows[0].sourceIdpRuleId = MAP_A;
    const mgrUpdated = await h.controller.update(
      REALM_ID,
      mgrCreated.id,
      { name: 'Manager Renamed' },
      MANAGER,
      ACTOR,
    );
    const mgrExtended = await h.controller.extend(
      REALM_ID,
      mgrCreated.id,
      { notAfter: later },
      MANAGER,
      ACTOR,
    );
    expect(provenanceQueries).toBe(0);
    for (const view of [mgrCreated, mgrUpdated, mgrExtended]) {
      expect(view.sourceIdpRuleId).toBeNull();
      expect(view.idpProvenance).toEqual([]);
    }

    const adminCreated = await h.controller.create(REALM_ID, dto, ADMIN, ACTOR);
    const adminRow = h.rows.find((r) => r.id === adminCreated.id)!;
    adminRow.sourceIdpRuleId = MAP_A;
    const adminUpdated = await h.controller.update(
      REALM_ID,
      adminCreated.id,
      { name: 'Admin Renamed' },
      ADMIN,
      ACTOR,
    );
    const adminExtended = await h.controller.extend(
      REALM_ID,
      adminCreated.id,
      { notAfter: later },
      ADMIN,
      ACTOR,
    );
    expect(provenanceQueries).toBe(3);
    expect(adminCreated.sourceIdpRuleId).toBeNull();
    expect(adminCreated.idpProvenance).toEqual([
      { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
    ]);
    for (const view of [adminUpdated, adminExtended]) {
      expect(view.sourceIdpRuleId).toBe(MAP_A);
      expect(view.idpProvenance).toEqual([
        { mappingId: MAP_A, groupName: 'secops', connectorName: 'Entra' },
      ]);
    }
  });

  it('clears stale sourceIdpRuleId and returns idpProvenance: [] on manual create(..., createOnly=false) via real upsertActiveRow', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const now = new Date('2027-01-01T00:00:00.000Z');
    let storedRow: RealmPolicyRow = {
      id: POLICY_ID,
      realmId: REALM_ID,
      kind: 'rules',
      name: 'IdP rules',
      targetKey: '',
      targetSecondary: '',
      targetNodeId: null,
      spec: {
        defaultDeny: true,
        rules: [
          {
            id: 'idp-aaaaaaaa-1',
            action: 'allow',
            peerKind: 'any',
            dstKind: 'any',
            proto: 6,
            portMin: 443,
            portMax: 443,
            priority: 10,
          },
        ],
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

    const capturedSet: Array<Record<string, unknown>> = [];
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
                      targetKind: 'network-rules',
                      targetKey: '',
                      groupName: 'secops',
                      connectorName: 'Entra',
                    },
                  ]);
                },
              }),
            };
          }
          throw new Error('Unexpected select table');
        },
      }),
      transaction: <T>(
        fn: (tx: {
          select: () => {
            from: () => {
              where: () => {
                for: () => { limit: () => Promise<RealmPolicyRow[]> };
              };
            };
          };
          update: () => {
            set: (patch: Record<string, unknown>) => {
              where: () => { returning: () => Promise<RealmPolicyRow[]> };
            };
          };
        }) => Promise<T>,
      ) =>
        fn({
          select: () => ({
            from: () => ({
              where: () => ({
                for: () => ({
                  limit: () => Promise.resolve([storedRow]),
                }),
              }),
            }),
          }),
          update: () => ({
            set: (patch: Record<string, unknown>) => {
              capturedSet.push(patch);
              storedRow = {
                ...storedRow,
                ...(patch as Partial<RealmPolicyRow>),
              };
              return {
                where: () => ({
                  returning: () => Promise.resolve([storedRow]),
                }),
              };
            },
          }),
        }),
    } as unknown as Database;

    const adminClient = {
      publishPolicyRules: jest.fn().mockResolvedValue({ reached: 1 }),
    };
    const svc = new PoliciesService(
      db,
      {
        withPower: (
          _realmId: string,
          _power: unknown,
          fn: (c: typeof adminClient) => Promise<unknown>,
        ) => fn(adminClient),
      } as unknown as AdminNodeService,
      {
        record: jest.fn().mockResolvedValue(undefined),
      } as unknown as ControlEventsService,
      {} as RealmControlService,
    );

    const sweepSpy = jest
      .spyOn(
        svc as unknown as { sweepExpiredInDb: () => Promise<number> },
        'sweepExpiredInDb',
      )
      .mockResolvedValue(0);

    const view = await svc.create(
      REALM_ID,
      {
        kind: 'rules',
        name: 'Manual replacement',
        spec: {
          defaultDeny: true,
          rules: [
            {
              id: 'manual-1',
              action: 'allow',
              peerKind: 'any',
              dstKind: 'any',
              proto: 6,
              portMin: 443,
              portMax: 443,
              priority: 10,
            },
          ],
        },
      },
      ACTOR,
      true,
      false,
      false, // createOnly = false
      true, // includeIdpProvenance
    );
    sweepSpy.mockRestore();

    expect(capturedSet).toHaveLength(1);
    expect(capturedSet[0]).toHaveProperty('sourceIdpRuleId', null);
    expect(storedRow.sourceIdpRuleId).toBeNull();
    expect(view.sourceIdpRuleId).toBeNull();
    expect(view.idpProvenance).toEqual([]);
    expect(provenanceQueries).toBe(0);
  });

  it('gates IdP provenance on promoteToBlock in PoliciesController (manager strips sourceIdpRuleId; admin keeps it; both skip provenance queries)', async () => {
    const MAP_A = 'aaaaaaaa-1111-4111-8111-111111111111';
    const h = makeHarness();
    let provenanceQueries = 0;
    const db = (h.service as unknown as { db: Database }).db;
    (db as unknown as { select: unknown }).select = () => ({
      from: (table: unknown) => {
        expect(table).toBe(idpPolicyMappings);
        return {
          innerJoin: () => ({
            where: () => {
              provenanceQueries++;
              return Promise.resolve([]);
            },
          }),
        };
      },
    });
    const resolveSpy = jest.spyOn(idpProvenance, 'resolveIdpProvenance');
    try {
      const later = new Date(Date.now() + 3_600_000).toISOString();
      const mgrPolicy = await h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Mgr tarpit',
          targetNodeId: NODE_A,
          notAfter: later,
          spec: {
            id: 't-mgr',
            windowSize: 16,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        MANAGER,
        ACTOR,
      );
      h.rows.find((r) => r.id === mgrPolicy.id)!.sourceIdpRuleId = MAP_A;
      resolveSpy.mockClear();

      const mgrPromoted = await h.controller.promoteToBlock(
        REALM_ID,
        mgrPolicy.id,
        { reason: 'escalate' },
        MANAGER,
        ACTOR,
      );
      expect(mgrPromoted.policy.sourceIdpRuleId).toBeNull();
      expect(mgrPromoted.policy.idpProvenance).toEqual([]);
      expect(provenanceQueries).toBe(0);
      expect(resolveSpy).not.toHaveBeenCalled();

      const adminPolicy = await h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Admin tarpit',
          targetNodeId: NODE_A,
          notAfter: later,
          spec: {
            id: 't-admin',
            windowSize: 16,
            banner: '',
            trickleIntervalMs: 0,
          },
        },
        ADMIN,
        ACTOR,
      );
      h.rows.find((r) => r.id === adminPolicy.id)!.sourceIdpRuleId = MAP_A;
      resolveSpy.mockClear();

      const adminPromoted = await h.controller.promoteToBlock(
        REALM_ID,
        adminPolicy.id,
        { reason: 'escalate' },
        ADMIN,
        ACTOR,
      );
      expect(adminPromoted.policy.sourceIdpRuleId).toBe(MAP_A);
      expect(adminPromoted.policy.idpProvenance).toEqual([]);
      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      resolveSpy.mockRestore();
    }
  });
});
