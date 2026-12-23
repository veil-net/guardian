import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { Actor } from '../common/actor';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Database } from '../database/database.module';
import type { RealmPolicyRow } from '../database/schema';
import type { AdminNodeClient } from '../observability/admin-node.client';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmControlService } from '../realm-control/realm-control.service';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';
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

function makeHarness() {
  const rows: RealmPolicyRow[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const nodeMap = new Map<
    string,
    {
      id: string;
      realmId: string;
      name: string;
      anchorId: string;
      status: string;
    }
  >([
    [
      NODE_A,
      {
        id: NODE_A,
        realmId: REALM_ID,
        name: 'ws-1',
        anchorId: ANCHOR_A,
        status: 'active',
      },
    ],
    [
      NODE_B,
      {
        id: NODE_B,
        realmId: REALM_ID,
        name: 'honeypot-1',
        anchorId: ANCHOR_B,
        status: 'active',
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
  const adminNodes = { withPower } as unknown as AdminNodeService;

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
    sweepExpiredInDb: () => Promise<number>;
    findNode: (
      realmId: string,
      nodeId: string,
    ) => Promise<{
      id: string;
      realmId: string;
      name: string;
      anchorId: string;
      status: string;
    } | null>;
    listRows: (
      realmId: string,
      filter?: { kind?: string; status?: string },
    ) => Promise<RealmPolicyRow[]>;
    findRow: (
      realmId: string,
      policyId: string,
    ) => Promise<RealmPolicyRow | null>;
    upsertActiveRow: (
      values: Partial<RealmPolicyRow>,
    ) => Promise<RealmPolicyRow>;
    updateRow: (
      policyId: string,
      patch: Partial<RealmPolicyRow>,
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
            (!filter?.status || r.status === filter.status),
        ),
      ),
    );
  jest
    .spyOn(repo, 'findRow')
    .mockImplementation((realmId, policyId) =>
      Promise.resolve(
        rows.find((r) => r.realmId === realmId && r.id === policyId) ?? null,
      ),
    );
  jest.spyOn(repo, 'upsertActiveRow').mockImplementation((values) => {
    const now = new Date();
    const existingIdx = rows.findIndex(
      (r) =>
        r.realmId === values.realmId &&
        r.kind === values.kind &&
        r.targetKey === values.targetKey &&
        r.targetSecondary === (values.targetSecondary ?? '') &&
        (r.status === 'active' || r.status === 'paused'),
    );
    const row: RealmPolicyRow = {
      id: existingIdx >= 0 ? rows[existingIdx].id : POLICY_ID,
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
      sourceIdpRuleId: null,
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
  jest.spyOn(repo, 'updateRow').mockImplementation((policyId, patch) => {
    const idx = rows.findIndex((r) => r.id === policyId);
    if (idx < 0) return Promise.resolve(null);
    rows[idx] = { ...rows[idx], ...patch, updatedAt: new Date() };
    return Promise.resolve(rows[idx]);
  });

  const controller = new PoliciesController(service, realmAccess);
  return {
    rows,
    recorded,
    adminClient,
    withPower,
    realmControl,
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

  it('enforces mandatory <= 7d TTL for active defense and allows manager tarpit but blocks manager redirect', async () => {
    const h = makeHarness();
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const tooLate = new Date(Date.now() + 8 * 86_400_000).toISOString();

    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'No TTL',
          targetNodeId: NODE_A,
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
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.controller.create(
        REALM_ID,
        {
          kind: 'tarpit',
          name: 'Too long',
          targetNodeId: NODE_A,
          notAfter: tooLate,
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
      ),
    ).rejects.toThrow(BadRequestException);

    // Manager allowed for tarpit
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
    expect(h.adminClient.publishTarpit.mock.calls).toHaveLength(1);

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
});
