import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import type { JitGrantRow } from '../database/schema';
import type { AdminNodeClient } from '../observability/admin-node.client';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import { JitController } from './jit.controller';
import { JitService } from './jit.service';

const REALM_ID = '0b6c1a5e-0000-4000-8000-0000000000aa';
const NODE_TARGET = '6f1c2a5e-0000-4000-8000-000000000001';
const NODE_CLIENT = '6f1c2a5e-0000-4000-8000-000000000002';
const NODE_OTHER = '6f1c2a5e-0000-4000-8000-000000000003';
const GRANT_ROW_ID = '8f1c2a5e-0000-4000-8000-000000000010';
const ANCHOR_TARGET = `anchor${'a'.repeat(51)}a`;
const ANCHOR_CLIENT = `anchor${'b'.repeat(51)}q`;
const ANCHOR_OTHER = `anchor${'c'.repeat(51)}a`;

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
const USER: GuardianPrincipal = {
  subject: 'sub-user',
  username: 'alice',
  roles: [GuardianRole.User],
  clientId: 'guardian-console',
  scopes: [],
  realmScope: 'owned-nodes',
};

const ACTOR_ADMIN: Actor = {
  subject: 'sub-admin',
  username: 'admin',
  sourceAddr: '127.0.0.1',
};
const ACTOR_MGR: Actor = {
  subject: 'sub-mgr',
  username: 'mgr',
  sourceAddr: '127.0.0.1',
};
const ACTOR_USER: Actor = {
  subject: 'sub-user',
  username: 'alice',
  sourceAddr: '127.0.0.1',
};

type NodeInfo = {
  id: string;
  realmId: string;
  name: string;
  anchorId: string;
  status: string;
  ownerSubject: string | null;
};

function futureIso(minutesFromNow: number): string {
  return new Date(Date.now() + minutesFromNow * 60_000).toISOString();
}

