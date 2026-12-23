import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Metadata,
  status as GrpcStatus,
  type ServiceError,
} from '@grpc/grpc-js';
import { BinaryWriter } from '@bufbuild/protobuf/wire';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { HUMAN_ONLY_KEY } from '../auth/decorators';
import type { RealmAccessService } from '../auth/realm-access.service';
import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import { Reason, reasonToJSON } from '../anchor/gen/anchor/v1/common';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import type { JitGrantRow, JitGrantStatus } from '../database/schema';
import type { AdminNodeClient } from '../observability/admin-node.client';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import { JitController } from './jit.controller';
import { ExtendJitGrantDto, RequestJitGrantDto } from './jit.dto';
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
  const connectPeer = jest.fn().mockResolvedValue(undefined);
  const adminNodes = {
    withPower,
    consoleActs: true,
    adminNodeFor: () => ({ connectPeer }),
  } as unknown as AdminNodeService;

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
    sweepExpiredInDb: (now: Date, realmId?: string) => Promise<number>;
    findNode: (realmId: string, nodeId: string) => Promise<NodeInfo | null>;
    listRows: (
      realmId: string,
      filter: { status?: string; ownerSubject?: string },
    ) => Promise<JitGrantRow[]>;
    findRow: (realmId: string, id: string) => Promise<JitGrantRow | null>;
    insertRow: (values: Partial<JitGrantRow>) => Promise<JitGrantRow>;
    updateRow: (
      id: string,
      expectedStatus: JitGrantStatus,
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

  jest.spyOn(repo, 'listRows').mockImplementation((realmId, filter) =>
    Promise.resolve(
      rows.filter((r) => {
        if (r.realmId !== realmId) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.ownerSubject) {
          const owned = new Set(
            [...nodeMap.values()]
              .filter(
                (n) =>
                  n.realmId === realmId &&
                  n.ownerSubject === filter.ownerSubject,
              )
              .map((n) => n.id),
          );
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

  const updateRowSpy = jest
    .spyOn(repo, 'updateRow')
    .mockImplementation((id, expectedStatus, patch) => {
      const idx = rows.findIndex(
        (r) => r.id === id && r.status === expectedStatus,
      );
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
    connectPeer,
    withPower,
    realmAccess,
    updateRowSpy,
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
      h.controller.request(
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
      h.controller.request(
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
      h.controller.request(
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

  it('supports deny, peer-approved grant, self-extend block, extend, and revoke (calling revokeJit + killFlows)', async () => {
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

    const requested = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        proto: 'tcp',
        portStart: 443,
        portEnd: 443,
        notAfter: futureIso(30),
        reason: 'Peer-approved grant',
        externalTicketId: 'EMERG-1',
      },
      MANAGER,
      ACTOR_MGR,
    );
    const approved = await h.controller.approve(
      REALM_ID,
      requested.id,
      ADMIN,
      ACTOR_ADMIN,
    );
    expect(approved.status).toBe('active');
    expect(approved.approverSubject).toBe('sub-admin');

    // Requester cannot self-extend their own grant
    await expect(
      h.controller.extend(
        REALM_ID,
        approved.id,
        { notAfter: futureIso(120) },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Extending earlier or unchanged fails
    await expect(
      h.controller.extend(
        REALM_ID,
        approved.id,
        { notAfter: approved.notAfter },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ).rejects.toThrow(ConflictException);

    const extended = await h.controller.extend(
      REALM_ID,
      approved.id,
      { notAfter: futureIso(120) },
      ADMIN,
      ACTOR_ADMIN,
    );
    expect(new Date(extended.notAfter).getTime()).toBeGreaterThan(
      new Date(approved.notAfter).getTime(),
    );
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(2);

    const revoked = await h.controller.revoke(
      REALM_ID,
      approved.id,
      { reason: 'Done early' },
      MANAGER,
      ACTOR_MGR,
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.flowsKilled).toBe(3);
    expect(h.adminClient.revokeJit.mock.calls[0]).toEqual([
      ANCHOR_TARGET,
      approved.grantId,
      expect.any(Number),
    ]);
    expect(h.adminClient.killFlows.mock.calls[0]).toEqual([
      ANCHOR_TARGET,
      { grantId: approved.grantId },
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
    // Unrelated manager-requested, admin-approved grant on bob's node
    const bobReq = await h.controller.request(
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
    const bobGrant = await h.controller.approve(
      REALM_ID,
      bobReq.id,
      ADMIN,
      ACTOR_ADMIN,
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
      h.controller.request(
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
      h.controller.request(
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

  function jitRefusal(details: string): ServiceError {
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

  it('marks request/approve/deny/extend as HumanOnly while leaving revoke open for MCP', () => {
    const proto = JitController.prototype;
    const desc = (k: keyof JitController) =>
      Object.getOwnPropertyDescriptor(proto, k)?.value as object;
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, desc('request'))).toBe(true);
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, desc('approve'))).toBe(true);
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, desc('deny'))).toBe(true);
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, desc('extend'))).toBe(true);
    expect(Reflect.getMetadata(HUMAN_ONLY_KEY, desc('revoke'))).toBeUndefined();
  });

  it('restricts viewer-only managers to owned nodes on JIT requests', async () => {
    const h = makeHarness();
    (h.realmAccess.assertRealmAccess as jest.Mock).mockImplementation(
      (_realmId: string, _user: GuardianPrincipal, access: string) => {
        if (access === 'operator') {
          return Promise.reject(
            new ForbiddenException(
              'Operator access on this sub-realm is required.',
            ),
          );
        }
        return Promise.resolve(undefined);
      },
    );
    await expect(
      h.controller.request(
        REALM_ID,
        {
          targetNodeId: NODE_TARGET,
          clientNodeId: NODE_OTHER,
          notAfter: futureIso(30),
          reason: 'Unowned nodes',
        },
        MANAGER,
        ACTOR_MGR,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('fails revoke on capability refusal, sanitizes killFlowsError, and tolerates missing grant', async () => {
    const h = makeHarness();
    const req = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: futureIso(30),
        reason: 'Revoke hardening',
      },
      USER,
      ACTOR_USER,
    );
    const active = await h.controller.approve(
      REALM_ID,
      req.id,
      ADMIN,
      ACTOR_ADMIN,
    );

    h.adminClient.revokeJit.mockRejectedValueOnce(
      jitRefusal("this anchor's realm credential does not grant policy"),
    );
    await expect(
      h.controller.revoke(REALM_ID, active.id, {}, ADMIN, ACTOR_ADMIN),
    ).rejects.toThrow(ConflictException);
    expect(h.rows[0].status).toBe('active');

    h.adminClient.revokeJit.mockRejectedValueOnce(
      jitRefusal(`no active JIT grant "${active.grantId}" for target`),
    );
    h.adminClient.killFlows.mockRejectedValueOnce(
      new Error('ECONNREFUSED /var/lib/anchor/admin/sock'),
    );
    const revoked = await h.controller.revoke(
      REALM_ID,
      active.id,
      {},
      ADMIN,
      ACTOR_ADMIN,
    );
    expect(revoked.status).toBe('revoked');
    expect(revoked.reached).toBe(0);
    expect(revoked.killFlowsError).toBe('Failed to terminate active flows.');
  });

  it('serializes concurrent extend/revoke and compensates wire grant on approve DB failure', async () => {
    const h = makeHarness();
    const req = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: futureIso(30),
        reason: 'Race test',
      },
      USER,
      ACTOR_USER,
    );

    // Simulate DB write failure after wire grantJit succeeds in approve()
    h.updateRowSpy.mockRejectedValueOnce(new Error('db write failed'));
    await expect(
      h.controller.approve(REALM_ID, req.id, ADMIN, ACTOR_ADMIN),
    ).rejects.toThrow('db write failed');
    expect(h.adminClient.revokeJit.mock.calls[0]).toEqual([
      ANCHOR_TARGET,
      req.grantId,
      expect.any(Number),
    ]);

    // Approve cleanly, then fire concurrent revoke + extend
    h.adminClient.revokeJit.mockClear();
    h.adminClient.grantJit.mockClear();
    const active = await h.controller.approve(
      REALM_ID,
      req.id,
      ADMIN,
      ACTOR_ADMIN,
    );
    h.adminClient.grantJit.mockClear();
    const [revRes, extRes] = await Promise.allSettled([
      h.controller.revoke(REALM_ID, active.id, {}, ADMIN, ACTOR_ADMIN),
      h.controller.extend(
        REALM_ID,
        active.id,
        { notAfter: futureIso(120) },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ]);
    expect(revRes.status).toBe('fulfilled');
    expect(extRes.status).toBe('rejected');
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(0);
  });

  it('requires RFC 3339 timezone-explicit timestamps on JIT DTOs', () => {
    for (const badTs of ['2026-12-30', '2026-12-30T12:00:00']) {
      const reqDto = plainToInstance(RequestJitGrantDto, {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: badTs,
        reason: 'tz test',
      });
      expect(validateSync(reqDto).map((e) => e.property)).toContain('notAfter');
      const extDto = plainToInstance(ExtendJitGrantDto, { notAfter: badTs });
      expect(validateSync(extDto).map((e) => e.property)).toContain('notAfter');
    }
  });

  it('connects target peer before grantJit and compensates wire grant when extend DB update returns null or throws', async () => {
    const h = makeHarness();

    const req = await h.controller.request(
      REALM_ID,
      {
        targetNodeId: NODE_TARGET,
        clientNodeId: NODE_CLIENT,
        notAfter: futureIso(30),
        reason: 'Compensate extend',
      },
      USER,
      ACTOR_USER,
    );
    const active = await h.controller.approve(
      REALM_ID,
      req.id,
      ADMIN,
      ACTOR_ADMIN,
    );
    expect(h.connectPeer).toHaveBeenCalledWith(
      ANCHOR_TARGET,
      expect.any(Number),
    );

    // Branch 1: updateRow returns null because row was concurrently revoked -> revokeJit runs with accurate message
    h.adminClient.revokeJit.mockClear();
    h.adminClient.grantJit.mockClear();
    const updateRowSpy = jest
      .spyOn(
        h.service as unknown as {
          updateRow: () => Promise<JitGrantRow | null>;
        },
        'updateRow',
      )
      .mockResolvedValueOnce(null);
    const findRowSpy = jest.spyOn(
      h.service as unknown as {
        findRow: (realmId: string, id: string) => Promise<JitGrantRow | null>;
      },
      'findRow',
    );
    const origFindRow = findRowSpy.getMockImplementation()!;
    const activeRow = await origFindRow(REALM_ID, active.id);
    expect(activeRow).not.toBeNull();
    findRowSpy
      .mockImplementationOnce(origFindRow)
      .mockResolvedValueOnce({ ...activeRow!, status: 'revoked' });
    await expect(
      h.controller.extend(
        REALM_ID,
        active.id,
        { notAfter: futureIso(90) },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ).rejects.toThrow('JIT grant state changed concurrently');
    expect(h.adminClient.revokeJit.mock.calls).toContainEqual([
      ANCHOR_TARGET,
      active.grantId,
      expect.any(Number),
    ]);

    // Branch 2: updateRow throws while row remains active in DB -> re-publish original expiry, do NOT revokeJit
    h.adminClient.revokeJit.mockClear();
    h.adminClient.grantJit.mockClear();
    updateRowSpy.mockRejectedValueOnce(new Error('db write lost'));
    await expect(
      h.controller.extend(
        REALM_ID,
        active.id,
        { notAfter: futureIso(120) },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.revokeJit.mock.calls).toHaveLength(0);
    expect(h.adminClient.grantJit.mock.calls).toHaveLength(2);
    expect(h.adminClient.grantJit.mock.calls[1][0].notAfterUnixNanos).toBe(
      BigInt(Date.parse(active.notAfter)) * 1_000_000n,
    );

    // Branch 3: re-publish fails with gRPC INVALID_ARGUMENT (400 lapsed NotAfter) -> fall back to revokeJit
    h.adminClient.revokeJit.mockClear();
    h.adminClient.grantJit.mockClear();
    updateRowSpy.mockRejectedValueOnce(new Error('db write lost'));
    const invalidErr: ServiceError = Object.assign(
      new Error('JIT grant requires a future NotAfter'),
      {
        code: GrpcStatus.INVALID_ARGUMENT,
        details: 'JIT grant requires a future NotAfter',
        metadata: new Metadata(),
      },
    );
    h.adminClient.grantJit
      .mockResolvedValueOnce({ reached: 2 })
      .mockRejectedValueOnce(invalidErr);
    await expect(
      h.controller.extend(
        REALM_ID,
        active.id,
        { notAfter: futureIso(150) },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.revokeJit.mock.calls).toContainEqual([
      ANCHOR_TARGET,
      active.grantId,
      expect.any(Number),
    ]);

    // Branch 4: re-publish fails with gRPC NOT_FOUND (404 peer unknown) -> do NOT revoke active grant
    h.adminClient.revokeJit.mockClear();
    h.adminClient.grantJit.mockClear();
    updateRowSpy.mockRejectedValueOnce(new Error('db write lost'));
    const notFoundErr: ServiceError = Object.assign(new Error('peer unknown'), {
      code: GrpcStatus.NOT_FOUND,
      details: 'peer unknown',
      metadata: new Metadata(),
    });
    h.adminClient.grantJit
      .mockResolvedValueOnce({ reached: 2 })
      .mockRejectedValueOnce(notFoundErr);
    await expect(
      h.controller.extend(
        REALM_ID,
        active.id,
        { notAfter: futureIso(180) },
        ADMIN,
        ACTOR_ADMIN,
      ),
    ).rejects.toThrow('db write lost');
    expect(h.adminClient.revokeJit.mock.calls).toHaveLength(0);
  });
});