function makeHarness() {
  const rows: JitGrantRow[] = [];
  const recorded: Array<Record<string, unknown>> = [];
  const nodeMap = new Map<string, NodeInfo>([
    [
      NODE_TARGET,
      {
        id: NODE_TARGET,
        realmId: REALM_ID,
        name: 'db-1',
        anchorId: ANCHOR_TARGET,
        status: 'active',
        ownerSubject: null,
      },
    ],
    [
      NODE_CLIENT,
      {
        id: NODE_CLIENT,
        realmId: REALM_ID,
        name: 'alice-laptop',
        anchorId: ANCHOR_CLIENT,
        status: 'active',
        ownerSubject: 'sub-user',
      },
    ],
    [
      NODE_OTHER,
      {
        id: NODE_OTHER,
        realmId: REALM_ID,
        name: 'bob-laptop',
        anchorId: ANCHOR_OTHER,
        status: 'active',
        ownerSubject: 'sub-bob',
      },
    ],
  ]);

  const adminClient = {
    grantJit: jest.fn().mockResolvedValue({ reached: 2 }),
    revokeJit: jest.fn().mockResolvedValue({ reached: 2 }),
    killFlows: jest.fn().mockResolvedValue({
      target: ANCHOR_TARGET,
      flowsKilled: 3,
      rstsSent: 3,
    }),
  } as unknown as jest.Mocked<AdminNodeClient>;

  const withPower = jest.fn(
    (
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

  const realmAccess = {
    assertRealmAccess: jest.fn().mockResolvedValue(undefined),
  } as unknown as RealmAccessService;

  const service = new JitService({} as Database, adminNodes, events);
  const repo = service as unknown as {
    sweepExpiredInDb: (now: Date) => Promise<number>;
    findNode: (realmId: string, nodeId: string) => Promise<NodeInfo | null>;
    ownedNodeIds: (realmId: string, ownerSubject: string) => Promise<string[]>;
    listRows: (
      realmId: string,
      filter: { status?: string; ownerSubject?: string; ownedIds?: string[] },
    ) => Promise<JitGrantRow[]>;
    findRow: (realmId: string, id: string) => Promise<JitGrantRow | null>;
    insertRow: (values: Partial<JitGrantRow>) => Promise<JitGrantRow>;
    updateRow: (
      id: string,
      patch: Partial<JitGrantRow>,
    ) => Promise<JitGrantRow | null>;
  };

  let seq = 0;
  jest.spyOn(repo, 'sweepExpiredInDb').mockImplementation((now: Date) => {
    let count = 0;
    for (const r of rows) {
      if (r.status === 'active' && r.notAfter.getTime() <= now.getTime()) {
        r.status = 'expired';
        r.updatedAt = now;
        count++;
        recorded.push({
          actor: { subject: 'system', username: 'system', sourceAddr: null },
          realmId: r.realmId,
          nodeId: r.targetNodeId,
          action: 'jit-expired',
          outcome: 'done',
          details: { grantId: r.grantId, id: r.id },
        });
      }
    }
    return Promise.resolve(count);
  });

  jest.spyOn(repo, 'findNode').mockImplementation((realmId, nodeId) => {
    const n = nodeMap.get(nodeId);
    return Promise.resolve(n && n.realmId === realmId ? n : null);
  });

  jest
    .spyOn(repo, 'ownedNodeIds')
    .mockImplementation((realmId, ownerSubject) =>
      Promise.resolve(
        [...nodeMap.values()]
          .filter(
            (n) => n.realmId === realmId && n.ownerSubject === ownerSubject,
          )
          .map((n) => n.id),
      ),
    );

  jest.spyOn(repo, 'listRows').mockImplementation((realmId, filter) =>
    Promise.resolve(
      rows.filter((r) => {
        if (r.realmId !== realmId) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.ownerSubject) {
          const owned = new Set(filter.ownedIds ?? []);
          return (
            r.requesterSubject === filter.ownerSubject ||
            (r.targetNodeId !== null && owned.has(r.targetNodeId)) ||
            (r.clientNodeId !== null && owned.has(r.clientNodeId))
          );
        }
        return true;
      }),
    ),
  );

  jest
    .spyOn(repo, 'findRow')
    .mockImplementation((realmId, id) =>
      Promise.resolve(
        rows.find((r) => r.realmId === realmId && r.id === id) ?? null,
      ),
    );

  jest.spyOn(repo, 'insertRow').mockImplementation((values) => {
    const now = new Date();
    const id =
      seq === 0
        ? GRANT_ROW_ID
        : `8f1c2a5e-0000-4000-8000-${String(seq + 10).padStart(12, '0')}`;
    seq++;
    const row: JitGrantRow = {
      id,
      realmId: values.realmId!,
      grantId: values.grantId!,
      scopeKind: values.scopeKind ?? 'network',
      status: values.status ?? 'pending',
      requesterSubject: values.requesterSubject!,
      requesterUsername: values.requesterUsername ?? null,
      approverSubject: values.approverSubject ?? null,
      approverUsername: values.approverUsername ?? null,
      approvedAt: values.approvedAt ?? null,
      externalTicketId: values.externalTicketId ?? null,
      reason: values.reason!,
      targetNodeId: values.targetNodeId ?? null,
      targetAnchorId: values.targetAnchorId!,
      clientNodeId: values.clientNodeId ?? null,
      clientAnchorId: values.clientAnchorId!,
      dstCidr: values.dstCidr ?? null,
      proto: values.proto ?? null,
      portStart: values.portStart ?? null,
      portEnd: values.portEnd ?? null,
      dataBucket: null,
      dataPrefix: null,
      dataOps: null,
      notBefore: values.notBefore!,
      notAfter: values.notAfter!,
      reached: values.reached ?? null,
      revokedBySubject: null,
      revokedByUsername: null,
      revokedAt: null,
      revokeReason: null,
      createdAt: now,
      updatedAt: now,
    };
    rows.push(row);
    return Promise.resolve(row);
  });

  jest.spyOn(repo, 'updateRow').mockImplementation((id, patch) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx < 0) return Promise.resolve(null);
    rows[idx] = { ...rows[idx], ...patch, updatedAt: new Date() };
    return Promise.resolve(rows[idx]);
  });

  const controller = new JitController(service, realmAccess);
  return {
    rows,
    recorded,
    nodeMap,
    adminClient,
    withPower,
    realmAccess,
    service,
    controller,
  };
}

describe('JitController & JitService', () => {
  it('allows guardian-user self-service request for owned node without touching the wire', async () => {
    const h = makeHarness();
    const created = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        proto: 'tcp',
        portStart: 5432,
        portEnd: 5432,
        notAfter: futureIso(60),
        reason: 'Investigate slow query',
        externalTicketId: 'CHG-1234',
      },
      USER,
      ACTOR_USER,
    );

    expect(created.status).toBe('pending');
    expect(created.externalTicketId).toBe('CHG-1234');
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(0);
    expect(h.recorded[0]).toMatchObject({
      action: 'jit-requested',
      outcome: 'done',
    });
  });

  it('rejects guardian-user request when neither node is owned by caller', async () => {
    const h = makeHarness();
    await expect(
      h.controller.request(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_OTHER,
          proto: 'tcp',
          portStart: 443,
          portEnd: 443,
          notAfter: futureIso(30),
          reason: 'Not mine',
        },
        USER,
        ACTOR_USER,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects auditor-only caller on POST requests with 403 ForbiddenException', async () => {
    const h = makeHarness();
    await expect(
      h.controller.request(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_CLIENT,
          notAfter: futureIso(30),
          reason: 'Auditor read-only check',
        },
        AUDITOR,
        { subject: 'sub-aud', username: 'aud', sourceAddr: '127.0.0.1' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects data scopeKind in PR 3 with 400 BadRequestException', async () => {
    const h = makeHarness();
    await expect(
      h.controller.create(
        REALM_ID,
        {
          scopeKind: 'data',
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_CLIENT,
          notAfter: futureIso(30),
          reason: 'Bucket access',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('validates both targetNodeId and clientNodeId are active in-realm and distinct', async () => {
    const h = makeHarness();
    await expect(
      h.controller.create(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_TARGET,
          notAfter: futureIso(30),
          reason: 'Same node',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(BadRequestException);

    h.nodeMap.get(NODE_CLIENT)!.status = 'revoked';
    await expect(
      h.controller.create(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_CLIENT,
          notAfter: futureIso(30),
          reason: 'Revoked client',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('enforces strict 403 self-approval rejection even for guardian-admin', async () => {
    const h = makeHarness();
    const pending = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        proto: 'tcp',
        portStart: 22,
        portEnd: 22,
        notAfter: futureIso(60),
        reason: 'Emergency SSH',
      },
      ADMIN,
      ACTOR_ADMIN,
    );

    await expect(
      h.controller.approve(REALM_ID, pending.id, ADMIN, ACTOR_ADMIN),
    ).rejects.toThrow(ForbiddenException);
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(0);
  });

  it('returns 409 ConflictException when approving a grant whose node was revoked', async () => {
    const h = makeHarness();
    const pending = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: futureIso(60),
        reason: 'Revoked before approval',
      },
      USER,
      ACTOR_USER,
    );

    h.nodeMap.get(NODE_CLIENT)!.status = 'revoked';
    await expect(
      h.controller.approve(REALM_ID, pending.id, MANAGER, ACTOR_MGR),
    ).rejects.toThrow(ConflictException);
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(0);
  });

  it('approves a pending grant with zero PII on anchor wire payload', async () => {
    const h = makeHarness();
    const pending = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        dstCidr: '10.0.0.0/24',
        proto: 'tcp',
        portStart: 5432,
        portEnd: 5432,
        notAfter: futureIso(60),
        reason: 'Ticketed DB repair for alice@example.com',
        externalTicketId: 'INC-9999',
      },
      USER,
      ACTOR_USER,
    );

    const approved = await h.controller.approve(
      REALM_ID,
      pending.id,
      MANAGER,
      ACTOR_MGR,
    );

    expect(approved.status).toBe('active');
    expect(approved.approverSubject).toBe('sub-mgr');
    expect(h.withPower).toHaveBeenCalledWith(
      REALM_ID,
      'policy',
      expect.any(Function),
    );
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(1);

    const [wireReq] = h.adminClient.grantJit.mock.calls[0];
    expect(Object.keys(wireReq).sort()).toEqual([
      'dstPrefix',
      'grantId',
      'notAfterUnixNanos',
      'notBeforeUnixNanos',
      'peer',
      'portMax',
      'portMin',
      'proto',
      'target',
    ]);
    expect(wireReq.target).toBe(ANCHOR_TARGET);
    expect(wireReq.peer).toBe(ANCHOR_CLIENT);
    expect(wireReq.proto).toBe(6);
    expect(wireReq.portMin).toBe(5432);
    expect(wireReq.portMax).toBe(5432);
    expect(
      JSON.stringify(wireReq, (_k: string, v: unknown): unknown =>
        typeof v === 'bigint' ? v.toString() : v,
      ),
    ).not.toMatch(/INC-9999|alice@example\.com|sub-user|sub-mgr|Ticketed DB/);
  });

  it('supports direct grant, deny, extend, and revoke (calling revokeJit + killFlows)', async () => {
    const h = makeHarness();
    const pending = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        proto: 'udp',
        portStart: 53,
        portEnd: 53,
        notAfter: futureIso(30),
        reason: 'Deny test',
      },
      USER,
      ACTOR_USER,
    );
    const denied = await h.controller.deny(
      REALM_ID,
      pending.id,
      { reason: 'No ticket' },
      MANAGER,
      ACTOR_MGR,
    );
    expect(denied.status).toBe('denied');

    const direct = await h.controller.create(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        proto: 'tcp',
        portStart: 443,
        portEnd: 443,
        notAfter: futureIso(30),
        reason: 'Direct emergency grant',
        externalTicketId: 'EMERG-1',
      },
      MANAGER,
      ACTOR_MGR,
    );
    expect(direct.status).toBe('active');
    expect(direct.approverSubject).toBe('sub-mgr');

    // Extending earlier or unchanged fails
    await expect(
      h.controller.extend(
        REALM_ID,
        direct.id,
        { notAfter: direct.notAfter },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(ConflictException);

    const extended = await h.controller.extend(
      REALM_ID,
      direct.id,
      { notAfter: futureIso(120) },
      MANAGER,
      ACTOR_MGR,
    );
    expect(new Date(extended.notAfter).getTime()).toBeGreaterThan(
      new Date(direct.notAfter).getTime(),
    );
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(2);

    const revoked = await h.controller.revoke(
      REALM_ID,
      direct.id,
      { reason: 'Done early' },
      MANAGER,
      ACTOR_MGR,
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.flowsKilled).toBe(3);
    expect(h.adminClient.revokeJit.mock.calls[0]).toEqual([
      ANCHOR_TARGET,
      direct.grantId,
      expect.any(Number),
    ]);
    expect(h.adminClient.killFlows.mock.calls[0]).toEqual([
      ANCHOR_TARGET,
      { grantId: direct.grantId },
      expect.any(Number),
    ]);
  });

  it('scopes GET list for guardian-user to own / owned-node grants and sweeps expired active grants', async () => {
    const h = makeHarness();
    // User's request
    await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: futureIso(30),
        reason: 'Alice request',
      },
      USER,
      ACTOR_USER,
    );
    // Unrelated manager-created grant on bob's node
    const bobGrant = await h.controller.create(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_OTHER,
        notAfter: futureIso(30),
        reason: 'Bob grant',
      },
      MANAGER,
      ACTOR_MGR,
    );
    // Force bob's grant past expiry
    h.rows.find((r) => r.id === bobGrant.id)!.notAfter = new Date(
      Date.now() - 10_000,
    );

    const userVisible = await h.controller.list(REALM_ID, {}, USER);
    expect(userVisible).toHaveLength(1);
    expect(userVisible[0].requesterSubject).toBe('sub-user');

    const audVisible = await h.controller.list(REALM_ID, {}, AUDITOR);
    expect(audVisible).toHaveLength(2);
    expect(audVisible.find((g) => g.id === bobGrant.id)?.status).toBe(
      'expired',
    );
    expect(h.recorded.some((e) => e.action === 'jit-expired')).toBe(true);
  });

  it('rejects malformed port ranges and TTL > 7 days', async () => {
    const h = makeHarness();
    await expect(
      h.controller.create(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_CLIENT,
          proto: 'tcp',
          portStart: 5000,
          portEnd: 4000,
          notAfter: futureIso(30),
          reason: 'Inverted ports',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.controller.create(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_CLIENT,
          notAfter: futureIso(8 * 24 * 60),
          reason: 'Too long',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
