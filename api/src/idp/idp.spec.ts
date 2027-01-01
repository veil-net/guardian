import { createHmac } from 'node:crypto';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import https from 'node:https';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Column, is, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import supertest from 'supertest';

import type { Database } from '../database/database.module';
import { sealedAt, type Sealed } from '../crypto/seal';
import type { SealService } from '../crypto/seal.service';
import { testSealer } from '../testing/sealer';
import type { DataNodesService } from '../data-nodes/data-nodes.service';
import type { PoliciesService } from '../policies/policies.service';
import type { JitService } from '../policies/jit.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmControlService } from '../realm-control/realm-control.service';
import { EntraIdpAdapter, verifyHmacWebhookSignature } from './idp.adapter';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  toIdpConnectorView,
  toSiemForwarderView,
  UpdateIdpRealmSettingsDto,
  WorkloadCommissionDto,
} from './idp.dto';
import { IdpController } from './idp.controller';
import { IdpInboundController } from './idp-inbound.controller';
import { IdpEventsService } from './idp-events.service';
import {
  IdpService,
  planMappingRuleMerge,
  planMappingRuleRemoval,
} from './idp.service';
import { SiemExportService } from './siem-export.service';
import * as idpAdapter from './idp.adapter';
import * as idpUrl from './idp.url';
import { tokenHostForGraph, validateHttpsEndpointUrl } from './idp.url';
import {
  IDP_INBOUND_REQUESTS,
  IDP_INBOUND_REQUESTS_PER_ADDRESS,
  idpInboundTracker,
  throttlers,
} from '../common/throttle';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { WorkloadIdentityService } from './workload-identity.service';
import { resolveIdpProvenance } from '../policies/idp-provenance';
import {
  idpConnectors,
  idpIdentityLinks,
  idpPolicyMappings,
  realmPolicies,
  siemForwarders,
  type IdpConnectorRow,
  type RealmPolicyRow,
  type SiemForwarderRow,
} from '../database/schema';

describe('PR 5 IdP URL validation (SSRF guards)', () => {
  it('accepts public HTTPS URLs and refuses HTTP, credentials, fragments, localhost, trailing-dot, and private/metadata/NAT64/6to4 IPs', () => {
    expect(
      validateHttpsEndpointUrl('https://graph.microsoft.com', 'graphBaseUrl'),
    ).toBeNull();
    expect(
      validateHttpsEndpointUrl(
        'https://login.microsoftonline.us/tenant/discovery',
        'issuerUrl',
      ),
    ).toBeNull();

    for (const bad of [
      '',
      'http://graph.microsoft.com',
      'https://user:pass@example.com',
      'https://example.com/#frag',
      'https://localhost/hook',
      'https://localhost./hook',
      'https://sub.localhost./hook',
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/scim',
      'https://172.16.0.1/siem',
      'https://192.168.1.1/siem',
      'https://[::1]/hook',
      'https://[fd00::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::169.254.169.254]/hook',
      'https://[64:ff9b::169.254.169.254]/hook',
      'https://[2002:7f00:0001::]/hook',
      'https://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/hook',
      'https://[::ffff:0:127.0.0.1]/hook',
      'https://bad\nexample.com',
    ]) {
      expect(validateHttpsEndpointUrl(bad, 'endpointUrl')).not.toBeNull();
    }
  });

  it('strictly allowlists Microsoft Graph hosts (origin only) for Entra token routing', () => {
    expect(tokenHostForGraph('https://graph.microsoft.com')).toBe(
      'https://login.microsoftonline.com',
    );
    expect(tokenHostForGraph('https://graph.microsoft.us')).toBe(
      'https://login.microsoftonline.us',
    );
    expect(tokenHostForGraph('https://evil.example.us')).toBeNull();
    expect(tokenHostForGraph('https://graph.evil.com/?q=.us')).toBeNull();
    expect(tokenHostForGraph('https://graph.microsoft.com:8443')).toBeNull();
    expect(tokenHostForGraph('https://graph.microsoft.com/evil')).toBeNull();
    expect(tokenHostForGraph('https://graph.microsoft.com/?x=1')).toBeNull();
  });
});

describe('PR 5 HMAC webhook signature verification', () => {
  it('accepts valid sha256= and raw hex signatures and rejects invalid/missing ones', () => {
    const body = Buffer.from(JSON.stringify({ kind: 'posture_changed' }));
    const secret = 'test-webhook-secret';
    const mac = createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyHmacWebhookSignature(body, secret, `sha256=${mac}`)).toBe(
      true,
    );
    expect(verifyHmacWebhookSignature(body, secret, mac)).toBe(true);
    expect(
      verifyHmacWebhookSignature(body, secret, 'sha256=' + '0'.repeat(64)),
    ).toBe(false);
    expect(verifyHmacWebhookSignature(body, secret, 'short')).toBe(false);
    expect(verifyHmacWebhookSignature(body, '', mac)).toBe(false);
    expect(verifyHmacWebhookSignature(body, secret, undefined)).toBe(false);
  });
});

describe('PR 5 secret redaction in views', () => {
  it('exposes only has* booleans for IdP connectors and SIEM forwarders', () => {
    const now = new Date();
    const conn = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'corp-entra',
      kind: 'entra',
      enabled: true,
      issuerUrl: 'https://login.microsoftonline.com/tenant/v2.0',
      tenantId: 'tenant-id',
      graphBaseUrl: null,
      jwksUrl: null,
      clientId: 'client-id',
      sealedClientSecret: { v: 1, iv: 'a', tag: 'b', ct: 'secret-ct' },
      sealedWebhookSecret: { v: 1, iv: 'a', tag: 'b', ct: 'wh-ct' },
      sealedScimToken: null,
      failMode: 'fail-open-offline',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
      syncIntervalMinutes: 15,
      syncCursor: 'https://graph.microsoft.com/delta',
      lastSyncAt: null,
      lastSyncStatus: 'never',
      lastSyncError: null,
      createdBySubject: 'admin',
      createdByUsername: 'admin',
      createdAt: now,
      updatedBySubject: 'admin',
      updatedByUsername: 'admin',
      updatedAt: now,
    } as unknown as IdpConnectorRow;
    const view = toIdpConnectorView(conn);
    expect(view.hasClientSecret).toBe(true);
    expect(view.hasWebhookSecret).toBe(true);
    expect(view.hasScimToken).toBe(false);
    expect(JSON.stringify(view)).not.toContain('secret-ct');
    expect(JSON.stringify(view)).not.toContain('wh-ct');

    const fwd = {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'splunk-hec',
      kind: 'splunk',
      enabled: true,
      endpointUrl: 'https://splunk.example.com/services/collector',
      sealedAuthToken: { v: 1, iv: 'a', tag: 'b', ct: 'hec-ct' },
      enrichIdentity: true,
      eventTypes: ['control_event'],
      lastExportAt: null,
      lastExportStatus: 'never',
      lastExportError: null,
      lastExportCount: 0,
      createdBySubject: 'admin',
      createdByUsername: 'admin',
      createdAt: now,
      updatedBySubject: 'admin',
      updatedByUsername: 'admin',
      updatedAt: now,
    } as unknown as SiemForwarderRow;
    const fwdView = toSiemForwarderView(fwd);
    expect(fwdView.hasAuthToken).toBe(true);
    expect(JSON.stringify(fwdView)).not.toContain('hec-ct');
  });
});

describe('PR 5 feature flag & webhook enforcement', () => {
  it('refuses mutating IdP actions and inbound webhook (even without rawBody) with 503 when GUARDIAN_IDP_CONNECTORS=off', async () => {
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return false;
        throw new Error(k);
      },
    } as unknown as ConfigService;
    const svc = new IdpService(
      {} as Database,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    await expect(
      svc.createConnector(
        { name: 'entra', kind: 'entra' },
        { subject: 'admin', username: 'admin', sourceAddr: null },
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const inbound = new IdpInboundController(
      svc,
      {} as IdpEventsService,
      {} as WorkloadIdentityService,
    );
    expect(() =>
      inbound.webhook(
        '11111111-1111-4111-8111-111111111111',
        undefined,
        undefined,
        undefined,
        undefined,
        {} as never,
        {},
      ),
    ).toThrow(ServiceUnavailableException);
  });

  it('rejects private URLs on connector creation when enabled', async () => {
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(k);
      },
    } as unknown as ConfigService;
    const svc = new IdpService(
      {} as Database,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    await expect(
      svc.createConnector(
        {
          name: 'entra',
          kind: 'entra',
          issuerUrl: 'https://169.254.169.254',
        },
        { subject: 'admin', username: 'admin', sourceAddr: null },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fails closed on invalid policy mapping templates (unknown action, non-empty network targetKey)', async () => {
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(k);
      },
    } as unknown as ConfigService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([{ id: '11111111-1111-4111-8111-111111111111' }]),
          }),
        }),
      }),
    } as unknown as Database;
    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
    await expect(
      svc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'data-acl',
          targetKey: 'finance',
          specTemplate: { action: 'DENY', ops: ['get'] },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'network-rules',
          targetKey: 'should-be-empty',
          specTemplate: { action: 'allow' },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'network-rules',
          targetKey: '',
          specTemplate: { action: 'allow', dstPrefix: 'not-a-cidr' },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'data-acl',
          targetKey: 'INVALID_BUCKET',
          specTemplate: { action: 'allow', ops: ['get'] },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      svc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'data-acl',
          targetKey: 'finance',
          specTemplate: { action: 'allow', ops: ['get'], keyPrefix: 123 },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires signed timestamp, rejects unsigned webhooks and deliveryId-swapped replays, runs rekey even if killFlows fails, and records key-rotation alert', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: true,
    } as IdpConnectorRow;
    const link = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: connector.id,
      realmId: '44444444-4444-4444-8444-444444444444',
      nodeId: '55555555-5555-4555-8555-555555555555',
      anchorId: `anchor${'a'.repeat(51)}q`,
      externalUserId: 'u-1',
      externalDeviceId: 'd-1',
      userDisabled: false,
    };
    const idpMock = {
      assertEnabled: () => undefined,
      getConnectorRow: () => Promise.resolve(connector),
      openSecret: () => 'wh-secret-long-enough',
    } as unknown as IdpService;
    const quarantine = jest.fn(() => Promise.resolve());
    const killFlows = jest.fn(() => Promise.reject(new Error('node offline')));
    const rekey = jest.fn(() => Promise.resolve());
    const block = jest.fn(() => Promise.resolve());
    const realmControl = {
      quarantine,
      killFlows,
      rekey,
      block,
    } as unknown as RealmControlService;
    const record = jest.fn<Promise<void>, [unknown]>(() => Promise.resolve());
    const events = {
      record,
    } as unknown as ControlEventsService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([link]),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => Promise.resolve(undefined),
        }),
      }),
    } as unknown as Database;

    const svc = new IdpEventsService(
      db,
      idpMock,
      realmControl,
      {} as JitService,
      events,
    );

    const payload = {
      kind: 'cae_revoked',
      externalUserId: 'u-1',
      reason: 'session revoked',
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const ts = String(Math.floor(Date.now() / 1000));
    const signed = Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]);
    const sig =
      'sha256=' +
      createHmac('sha256', 'wh-secret-long-enough')
        .update(signed)
        .digest('hex');

    // Missing timestamp must be rejected.
    await expect(
      svc.handleWebhook(connector.id, raw, sig, payload),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Invalid signature must be rejected.
    await expect(
      svc.handleWebhook(
        connector.id,
        raw,
        'sha256=' + 'f'.repeat(64),
        payload,
        {
          timestamp: ts,
        },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const res = await svc.handleWebhook(connector.id, raw, sig, payload, {
      timestamp: ts,
      deliveryId: 'deliv-1',
    });
    // killFlows failed on offline node, yet quarantine and rekey still succeeded.
    expect(res.actions).toEqual([`quarantine+rekey:${link.nodeId}`]);
    expect(quarantine).toHaveBeenCalledTimes(1);
    expect(killFlows).toHaveBeenCalledTimes(1);
    expect(rekey).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'idp-key-rotation-required' }),
    );

    // Replaying the same signed payload with a DIFFERENT unsigned deliveryId must be rejected.
    await expect(
      svc.handleWebhook(connector.id, raw, sig, payload, {
        timestamp: ts,
        deliveryId: 'deliv-2',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('scopes pim_revoked to nodes linked to this connector even when externalUserId is omitted', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      enabled: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
    } as IdpConnectorRow;
    const affectedRealmIds = jest.fn(() =>
      Promise.resolve(['22222222-2222-4222-8222-222222222222']),
    );
    const idpMock = {
      assertEnabled: () => undefined,
      getConnectorRow: () => Promise.resolve(connector),
      openSecret: () => 'wh-secret-long-enough',
      affectedRealmIds,
    } as unknown as IdpService;
    const revoke = jest.fn(() => Promise.resolve());
    const jit = { revoke } as unknown as JitService;
    const events = {
      record: jest.fn(() => Promise.resolve()),
    } as unknown as ControlEventsService;

    let selectCall = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            selectCall++;
            if (selectCall === 1) {
              // connLinks for connector.id
              return Promise.resolve([
                { nodeId: 'aaaa1111-1111-4111-8111-111111111111' },
              ]);
            }
            // jitGrants matching ticketId (one owned by this connector, one unrelated)
            return Promise.resolve([
              {
                id: 'grant-owned',
                realmId: '22222222-2222-4222-8222-222222222222',
                clientNodeId: 'aaaa1111-1111-4111-8111-111111111111',
              },
              {
                id: 'grant-other-connector',
                realmId: '22222222-2222-4222-8222-222222222222',
                clientNodeId: 'bbbb2222-2222-4222-8222-222222222222',
              },
            ]);
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpEventsService(
      db,
      idpMock,
      {} as RealmControlService,
      jit,
      events,
    );
    const payload = { kind: 'pim_revoked', ticketId: 'INC-42' };
    const raw = Buffer.from(JSON.stringify(payload));
    const ts = String(Math.floor(Date.now() / 1000));
    const sig =
      'sha256=' +
      createHmac('sha256', 'wh-secret-long-enough')
        .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]))
        .digest('hex');

    const res = await svc.handleWebhook(connector.id, raw, sig, payload, {
      timestamp: ts,
    });
    expect(res.actions).toEqual(['pim-revoke:grant-owned']);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(
      '22222222-2222-4222-8222-222222222222',
      'grant-owned',
      { reason: 'PIM elevation revoked' },
      expect.any(Object),
    );
  });
});

describe('PR 5 Round 3 regressions (status, deleteMapping, Entra delta/pagination)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns zeroed status without querying the DB when disabled', async () => {
    const select = jest.fn();
    const db = { select } as unknown as Database;
    const config = {
      getOrThrow: () => false,
    } as unknown as ConfigService;
    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    await expect(svc.getStatus()).resolves.toEqual({
      enabled: false,
      connectorCount: 0,
      activeLinks: 0,
      activeMappings: 0,
    });
    expect(select).not.toHaveBeenCalled();
  });

  it('deletes an empty IdP-owned data ACL policy instead of publishing rules: []', async () => {
    const mapping = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      groupName: 'finance-readers',
      targetKind: 'data-acl' as const,
      targetKey: 'finance-ledger',
      enabled: true,
      specTemplate: { action: 'allow', ops: ['get'], priority: 100 },
    };
    const existingPolicy = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId: mapping.realmId,
      kind: 'data-acl',
      targetKey: mapping.targetKey,
      status: 'active',
      sourceIdpRuleId: mapping.id,
      spec: {
        id: 'idp-33333333',
        bucket: 'finance-ledger',
        defaultDeny: true,
        rules: [{ id: 'idp-33333333-1', action: 'allow' }],
      },
    };
    const deleteAcl = jest.fn(() =>
      Promise.resolve({ id: existingPolicy.id, status: 'deleted', reached: 1 }),
    );
    const updateAcl = jest.fn();
    let selectCall = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              selectCall++;
              // Calls 1 & 2 are mapping peek & mapping re-read inside turns.
              return Promise.resolve(
                selectCall <= 2 ? [mapping] : [existingPolicy],
              );
            },
          }),
        }),
      }),
      delete: () => ({
        where: () => ({
          returning: () => Promise.resolve([{ id: mapping.id }]),
        }),
      }),
    } as unknown as Database;
    const config = {
      getOrThrow: () => true,
    } as unknown as ConfigService;
    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      { deleteAcl, updateAcl } as unknown as DataNodesService,
      {} as ControlEventsService,
    );

    const res = await svc.deleteMapping(mapping.id, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });
    expect(res).toEqual({ id: mapping.id, deleted: true });
    expect(deleteAcl).toHaveBeenCalledTimes(1);
    expect(updateAcl).not.toHaveBeenCalled();
  });

  it('marks Entra sync degraded on wrong Graph nextLink path and handles @removed + omitted delta fields', async () => {
    const startCursor =
      'https://graph.microsoft.com/v1.0/users/delta?$deltatoken=start';
    jest.spyOn(idpUrl, 'safeHttpsFetch').mockImplementation((url) => {
      if (url.includes('/oauth2/v2.0/token')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_token: 'tok' }),
          text: () => Promise.resolve(''),
        });
      }
      if (url.includes('/v1.0/users/delta')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              value: [
                {
                  id: 'u-partial',
                  userPrincipalName: 'alice@contoso.example',
                },
                { id: 'u-removed', '@removed': { reason: 'deleted' } },
              ],
              '@odata.nextLink':
                'https://graph.microsoft.com/v1.0/me/messages?$skiptoken=bad',
            }),
          text: () => Promise.resolve(''),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ value: [] }),
        text: () => Promise.resolve(''),
      });
    });

    const adapter = new EntraIdpAdapter();
    const res = await adapter.syncIdentities({
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: 'https://graph.microsoft.com',
      clientId: 'client-1',
      clientSecret: 'secret-1',
      syncCursor: startCursor,
    });
    expect(res.degraded).toBe(true);
    expect(res.nextCursor).toBe(startCursor);
    expect(res.error).toContain('nextLink');
    const partial = res.identities.find(
      (i) => i.externalUserId === 'u-partial',
    );
    const removed = res.identities.find(
      (i) => i.externalUserId === 'u-removed',
    );
    expect(partial?.groups).toBeUndefined();
    expect(partial?.userDisabled).toBeUndefined();
    expect(removed?.userDisabled).toBe(true);
  });
});

describe('IdP single-insert sealing and dstPrefix alignment', () => {
  const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('writes sealed secrets in a single INSERT with a pre-generated UUID on createConnector and createForwarder', async () => {
    const sealer = testSealer();

    let insertedConn: Record<string, unknown> | undefined;
    const connDb = {
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          insertedConn = vals;
          return {
            returning: () =>
              Promise.resolve([
                {
                  ...vals,
                  syncCursor: null,
                  lastSyncAt: null,
                  lastSyncStatus: 'never',
                  lastSyncError: null,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              ]),
          };
        },
      }),
    } as unknown as Database;

    const idpSvc = new IdpService(
      connDb,
      config,
      sealer,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    const connView = await idpSvc.createConnector(
      {
        name: 'entra',
        kind: 'entra',
        clientSecret: 'cs',
        webhookSecret: 'ws',
        scimToken: 'st',
      },
      actor,
    );
    const connId = String(insertedConn?.id);
    expect(typeof insertedConn?.id).toBe('string');
    expect(connView.id).toBe(connId);
    expect(connView.hasClientSecret).toBe(true);
    expect(connView.hasWebhookSecret).toBe(true);
    expect(connView.hasScimToken).toBe(true);
    expect(
      sealer
        .open(
          insertedConn?.sealedClientSecret as Sealed,
          sealedAt(idpConnectors.sealedClientSecret, connId),
        )
        .toString('utf8'),
    ).toBe('cs');
    expect(
      sealer
        .open(
          insertedConn?.sealedWebhookSecret as Sealed,
          sealedAt(idpConnectors.sealedWebhookSecret, connId),
        )
        .toString('utf8'),
    ).toBe('ws');
    expect(
      sealer
        .open(
          insertedConn?.sealedScimToken as Sealed,
          sealedAt(idpConnectors.sealedScimToken, connId),
        )
        .toString('utf8'),
    ).toBe('st');
    // AAD binding rejects wrong column or wrong row id.
    expect(() =>
      sealer.open(
        insertedConn?.sealedClientSecret as Sealed,
        sealedAt(idpConnectors.sealedWebhookSecret, connId),
      ),
    ).toThrow();
    expect(() =>
      sealer.open(
        insertedConn?.sealedClientSecret as Sealed,
        sealedAt(
          idpConnectors.sealedClientSecret,
          '00000000-0000-4000-8000-000000000000',
        ),
      ),
    ).toThrow();

    let insertedFwd: Record<string, unknown> | undefined;
    const fwdDb = {
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          insertedFwd = vals;
          return {
            returning: () =>
              Promise.resolve([
                {
                  ...vals,
                  lastExportAt: null,
                  lastExportStatus: 'never',
                  lastExportError: null,
                  lastExportCount: 0,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              ]),
          };
        },
      }),
    } as unknown as Database;

    const siemSvc = new SiemExportService(
      fwdDb,
      idpSvc,
      sealer,
      {} as ControlEventsService,
    );
    const fwdView = await siemSvc.createForwarder(
      {
        name: 'splunk',
        kind: 'splunk',
        endpointUrl: 'https://splunk.example.com/services/collector',
        authToken: 'tok',
      },
      actor,
    );
    const fwdId = String(insertedFwd?.id);
    expect(typeof insertedFwd?.id).toBe('string');
    expect(fwdView.id).toBe(fwdId);
    expect(fwdView.hasAuthToken).toBe(true);
    expect(
      sealer
        .open(
          insertedFwd?.sealedAuthToken as Sealed,
          sealedAt(siemForwarders.sealedAuthToken, fwdId),
        )
        .toString('utf8'),
    ).toBe('tok');
    expect(() =>
      sealer.open(
        insertedFwd?.sealedAuthToken as Sealed,
        sealedAt(siemForwarders.sealedAuthToken, connId),
      ),
    ).toThrow();
  });

  it('rejects legacy dstCidr on createMapping and updateMapping and allows dstPrefix only', async () => {
    let savedTemplate: Record<string, unknown> | undefined;
    const mappingRow = {
      id: '99999999-9999-4999-8999-999999999999',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '44444444-4444-4444-8444-444444444444',
      groupName: 'secops',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', dstPrefix: '10.0.0.0/8' },
      createdBySubject: actor.subject,
      createdByUsername: actor.username,
      updatedBySubject: actor.subject,
      updatedByUsername: actor.username,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([mappingRow]),
          }),
        }),
      }),
      insert: () => ({
        values: (vals: { specTemplate: Record<string, unknown> }) => {
          savedTemplate = vals.specTemplate;
          return {
            returning: () =>
              Promise.resolve([
                {
                  id: '99999999-9999-4999-8999-999999999999',
                  ...vals,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                },
              ]),
          };
        },
      }),
    } as unknown as Database;
    const idpSvc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );

    await expect(
      idpSvc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'network-rules',
          targetKey: '',
          specTemplate: { action: 'allow', dstCidr: '10.0.0.0/8' },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      idpSvc.updateMapping(
        mappingRow.id,
        { specTemplate: { action: 'allow', dstCidr: '10.0.0.0/8' } },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      idpSvc.createMapping(
        {
          connectorId: '11111111-1111-4111-8111-111111111111',
          realmId: '44444444-4444-4444-8444-444444444444',
          groupName: 'secops',
          targetKind: 'network-rules',
          targetKey: '',
          specTemplate: { action: 'allow', dstPrefix: 'not-a-cidr' },
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await idpSvc.createMapping(
      {
        connectorId: '11111111-1111-4111-8111-111111111111',
        realmId: '44444444-4444-4444-8444-444444444444',
        groupName: 'secops',
        targetKind: 'network-rules',
        targetKey: '',
        specTemplate: { action: 'allow', dstPrefix: '10.0.0.0/8' },
      },
      actor,
    );
    expect(savedTemplate).toEqual({ action: 'allow', dstPrefix: '10.0.0.0/8' });
  });
});

describe('IdP enforcement retry after transient failure', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('commits userDisabled immediately with revocationEnforcementPending=true on transient SCIM failure and retries until wire succeeds', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
    } as IdpConnectorRow;
    const link = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: connector.id,
      realmId: '44444444-4444-4444-8444-444444444444',
      nodeId: '55555555-5555-4555-8555-555555555555',
      anchorId: `anchor${'a'.repeat(51)}q`,
      externalUserId: 'u-scim',
      externalDeviceId: 'd-scim',
      postureState: 'compliant' as const,
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
      groups: [] as string[],
      upn: 'u@example.com',
    };

    const idpMock = {
      assertEnabled: () => undefined,
      getConnectorRow: () => Promise.resolve(connector),
      openSecret: () => 'scim-secret-token',
    } as unknown as IdpService;

    let failQuarantine = true;
    const quarantine = jest.fn(() =>
      failQuarantine
        ? Promise.reject(new Error('anchord transient timeout'))
        : Promise.resolve(),
    );
    const killFlows = jest.fn(() => Promise.resolve());
    const rekey = jest.fn(() => Promise.resolve());
    const realmControl = {
      quarantine,
      killFlows,
      rekey,
    } as unknown as RealmControlService;
    const events = {
      record: jest.fn(() => Promise.resolve()),
    } as unknown as ControlEventsService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([{ ...link }]),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          Object.assign(link, patch);
          return { where: () => Promise.resolve(undefined) };
        },
      }),
    } as unknown as Database;

    const svc = new IdpEventsService(
      db,
      idpMock,
      realmControl,
      {} as JitService,
      events,
    );

    const first = await svc.ingestScimUser(
      connector.id,
      'Bearer scim-secret-token',
      { id: 'u-scim', active: false },
    );
    expect(first.triggeredActions).toBe(0);
    expect(link.userDisabled).toBe(true);
    expect(link.revocationEnforcementPending).toBe(true);
    expect(quarantine).toHaveBeenCalledTimes(1);

    failQuarantine = false;
    const second = await svc.ingestScimUser(
      connector.id,
      'Bearer scim-secret-token',
      { id: 'u-scim', active: false },
    );
    expect(second.triggeredActions).toBe(1);
    expect(link.userDisabled).toBe(true);
    expect(link.revocationEnforcementPending).toBe(false);
    expect(quarantine).toHaveBeenCalledTimes(2);
  });

  it('deduplicates SCIM groups across display, trimmed display, and value entries', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'corp-scim',
      kind: 'scim',
      enabled: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
    };
    const link = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: connector.id,
      realmId: '22222222-2222-4222-8222-222222222222',
      nodeId: '44444444-4444-4444-8444-444444444444',
      externalUserId: 'u-scim-dup',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
      groups: [] as string[],
      upn: 'u@example.com',
    };
    const idpMock = {
      assertEnabled: () => undefined,
      getConnectorRow: () => Promise.resolve(connector),
      openSecret: () => 'scim-secret-token',
    } as unknown as IdpService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([{ ...link }]),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          Object.assign(link, patch);
          return { where: () => Promise.resolve(undefined) };
        },
      }),
    } as unknown as Database;

    const svc = new IdpEventsService(
      db,
      idpMock,
      {} as RealmControlService,
      {} as JitService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const res = await svc.ingestScimUser(
      connector.id,
      'Bearer scim-secret-token',
      {
        id: 'u-scim-dup',
        groups: [
          { display: 'secops' },
          { display: ' secops ' },
          { value: 'secops' },
        ],
      },
    );
    expect(res.updatedLinks).toBe(1);
    expect(link.groups).toEqual(['secops']);
  });

  it('falls back to SCIM group value when display is empty or whitespace-only', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'corp-scim-blank-display',
      kind: 'scim',
      enabled: true,
      issuerUrl: null,
      tenantId: null,
      graphBaseUrl: null,
      jwksUrl: null,
      clientId: null,
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: 'sealed-scim',
      failMode: 'fail-open-offline',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      syncCursor: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const link = {
      id: '22222222-2222-4222-8222-222222222222',
      connectorId: connector.id,
      realmId: '33333333-3333-4333-8333-333333333333',
      nodeId: '44444444-4444-4444-8444-444444444444',
      externalUserId: 'u-scim-blank',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
      groups: [] as string[],
      upn: 'u@example.com',
    };
    const idpMock = {
      assertEnabled: () => undefined,
      getConnectorRow: () => Promise.resolve(connector),
      openSecret: () => 'scim-secret-token',
    } as unknown as IdpService;
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([{ ...link }]),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          Object.assign(link, patch);
          return { where: () => Promise.resolve(undefined) };
        },
      }),
    } as unknown as Database;

    const svc = new IdpEventsService(
      db,
      idpMock,
      {} as RealmControlService,
      {} as JitService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const res = await svc.ingestScimUser(
      connector.id,
      'Bearer scim-secret-token',
      {
        id: 'u-scim-blank',
        groups: [
          { display: '', value: 'secops' },
          { display: '   ', value: 'finance' },
        ],
      },
    );
    expect(res.updatedLinks).toBe(1);
    expect(link.groups).toEqual(['secops', 'finance']);
  });

  it('commits userDisabled and non_compliant immediately with *EnforcementPending=true on transient sync failure and retries on next sync', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'corp-entra',
      kind: 'entra',
      enabled: true,
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: 'https://graph.microsoft.com',
      jwksUrl: null,
      clientId: 'client-1',
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      failMode: 'fail-open-offline',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
      syncIntervalMinutes: 15,
      syncCursor: 'cursor-1',
      lastSyncAt: null,
      lastSyncStatus: 'never',
      lastSyncError: null,
      createdBySubject: 'admin',
      createdByUsername: 'admin',
      createdAt: new Date(),
      updatedBySubject: 'admin',
      updatedByUsername: 'admin',
      updatedAt: new Date(),
    } as unknown as IdpConnectorRow;

    const links = [
      {
        id: '33333333-3333-4333-8333-333333333331',
        connectorId: connector.id,
        realmId: '44444444-4444-4444-8444-444444444444',
        nodeId: '55555555-5555-4555-8555-555555555551',
        anchorId: `anchor${'a'.repeat(51)}q`,
        externalUserId: 'u-disabled',
        externalDeviceId: 'd-1',
        upn: 'u1@example.com',
        groups: [] as string[],
        postureState: 'compliant' as const,
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: false,
      },
      {
        id: '33333333-3333-4333-8333-333333333332',
        connectorId: connector.id,
        realmId: '44444444-4444-4444-8444-444444444444',
        nodeId: '55555555-5555-4555-8555-555555555552',
        anchorId: `anchor${'b'.repeat(51)}q`,
        externalUserId: 'u-posture',
        externalDeviceId: 'd-2',
        upn: 'u2@example.com',
        groups: [] as string[],
        postureState: 'compliant' as const,
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: false,
      },
    ];

    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      kind: 'entra',
      syncIdentities: () =>
        Promise.resolve({
          identities: [
            {
              externalUserId: 'u-disabled',
              upn: 'u1@example.com',
              externalDeviceId: 'd-1',
              groups: [],
              postureState: 'compliant',
              userDisabled: true,
            },
            {
              externalUserId: 'u-posture',
              upn: 'u2@example.com',
              externalDeviceId: 'd-2',
              groups: [],
              postureState: 'non_compliant',
              userDisabled: false,
            },
          ],
          nextCursor: 'cursor-2',
          degraded: false,
          error: null,
        }),
    });

    let linkIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            // Alternates matching link 0, link 1, pendingLinks, then affectedRealmIds queries.
            const idx = linkIdx++;
            if (idx % 5 === 0) return Promise.resolve([{ ...links[0] }]);
            if (idx % 5 === 1) return Promise.resolve([{ ...links[1] }]);
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === idpConnectors) {
              Object.assign(connector, patch);
              return { returning: () => Promise.resolve([{ ...connector }]) };
            }
            // Update the corresponding link in order.
            const target = patch.upn === 'u1@example.com' ? links[0] : links[1];
            Object.assign(target, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;

    let failQuarantine = true;
    const quarantine = jest.fn(() =>
      failQuarantine
        ? Promise.reject(new Error('anchord transient timeout'))
        : Promise.resolve(),
    );
    const killFlows = jest.fn(() => Promise.resolve());
    const rekey = jest.fn(() => Promise.resolve());
    const realmControl = {
      quarantine,
      killFlows,
      rekey,
    } as unknown as RealmControlService;
    const events = {
      record: jest.fn(() => Promise.resolve()),
    } as unknown as ControlEventsService;

    const idpSvc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      events,
    );
    const idpEvents = new IdpEventsService(
      db,
      idpSvc,
      realmControl,
      {} as JitService,
      events,
    );
    const ctrl = new IdpController(idpSvc, idpEvents, {} as SiemExportService);

    const first = await ctrl.syncConnector(connector.id, actor);
    expect(links[0].userDisabled).toBe(true);
    expect(links[0].revocationEnforcementPending).toBe(true);
    expect(links[1].postureState).toBe('non_compliant');
    expect(links[1].postureEnforcementPending).toBe(true);
    expect(connector.syncCursor).toBe('cursor-1');
    expect(first.connector.lastSyncStatus).toBe('degraded');
    expect(quarantine).toHaveBeenCalledTimes(2);

    failQuarantine = false;
    const second = await ctrl.syncConnector(connector.id, actor);
    expect(links[0].userDisabled).toBe(true);
    expect(links[0].revocationEnforcementPending).toBe(false);
    expect(links[1].postureState).toBe('non_compliant');
    expect(links[1].postureEnforcementPending).toBe(false);
    expect(connector.syncCursor).toBe('cursor-2');
    expect(second.connector.lastSyncStatus).toBe('ok');
    expect(quarantine).toHaveBeenCalledTimes(4);
  });

  it('commits userDisabled and non_compliant immediately with *EnforcementPending=true on webhook wire failure and clears pending on retry', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
    } as IdpConnectorRow;
    const link = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: connector.id,
      realmId: '44444444-4444-4444-8444-444444444444',
      nodeId: '55555555-5555-4555-8555-555555555555',
      anchorId: `anchor${'a'.repeat(51)}q`,
      externalUserId: 'u-wh',
      externalDeviceId: 'd-wh',
      postureState: 'compliant' as 'compliant' | 'non_compliant' | 'unknown',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
      groups: [] as string[],
      upn: 'wh@example.com',
    };
    const db = {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([{ ...link }]),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => {
          Object.assign(link, patch);
          return { where: () => Promise.resolve(undefined) };
        },
      }),
    } as unknown as Database;

    let failWire = true;
    const block = jest.fn(() =>
      failWire
        ? Promise.reject(new Error('console control off'))
        : Promise.resolve(),
    );
    const quarantine = jest.fn(() =>
      failWire
        ? Promise.reject(new Error('console control off'))
        : Promise.resolve(),
    );
    const killFlows = jest.fn(() => Promise.resolve());
    const svc = new IdpEventsService(
      db,
      {
        assertEnabled: () => undefined,
        getConnectorRow: () => Promise.resolve(connector),
        openSecret: () => 'wh-secret-long-enough',
      } as unknown as IdpService,
      {
        block,
        quarantine,
        killFlows,
        rekey: jest.fn(() => Promise.resolve()),
      } as unknown as RealmControlService,
      {} as JitService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const signAndSend = (payload: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify(payload));
      const ts = String(Math.floor(Date.now() / 1000));
      const sig =
        'sha256=' +
        createHmac('sha256', 'wh-secret-long-enough')
          .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]))
          .digest('hex');
      return svc.handleWebhook(connector.id, raw, sig, payload, {
        timestamp: ts,
      });
    };

    await signAndSend({
      kind: 'user_disabled',
      externalUserId: 'u-wh',
      reason: 'attempt 1',
    });
    expect(link.userDisabled).toBe(true);
    expect(link.revocationEnforcementPending).toBe(true);

    await signAndSend({
      kind: 'posture_changed',
      externalDeviceId: 'd-wh',
      postureState: 'non_compliant',
      reason: 'attempt 1',
    });
    expect(link.postureState).toBe('non_compliant');
    expect(link.postureEnforcementPending).toBe(true);

    failWire = false;
    await signAndSend({
      kind: 'user_disabled',
      externalUserId: 'u-wh',
      reason: 'attempt 2',
    });
    expect(link.userDisabled).toBe(true);
    expect(link.revocationEnforcementPending).toBe(false);

    await signAndSend({
      kind: 'posture_changed',
      externalDeviceId: 'd-wh',
      postureState: 'non_compliant',
      reason: 'attempt 2',
    });
    expect(link.postureState).toBe('non_compliant');
    expect(link.postureEnforcementPending).toBe(false);
    expect(block).toHaveBeenCalledTimes(2);
    expect(quarantine).toHaveBeenCalledTimes(2);
  });
});

describe('IdP compileMapping/deleteMapping optimistic concurrency', () => {
  const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('passes expectedUpdatedAt and retries on concurrent operator update instead of silently overwriting manual rules', async () => {
    const mapping = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      groupName: 'secops',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const link = {
      id: '66666666-6666-4666-8666-666666666666',
      connectorId: mapping.connectorId,
      realmId: mapping.realmId,
      nodeId: '77777777-7777-4777-8777-777777777777',
      anchorId: `anchor${'a'.repeat(51)}q`,
      groups: ['secops'],
      postureState: 'compliant',
      userDisabled: false,
    };

    const t1 = new Date('2026-01-01T00:00:01.000Z');
    const t2 = new Date('2026-01-01T00:00:02.000Z');
    const policyRow = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId: mapping.realmId,
      kind: 'rules',
      targetKey: '',
      status: 'active',
      sourceIdpRuleId: null,
      updatedAt: t1,
      spec: {
        defaultDeny: true,
        rules: [{ id: 'manual-1', action: 'allow' }],
      },
    };

    let policySelects = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            // resolveMappingAnchors has no .limit(); mapping & realmPolicies have .limit(1)
            const p = Promise.resolve([link]);
            return Object.assign(p, {
              limit: () => {
                policySelects++;
                // Calls 1 & 2 are mapping peek & mapping load inside turns; call 3+ is realmPolicies
                if (policySelects <= 2) return Promise.resolve([mapping]);
                return Promise.resolve([
                  {
                    ...policyRow,
                    spec: {
                      ...policyRow.spec,
                      rules: [...policyRow.spec.rules],
                    },
                  },
                ]);
              },
            });
          },
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => Promise.resolve(undefined),
        }),
      }),
    } as unknown as Database;

    let firstUpdate = true;
    const policiesUpdate = jest.fn(
      (
        _realmId: string,
        _policyId: string,
        dto: { spec?: { rules?: Array<{ id: string }> } },
        _actor: unknown,
        _includeTaints: boolean,
        _canRedirect: boolean,
        expectedUpdatedAt?: Date,
      ) => {
        // Simulate a concurrent operator update that landed right after IdP read t1.
        if (firstUpdate) {
          firstUpdate = false;
          policyRow.spec.rules.push({
            id: 'manual-concurrent',
            action: 'allow',
          });
          policyRow.updatedAt = t2;
        }
        if (
          expectedUpdatedAt &&
          expectedUpdatedAt.getTime() !== policyRow.updatedAt.getTime()
        ) {
          return Promise.reject(
            new ConflictException(
              'Policy changed concurrently; please refresh and retry.',
            ),
          );
        }
        policyRow.spec = dto.spec as typeof policyRow.spec;
        return Promise.resolve({ id: policyRow.id });
      },
    );

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      { update: policiesUpdate } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.compileMapping(mapping.id, actor, false);

    // Must have passed expectedUpdatedAt, retried after the concurrent conflict,
    // and preserved manual-concurrent alongside manual-1 and the compiled idp rule.
    expect(policiesUpdate).toHaveBeenCalledTimes(2);
    expect(policiesUpdate.mock.calls[0][6]).toEqual(t1);
    expect(policiesUpdate.mock.calls[1][6]).toEqual(t2);
    expect(policyRow.spec.rules.map((r) => r.id)).toEqual([
      'manual-1',
      'manual-concurrent',
      'idp-33333333-1',
    ]);
  });

  it('passes expectedUpdatedAt on deleteMapping delete branches and retries on concurrent conflict instead of deleting a concurrently edited policy', async () => {
    const mapping = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      groupName: 'secops',
      targetKind: 'data-acl' as const,
      targetKey: 'bucket-1',
      enabled: true,
      specTemplate: { actions: ['get'] },
    };
    const t1 = new Date('2026-01-01T00:00:01.000Z');
    const t2 = new Date('2026-01-01T00:00:02.000Z');
    const policyRow = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId: mapping.realmId,
      kind: 'data-acl',
      targetKey: 'bucket-1',
      status: 'active',
      sourceIdpRuleId: mapping.id,
      updatedAt: t1,
      spec: {
        bucket: 'bucket-1',
        defaultDeny: true,
        rules: [{ id: 'idp-33333333-1', actions: ['get'] }],
      },
    };

    let selects = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              selects++;
              // Calls 1 & 2 are mapping peek & mapping re-read inside turns.
              if (selects <= 2) return Promise.resolve([mapping]);
              return Promise.resolve([
                {
                  ...policyRow,
                  spec: { ...policyRow.spec, rules: [...policyRow.spec.rules] },
                },
              ]);
            },
          }),
        }),
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve(undefined) }),
      }),
      delete: () => ({
        where: () => ({
          returning: () => Promise.resolve([{ id: mapping.id }]),
        }),
      }),
    } as unknown as Database;

    const deleteAcl = jest.fn(
      (
        _realmId: string,
        _aclId: string,
        _actor: unknown,
        expectedUpdatedAt?: Date,
      ) => {
        // Concurrent operator added a manual rule before delete ran.
        policyRow.spec.rules.push({ id: 'manual-keep', actions: ['put'] });
        policyRow.updatedAt = t2;
        if (
          expectedUpdatedAt &&
          expectedUpdatedAt.getTime() !== policyRow.updatedAt.getTime()
        ) {
          return Promise.reject(
            new ConflictException(
              'Data ACL changed concurrently; please reload and retry.',
            ),
          );
        }
        return Promise.resolve({ id: policyRow.id, status: 'deleted' });
      },
    );
    const updateAcl = jest.fn(
      (
        _realmId: string,
        _aclId: string,
        dto: { spec: { rules: Array<{ id: string }> } },
      ) => {
        policyRow.spec.rules = dto.spec.rules as typeof policyRow.spec.rules;
        return Promise.resolve({ id: policyRow.id });
      },
    );

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      { deleteAcl, updateAcl } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.deleteMapping(mapping.id, actor);
    expect(deleteAcl).toHaveBeenCalledTimes(1);
    expect(deleteAcl.mock.calls[0][3]).toEqual(t1);
    expect(updateAcl).toHaveBeenCalledTimes(1);
    expect(policyRow.spec.rules.map((r) => r.id)).toEqual(['manual-keep']);
  });

  it('passes createOnly=true on network-rules create branch and retries on concurrent conflict instead of overwriting', async () => {
    const mapping = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      groupName: 'secops',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const link = {
      id: '66666666-6666-4666-8666-666666666666',
      connectorId: mapping.connectorId,
      realmId: mapping.realmId,
      nodeId: '77777777-7777-4777-8777-777777777777',
      anchorId: `anchor${'a'.repeat(51)}q`,
      groups: ['secops'],
      postureState: 'compliant',
      userDisabled: false,
    };

    const t2 = new Date('2026-01-01T00:00:02.000Z');
    let concurrentPolicy: {
      id: string;
      realmId: string;
      kind: string;
      targetKey: string;
      status: string;
      sourceIdpRuleId: null;
      updatedAt: Date;
      spec: { defaultDeny: boolean; rules: Array<{ id: string }> };
    } | null = null;

    let selects = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            const p = Promise.resolve([link]);
            return Object.assign(p, {
              limit: () => {
                selects++;
                if (selects <= 2) return Promise.resolve([mapping]);
                return Promise.resolve(
                  concurrentPolicy ? [concurrentPolicy] : [],
                );
              },
            });
          },
        }),
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve(undefined) }),
      }),
    } as unknown as Database;

    const policiesCreate = jest.fn(
      (
        _realmId: string,
        _dto: unknown,
        _actor: unknown,
        _includeTaints: boolean,
        _canRedirect: boolean,
        createOnly?: boolean,
      ) => {
        // Simulate concurrent operator creating a live rules policy right before create ran.
        concurrentPolicy = {
          id: '44444444-4444-4444-8444-444444444444',
          realmId: mapping.realmId,
          kind: 'rules',
          targetKey: '',
          status: 'active',
          sourceIdpRuleId: null,
          updatedAt: t2,
          spec: { defaultDeny: true, rules: [{ id: 'manual-created' }] },
        };
        if (createOnly) {
          return Promise.reject(
            new ConflictException(
              'Policy changed concurrently; please reload and retry.',
            ),
          );
        }
        return Promise.resolve({ id: 'overwritten-id' });
      },
    );
    const policiesUpdate = jest.fn(
      (
        _realmId: string,
        _policyId: string,
        dto: { spec: { rules: Array<{ id: string }> } },
      ) => {
        concurrentPolicy!.spec.rules = dto.spec.rules;
        return Promise.resolve({ id: concurrentPolicy!.id });
      },
    );

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {
        create: policiesCreate,
        update: policiesUpdate,
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.compileMapping(mapping.id, actor, false);
    expect(policiesCreate).toHaveBeenCalledTimes(1);
    expect(policiesCreate.mock.calls[0][5]).toBe(true);
    expect(policiesUpdate).toHaveBeenCalledTimes(1);
    expect(concurrentPolicy!.spec.rules.map((r) => r.id)).toEqual([
      'manual-created',
      'idp-33333333-1',
    ]);
  });

  it('retries data-acl create branch when createAcl throws published concurrently', async () => {
    const mapping = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId: '22222222-2222-4222-8222-222222222222',
      groupName: 'secops',
      targetKind: 'data-acl' as const,
      targetKey: 'bucket-1',
      enabled: true,
      specTemplate: { action: 'allow', ops: ['get'] },
    };
    const link = {
      id: '66666666-6666-4666-8666-666666666666',
      connectorId: mapping.connectorId,
      realmId: mapping.realmId,
      nodeId: '77777777-7777-4777-8777-777777777777',
      anchorId: `anchor${'a'.repeat(51)}q`,
      groups: ['secops'],
      postureState: 'compliant',
      userDisabled: false,
    };

    const t2 = new Date('2026-01-01T00:00:02.000Z');
    let concurrentAcl: {
      id: string;
      realmId: string;
      kind: string;
      targetKey: string;
      status: string;
      sourceIdpRuleId: null;
      updatedAt: Date;
      spec: {
        bucket: string;
        defaultDeny: boolean;
        rules: Array<{ id: string }>;
      };
    } | null = null;

    let selects = 0;
    const db = {
      select: () => ({
        from: () => ({
          where: () => {
            const p = Promise.resolve([link]);
            return Object.assign(p, {
              limit: () => {
                selects++;
                if (selects <= 2) return Promise.resolve([mapping]);
                return Promise.resolve(concurrentAcl ? [concurrentAcl] : []);
              },
            });
          },
        }),
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve(undefined) }),
      }),
    } as unknown as Database;

    const createAcl = jest.fn(() => {
      concurrentAcl = {
        id: '44444444-4444-4444-8444-444444444444',
        realmId: mapping.realmId,
        kind: 'data-acl',
        targetKey: 'bucket-1',
        status: 'active',
        sourceIdpRuleId: null,
        updatedAt: t2,
        spec: {
          bucket: 'bucket-1',
          defaultDeny: true,
          rules: [{ id: 'manual-acl-1' }],
        },
      };
      return Promise.reject(
        new ConflictException(
          'A live data ACL for this bucket was published concurrently; please refresh and retry.',
        ),
      );
    });
    const updateAcl = jest.fn(
      (
        _realmId: string,
        _aclId: string,
        dto: { spec: { rules: Array<{ id: string }> } },
      ) => {
        concurrentAcl!.spec.rules = dto.spec.rules;
        return Promise.resolve({ id: concurrentAcl!.id });
      },
    );

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      { createAcl, updateAcl } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.compileMapping(mapping.id, actor, false);
    expect(createAcl).toHaveBeenCalledTimes(1);
    expect(updateAcl).toHaveBeenCalledTimes(1);
    expect(concurrentAcl!.spec.rules.map((r) => r.id)).toEqual([
      'manual-acl-1',
      'idp-33333333-1',
    ]);
  });

  it('preserves deleteMapping vs compileMapping defaultDeny=false semantics in pure rule planners', () => {
    const removalBase = {
      origRules: [{ id: 'idp-33333333-1' }],
      rulePrefix: 'idp-33333333-',
      defaultDeny: false,
      sourceIdpRuleId: '33333333-3333-4333-8333-333333333333',
      mappingId: '33333333-3333-4333-8333-333333333333',
    };
    expect(planMappingRuleRemoval(removalBase)).toEqual({ action: 'delete' });
    expect(
      planMappingRuleMerge({
        origRules: removalBase.origRules,
        rulePrefix: removalBase.rulePrefix,
        defaultDeny: removalBase.defaultDeny,
        compiledRules: [],
      }),
    ).toEqual({
      action: 'update',
      rules: [],
    });
  });
});

describe('IdP inbound throttling, pre-DB JWT check, sourceAddrOf, and uniform 404', () => {
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('applies a dedicated tight @Throttle metadata on IdpInboundController', () => {
    const keys = Reflect.getMetadataKeys(IdpInboundController);
    const hasAddressLimit = keys.some((k) =>
      String(k).includes('THROTTLER:LIMITaddress'),
    );
    const hasDefaultTracker = keys.some((k) =>
      String(k).includes('THROTTLER:TRACKERdefault'),
    );
    expect(hasAddressLimit).toBe(true);
    expect(hasDefaultTracker).toBe(true);
    // Forged Bearer JWTs cannot split workload buckets; connectorId scopes SCIM/webhooks.
    const t1 = idpInboundTracker({
      ip: '203.0.113.10',
      headers: { authorization: 'Bearer aaa.bbb.ccc' },
      params: {},
    });
    const t2 = idpInboundTracker({
      ip: '203.0.113.10',
      headers: { authorization: 'Bearer xxx.yyy.zzz' },
      params: {},
    });
    expect(t1).toBe(t2);
    expect(
      idpInboundTracker({
        ip: '203.0.113.10',
        headers: {},
        params: { connectorId: '11111111-1111-4111-8111-111111111111' },
      }),
    ).toContain('|connector:11111111-1111-4111-8111-111111111111');
  });

  it('rejects malformed or unsupported-alg workload JWTs before querying Postgres', async () => {
    const select = jest.fn();
    const db = { select } as unknown as Database;
    const idpSvc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    const svc = new WorkloadIdentityService(
      db,
      idpSvc,
      {} as ConfluxNodeService,
    );

    const badTokens = [
      'Bearer not-base64!.not-base64!.sig',
      'Bearer a.b.c',
      `Bearer ${Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'k1' })).toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 's' })).toString('base64url')}.sig`,
    ];
    for (const auth of badTokens) {
      await expect(
        svc.commission(auth, {
          realmId: '22222222-2222-4222-8222-222222222222',
          name: 'worker-1',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(select).not.toHaveBeenCalled();
  });

  it('uses sourceAddrOf(req) on workload/renew instead of req.ip', async () => {
    const idpSvc = new IdpService(
      {} as Database,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    const renew = jest.fn(() => Promise.resolve({ ok: true }));
    const inbound = new IdpInboundController(
      idpSvc,
      {} as IdpEventsService,
      { renew } as unknown as WorkloadIdentityService,
    );

    const req = {
      ip: undefined,
      socket: { remoteAddress: '203.0.113.55' },
    };
    await inbound.workloadRenew('Bearer a.b.c', req as never, {
      realmId: '22222222-2222-4222-8222-222222222222',
      nodeId: '33333333-3333-4333-8333-333333333333',
      secret: 'sec',
      anchorId: `anchor${'a'.repeat(51)}q`,
    });
    expect(renew).toHaveBeenCalledWith(
      'Bearer a.b.c',
      expect.any(Object),
      '203.0.113.55',
    );
  });

  it('returns uniform NotFoundException (404) when workload renew targets a node in another realm', async () => {
    const idpSvc = new IdpService(
      {} as Database,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([
                {
                  id: '33333333-3333-4333-8333-333333333333',
                  realmId: '99999999-9999-4999-8999-999999999999',
                },
              ]),
          }),
        }),
      }),
    } as unknown as Database;
    const svc = new WorkloadIdentityService(
      db,
      idpSvc,
      {} as ConfluxNodeService,
    );
    jest
      .spyOn(
        svc as unknown as { verifyWorkloadJwt: () => Promise<unknown> },
        'verifyWorkloadJwt',
      )
      .mockResolvedValue({ sub: 'wl-1', realm: {}, settings: {} });

    await expect(
      svc.renew(
        'Bearer a.b.c',
        {
          realmId: '22222222-2222-4222-8222-222222222222',
          nodeId: '33333333-3333-4333-8333-333333333333',
          secret: 'sec',
          anchorId: `anchor${'a'.repeat(51)}q`,
        },
        '203.0.113.55',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('IdP localReason recording and code-point-safe sanitizeReason', () => {
  it('records localReason in control_events while keeping wireReason PII-free on anchor wire', async () => {
    const quarantine = jest.fn(() => Promise.resolve());
    const killFlows = jest.fn(() => Promise.resolve());
    const rekey = jest.fn(() => Promise.resolve());
    const record = jest.fn<Promise<void>, [unknown]>(() => Promise.resolve());
    const svc = new IdpEventsService(
      {} as Database,
      {} as IdpService,
      { quarantine, killFlows, rekey } as unknown as RealmControlService,
      {} as JitService,
      { record } as unknown as ControlEventsService,
    );

    const realmId = '44444444-4444-4444-8444-444444444444';
    const nodeId = '55555555-5555-4555-8555-555555555555';
    await svc.applyPostureQuarantine(
      realmId,
      nodeId,
      'Intune: BitLocker disabled for alice@contoso.example',
    );
    expect(quarantine).toHaveBeenCalledWith(
      realmId,
      nodeId,
      { reason: 'IdP device posture non-compliant', notAfter: null },
      expect.any(Object),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'idp-posture-action',
        details: {
          reason: 'Intune: BitLocker disabled for alice@contoso.example',
        },
      }),
    );

    record.mockClear();
    quarantine.mockClear();
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
    } as IdpConnectorRow;
    await svc.applyRevocation(
      connector,
      realmId,
      nodeId,
      'CAE session revoked for alice@contoso.example',
    );
    expect(quarantine).toHaveBeenCalledWith(
      realmId,
      nodeId,
      { reason: 'IdP access revoked', notAfter: null },
      expect.any(Object),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'idp-cae-action',
        details: {
          reason: 'CAE session revoked for alice@contoso.example',
        },
      }),
    );
  });

  it('clamps webhook reasons on code-point boundaries without splitting UTF-16 surrogate pairs', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
    } as IdpConnectorRow;
    const link = {
      id: '33333333-3333-4333-8333-333333333333',
      connectorId: connector.id,
      realmId: '44444444-4444-4444-8444-444444444444',
      nodeId: '55555555-5555-4555-8555-555555555555',
      externalDeviceId: 'd-1',
    };
    const record = jest.fn<Promise<void>, [unknown]>(() => Promise.resolve());
    const svc = new IdpEventsService(
      {
        select: () => ({
          from: () => ({ where: () => Promise.resolve([link]) }),
        }),
        update: () => ({
          set: () => ({ where: () => Promise.resolve(undefined) }),
        }),
      } as unknown as Database,
      {
        assertEnabled: () => undefined,
        getConnectorRow: () => Promise.resolve(connector),
        openSecret: () => 'wh-secret-long-enough',
      } as unknown as IdpService,
      {
        quarantine: jest.fn(() => Promise.resolve()),
        killFlows: jest.fn(() => Promise.resolve()),
      } as unknown as RealmControlService,
      {} as JitService,
      { record } as unknown as ControlEventsService,
    );

    const emojiBoundaryReason = `${'a'.repeat(253)}😀`;
    const payload = {
      kind: 'posture_changed',
      externalDeviceId: 'd-1',
      postureState: 'non_compliant',
      reason: emojiBoundaryReason,
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const ts = String(Math.floor(Date.now() / 1000));
    const sig =
      'sha256=' +
      createHmac('sha256', 'wh-secret-long-enough')
        .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]))
        .digest('hex');

    await svc.handleWebhook(connector.id, raw, sig, payload, { timestamp: ts });
    const recorded = record.mock.calls[0]?.[0] as
      { details?: { reason?: string } } | undefined;
    expect(typeof recorded?.details?.reason).toBe('string');
    const reason = recorded!.details!.reason!;
    expect(Buffer.byteLength(reason, 'utf8')).toBeLessThanOrEqual(256);
    expect(/[\uD800-\uDFFF]/.test(reason)).toBe(false);
    expect(reason).toBe('a'.repeat(253));

    // Large 100 KB payload with multi-byte emoji boundary must clamp in O(n + 256)
    // with bounded Buffer.byteLength calls (<= 2), never per-code-point calls.
    const largeReason = `${'a'.repeat(253)}😀${'x'.repeat(100_000)}`;
    const largePayload = {
      kind: 'posture_changed',
      externalDeviceId: 'd-1',
      postureState: 'non_compliant',
      reason: largeReason,
    };
    const largeRaw = Buffer.from(JSON.stringify(largePayload));
    const largeSig =
      'sha256=' +
      createHmac('sha256', 'wh-secret-long-enough')
        .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), largeRaw]))
        .digest('hex');

    const byteLengthSpy = jest.spyOn(Buffer, 'byteLength');
    try {
      await svc.handleWebhook(connector.id, largeRaw, largeSig, largePayload, {
        timestamp: ts,
      });
      expect(byteLengthSpy.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      byteLengthSpy.mockRestore();
    }
    const largeRecorded = record.mock.calls[1]?.[0] as
      { details?: { reason?: string } } | undefined;
    expect(largeRecorded?.details?.reason).toBe('a'.repeat(253));

    // Verify exact UTF-8 byte boundary clamping across ASCII (1B), 2B (é), 3B (€),
    // lone surrogate (U+D800 -> 3B replacement char), and 4B emoji (😀).
    const cases: [string, string][] = [
      ['a'.repeat(256) + 'b', 'a'.repeat(256)],
      ['a'.repeat(255) + 'é' + 'x', 'a'.repeat(255)],
      ['a'.repeat(254) + 'é' + 'x', 'a'.repeat(254) + 'é'],
      ['a'.repeat(254) + '€' + 'x', 'a'.repeat(254)],
      ['a'.repeat(253) + '€' + 'x', 'a'.repeat(253) + '€'],
      ['a'.repeat(254) + '\ud800' + 'x', 'a'.repeat(254)],
      ['a'.repeat(253) + '\ud800' + 'x', 'a'.repeat(253) + '\ud800'],
      ['a'.repeat(253) + '😀' + 'x', 'a'.repeat(253)],
      ['a'.repeat(252) + '😀' + 'x', 'a'.repeat(252) + '😀'],
    ];
    for (const [input, expected] of cases) {
      const p = {
        kind: 'posture_changed',
        externalDeviceId: 'd-1',
        postureState: 'non_compliant',
        reason: input,
      };
      const r = Buffer.from(JSON.stringify(p));
      const s =
        'sha256=' +
        createHmac('sha256', 'wh-secret-long-enough')
          .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), r]))
          .digest('hex');
      const before = record.mock.calls.length;
      await svc.handleWebhook(connector.id, r, s, p, { timestamp: ts });
      const rec = record.mock.calls[before]?.[0] as
        { details?: { reason?: string } } | undefined;
      expect(rec?.details?.reason).toBe(expected);
    }
  });
});

describe('IdP syncConnector externalDeviceId update', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('updates externalDeviceId when non-degraded and non-null, keeping previous value when null or degraded', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'corp-entra',
      kind: 'entra',
      enabled: true,
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: 'https://graph.microsoft.com',
      jwksUrl: null,
      clientId: 'client-1',
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      failMode: 'fail-open-offline',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: false,
      autoRotateKeysOnRevoke: false,
      syncIntervalMinutes: 15,
      syncCursor: null,
      lastSyncAt: null,
      lastSyncStatus: 'never',
      lastSyncError: null,
      createdBySubject: 'admin',
      createdByUsername: 'admin',
      createdAt: new Date(),
      updatedBySubject: 'admin',
      updatedByUsername: 'admin',
      updatedAt: new Date(),
    } as unknown as IdpConnectorRow;

    const link = {
      id: '33333333-3333-4333-8333-333333333331',
      connectorId: connector.id,
      realmId: '44444444-4444-4444-8444-444444444444',
      nodeId: '55555555-5555-4555-8555-555555555551',
      anchorId: `anchor${'a'.repeat(51)}q`,
      externalUserId: 'u-1',
      externalDeviceId: 'dev-old',
      upn: 'u1@example.com',
      groups: [] as string[],
      postureState: 'compliant' as const,
      userDisabled: false,
    };

    let syncPayload: { degraded: boolean; externalDeviceId: string | null } = {
      degraded: false,
      externalDeviceId: 'dev-new',
    };
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      kind: 'entra',
      syncIdentities: () =>
        Promise.resolve({
          identities: [
            {
              externalUserId: 'u-1',
              upn: 'u1@example.com',
              externalDeviceId: syncPayload.externalDeviceId,
              groups: [],
              postureState: 'compliant',
              userDisabled: false,
            },
          ],
          nextCursor: null,
          degraded: syncPayload.degraded,
          error: syncPayload.degraded ? 'partial' : null,
        }),
    });

    let call = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            const idx = call++;
            if (idx % 3 === 0) return Promise.resolve([{ ...link }]);
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === idpConnectors) {
              return { returning: () => Promise.resolve([{ ...connector }]) };
            }
            Object.assign(link, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.syncConnector(connector.id, actor);
    expect(link.externalDeviceId).toBe('dev-new');

    // Non-degraded with null externalDeviceId keeps existing value.
    syncPayload = { degraded: false, externalDeviceId: null };
    await svc.syncConnector(connector.id, actor);
    expect(link.externalDeviceId).toBe('dev-new');

    // Degraded sync keeps existing value even if a device id is reported.
    syncPayload = { degraded: true, externalDeviceId: 'dev-degraded' };
    await svc.syncConnector(connector.id, actor);
    expect(link.externalDeviceId).toBe('dev-new');
  });
});

describe('IdP write-time Entra graphBaseUrl and OIDC discovery length validation', () => {
  const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
  const config = {
    getOrThrow: (k: string) => {
      if (k === 'guardian.idpConnectors') return true;
      throw new Error(k);
    },
  } as unknown as ConfigService;

  it('rejects non-allowlisted Entra graphBaseUrl and overlong OIDC discovery issuerUrl on create and update', async () => {
    const entraRow = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'entra-conn',
      kind: 'entra',
    };
    const oidcRow = {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'oidc-conn',
      kind: 'oidc',
    };
    let nextExisting: unknown = entraRow;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([nextExisting]),
          }),
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {} as ControlEventsService,
    );

    // Entra create & update with non-allowlisted graphBaseUrl
    await expect(
      svc.createConnector(
        {
          name: 'entra-bad',
          kind: 'entra',
          graphBaseUrl: 'https://evil.example.com',
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    nextExisting = entraRow;
    await expect(
      svc.updateConnector(
        entraRow.id,
        { graphBaseUrl: 'https://graph.microsoft.com/evil' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // OIDC create & update where issuerUrl <= 512 but issuerUrl + '/.well-known/openid-configuration' > 512
    const longIssuer = `https://idp.example.com/${'a'.repeat(470)}`;
    expect(longIssuer.length).toBeLessThanOrEqual(512);
    expect(
      `${longIssuer}/.well-known/openid-configuration`.length,
    ).toBeGreaterThan(512);

    await expect(
      svc.createConnector(
        { name: 'oidc-long', kind: 'oidc', issuerUrl: longIssuer },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    nextExisting = oidcRow;
    await expect(
      svc.updateConnector(oidcRow.id, { issuerUrl: longIssuer }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('IdP WorkloadCommissionDto and UpdateIdpRealmSettingsDto validation', () => {
  it('enforces NAME, TAINT, ArrayUnique, ArrayMaxSize(32), and Length(1, 64) matching CommissionNodeDto', async () => {
    const realmId = '22222222-2222-4222-8222-222222222222';

    // Invalid name characters (e.g. comma/control/semicolon)
    const badName = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: 'bad;name!',
    });
    expect((await validate(badName)).length).toBeGreaterThan(0);

    // Invalid taint character (comma/space/+/@)
    const badTaint = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: 'worker-1',
      taints: ['bad,taint'],
    });
    expect((await validate(badTaint)).length).toBeGreaterThan(0);

    // Duplicate taints & > 32 taints & empty taint string
    const dupTaint = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: 'worker-1',
      taints: ['prod', 'prod'],
    });
    expect((await validate(dupTaint)).length).toBeGreaterThan(0);

    const tooMany = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: 'worker-1',
      taints: Array.from({ length: 33 }, (_, i) => `t${i}`),
    });
    expect((await validate(tooMany)).length).toBeGreaterThan(0);

    const emptyTaint = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: 'worker-1',
      taints: [''],
    });
    expect((await validate(emptyTaint)).length).toBeGreaterThan(0);

    // UpdateIdpRealmSettingsDto.workloadAllowedTaints enforces the same rules
    const badSettings = plainToInstance(UpdateIdpRealmSettingsDto, {
      workloadAllowedTaints: ['bad+taint'],
    });
    expect((await validate(badSettings)).length).toBeGreaterThan(0);

    const dupSettings = plainToInstance(UpdateIdpRealmSettingsDto, {
      workloadAllowedTaints: ['prod', 'prod'],
    });
    expect((await validate(dupSettings)).length).toBeGreaterThan(0);

    const tooManySettings = plainToInstance(UpdateIdpRealmSettingsDto, {
      workloadAllowedTaints: Array.from({ length: 33 }, (_, i) => `t${i}`),
    });
    expect((await validate(tooManySettings)).length).toBeGreaterThan(0);

    // Explicit null must be rejected (@AbsentOrSet, not @IsOptional)
    const nullSettings = plainToInstance(UpdateIdpRealmSettingsDto, {
      workloadAllowedTaints: null,
    });
    expect((await validate(nullSettings)).length).toBeGreaterThan(0);

    // Omitted (undefined) remains valid
    const omittedSettings = plainToInstance(UpdateIdpRealmSettingsDto, {});
    expect(await validate(omittedSettings)).toHaveLength(0);

    // Valid payloads pass cleanly
    const goodCommission = plainToInstance(WorkloadCommissionDto, {
      realmId,
      name: '  worker-1  ',
      taints: ['prod', 'eu-west'],
    });
    expect(await validate(goodCommission)).toHaveLength(0);
    expect(goodCommission.name).toBe('worker-1');

    const goodSettings = plainToInstance(UpdateIdpRealmSettingsDto, {
      workloadAllowedTaints: ['prod', 'eu-west'],
    });
    expect(await validate(goodSettings)).toHaveLength(0);
  });
});

describe('SIEM Splunk HEC NDJSON export format', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serializes Splunk HEC batches as newline-delimited JSON objects rather than a JSON array', async () => {
    const fwd = {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'splunk-hec',
      kind: 'splunk',
      enabled: true,
      endpointUrl: 'https://splunk.example.com/services/collector',
      sealedAuthToken: null,
      enrichIdentity: false,
      eventTypes: ['control_event'],
      lastExportAt: null,
      lastControlEventAt: null,
      lastControlEventId: null,
      lastDataOpAt: null,
      lastDataOpId: null,
      lastExportStatus: 'never',
      lastExportError: null,
      lastExportCount: 0,
      createdBySubject: 'admin',
      createdByUsername: 'admin',
      createdAt: new Date(),
      updatedBySubject: 'admin',
      updatedByUsername: 'admin',
      updatedAt: new Date(),
    } as unknown as SiemForwarderRow;

    const ceRows = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        at: new Date('2026-01-01T00:00:01.000Z'),
        realmId: '44444444-4444-4444-8444-444444444444',
        nodeId: null,
        action: 'node-quarantined',
        outcome: 'done',
        details: {},
      },
      {
        id: '11111111-1111-4111-8111-111111111112',
        at: new Date('2026-01-01T00:00:02.000Z'),
        realmId: '44444444-4444-4444-8444-444444444444',
        nodeId: null,
        action: 'node-rekeyed',
        outcome: 'done',
        details: {},
      },
    ];

    let capturedBody = '';
    jest.spyOn(idpUrl, 'safeHttpsFetch').mockImplementation((_url, init) => {
      capturedBody = init?.body ?? '';
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"text":"Success","code":0}'),
        json: () => Promise.resolve({ text: 'Success', code: 0 }),
      });
    });

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === siemForwarders) {
              return { limit: () => Promise.resolve([fwd]) };
            }
            return {
              orderBy: () => ({
                limit: () => Promise.resolve(ceRows),
              }),
            };
          },
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: () => Promise.resolve([fwd]),
          }),
        }),
      }),
    } as unknown as Database;

    const siem = new SiemExportService(
      db,
      { assertEnabled: () => undefined } as unknown as IdpService,
      {} as SealService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await siem.exportNow(fwd.id, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });

    expect(capturedBody.startsWith('[')).toBe(false);
    const lines = capturedBody.split('\n');
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]) as {
      time: number;
      event: { action: string };
    };
    const second = JSON.parse(lines[1]) as {
      time: number;
      event: { action: string };
    };
    expect(first.time).toBe(Date.parse('2026-01-01T00:00:01.000Z') / 1000);
    expect(first.event.action).toBe('node-quarantined');
    expect(second.time).toBe(Date.parse('2026-01-01T00:00:02.000Z') / 1000);
    expect(second.event.action).toBe('node-rekeyed');
  });
});

describe('IdP safeHttpsFetch total wall-clock deadline', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes AbortSignal.timeout and aborts slow-drip responses that exceed timeoutMs', async () => {
    let capturedSignal: AbortSignal | undefined;
    let dripTimer: NodeJS.Timeout | undefined;
    jest.spyOn(https, 'request').mockImplementation(((
      options: https.RequestOptions,
      cb?: (res: unknown) => void,
    ) => {
      capturedSignal = options.signal;
      const req = Object.assign(new EventEmitter(), {
        setTimeout: () => req,
        write: () => true,
        destroy: (err?: Error) => {
          if (dripTimer) clearInterval(dripTimer);
          if (err) req.emit('error', err);
          return req;
        },
        end: () => {
          const res = Object.assign(new EventEmitter(), {
            statusCode: 200,
            resume: () => res,
            destroy: () => res,
          });
          if (capturedSignal) {
            capturedSignal.addEventListener(
              'abort',
              () => {
                req.destroy(
                  capturedSignal?.reason instanceof Error
                    ? capturedSignal.reason
                    : new Error('Aborted'),
                );
              },
              { once: true },
            );
          }
          cb?.(res);
          // Drip 1 byte every 25ms for 150ms (exceeds 60ms wall-clock timeout
          // without ever triggering a 60ms idle socket timeout).
          let ticks = 0;
          dripTimer = setInterval(() => {
            ticks++;
            res.emit('data', Buffer.from('x'));
            if (ticks >= 6) {
              clearInterval(dripTimer);
              res.emit('end');
            }
          }, 25);
          return req;
        },
      });
      return req as unknown as ReturnType<typeof https.request>;
    }) as unknown as typeof https.request);

    await expect(
      idpUrl.safeHttpsFetch('https://1.1.1.1/slow-drip', { timeoutMs: 60 }),
    ).rejects.toThrow(/timed out after 60ms/);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    if (dripTimer) clearInterval(dripTimer);
  });

  it('bounds stalled DNS lookup within timeoutMs and cleans up the timer', async () => {
    let dnsTimer: NodeJS.Timeout | undefined;
    jest.spyOn(dns.promises, 'lookup').mockImplementation(
      (() =>
        new Promise((resolve) => {
          dnsTimer = setTimeout(
            () => resolve([{ address: '1.1.1.1', family: 4 }]),
            300,
          );
          dnsTimer.unref();
        })) as unknown as typeof dns.promises.lookup,
    );
    const httpsSpy = jest.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('should not issue HTTPS request after DNS timeout');
    });

    const start = Date.now();
    await expect(
      idpUrl.safeHttpsFetch('https://slow-dns.example.com/test', {
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/timed out after 50ms/);
    expect(Date.now() - start).toBeLessThan(200);
    expect(httpsSpy).not.toHaveBeenCalled();
    if (dnsTimer) clearTimeout(dnsTimer);
  });
});

describe('IdpInboundController ThrottlerGuard enforcement over HTTP', () => {
  it('enforces 30/min per (address, connectorId), 60/min address ceiling, and zero bucket splitting on forged Bearer JWTs', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlers())],
      controllers: [IdpInboundController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: IdpService, useValue: { assertEnabled: () => undefined } },
        {
          provide: IdpEventsService,
          useValue: {
            ingestScimUser: () =>
              Promise.resolve({ updatedLinks: 0, triggeredActions: 0 }),
            handleWebhook: () => Promise.resolve({ handled: 0, actions: [] }),
          },
        },
        {
          provide: WorkloadIdentityService,
          useValue: {
            commission: () => Promise.resolve({}),
            renew: () => Promise.resolve({}),
          },
        },
      ],
    }).compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    await app.init();

    try {
      const connA = '11111111-1111-4111-8111-111111111111';
      const connB = '22222222-2222-4222-8222-222222222222';
      const connC = '33333333-3333-4333-8333-333333333333';
      const forgedJwt = (n: number) =>
        `Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJm${n}In0.sig${n}`;
      const postScim = (connId: string, ip: string, n: number) =>
        supertest(app.getHttpServer())
          .post(`/idp/scim/${connId}/Users`)
          .set('X-Forwarded-For', ip)
          .set('Authorization', forgedJwt(n))
          .send({ id: `u-${n}`, active: true });

      // 30 requests with 30 distinct forged Bearer JWTs on connA exhaust connA's 30/min bucket (zero bucket splitting).
      for (let i = 0; i < IDP_INBOUND_REQUESTS; i++) {
        expect((await postScim(connA, '203.0.113.50', i)).status).not.toBe(429);
      }
      const overConnector = await postScim(connA, '203.0.113.50', 999);
      expect(overConnector.status).toBe(429);
      expect(overConnector.headers['retry-after']).toBeDefined();

      // Another connector from the same address has its own 30/min bucket up to the 60/min address ceiling.
      // Note: overConnector already counted 1 against the address ceiling (total 31 so far).
      const remainingToCeiling =
        IDP_INBOUND_REQUESTS_PER_ADDRESS - (IDP_INBOUND_REQUESTS + 1);
      for (let i = 0; i < remainingToCeiling; i++) {
        expect((await postScim(connB, '203.0.113.50', i)).status).not.toBe(429);
      }
      // 61st request from this address (even to a brand-new connectorId connC) hits the 60/min address ceiling!
      const overAddress = await postScim(connC, '203.0.113.50', 1000);
      expect(overAddress.status).toBe(429);
      expect(overAddress.headers['retry-after-address']).toBeDefined();
      expect(overAddress.headers['retry-after']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe('IdP upsertIdentityLink pending flags and cae_revoked re-enforcement', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const config = {
    get: jest.fn((key: string) =>
      key === 'guardian.idpConnectors' ? true : undefined,
    ),
    getOrThrow: jest.fn((key: string) => key === 'guardian.idpConnectors'),
  } as unknown as ConfigService;

  it('sets *EnforcementPending=true on upsertIdentityLink transitions to userDisabled/non_compliant, preserves false when unchanged, and clears on recovery', async () => {
    const connectorId = '11111111-1111-4111-8111-111111111111';
    const nodeId = '22222222-2222-4222-8222-222222222222';
    const realmId = '33333333-3333-4333-8333-333333333333';
    const connector = {
      id: connectorId,
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
    };
    const node = { id: nodeId, realmId, anchorId: 'anchor-1' };
    const dialect = new PgDialect();
    const state: { stored: Record<string, unknown> | null } = { stored: null };
    let selectCount = 0;
    const conflictState: { lastSet: Record<string, unknown> | null } = {
      lastSet: null,
    };
    const evalPending = (
      val: unknown,
      row: Record<string, unknown>,
      field: 'revocation' | 'posture',
    ): unknown => {
      if (!is(val, SQL)) return val;
      const rendered = dialect.sqlToQuery(val).sql;
      if (field === 'revocation') {
        expect(rendered).toBe(
          'CASE WHEN "idp_identity_links"."user_disabled" THEN "idp_identity_links"."revocation_enforcement_pending" ELSE true END',
        );
        return row.userDisabled ? row.revocationEnforcementPending : true;
      }
      expect(rendered).toBe(
        `CASE WHEN "idp_identity_links"."posture_state" = 'non_compliant' THEN "idp_identity_links"."posture_enforcement_pending" ELSE true END`,
      );
      return row.postureState === 'non_compliant'
        ? row.postureEnforcementPending
        : true;
    };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () => {
              selectCount++;
              if (table === idpConnectors) return Promise.resolve([connector]);
              if (table === idpIdentityLinks) {
                return Promise.resolve(
                  state.stored ? [{ ...state.stored }] : [],
                );
              }
              return Promise.resolve([node]);
            },
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoUpdate: (args: { set: Record<string, unknown> }) => ({
            returning: () => {
              conflictState.lastSet = args.set;
              if (!state.stored) {
                state.stored = { id: 'link-1', ...vals };
              } else {
                const prev = { ...state.stored };
                const next: Record<string, unknown> = { ...prev, ...args.set };
                if ('revocationEnforcementPending' in args.set) {
                  next.revocationEnforcementPending = evalPending(
                    args.set.revocationEnforcementPending,
                    prev,
                    'revocation',
                  );
                }
                if ('postureEnforcementPending' in args.set) {
                  next.postureEnforcementPending = evalPending(
                    args.set.postureEnforcementPending,
                    prev,
                    'posture',
                  );
                }
                state.stored = next;
              }
              return Promise.resolve([{ ...state.stored }]);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    // 1. Insert new link already disabled + non_compliant -> both pending flags true, 2 SELECTs only.
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      userDisabled: true,
      postureState: 'non_compliant',
    });
    expect(selectCount).toBe(2);
    expect(state.stored?.revocationEnforcementPending).toBe(true);
    expect(state.stored?.postureEnforcementPending).toBe(true);
    expect(is(conflictState.lastSet?.revocationEnforcementPending, SQL)).toBe(
      true,
    );
    expect(is(conflictState.lastSet?.postureEnforcementPending, SQL)).toBe(
      true,
    );

    // 2. Once enforced (flags cleared), updating metadata or re-sending same states keeps flags false.
    state.stored!.revocationEnforcementPending = false;
    state.stored!.postureEnforcementPending = false;
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      upn: 'user@example.com',
      userDisabled: true,
      postureState: 'non_compliant',
    });
    expect(selectCount).toBe(2);
    expect(state.stored?.revocationEnforcementPending).toBe(false);
    expect(state.stored?.postureEnforcementPending).toBe(false);

    // 3. Re-enabling and restoring posture clears pending flags.
    state.stored!.revocationEnforcementPending = true;
    state.stored!.postureEnforcementPending = true;
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      userDisabled: false,
      postureState: 'compliant',
    });
    expect(selectCount).toBe(2);
    expect(state.stored?.revocationEnforcementPending).toBe(false);
    expect(state.stored?.postureEnforcementPending).toBe(false);

    // 4. Transitioning from false/compliant to true/non_compliant sets pending flags true.
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      userDisabled: true,
      postureState: 'non_compliant',
    });
    expect(selectCount).toBe(2);
    expect(state.stored?.revocationEnforcementPending).toBe(true);
    expect(state.stored?.postureEnforcementPending).toBe(true);
  });

  const runCaeRevoked = async (blockImpl: () => Promise<void>) => {
    const connectorId = '11111111-1111-4111-8111-111111111111';
    const webhookSecret = 'wh-secret-long-enough';
    const sealer = testSealer();
    const connector = {
      id: connectorId,
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      sealedWebhookSecret: sealer.seal(
        Buffer.from(webhookSecret, 'utf8'),
        sealedAt(idpConnectors.sealedWebhookSecret, connectorId),
      ),
    };
    const link = {
      id: 'link-1',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-1',
      externalUserId: 'u-1',
      externalDeviceId: 'd-1',
      userDisabled: true,
      revocationEnforcementPending: false,
      postureState: 'compliant',
      postureEnforcementPending: false,
    };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([connector]) };
            }
            return Promise.resolve([{ ...link }]);
          },
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            Object.assign(link, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;
    const idpSvc = new IdpService(
      db,
      config,
      sealer,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const block = jest.fn(blockImpl);
    const eventsSvc = new IdpEventsService(
      db,
      idpSvc,
      {
        block,
        quarantine: jest.fn(() => Promise.resolve()),
        killFlows: jest.fn(() => Promise.resolve()),
        rekey: jest.fn(() => Promise.resolve()),
      } as unknown as RealmControlService,
      {} as JitService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const payload = {
      kind: 'cae_revoked',
      externalUserId: 'u-1',
      reason: 'continuous access eval revoked',
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const ts = String(Math.floor(Date.now() / 1000));
    const sig =
      'sha256=' +
      createHmac('sha256', webhookSecret)
        .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]))
        .digest('hex');

    await eventsSvc.handleWebhook(connector.id, raw, sig, payload, {
      timestamp: ts,
    });
    return { block, link };
  };

  it('always runs applyRevocation for fresh signed cae_revoked webhooks even when userDisabled is already true', async () => {
    const { block, link } = await runCaeRevoked(() => Promise.resolve());
    expect(block).toHaveBeenCalledTimes(1);
    expect(link.revocationEnforcementPending).toBe(false);
  });

  it('retries pending revocation and posture links during syncConnector even when delta identities is empty, holding back cursor on failure or throw', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'scim',
      enabled: true,
      issuerUrl: null,
      tenantId: null,
      graphBaseUrl: null,
      clientId: null,
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const links = [
      {
        id: 'link-rev',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-1',
        anchorId: 'a-1',
        externalUserId: 'u-1',
        upn: 'u1@example.com',
        externalDeviceId: null,
        groups: [],
        postureState: 'compliant',
        userDisabled: true,
        revocationEnforcementPending: true,
        postureEnforcementPending: false,
      },
      {
        id: 'link-pos',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-2',
        anchorId: 'a-2',
        externalUserId: 'u-2',
        upn: 'u2@example.com',
        externalDeviceId: 'd-2',
        groups: [],
        postureState: 'non_compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
    ];
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [],
          nextCursor: 'cursor-2',
          degraded: false,
          error: null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    let updateIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              return Promise.resolve(
                links
                  .filter(
                    (l) =>
                      l.revocationEnforcementPending ||
                      l.postureEnforcementPending,
                  )
                  .map((l) => ({ ...l })),
              );
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === idpConnectors) {
              Object.assign(connector, patch);
              return { returning: () => Promise.resolve([{ ...connector }]) };
            }
            const target = links[updateIdx++];
            if (target) Object.assign(target, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    // 1. First sync: enforce throws for link-rev and returns false for link-pos -> stays degraded, cursor held back.
    const enforce1 = jest
      .fn<Promise<boolean>, [unknown, unknown]>()
      .mockRejectedValueOnce(new Error('wire boom'))
      .mockResolvedValueOnce(false);
    const first = await svc.syncConnector(connector.id, undefined, enforce1);
    expect(enforce1).toHaveBeenCalledTimes(2);
    expect(first.connector.lastSyncStatus).toBe('degraded');
    expect(connector.syncCursor).toBe('cursor-1');
    expect(first.error).toContain('wire boom');
    expect(links[0].revocationEnforcementPending).toBe(true);
    expect(links[1].postureEnforcementPending).toBe(true);

    // 2. Second sync: enforce succeeds for both -> clears both flags, status ok, cursor advances.
    updateIdx = 0;
    const enforce2 = jest
      .fn<Promise<boolean>, [unknown, unknown]>()
      .mockResolvedValue(true);
    const second = await svc.syncConnector(connector.id, undefined, enforce2);
    expect(enforce2).toHaveBeenCalledTimes(2);
    expect(second.connector.lastSyncStatus).toBe('ok');
    expect(connector.syncCursor).toBe('cursor-2');
    expect(links[0].revocationEnforcementPending).toBe(false);
    expect(links[1].postureEnforcementPending).toBe(false);
  });

  it('bounds HTTPS request with remaining wall-clock budget after slow DNS and clears DNS timer on fast success', async () => {
    // 1. Slow-but-succeeding DNS (40ms into timeoutMs=80) -> HTTPS stalls -> aborts near ~80ms, not ~120ms.
    let dnsTimer1: NodeJS.Timeout | undefined;
    jest.spyOn(dns.promises, 'lookup').mockImplementationOnce(
      (() =>
        new Promise((resolve) => {
          dnsTimer1 = setTimeout(
            () => resolve([{ address: '1.1.1.1', family: 4 }]),
            40,
          );
          dnsTimer1.unref();
        })) as unknown as typeof dns.promises.lookup,
    );
    let capturedSignal: AbortSignal | undefined;
    let stallTimer: NodeJS.Timeout | undefined;
    jest.spyOn(https, 'request').mockImplementationOnce(((
      opts: https.RequestOptions,
    ) => {
      capturedSignal = opts.signal;
      const req = Object.assign(new EventEmitter(), {
        destroy(err?: Error) {
          if (err) req.emit('error', err);
        },
        end() {
          stallTimer = setTimeout(() => {
            req.emit('error', new Error('should have aborted before 150ms'));
          }, 150);
          stallTimer.unref();
          if (capturedSignal) {
            capturedSignal.addEventListener(
              'abort',
              () => {
                req.destroy(
                  capturedSignal?.reason instanceof Error
                    ? capturedSignal.reason
                    : new Error('Aborted'),
                );
              },
              { once: true },
            );
          }
          return req;
        },
      });
      return req as unknown as ReturnType<typeof https.request>;
    }) as unknown as typeof https.request);

    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    try {
      const start = Date.now();
      await expect(
        idpUrl.safeHttpsFetch('https://slow-ok-dns.example.com/test', {
          timeoutMs: 80,
        }),
      ).rejects.toThrow(/timed out after 80ms/);
      const elapsed = Date.now() - start;
      expect(timeoutSpy).toHaveBeenCalledTimes(1);
      const passedBudget = timeoutSpy.mock.calls[0]?.[0];
      expect(passedBudget).toBeGreaterThan(0);
      expect(passedBudget).toBeLessThanOrEqual(55);
      expect(elapsed).toBeGreaterThanOrEqual(70);
      expect(elapsed).toBeLessThan(250);
    } finally {
      timeoutSpy.mockRestore();
      if (dnsTimer1) clearTimeout(dnsTimer1);
      if (stallTimer) clearTimeout(stallTimer);
    }

    // 2. Fast DNS success clears the DNS timeout timer cleanly.
    const clearSpy = jest.spyOn(global, 'clearTimeout');
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValueOnce([{ address: '1.1.1.1', family: 4 }] as never);
    jest.spyOn(https, 'request').mockImplementationOnce(((
      _opts: https.RequestOptions,
      cb?: (
        res: EventEmitter & {
          statusCode?: number;
          headers?: Record<string, string>;
        },
      ) => void,
    ) => {
      const req = Object.assign(new EventEmitter(), {
        destroy() {},
        end() {
          const res = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: {},
          });
          cb?.(res);
          res.emit('data', Buffer.from('ok'));
          res.emit('end');
          return req;
        },
      });
      return req as unknown as ReturnType<typeof https.request>;
    }) as unknown as typeof https.request);
    try {
      const res = await idpUrl.safeHttpsFetch(
        'https://fast-dns.example.com/ok',
        { timeoutMs: 200 },
      );
      expect(await res.text()).toBe('ok');
      expect(clearSpy).toHaveBeenCalled();
    } finally {
      clearSpy.mockRestore();
    }
  });

  it('handles combined userDisabled + non_compliant transition in syncConnector by running revocation once and mirroring postureEnforcementPending', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: null,
      clientId: 'client-1',
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'c-0',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const link = {
      id: 'link-combo',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-1',
      anchorId: 'a-1',
      externalUserId: 'u-combo',
      upn: 'combo@example.com',
      externalDeviceId: 'd-combo',
      groups: [],
      postureState: 'compliant',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
    };
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [
            {
              externalUserId: 'u-combo',
              externalDeviceId: 'd-combo',
              userDisabled: true,
              postureState: 'non_compliant',
            },
          ],
          nextCursor: 'c-1',
          degraded: false,
          error: null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);
    let firstQuery = true;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              if (firstQuery) {
                firstQuery = false;
                return Promise.resolve([{ ...link }]);
              }
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === idpConnectors) {
              Object.assign(connector, patch);
              return { returning: () => Promise.resolve([{ ...connector }]) };
            }
            Object.assign(link, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const enforce = jest.fn(() => Promise.resolve(false));
    const res = await svc.syncConnector(connector.id, undefined, enforce);
    expect(enforce).toHaveBeenCalledTimes(1);
    expect(enforce).toHaveBeenCalledWith(
      { realmId: 'r-1', nodeId: 'n-1', kind: 'user_disabled' },
      expect.anything(),
    );
    expect(link.revocationEnforcementPending).toBe(true);
    expect(link.postureEnforcementPending).toBe(true);
    expect(res.connector.lastSyncStatus).toBe('degraded');
    expect(connector.syncCursor).toBe('c-0');
  });

  it('retries withOptimisticPolicyRetry on "already exists" and covers remaining expectedUpdatedAt delete branches', async () => {
    const t1 = new Date('2026-12-27T10:00:00.000Z');
    const t2 = new Date('2026-12-27T11:00:00.000Z');
    const makeDb = (
      mapping: Record<string, unknown>,
      policiesQueue: Array<Record<string, unknown> | null>,
    ) => {
      let policyIdx = 0;
      return {
        select: () => ({
          from: (table: unknown) => ({
            where: () => {
              if (table === idpIdentityLinks) {
                return Promise.resolve([]);
              }
              return {
                limit: () => {
                  if (table === idpPolicyMappings) {
                    return Promise.resolve([{ ...mapping }]);
                  }
                  if (table === realmPolicies) {
                    const next =
                      policiesQueue[
                        Math.min(policyIdx++, policiesQueue.length - 1)
                      ];
                    return Promise.resolve(next ? [{ ...next }] : []);
                  }
                  return Promise.resolve([]);
                },
              };
            },
          }),
        }),
        update: () => ({
          set: () => ({ where: () => Promise.resolve(undefined) }),
        }),
        delete: () => ({
          where: () => ({
            returning: () => Promise.resolve([{ id: mapping.id }]),
          }),
        }),
      } as unknown as Database;
    };

    const actor = { subject: 'admin', username: 'admin', sourceAddr: null };

    // 1. deleteMapping network-rules delete branch passes expectedUpdatedAt and retries on conflict.
    {
      const mapId = '44444444-4444-4444-8444-444444444444';
      const mapping = {
        id: mapId,
        connectorId: '11111111-1111-4111-8111-111111111111',
        realmId: 'r-1',
        targetKind: 'network-rules',
        targetKey: '',
        groupName: 'eng',
        specTemplate: { action: 'allow', defaultDeny: true, priority: 10 },
      };
      const policy = {
        id: 'pol-net-1',
        realmId: 'r-1',
        kind: 'rules',
        targetKey: '',
        status: 'active',
        sourceIdpRuleId: mapId,
        spec: {
          defaultDeny: true,
          rules: [{ id: `idp-${mapId.slice(0, 8)}-1` }],
        },
        updatedAt: t1,
      };
      const remove = jest
        .fn<
          Promise<{ id: string; status: string }>,
          [string, string, unknown, boolean, Date?]
        >()
        .mockRejectedValueOnce(new ConflictException('changed concurrently'))
        .mockResolvedValueOnce({ id: policy.id, status: 'deleted' });
      const svc = new IdpService(
        makeDb(mapping, [policy, { ...policy, updatedAt: t2 }]),
        config,
        {} as SealService,
        { remove } as unknown as PoliciesService,
        {} as DataNodesService,
        {
          record: jest.fn(() => Promise.resolve()),
        } as unknown as ControlEventsService,
      );
      await svc.deleteMapping(mapId, actor);
      expect(remove).toHaveBeenCalledTimes(2);
      expect(remove.mock.calls[0]?.[4]).toEqual(t1);
      expect(remove.mock.calls[1]?.[4]).toEqual(t2);
    }

    // 2. compileMapping data-acl delete branch passes expectedUpdatedAt.
    {
      const mapId = '55555555-5555-4555-8555-555555555555';
      const mapping = {
        id: mapId,
        connectorId: '11111111-1111-4111-8111-111111111111',
        realmId: 'r-1',
        enabled: true,
        targetKind: 'data-acl',
        targetKey: 'backups',
        groupName: 'eng',
        specTemplate: {
          action: 'allow',
          defaultDeny: true,
          priority: 10,
          ops: ['get'],
        },
      };
      const policy = {
        id: 'pol-acl-1',
        realmId: 'r-1',
        kind: 'data-acl',
        targetKey: 'backups',
        status: 'active',
        sourceIdpRuleId: mapId,
        spec: {
          id: 'acl-1',
          bucket: 'backups',
          defaultDeny: true,
          rules: [{ id: `idp-${mapId.slice(0, 8)}-1` }],
        },
        updatedAt: t1,
      };
      const deleteAcl = jest
        .fn<Promise<{ id: string }>, [string, string, unknown, Date?]>()
        .mockResolvedValue({ id: policy.id });
      const svc = new IdpService(
        makeDb(mapping, [policy]),
        config,
        {} as SealService,
        {} as PoliciesService,
        { deleteAcl } as unknown as DataNodesService,
        {
          record: jest.fn(() => Promise.resolve()),
        } as unknown as ControlEventsService,
      );
      await svc.compileMapping(mapId, actor, false);
      expect(deleteAcl).toHaveBeenCalledTimes(1);
      expect(deleteAcl.mock.calls[0]?.[3]).toEqual(t1);
    }

    // 3. compileMapping network-rules delete branch passes expectedUpdatedAt AND
    // retries on "already exists" ConflictException message.
    {
      const mapId = '66666666-6666-4666-8666-666666666666';
      const mapping = {
        id: mapId,
        connectorId: '11111111-1111-4111-8111-111111111111',
        realmId: 'r-1',
        enabled: true,
        targetKind: 'network-rules',
        targetKey: '',
        groupName: 'eng',
        specTemplate: { action: 'allow', defaultDeny: true, priority: 10 },
      };
      const policy = {
        id: 'pol-net-2',
        realmId: 'r-1',
        kind: 'rules',
        targetKey: '',
        status: 'active',
        sourceIdpRuleId: mapId,
        spec: {
          defaultDeny: true,
          rules: [{ id: `idp-${mapId.slice(0, 8)}-1` }],
        },
        updatedAt: t1,
      };
      const remove = jest
        .fn<
          Promise<{ id: string }>,
          [string, string, unknown, boolean, Date?]
        >()
        .mockRejectedValueOnce(
          new ConflictException('Policy for target already exists.'),
        )
        .mockResolvedValueOnce({ id: policy.id });
      const svc = new IdpService(
        makeDb(mapping, [policy, { ...policy, updatedAt: t2 }]),
        config,
        {} as SealService,
        { remove } as unknown as PoliciesService,
        {} as DataNodesService,
        {
          record: jest.fn(() => Promise.resolve()),
        } as unknown as ControlEventsService,
      );
      await svc.compileMapping(mapId, actor, false);
      expect(remove).toHaveBeenCalledTimes(2);
      expect(remove.mock.calls[0]?.[4]).toEqual(t1);
      expect(remove.mock.calls[1]?.[4]).toEqual(t2);
    }
  });

  it('clears *EnforcementPending on recovery and skips wire actions in steady state for ingestScimUser and handleWebhook', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'scim',
      enabled: true,
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      sealedWebhookSecret: 'sealed',
      sealedScimToken: 'sealed',
    };
    const link = {
      id: 'link-scim',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-1',
      externalUserId: 'u-scim',
      externalDeviceId: 'd-scim',
      userDisabled: true,
      revocationEnforcementPending: true,
      postureState: 'non_compliant',
      postureEnforcementPending: true,
    };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([connector]) };
            }
            return Promise.resolve([{ ...link }]);
          },
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            Object.assign(link, patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;
    const idpSvc = new IdpService(
      db,
      config,
      { open: () => 'scim-secret-long-enough' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const block = jest.fn(() => Promise.resolve());
    const quarantine = jest.fn(() => Promise.resolve());
    const eventsSvc = new IdpEventsService(
      db,
      idpSvc,
      {
        block,
        quarantine,
        killFlows: jest.fn(() => Promise.resolve()),
        rekey: jest.fn(() => Promise.resolve()),
      } as unknown as RealmControlService,
      {} as JitService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    // 1. SCIM active=true recovery clears revocationEnforcementPending without running revocation.
    await eventsSvc.ingestScimUser(
      connector.id,
      'Bearer scim-secret-long-enough',
      {
        externalId: 'u-scim',
        active: true,
      },
    );
    expect(link.userDisabled).toBe(false);
    expect(link.revocationEnforcementPending).toBe(false);
    expect(block).not.toHaveBeenCalled();

    // 2. Webhook posture compliant recovery clears postureEnforcementPending without running quarantine.
    const ts = String(Math.floor(Date.now() / 1000));
    const sendWh = async (payload: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify(payload));
      const sig =
        'sha256=' +
        createHmac('sha256', 'scim-secret-long-enough')
          .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), raw]))
          .digest('hex');
      await eventsSvc.handleWebhook(connector.id, raw, sig, payload, {
        timestamp: ts,
      });
    };
    await sendWh({
      kind: 'posture_changed',
      externalDeviceId: 'd-scim',
      postureState: 'compliant',
    });
    expect(link.postureState).toBe('compliant');
    expect(link.postureEnforcementPending).toBe(false);
    expect(quarantine).not.toHaveBeenCalled();

    // 3. Steady-state duplicate non_compliant / user_disabled skip wire actions once pending=false.
    link.postureState = 'non_compliant';
    link.postureEnforcementPending = false;
    await sendWh({
      kind: 'posture_changed',
      externalDeviceId: 'd-scim',
      postureState: 'non_compliant',
    });
    expect(quarantine).not.toHaveBeenCalled();

    link.userDisabled = true;
    link.revocationEnforcementPending = false;
    await sendWh({
      kind: 'user_disabled',
      externalUserId: 'u-scim',
    });
    expect(block).not.toHaveBeenCalled();
  });

  it('sets revocationEnforcementPending=true when cae_revoked block fails on an already-disabled link', async () => {
    const { block, link } = await runCaeRevoked(() =>
      Promise.reject(new Error('wire offline')),
    );
    expect(block).toHaveBeenCalledTimes(1);
    expect(link.userDisabled).toBe(true);
    expect(link.revocationEnforcementPending).toBe(true);
  });

  it('preserves pending flags when upsertIdentityLink omits state fields and keeps postureEnforcementPending=false when autoQuarantineOnNonCompliant is false', async () => {
    const connectorId = '11111111-1111-4111-8111-111111111111';
    const nodeId = '22222222-2222-4222-8222-222222222222';
    const realmId = '33333333-3333-4333-8333-333333333333';
    const connector = {
      id: connectorId,
      kind: 'entra',
      enabled: true,
      autoQuarantineOnNonCompliant: false,
    };
    const node = { id: nodeId, realmId, anchorId: 'anchor-1' };
    const state: { stored: Record<string, unknown> | null } = { stored: null };
    let selectCount = 0;
    const conflictState: { lastSet: Record<string, unknown> | null } = {
      lastSet: null,
    };
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () => {
              selectCount++;
              if (table === idpConnectors) return Promise.resolve([connector]);
              return Promise.resolve([node]);
            },
          }),
        }),
      }),
      insert: () => ({
        values: (vals: Record<string, unknown>) => ({
          onConflictDoUpdate: (args: { set: Record<string, unknown> }) => ({
            returning: () => {
              conflictState.lastSet = args.set;
              if (!state.stored) {
                state.stored = { id: 'link-1', ...vals };
              } else {
                state.stored = { ...state.stored, ...args.set };
              }
              return Promise.resolve([{ ...state.stored }]);
            },
          }),
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    // 1. Insert with non_compliant + autoQuarantineOnNonCompliant=false -> postureEnforcementPending=false, 2 SELECTs only.
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      userDisabled: true,
      postureState: 'non_compliant',
    });
    expect(selectCount).toBe(2);
    expect(state.stored?.revocationEnforcementPending).toBe(true);
    expect(state.stored?.postureEnforcementPending).toBe(false);

    // 2. Omitting userDisabled and postureState omits both pending flags from onConflictDoUpdate.set and preserves stored values.
    state.stored!.revocationEnforcementPending = true;
    state.stored!.postureEnforcementPending = true;
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      upn: 'updated@example.com',
    });
    expect(selectCount).toBe(2);
    expect(conflictState.lastSet).not.toHaveProperty(
      'revocationEnforcementPending',
    );
    expect(conflictState.lastSet).not.toHaveProperty(
      'postureEnforcementPending',
    );
    expect(state.stored?.revocationEnforcementPending).toBe(true);
    expect(state.stored?.postureEnforcementPending).toBe(true);

    // 3. Updating postureState='non_compliant' with autoQuarantineOnNonCompliant=false sets postureEnforcementPending=false.
    selectCount = 0;
    await svc.upsertIdentityLink({
      connectorId,
      nodeId,
      postureState: 'non_compliant',
    });
    expect(selectCount).toBe(2);
    expect(conflictState.lastSet?.postureEnforcementPending).toBe(false);
    expect(state.stored?.postureEnforcementPending).toBe(false);
    expect(state.stored?.revocationEnforcementPending).toBe(true);
  });

  const pgDialect = new PgDialect();
  type MockLinkRow = {
    id: string;
    postureState: string;
    userDisabled: boolean;
    revocationEnforcementPending: boolean;
    postureEnforcementPending: boolean;
    [key: string]: unknown;
  };
  const evalLinkSqlExpr = (expr: SQL | Column, row: MockLinkRow): unknown => {
    if (is(expr, Column)) {
      if (expr === idpIdentityLinks.userDisabled) {
        return row.userDisabled;
      }
      throw new Error(`Unrecognized column ref in link patch: ${expr.name}`);
    }
    const { sql: raw, params } = pgDialect.sqlToQuery(expr);
    if (params.length > 0) {
      throw new Error(`Unexpected SQL params in link patch: ${raw}`);
    }
    const normalized = raw.replace(/\s+/g, ' ').trim();
    switch (normalized) {
      case 'CASE WHEN "idp_identity_links"."user_disabled" THEN "idp_identity_links"."revocation_enforcement_pending" ELSE false END':
        return row.userDisabled ? row.revocationEnforcementPending : false;
      case 'CASE WHEN "idp_identity_links"."posture_state" = \'non_compliant\' THEN "idp_identity_links"."posture_enforcement_pending" ELSE false END':
        return row.postureState === 'non_compliant'
          ? row.postureEnforcementPending
          : false;
      case 'CASE WHEN "idp_identity_links"."user_disabled" THEN false ELSE "idp_identity_links"."posture_enforcement_pending" END':
        return row.userDisabled ? false : row.postureEnforcementPending;
      case 'CASE WHEN "idp_identity_links"."user_disabled" AND NOT "idp_identity_links"."revocation_enforcement_pending" THEN false ELSE "idp_identity_links"."posture_enforcement_pending" END':
        return row.userDisabled && !row.revocationEnforcementPending
          ? false
          : row.postureEnforcementPending;
      case 'CASE WHEN "idp_identity_links"."user_disabled" AND NOT "idp_identity_links"."revocation_enforcement_pending" THEN false ELSE true END':
        return row.userDisabled && !row.revocationEnforcementPending
          ? false
          : true;
      case 'CASE WHEN "idp_identity_links"."user_disabled" THEN false WHEN "idp_identity_links"."posture_state" = \'non_compliant\' THEN "idp_identity_links"."posture_enforcement_pending" ELSE true END':
        return row.userDisabled
          ? false
          : row.postureState === 'non_compliant'
            ? row.postureEnforcementPending
            : true;
      case 'CASE WHEN "idp_identity_links"."posture_state" = \'non_compliant\' THEN true ELSE false END':
        return row.postureState === 'non_compliant' ? true : false;
      default:
        throw new Error(`Unrecognized SQL expression in link patch: ${raw}`);
    }
  };
  const applyLinkUpdate = (
    rows: MockLinkRow[],
    patch: Record<string, unknown>,
    cond: SQL,
    onApplied?: (
      target: MockLinkRow,
      evaluated: Record<string, unknown>,
    ) => void,
  ): MockLinkRow => {
    const { sql: whereSql, params } = pgDialect.sqlToQuery(cond);
    const normalizedWhere = whereSql.replace(/\s+/g, ' ').trim();
    if (
      normalizedWhere !== '"idp_identity_links"."id" = $1' ||
      params.length !== 1 ||
      typeof params[0] !== 'string'
    ) {
      throw new Error(
        `Unrecognized WHERE clause in link update: ${whereSql} (params=${JSON.stringify(params)})`,
      );
    }
    const target = rows.find((r) => r.id === params[0]);
    if (!target) {
      throw new Error(`No mock link row found for id=${params[0]}`);
    }
    const evaluated: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      evaluated[k] =
        is(v, SQL) || is(v, Column) ? evalLinkSqlExpr(v, target) : v;
    }
    Object.assign(target, evaluated);
    onApplied?.(target, evaluated);
    return target;
  };

  it('clears stale pending flags and handles mirror/clear branch in pendingLinks during syncConnector', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'scim',
      enabled: true,
      issuerUrl: null,
      tenantId: null,
      graphBaseUrl: null,
      clientId: null,
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: false,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const links = [
      {
        id: 'link-stale-rev',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-1',
        anchorId: 'a-1',
        externalUserId: 'u-1',
        upn: 'u1@example.com',
        externalDeviceId: null,
        groups: [],
        postureState: 'compliant',
        userDisabled: false,
        revocationEnforcementPending: true,
        postureEnforcementPending: false,
      },
      {
        id: 'link-stale-pos-autoq-off',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-2',
        anchorId: 'a-2',
        externalUserId: 'u-2',
        upn: 'u2@example.com',
        externalDeviceId: 'd-2',
        groups: [],
        postureState: 'non_compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
      {
        id: 'link-stale-pos-compliant',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-3',
        anchorId: 'a-3',
        externalUserId: 'u-3',
        upn: 'u3@example.com',
        externalDeviceId: 'd-3',
        groups: [],
        postureState: 'compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
      {
        id: 'link-mirror-clear',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-4',
        anchorId: 'a-4',
        externalUserId: 'u-4',
        upn: 'u4@example.com',
        externalDeviceId: 'd-4',
        groups: [],
        postureState: 'non_compliant',
        userDisabled: true,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
    ];
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [],
          nextCursor: 'cursor-2',
          degraded: false,
          error: null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    const updatePatches: Record<string, Record<string, unknown>> = {};
    let pendingReadIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              pendingReadIdx++;
              if (pendingReadIdx === 1) {
                return Promise.resolve(
                  links
                    .filter(
                      (l) =>
                        l.revocationEnforcementPending ||
                        l.postureEnforcementPending,
                    )
                    .map((l) => ({ ...l })),
                );
              }
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              applyLinkUpdate(links, patch, cond, (target, evaluated) => {
                updatePatches[target.id] = evaluated;
              });
            }
            return {
              returning: () =>
                Promise.resolve([
                  { ...connector, syncCursor: patch.syncCursor },
                ]),
            };
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const enforce = jest.fn(() => Promise.resolve(true));

    // Pass 1: autoQuarantineOnNonCompliant=false clears stale revocation and both stale posture links.
    await svc.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );
    expect(enforce).not.toHaveBeenCalled();
    expect(links[0].revocationEnforcementPending).toBe(false);
    expect(links[1].postureEnforcementPending).toBe(false);
    expect(links[2].postureEnforcementPending).toBe(false);
    expect(links[3].postureEnforcementPending).toBe(false);
    expect(updatePatches['link-stale-rev']).not.toHaveProperty(
      'postureEnforcementPending',
    );
    expect(updatePatches['link-stale-pos-autoq-off']).not.toHaveProperty(
      'revocationEnforcementPending',
    );
    expect(updatePatches['link-stale-pos-compliant']).not.toHaveProperty(
      'revocationEnforcementPending',
    );
    expect(updatePatches['link-mirror-clear']).not.toHaveProperty(
      'revocationEnforcementPending',
    );

    // Pass 2: autoQuarantineOnNonCompliant=true with link-mirror-clear pending posture + already-disabled user mirrors false.
    connector.autoQuarantineOnNonCompliant = true;
    links[3].postureEnforcementPending = true;
    links[3].revocationEnforcementPending = false;
    links[3].userDisabled = true;
    links[3].postureState = 'non_compliant';
    const mirrorPatches: Record<string, unknown>[] = [];
    pendingReadIdx = 0;
    const db2 = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              pendingReadIdx++;
              if (pendingReadIdx === 1)
                return Promise.resolve([{ ...links[3] }]);
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              applyLinkUpdate([links[3]], patch, cond, (_target, evaluated) => {
                mirrorPatches.push(evaluated);
              });
            }
            return {
              returning: () =>
                Promise.resolve([
                  { ...connector, syncCursor: patch.syncCursor },
                ]),
            };
          },
        }),
      }),
    } as unknown as Database;
    const svc2 = new IdpService(
      db2,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await svc2.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );
    expect(enforce).not.toHaveBeenCalled();
    expect(links[3].postureEnforcementPending).toBe(false);
    expect(mirrorPatches).toHaveLength(1);
    expect(mirrorPatches[0]).toHaveProperty('postureEnforcementPending', false);
    expect(mirrorPatches[0]).not.toHaveProperty('revocationEnforcementPending');
  });

  it('preserves concurrently flipped untouched pending flag in pendingLinks update', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'scim',
      enabled: true,
      issuerUrl: null,
      tenantId: null,
      graphBaseUrl: null,
      clientId: null,
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const stored = {
      id: 'link-concurrent',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-1',
      anchorId: 'a-1',
      externalUserId: 'u-1',
      upn: 'u1@example.com',
      externalDeviceId: 'd-1',
      groups: [],
      postureState: 'compliant',
      userDisabled: true,
      revocationEnforcementPending: true,
      postureEnforcementPending: false,
    };
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [],
          nextCursor: 'cursor-2',
          degraded: false,
          error: null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    let pendingReadIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              pendingReadIdx++;
              if (pendingReadIdx === 1) return Promise.resolve([{ ...stored }]);
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              applyLinkUpdate([stored], patch, cond);
            }
            return {
              returning: () =>
                Promise.resolve([
                  { ...connector, syncCursor: patch.syncCursor },
                ]),
            };
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    let resolveEnforce!: (ok: boolean) => void;
    let enforceStarted!: () => void;
    const started = new Promise<void>((r) => {
      enforceStarted = r;
    });
    const enforce = jest.fn(() => {
      enforceStarted();
      return new Promise<boolean>((r) => {
        resolveEnforce = r;
      });
    });

    const syncPromise = svc.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );
    await started;

    // Concurrent webhook fails posture quarantine while revocation enforce is in flight.
    stored.postureState = 'non_compliant';
    stored.postureEnforcementPending = true;

    resolveEnforce(true);
    await syncPromise;

    expect(stored.revocationEnforcementPending).toBe(false);
    expect(stored.postureEnforcementPending).toBe(true);
  });

  it('retries both matched and unmatched pending posture links when result.degraded is true', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: 'https://graph.microsoft.com',
      clientId: 'client-1',
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const matchedLink = {
      id: 'link-matched',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-matched',
      anchorId: 'a-1',
      externalUserId: 'u-matched',
      upn: 'u1@example.com',
      externalDeviceId: 'd-1',
      groups: [],
      postureState: 'non_compliant',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: true,
    };
    const unmatchedLink = {
      id: 'link-unmatched',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-unmatched',
      anchorId: 'a-2',
      externalUserId: 'u-unmatched',
      upn: 'u2@example.com',
      externalDeviceId: 'd-2',
      groups: [],
      postureState: 'non_compliant',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: true,
    };

    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [
            {
              externalUserId: 'u-matched',
              upn: 'u1@example.com',
              externalDeviceId: 'd-1',
              groups: [],
              postureState: 'compliant',
              userDisabled: false,
            },
          ],
          nextCursor: 'cursor-1',
          degraded: true,
          error: 'partial graph failure',
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    let linkSelectIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              linkSelectIdx++;
              if (linkSelectIdx === 1) {
                return Promise.resolve([{ ...matchedLink }]);
              }
              if (linkSelectIdx === 2) {
                return Promise.resolve([
                  { ...matchedLink },
                  { ...unmatchedLink },
                ]);
              }
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              applyLinkUpdate([matchedLink, unmatchedLink], patch, cond);
            }
            return {
              returning: () => Promise.resolve([{ ...connector }]),
            };
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const seenTransitions: unknown[] = [];
    const enforce = jest.fn((tr: unknown) => {
      seenTransitions.push(tr);
      return Promise.resolve(true);
    });

    await svc.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );

    expect(enforce).toHaveBeenCalledTimes(2);
    expect(seenTransitions).toEqual([
      { realmId: 'r-1', nodeId: 'n-matched', kind: 'non_compliant' },
      { realmId: 'r-1', nodeId: 'n-unmatched', kind: 'non_compliant' },
    ]);
    expect(matchedLink.postureState).toBe('non_compliant');
    expect(matchedLink.postureEnforcementPending).toBe(false);
    expect(unmatchedLink.postureEnforcementPending).toBe(false);
  });

  const runMatchedSyncRace = async (opts: {
    connector?: Partial<Record<string, unknown>>;
    stored: Partial<MockLinkRow>;
    identities: Array<Record<string, unknown>>;
    degraded?: boolean;
    error?: string | null;
    enforce?: (target: MockLinkRow) => Promise<boolean>;
    beforeApply?: (target: MockLinkRow) => void;
  }) => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'entra',
      enabled: true,
      issuerUrl: null,
      tenantId: 'tenant-1',
      graphBaseUrl: 'https://graph.microsoft.com',
      clientId: 'client-1',
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...opts.connector,
    };
    const stored: MockLinkRow = {
      id: 'link-scenario',
      connectorId: connector.id,
      realmId: 'r-1',
      nodeId: 'n-1',
      anchorId: 'a-1',
      externalUserId: 'u-1',
      upn: 'u1@example.com',
      externalDeviceId: 'd-1',
      groups: [],
      postureState: 'compliant',
      userDisabled: false,
      revocationEnforcementPending: false,
      postureEnforcementPending: false,
      ...opts.stored,
    };
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: opts.identities,
          nextCursor: 'cursor-2',
          degraded: opts.degraded ?? false,
          error: opts.error ?? null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    let selectIdx = 0;
    let updateCount = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              selectIdx++;
              if (selectIdx === 1) return Promise.resolve([{ ...stored }]);
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              updateCount++;
              opts.beforeApply?.(stored);
              applyLinkUpdate([stored], patch, cond);
            }
            return {
              returning: () => Promise.resolve([{ ...connector }]),
            };
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const enforce = jest.fn(() =>
      opts.enforce ? opts.enforce(stored) : Promise.resolve(true),
    );

    await svc.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );

    return { stored, enforce, connector, updateCount };
  };

  it('preserves concurrent revocation write while matched loop awaits non_compliant enforcement under degraded sync', async () => {
    const { stored, enforce, connector } = await runMatchedSyncRace({
      stored: {
        id: 'link-matched-degraded-race',
        postureState: 'non_compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: false,
        },
      ],
      degraded: true,
      error: 'partial graph failure',
      enforce: (target) => {
        // Concurrent webhook disables user and fails revocation enforcement.
        target.userDisabled = true;
        target.revocationEnforcementPending = true;
        return Promise.resolve(true);
      },
    });

    expect(enforce).toHaveBeenCalledTimes(1);
    expect(enforce).toHaveBeenCalledWith(
      { realmId: 'r-1', nodeId: 'n-1', kind: 'non_compliant' },
      expect.objectContaining({ id: connector.id }),
    );
    expect(stored.postureEnforcementPending).toBe(false);
    expect(stored.userDisabled).toBe(true);
    expect(stored.revocationEnforcementPending).toBe(true);
  });

  it('preserves concurrent posture write while matched loop awaits user_disabled enforcement', async () => {
    const { stored, enforce, connector } = await runMatchedSyncRace({
      stored: {
        id: 'link-matched-rev-race',
        postureState: 'compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: true,
        },
      ],
      enforce: (target) => {
        // Concurrent webhook marks device non-compliant with posture enforcement pending.
        target.postureState = 'non_compliant';
        target.postureEnforcementPending = true;
        return Promise.resolve(true);
      },
    });

    expect(enforce).toHaveBeenCalledTimes(1);
    expect(enforce).toHaveBeenCalledWith(
      { realmId: 'r-1', nodeId: 'n-1', kind: 'user_disabled' },
      expect.objectContaining({ id: connector.id }),
    );
    expect(stored.userDisabled).toBe(true);
    expect(stored.revocationEnforcementPending).toBe(false);
    expect(stored.postureState).toBe('non_compliant');
    expect(stored.postureEnforcementPending).toBe(true);
  });

  it('preserves concurrently flipped flags on pendingLinks stale-clear and mirror-clear updates', async () => {
    const connector = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'scim',
      enabled: true,
      issuerUrl: null,
      tenantId: null,
      graphBaseUrl: null,
      clientId: null,
      sealedClientSecret: null,
      sealedWebhookSecret: null,
      sealedScimToken: null,
      syncCursor: 'cursor-1',
      autoQuarantineOnNonCompliant: true,
      autoBlockOnRevoke: true,
      autoRotateKeysOnRevoke: false,
      lastSyncAt: null,
      lastSyncStatus: 'ok',
      lastSyncError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const links: MockLinkRow[] = [
      {
        id: 'link-race-stale-rev',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-1',
        anchorId: 'a-1',
        externalUserId: 'u-1',
        upn: 'u1@example.com',
        externalDeviceId: null,
        groups: [],
        postureState: 'compliant',
        userDisabled: false,
        revocationEnforcementPending: true,
        postureEnforcementPending: false,
      },
      {
        id: 'link-race-stale-posture',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-2',
        anchorId: 'a-2',
        externalUserId: 'u-2',
        upn: 'u2@example.com',
        externalDeviceId: 'd-2',
        groups: [],
        postureState: 'compliant',
        userDisabled: false,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
      {
        id: 'link-race-mirror-reenabled',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-3',
        anchorId: 'a-3',
        externalUserId: 'u-3',
        upn: 'u3@example.com',
        externalDeviceId: 'd-3',
        groups: [],
        postureState: 'non_compliant',
        userDisabled: true,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
      {
        id: 'link-race-mirror-rev-pending',
        connectorId: connector.id,
        realmId: 'r-1',
        nodeId: 'n-4',
        anchorId: 'a-4',
        externalUserId: 'u-4',
        upn: 'u4@example.com',
        externalDeviceId: 'd-4',
        groups: [],
        postureState: 'non_compliant',
        userDisabled: true,
        revocationEnforcementPending: false,
        postureEnforcementPending: true,
      },
    ];
    jest.spyOn(idpAdapter, 'createIdpAdapter').mockReturnValue({
      syncIdentities: jest.fn(() =>
        Promise.resolve({
          identities: [],
          nextCursor: 'cursor-2',
          degraded: false,
          error: null,
        }),
      ),
    } as unknown as ReturnType<typeof idpAdapter.createIdpAdapter>);

    let pendingReadIdx = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === idpConnectors) {
              return { limit: () => Promise.resolve([{ ...connector }]) };
            }
            if (table === idpIdentityLinks) {
              pendingReadIdx++;
              if (pendingReadIdx === 1) {
                return Promise.resolve(links.map((l) => ({ ...l })));
              }
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: (cond: SQL) => {
            if (table === idpIdentityLinks) {
              // Simulate concurrent writes landing between SELECT and UPDATE.
              const { params } = pgDialect.sqlToQuery(cond);
              if (params[0] === 'link-race-stale-rev') {
                links[0].userDisabled = true;
                links[0].revocationEnforcementPending = true;
              } else if (params[0] === 'link-race-stale-posture') {
                links[1].postureState = 'non_compliant';
                links[1].postureEnforcementPending = true;
              } else if (params[0] === 'link-race-mirror-reenabled') {
                links[2].userDisabled = false;
              } else if (params[0] === 'link-race-mirror-rev-pending') {
                links[3].revocationEnforcementPending = true;
              }
              applyLinkUpdate(links, patch, cond);
            }
            return {
              returning: () =>
                Promise.resolve([
                  { ...connector, syncCursor: patch.syncCursor },
                ]),
            };
          },
        }),
      }),
    } as unknown as Database;

    const svc = new IdpService(
      db,
      config,
      { open: () => 'secret' } as unknown as SealService,
      {} as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const enforce = jest.fn(() => Promise.resolve(true));

    await svc.syncConnector(
      connector.id,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      enforce,
    );

    expect(enforce).not.toHaveBeenCalled();
    expect(links[0].revocationEnforcementPending).toBe(true);
    expect(links[1].postureEnforcementPending).toBe(true);
    expect(links[2].postureEnforcementPending).toBe(true);
    expect(links[3].postureEnforcementPending).toBe(true);
  });

  it('clears postureEnforcementPending when syncConnector transitions userDisabled false -> true with existing non_compliant posture (zero concurrency)', async () => {
    const { stored, enforce, connector } = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: true,
        },
      ],
    });

    expect(enforce).toHaveBeenCalledTimes(1);
    expect(enforce).toHaveBeenCalledWith(
      { realmId: 'r-1', nodeId: 'n-1', kind: 'user_disabled' },
      expect.objectContaining({ id: connector.id }),
    );
    expect(stored.userDisabled).toBe(true);
    expect(stored.revocationEnforcementPending).toBe(false);
    expect(stored.postureEnforcementPending).toBe(false);
  });

  it('clears postureEnforcementPending when concurrent posture failure lands during userDisabled false -> true and posture compliant -> non_compliant', async () => {
    const { stored, enforce } = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: true,
        },
      ],
      enforce: (target) => {
        target.postureState = 'non_compliant';
        target.postureEnforcementPending = true;
        return Promise.resolve(true);
      },
    });

    expect(enforce).toHaveBeenCalledTimes(1);
    expect(stored.userDisabled).toBe(true);
    expect(stored.revocationEnforcementPending).toBe(false);
    expect(stored.postureState).toBe('non_compliant');
    expect(stored.postureEnforcementPending).toBe(false);
  });

  it('keeps postureEnforcementPending true when concurrent SCIM active:true lands during revDispatched and posture compliant -> non_compliant', async () => {
    const { stored, enforce } = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: true,
        },
      ],
      enforce: (target) => {
        target.userDisabled = false;
        target.revocationEnforcementPending = false;
        return Promise.resolve(true);
      },
    });

    expect(enforce).toHaveBeenCalledTimes(1);
    expect(stored.userDisabled).toBe(false);
    expect(stored.revocationEnforcementPending).toBe(false);
    expect(stored.postureState).toBe('non_compliant');
    expect(stored.postureEnforcementPending).toBe(true);
  });

  it('does not overwrite concurrent SCIM active:true or posture compliant when dispatched enforcement fails in matched or pendingLinks', async () => {
    const matchedRev = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: true,
        },
      ],
      enforce: (target) => {
        target.userDisabled = false;
        target.revocationEnforcementPending = false;
        return Promise.resolve(false);
      },
    });
    expect(matchedRev.stored.userDisabled).toBe(false);
    expect(matchedRev.stored.revocationEnforcementPending).toBe(false);

    const matchedPosture = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: false,
        },
      ],
      enforce: (target) => {
        target.postureState = 'compliant';
        target.postureEnforcementPending = false;
        return Promise.resolve(false);
      },
    });
    expect(matchedPosture.stored.postureState).toBe('compliant');
    expect(matchedPosture.stored.postureEnforcementPending).toBe(false);

    const pendingRev = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [],
      enforce: (target) => {
        target.userDisabled = false;
        target.revocationEnforcementPending = false;
        return Promise.resolve(false);
      },
    });
    expect(pendingRev.enforce).toHaveBeenCalledTimes(1);
    expect(pendingRev.updateCount).toBe(0);
    expect(pendingRev.stored.userDisabled).toBe(false);
    expect(pendingRev.stored.revocationEnforcementPending).toBe(false);

    const pendingPosture = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [],
      enforce: (target) => {
        target.postureState = 'compliant';
        target.postureEnforcementPending = false;
        return Promise.resolve(false);
      },
    });
    expect(pendingPosture.enforce).toHaveBeenCalledTimes(1);
    expect(pendingPosture.updateCount).toBe(0);
    expect(pendingPosture.stored.postureState).toBe('compliant');
    expect(pendingPosture.stored.postureEnforcementPending).toBe(false);

    const matchedRevRetryStayDisabled = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: true,
        },
      ],
      enforce: () => Promise.resolve(false),
    });
    expect(matchedRevRetryStayDisabled.enforce).toHaveBeenCalledTimes(1);
    expect(
      matchedRevRetryStayDisabled.stored.revocationEnforcementPending,
    ).toBe(true);

    const matchedPostureRetryStayNonCompliant = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: false,
        },
      ],
      enforce: () => Promise.resolve(false),
    });
    expect(matchedPostureRetryStayNonCompliant.enforce).toHaveBeenCalledTimes(
      1,
    );
    expect(
      matchedPostureRetryStayNonCompliant.stored.postureEnforcementPending,
    ).toBe(true);
  });

  it('covers mirrorPostureSetFromSnapshot, mirrorPostureSetAfterRev, pendingLinks mirrorPostureClearAfterRev, matched stale clears, and disabled autoQuarantine', async () => {
    const snapshotCases: Array<{
      liveDisabled: boolean;
      liveRevPending: boolean;
      expected: boolean;
    }> = [
      { liveDisabled: true, liveRevPending: false, expected: false },
      { liveDisabled: false, liveRevPending: false, expected: true },
      { liveDisabled: true, liveRevPending: true, expected: true },
    ];
    for (const c of snapshotCases) {
      const { stored, enforce } = await runMatchedSyncRace({
        stored: {
          userDisabled: true,
          revocationEnforcementPending: false,
          postureState: 'compliant',
          postureEnforcementPending: false,
        },
        identities: [
          {
            externalUserId: 'u-1',
            upn: 'u1@example.com',
            externalDeviceId: 'd-1',
            groups: [],
            postureState: 'non_compliant',
            userDisabled: true,
          },
        ],
        beforeApply: (target) => {
          target.userDisabled = c.liveDisabled;
          target.revocationEnforcementPending = c.liveRevPending;
        },
      });
      expect(enforce).not.toHaveBeenCalled();
      expect(stored.postureEnforcementPending).toBe(c.expected);
    }

    const mirrorCases: Array<{
      mutate: Partial<MockLinkRow>;
      expected: boolean;
    }> = [
      { mutate: {}, expected: false },
      {
        mutate: {
          userDisabled: false,
          postureState: 'non_compliant',
          postureEnforcementPending: false,
        },
        expected: false,
      },
      {
        mutate: {
          userDisabled: false,
          postureState: 'non_compliant',
          postureEnforcementPending: true,
        },
        expected: true,
      },
    ];
    for (const c of mirrorCases) {
      const { stored, enforce } = await runMatchedSyncRace({
        stored: {
          userDisabled: true,
          revocationEnforcementPending: true,
          postureState: 'compliant',
          postureEnforcementPending: false,
        },
        identities: [
          {
            externalUserId: 'u-1',
            upn: 'u1@example.com',
            externalDeviceId: 'd-1',
            groups: [],
            postureState: 'non_compliant',
            userDisabled: true,
          },
        ],
        enforce: (target) => {
          Object.assign(target, c.mutate);
          return Promise.resolve(true);
        },
      });
      expect(enforce).toHaveBeenCalledTimes(1);
      expect(stored.postureEnforcementPending).toBe(c.expected);
    }

    const pendingSteady = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [],
    });
    expect(pendingSteady.enforce).toHaveBeenCalledTimes(1);
    expect(pendingSteady.stored.postureEnforcementPending).toBe(false);

    const pendingReenabled = await runMatchedSyncRace({
      stored: {
        userDisabled: true,
        revocationEnforcementPending: true,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [],
      enforce: (target) => {
        target.userDisabled = false;
        target.revocationEnforcementPending = false;
        return Promise.resolve(true);
      },
    });
    expect(pendingReenabled.enforce).toHaveBeenCalledTimes(1);
    expect(pendingReenabled.stored.postureEnforcementPending).toBe(true);

    const staleRevSteady = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: false,
        },
      ],
    });
    expect(staleRevSteady.stored.revocationEnforcementPending).toBe(false);

    const staleRevConcurrent = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: true,
        postureState: 'compliant',
        postureEnforcementPending: false,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: false,
        },
      ],
      beforeApply: (target) => {
        target.userDisabled = true;
        target.revocationEnforcementPending = true;
      },
    });
    expect(staleRevConcurrent.stored.revocationEnforcementPending).toBe(true);

    const stalePostureSteady = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: false,
        },
      ],
    });
    expect(stalePostureSteady.stored.postureEnforcementPending).toBe(false);

    const stalePostureConcurrent = await runMatchedSyncRace({
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'compliant',
          userDisabled: false,
        },
      ],
      beforeApply: (target) => {
        target.postureState = 'non_compliant';
        target.postureEnforcementPending = true;
      },
    });
    expect(stalePostureConcurrent.stored.postureEnforcementPending).toBe(true);

    const noAutoQuarantine = await runMatchedSyncRace({
      connector: { autoQuarantineOnNonCompliant: false },
      stored: {
        userDisabled: false,
        revocationEnforcementPending: false,
        postureState: 'non_compliant',
        postureEnforcementPending: true,
      },
      identities: [
        {
          externalUserId: 'u-1',
          upn: 'u1@example.com',
          externalDeviceId: 'd-1',
          groups: [],
          postureState: 'non_compliant',
          userDisabled: false,
        },
      ],
      beforeApply: (target) => {
        target.postureState = 'non_compliant';
        target.postureEnforcementPending = true;
      },
    });
    expect(noAutoQuarantine.stored.postureEnforcementPending).toBe(false);
  });

  it('preserves sourceIdpRuleId=null when merging into a manual policy and retains B provenance after deleting A', async () => {
    const realmId = '22222222-2222-4222-8222-222222222222';
    const connId = '11111111-1111-4111-8111-111111111111';
    const mapA = {
      id: 'aaaaaaaa-1111-4111-8111-111111111111',
      connectorId: connId,
      realmId,
      groupName: 'group-a',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const mapB = {
      id: 'bbbbbbbb-2222-4222-8222-222222222222',
      connectorId: connId,
      realmId,
      groupName: 'group-b',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const now = new Date('2027-01-01T00:00:00.000Z');
    const policyRow: RealmPolicyRow = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId,
      kind: 'rules',
      name: 'Manual default-deny',
      targetKey: '',
      targetSecondary: '',
      targetNodeId: null,
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: null,
      spec: {
        defaultDeny: true,
        rules: [{ id: 'manual-1', action: 'allow' }],
      },
      createdBySubject: 'sub-1',
      createdByUsername: 'alice',
      createdAt: now,
      updatedBySubject: 'sub-1',
      updatedByUsername: 'alice',
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };

    const mappings = [mapA, mapB];
    const links = [
      {
        id: '66666666-6666-4666-8666-666666666661',
        connectorId: connId,
        realmId,
        nodeId: '77777777-7777-4777-8777-777777777771',
        anchorId: `anchor${'a'.repeat(51)}q`,
        groups: ['group-a'],
        postureState: 'compliant',
        userDisabled: false,
      },
      {
        id: '66666666-6666-4666-8666-666666666662',
        connectorId: connId,
        realmId,
        nodeId: '77777777-7777-4777-8777-777777777772',
        anchorId: `anchor${'b'.repeat(51)}q`,
        groups: ['group-b'],
        postureState: 'compliant',
        userDisabled: false,
      },
    ];
    let currentMappingId = mapA.id;

    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              innerJoin: () => ({
                where: () =>
                  Promise.resolve(
                    mappings.map((m) => ({
                      id: m.id,
                      realmId: m.realmId,
                      targetKind: m.targetKind,
                      targetKey: m.targetKey,
                      groupName: m.groupName,
                      connectorName: 'Entra',
                    })),
                  ),
              }),
              where: () => ({
                limit: () => {
                  const found = mappings.find((m) => m.id === currentMappingId);
                  return Promise.resolve(found ? [found] : []);
                },
              }),
            };
          }
          if (table === idpIdentityLinks) {
            return {
              where: () =>
                Promise.resolve(
                  links.filter((l) =>
                    l.groups.includes(
                      currentMappingId === mapA.id ? 'group-a' : 'group-b',
                    ),
                  ),
                ),
            };
          }
          return {
            where: () => ({
              limit: () =>
                Promise.resolve([
                  {
                    ...policyRow,
                    spec: {
                      ...policyRow.spec,
                      rules: [
                        ...(policyRow.spec.rules as Array<{ id: string }>),
                      ],
                    },
                  },
                ]),
            }),
          };
        },
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === realmPolicies && 'sourceIdpRuleId' in patch) {
              policyRow.sourceIdpRuleId = patch.sourceIdpRuleId as
                string | null;
            }
            return Promise.resolve(undefined);
          },
        }),
      }),
      delete: (table: unknown) => ({
        where: () => ({
          returning: () => {
            if (table === idpPolicyMappings) {
              const idx = mappings.findIndex((m) => m.id === currentMappingId);
              if (idx >= 0) mappings.splice(idx, 1);
            }
            return Promise.resolve([{ id: currentMappingId }]);
          },
        }),
      }),
    } as unknown as Database;

    const policiesUpdate = jest.fn(
      (
        _realmId: string,
        _policyId: string,
        dto: { spec?: Record<string, unknown> },
      ) => {
        policyRow.spec = dto.spec!;
        return Promise.resolve({ id: policyRow.id });
      },
    );
    const policiesRemove = jest.fn();
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {
        update: policiesUpdate,
        remove: policiesRemove,
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
    currentMappingId = mapA.id;
    await svc.compileMapping(mapA.id, actor, false);
    currentMappingId = mapB.id;
    await svc.compileMapping(mapB.id, actor, false);

    // Merging into a manual policy keeps sourceIdpRuleId null because create is not called; provenance is derived from idp-<8hex>-* rule prefixes.
    expect(policyRow.sourceIdpRuleId).toBeNull();
    const mergedProv = await resolveIdpProvenance(db, [policyRow]);
    expect(mergedProv.get(policyRow.id)).toEqual([
      { mappingId: mapA.id, groupName: 'group-a', connectorName: 'Entra' },
      { mappingId: mapB.id, groupName: 'group-b', connectorName: 'Entra' },
    ]);

    // Deleting A keeps manual-1 and B's rule + provenance intact and never deletes the policy.
    currentMappingId = mapA.id;
    await svc.deleteMapping(mapA.id, actor);
    expect(policiesRemove).not.toHaveBeenCalled();
    expect(
      (policyRow.spec.rules as Array<{ id: string }>).map((r) => r.id),
    ).toEqual(['manual-1', 'idp-bbbbbbbb-1']);
    const afterDeleteProv = await resolveIdpProvenance(db, [policyRow]);
    expect(afterDeleteProv.get(policyRow.id)).toEqual([
      { mappingId: mapB.id, groupName: 'group-b', connectorName: 'Entra' },
    ]);
  });

  it('treats 0-match compileMapping on a manual empty default-deny lockdown policy as noop', async () => {
    const mapId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const realmId = '22222222-2222-4222-8222-222222222222';
    const mapping = {
      id: mapId,
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId,
      groupName: 'empty-group',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const now = new Date('2027-01-01T00:00:00.000Z');
    const lockdownPolicy: RealmPolicyRow = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId,
      kind: 'rules',
      name: 'Manual lockdown',
      targetKey: '',
      targetSecondary: '',
      targetNodeId: null,
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: null,
      spec: { defaultDeny: true, rules: [] },
      createdBySubject: 'sub-1',
      createdByUsername: 'alice',
      createdAt: now,
      updatedBySubject: 'sub-1',
      updatedByUsername: 'alice',
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };

    expect(
      planMappingRuleMerge({
        origRules: [],
        compiledRules: [],
        rulePrefix: `idp-${mapId.slice(0, 8)}-`,
        defaultDeny: true,
      }),
    ).toEqual({ action: 'noop' });

    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              where: () => ({ limit: () => Promise.resolve([mapping]) }),
            };
          }
          if (table === idpIdentityLinks) {
            return { where: () => Promise.resolve([]) };
          }
          return {
            where: () => ({ limit: () => Promise.resolve([lockdownPolicy]) }),
          };
        },
      }),
      update: () => ({
        set: () => ({ where: () => Promise.resolve(undefined) }),
      }),
    } as unknown as Database;

    const policiesUpdate = jest.fn();
    const policiesRemove = jest.fn();
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;

    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      {
        update: policiesUpdate,
        remove: policiesRemove,
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );

    await svc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(policiesRemove).not.toHaveBeenCalled();
    expect(policiesUpdate).not.toHaveBeenCalled();
  });

  it('relies on atomic sourceIdpRuleId clearing in update and updateAcl on 0-match compileMapping with no redundant post-update db.update', async () => {
    const mapId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const realmId = '22222222-2222-4222-8222-222222222222';
    const now = new Date('2027-01-01T00:00:00.000Z');
    const netMapping = {
      id: mapId,
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId,
      groupName: 'group-a',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const aclMapping = {
      ...netMapping,
      targetKind: 'data-acl' as const,
      targetKey: 'backups',
      specTemplate: { action: 'allow', priority: 100, ops: ['get'] },
    };
    const mixedPolicy: RealmPolicyRow = {
      id: '44444444-4444-4444-8444-444444444444',
      realmId,
      kind: 'rules',
      name: 'Mixed',
      targetKey: '',
      targetSecondary: '',
      targetNodeId: null,
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: mapId,
      spec: {
        defaultDeny: true,
        rules: [
          { id: 'idp-aaaaaaaa-1', action: 'allow' },
          { id: 'idp-bbbbbbbb-1', action: 'allow' },
        ],
      },
      createdBySubject: 'sub-1',
      createdByUsername: 'alice',
      createdAt: now,
      updatedBySubject: 'sub-1',
      updatedByUsername: 'alice',
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    };
    const mixedAcl: RealmPolicyRow = {
      ...mixedPolicy,
      id: '55555555-5555-4555-8555-555555555555',
      kind: 'data-acl',
      targetKey: 'backups',
      sourceIdpRuleId: mapId,
      spec: {
        id: 'acl-1',
        bucket: 'backups',
        defaultDeny: true,
        rules: [
          { id: 'idp-aaaaaaaa-1', action: 'allow' },
          { id: 'idp-bbbbbbbb-1', action: 'allow' },
        ],
      },
    };

    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;

    const makeDb = (
      mapping: typeof netMapping | typeof aclMapping,
      policy: RealmPolicyRow,
    ) => {
      const updatedTables: unknown[] = [];
      const dbUpdate = jest.fn((table: unknown) => {
        updatedTables.push(table);
        return {
          set: () => ({
            where: () => Promise.resolve(undefined),
          }),
        };
      });
      const db = {
        select: () => ({
          from: (table: unknown) => {
            if (table === idpPolicyMappings) {
              return {
                where: () => ({ limit: () => Promise.resolve([mapping]) }),
              };
            }
            if (table === idpIdentityLinks) {
              return { where: () => Promise.resolve([]) };
            }
            return {
              where: () => ({ limit: () => Promise.resolve([policy]) }),
            };
          },
        }),
        update: dbUpdate,
      } as unknown as Database;
      return { db, updatedTables };
    };

    const policiesUpdate = jest.fn<
      Promise<{ id: string }>,
      [
        string,
        string,
        { spec: { rules: Array<{ id: string; action: string }> } },
      ]
    >(() => Promise.resolve({ id: mixedPolicy.id }));
    const netFixture = makeDb(netMapping, mixedPolicy);
    const netSvc = new IdpService(
      netFixture.db,
      config,
      {} as SealService,
      {
        update: policiesUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await netSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(policiesUpdate).toHaveBeenCalledTimes(1);
    const netDto = policiesUpdate.mock.calls[0][2];
    expect(netDto.spec.rules).toEqual([
      { id: 'idp-bbbbbbbb-1', action: 'allow' },
    ]);
    expect(
      netFixture.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(0);

    const updateAcl = jest.fn<
      Promise<{ id: string }>,
      [
        string,
        string,
        { spec: { rules: Array<{ id: string; action: string }> } },
      ]
    >(() => Promise.resolve({ id: mixedAcl.id }));
    const aclFixture = makeDb(aclMapping, mixedAcl);
    const aclSvc = new IdpService(
      aclFixture.db,
      config,
      {} as SealService,
      {} as PoliciesService,
      { updateAcl, deleteAcl: jest.fn() } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await aclSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(updateAcl).toHaveBeenCalledTimes(1);
    const aclDto = updateAcl.mock.calls[0][2];
    expect(aclDto.spec.rules).toEqual([
      { id: 'idp-bbbbbbbb-1', action: 'allow' },
    ]);
    expect(
      aclFixture.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(0);
  });

  it('clears stale sourceIdpRuleId on noop compileMapping and deleteMapping when zero matching rules exist', async () => {
    const mapId = 'AAAAAAAA-1111-4111-8111-111111111111';
    const realmId = '22222222-2222-4222-8222-222222222222';
    const now = new Date('2020-01-01T00:00:00.000Z');
    const netMapping = {
      id: mapId,
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId,
      groupName: 'group-a',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const aclMapping = {
      ...netMapping,
      targetKind: 'data-acl' as const,
      targetKey: 'backups',
      specTemplate: { action: 'allow', priority: 100, ops: ['get'] },
    };
    const makePolicy = (
      kind: 'rules' | 'data-acl',
      targetKey: string,
    ): RealmPolicyRow => ({
      id:
        kind === 'rules'
          ? '44444444-4444-4444-8444-444444444444'
          : '55555555-5555-4555-8555-555555555555',
      realmId,
      kind,
      name: 'Stale pointer policy',
      targetKey,
      targetSecondary: '',
      targetNodeId: null,
      status: 'active',
      notAfter: null,
      publishedAt: now,
      reached: 1,
      sourceIdpRuleId: mapId,
      spec: {
        defaultDeny: true,
        rules: [{ id: 'idp-bbbbbbbb-1', action: 'allow' }],
      },
      createdBySubject: 'sub-1',
      createdByUsername: 'alice',
      createdAt: now,
      updatedBySubject: 'sub-1',
      updatedByUsername: 'alice',
      updatedAt: now,
      deletedBySubject: null,
      deletedByUsername: null,
      deletedAt: null,
    });
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;

    const evalPolicyWhere = (
      cond: SQL,
      row: RealmPolicyRow,
    ): { matches: boolean; checkedCols: Set<string> } => {
      const { sql: whereSql, params } = pgDialect.sqlToQuery(cond);
      const checkedCols = new Set<string>();
      const parts = whereSql
        .replace(/^\((.*)\)$/, '$1')
        .split(/\s+and\s+/i)
        .map((p) => p.trim());
      let matches = true;
      for (const part of parts) {
        const m = part.match(
          /^"realm_policies"\."([a-z0-9_]+)"\s*=\s*\$(\d+)$/,
        );
        if (!m) {
          throw new Error(`Unrecognized realmPolicies WHERE clause: ${part}`);
        }
        const col = m[1];
        const val = params[Number(m[2]) - 1];
        checkedCols.add(col);
        if (col === 'id') {
          if (row.id !== val) matches = false;
        } else if (col === 'source_idp_rule_id') {
          if (row.sourceIdpRuleId !== val) matches = false;
        } else if (col === 'status') {
          if (row.status !== val) matches = false;
        } else if (col === 'updated_at') {
          const expectedMs =
            val instanceof Date
              ? val.getTime()
              : typeof val === 'string'
                ? Date.parse(val)
                : NaN;
          if (
            !(row.updatedAt instanceof Date) ||
            row.updatedAt.getTime() !== expectedMs
          ) {
            matches = false;
          }
        } else {
          throw new Error(`Unrecognized realmPolicies column: ${col}`);
        }
      }
      return { matches, checkedCols };
    };

    const makeFixture = (
      mapping: typeof netMapping | typeof aclMapping,
      policy: RealmPolicyRow,
      beforeUpdate?: (attempt: number) => void,
    ) => {
      const updatedTables: unknown[] = [];
      const checkedColsHistory: Array<Set<string>> = [];
      const patches: Array<Record<string, unknown>> = [];
      let updateAttempt = 0;
      const dbUpdate = jest.fn((table: unknown) => {
        updatedTables.push(table);
        return {
          set: (patch: Record<string, unknown>) => ({
            where: (cond: SQL) => {
              let result: Array<{ id: string }> = [];
              if (table === realmPolicies) {
                updateAttempt += 1;
                beforeUpdate?.(updateAttempt);
                const { matches, checkedCols } = evalPolicyWhere(cond, policy);
                checkedColsHistory.push(checkedCols);
                patches.push(patch);
                if (matches) {
                  if ('sourceIdpRuleId' in patch) {
                    policy.sourceIdpRuleId = patch.sourceIdpRuleId as
                      string | null;
                  }
                  if (patch.updatedAt instanceof Date) {
                    policy.updatedAt = patch.updatedAt;
                  }
                  result = [{ id: policy.id }];
                }
              }
              const promise = Promise.resolve(result) as Promise<
                Array<{ id: string }>
              > & { returning: () => Promise<Array<{ id: string }>> };
              promise.returning = () => Promise.resolve(result);
              return promise;
            },
          }),
        };
      });
      const db = {
        select: () => ({
          from: (table: unknown) => {
            if (table === idpPolicyMappings) {
              return {
                where: () => ({ limit: () => Promise.resolve([mapping]) }),
              };
            }
            if (table === idpIdentityLinks) {
              return { where: () => Promise.resolve([]) };
            }
            return {
              where: () => ({ limit: () => Promise.resolve([{ ...policy }]) }),
            };
          },
        }),
        update: dbUpdate,
        delete: () => ({
          where: () => ({
            returning: () => Promise.resolve([{ id: mapping.id }]),
          }),
        }),
      } as unknown as Database;
      return { db, updatedTables, checkedColsHistory, patches };
    };

    const netPolicy = makePolicy('rules', '');
    const netUpdate = jest.fn();
    const netFix = makeFixture(netMapping, netPolicy);
    const netSvc = new IdpService(
      netFix.db,
      config,
      {} as SealService,
      { update: netUpdate, remove: jest.fn() } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await netSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(netUpdate).not.toHaveBeenCalled();
    expect(netPolicy.sourceIdpRuleId).toBeNull();
    expect(netPolicy.updatedAt.getTime()).toBeGreaterThan(now.getTime());
    expect(
      netFix.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(1);
    expect(netFix.checkedColsHistory[0]).toEqual(
      new Set(['id', 'source_idp_rule_id', 'status', 'updated_at']),
    );
    expect(netFix.patches[0].updatedAt).toBeInstanceOf(Date);

    const aclPolicy = makePolicy('data-acl', 'backups');
    const aclUpdate = jest.fn();
    const aclFix = makeFixture(aclMapping, aclPolicy);
    const aclSvc = new IdpService(
      aclFix.db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {
        updateAcl: aclUpdate,
        deleteAcl: jest.fn(),
      } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await aclSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(aclUpdate).not.toHaveBeenCalled();
    expect(aclPolicy.sourceIdpRuleId).toBeNull();
    expect(aclPolicy.updatedAt.getTime()).toBeGreaterThan(now.getTime());
    expect(
      aclFix.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(1);
    expect(aclFix.checkedColsHistory[0]).toEqual(
      new Set(['id', 'source_idp_rule_id', 'status', 'updated_at']),
    );
    expect(aclFix.patches[0].updatedAt).toBeInstanceOf(Date);

    // deleteMapping noop with stale sourceIdpRuleId clears pointer without calling update
    const delNoopPolicy = makePolicy('rules', '');
    const delNoopUpdate = jest.fn();
    const delNoopFix = makeFixture(netMapping, delNoopPolicy);
    const delNoopSvc = new IdpService(
      delNoopFix.db,
      config,
      {} as SealService,
      {
        update: delNoopUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await delNoopSvc.deleteMapping(mapId, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });
    expect(delNoopUpdate).not.toHaveBeenCalled();
    expect(delNoopPolicy.sourceIdpRuleId).toBeNull();
    expect(delNoopPolicy.updatedAt.getTime()).toBeGreaterThan(now.getTime());
    expect(
      delNoopFix.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(1);
    expect(delNoopFix.checkedColsHistory[0]).toEqual(
      new Set(['id', 'source_idp_rule_id', 'status', 'updated_at']),
    );
    expect(delNoopFix.patches[0].updatedAt).toBeInstanceOf(Date);

    // Concurrent pointer change to MAP_B preserves MAP_B across all three noop paths.
    const mapB = 'BBBBBBBB-2222-4222-8222-222222222222';
    const later = new Date('2020-01-01T00:05:00.000Z');
    const raceMapBNet = makePolicy('rules', '');
    const raceMapBNetUpdate = jest.fn();
    const raceMapBNetFix = makeFixture(netMapping, raceMapBNet, (attempt) => {
      if (attempt === 1) {
        raceMapBNet.sourceIdpRuleId = mapB;
        raceMapBNet.updatedAt = later;
      }
    });
    const raceMapBNetSvc = new IdpService(
      raceMapBNetFix.db,
      config,
      {} as SealService,
      {
        update: raceMapBNetUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceMapBNetSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(raceMapBNet.sourceIdpRuleId).toBe(mapB);
    expect(raceMapBNetUpdate).not.toHaveBeenCalled();

    const raceMapBAcl = makePolicy('data-acl', 'backups');
    const raceMapBAclUpdate = jest.fn();
    const raceMapBAclFix = makeFixture(aclMapping, raceMapBAcl, (attempt) => {
      if (attempt === 1) {
        raceMapBAcl.sourceIdpRuleId = mapB;
        raceMapBAcl.updatedAt = later;
      }
    });
    const raceMapBAclSvc = new IdpService(
      raceMapBAclFix.db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {
        updateAcl: raceMapBAclUpdate,
        deleteAcl: jest.fn(),
      } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceMapBAclSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(raceMapBAcl.sourceIdpRuleId).toBe(mapB);
    expect(raceMapBAclUpdate).not.toHaveBeenCalled();

    const raceMapBDel = makePolicy('rules', '');
    const raceMapBDelUpdate = jest.fn();
    const raceMapBDelFix = makeFixture(netMapping, raceMapBDel, (attempt) => {
      if (attempt === 1) {
        raceMapBDel.sourceIdpRuleId = mapB;
        raceMapBDel.updatedAt = later;
      }
    });
    const raceMapBDelSvc = new IdpService(
      raceMapBDelFix.db,
      config,
      {} as SealService,
      {
        update: raceMapBDelUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceMapBDelSvc.deleteMapping(mapId, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });
    expect(raceMapBDel.sourceIdpRuleId).toBe(mapB);
    expect(raceMapBDelUpdate).not.toHaveBeenCalled();

    // Concurrent updatedAt change + newly added idp-aaaaaaaa-1 rule causes retry (does not clear on stale snapshot).
    const raceRuleNet = makePolicy('rules', '');
    const raceRuleNetUpdate = jest.fn(() =>
      Promise.resolve({ id: raceRuleNet.id }),
    );
    const raceRuleNetFix = makeFixture(netMapping, raceRuleNet, (attempt) => {
      if (attempt === 1) {
        raceRuleNet.updatedAt = later;
        raceRuleNet.spec = {
          defaultDeny: true,
          rules: [
            { id: 'idp-aaaaaaaa-1', action: 'allow' },
            { id: 'idp-bbbbbbbb-1', action: 'allow' },
          ],
        };
      }
    });
    const raceRuleNetSvc = new IdpService(
      raceRuleNetFix.db,
      config,
      {} as SealService,
      {
        update: raceRuleNetUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceRuleNetSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(raceRuleNetUpdate).toHaveBeenCalledTimes(1);
    expect(raceRuleNet.sourceIdpRuleId).toBe(mapId);

    const raceRuleAcl = makePolicy('data-acl', 'backups');
    const raceRuleAclUpdate = jest.fn(() =>
      Promise.resolve({ id: raceRuleAcl.id }),
    );
    const raceRuleAclFix = makeFixture(aclMapping, raceRuleAcl, (attempt) => {
      if (attempt === 1) {
        raceRuleAcl.updatedAt = later;
        raceRuleAcl.spec = {
          defaultDeny: true,
          rules: [
            { id: 'idp-aaaaaaaa-1', action: 'allow' },
            { id: 'idp-bbbbbbbb-1', action: 'allow' },
          ],
        };
      }
    });
    const raceRuleAclSvc = new IdpService(
      raceRuleAclFix.db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {
        updateAcl: raceRuleAclUpdate,
        deleteAcl: jest.fn(),
      } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceRuleAclSvc.compileMapping(
      mapId,
      { subject: 'admin', username: 'admin', sourceAddr: null },
      false,
    );
    expect(raceRuleAclUpdate).toHaveBeenCalledTimes(1);
    expect(raceRuleAcl.sourceIdpRuleId).toBe(mapId);

    const raceRuleDel = makePolicy('rules', '');
    const raceRuleDelUpdate = jest.fn(() =>
      Promise.resolve({ id: raceRuleDel.id }),
    );
    const raceRuleDelFix = makeFixture(netMapping, raceRuleDel, (attempt) => {
      if (attempt === 1) {
        raceRuleDel.updatedAt = later;
        raceRuleDel.spec = {
          defaultDeny: true,
          rules: [
            { id: 'idp-aaaaaaaa-1', action: 'allow' },
            { id: 'idp-bbbbbbbb-1', action: 'allow' },
          ],
        };
      }
    });
    const raceRuleDelSvc = new IdpService(
      raceRuleDelFix.db,
      config,
      {} as SealService,
      {
        update: raceRuleDelUpdate,
        remove: jest.fn(),
      } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await raceRuleDelSvc.deleteMapping(mapId, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });
    expect(raceRuleDelUpdate).toHaveBeenCalledTimes(1);
    expect(raceRuleDel.sourceIdpRuleId).toBe(mapId);

    // Concurrent status='paused' (even with unchanged updatedAt) causes retry and throws 409 without clearing pointer.
    const racePausedNet = makePolicy('rules', '');
    const racePausedNetFix = makeFixture(
      netMapping,
      racePausedNet,
      (attempt) => {
        if (attempt === 1) racePausedNet.status = 'paused';
      },
    );
    const racePausedNetSvc = new IdpService(
      racePausedNetFix.db,
      config,
      {} as SealService,
      { update: jest.fn(), remove: jest.fn() } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await expect(
      racePausedNetSvc.compileMapping(
        mapId,
        { subject: 'admin', username: 'admin', sourceAddr: null },
        false,
      ),
    ).rejects.toThrow(ConflictException);
    expect(racePausedNet.sourceIdpRuleId).toBe(mapId);

    const racePausedAcl = makePolicy('data-acl', 'backups');
    const racePausedAclFix = makeFixture(
      aclMapping,
      racePausedAcl,
      (attempt) => {
        if (attempt === 1) racePausedAcl.status = 'paused';
      },
    );
    const racePausedAclSvc = new IdpService(
      racePausedAclFix.db,
      config,
      {} as SealService,
      {} as PoliciesService,
      {
        updateAcl: jest.fn(),
        deleteAcl: jest.fn(),
      } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await expect(
      racePausedAclSvc.compileMapping(
        mapId,
        { subject: 'admin', username: 'admin', sourceAddr: null },
        false,
      ),
    ).rejects.toThrow(ConflictException);
    expect(racePausedAcl.sourceIdpRuleId).toBe(mapId);

    const racePausedDel = makePolicy('rules', '');
    const racePausedDelFix = makeFixture(
      netMapping,
      racePausedDel,
      (attempt) => {
        if (attempt === 1) racePausedDel.status = 'paused';
      },
    );
    const racePausedDelSvc = new IdpService(
      racePausedDelFix.db,
      config,
      {} as SealService,
      { update: jest.fn(), remove: jest.fn() } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await expect(
      racePausedDelSvc.deleteMapping(mapId, {
        subject: 'admin',
        username: 'admin',
        sourceAddr: null,
      }),
    ).rejects.toThrow(ConflictException);
    expect(racePausedDel.sourceIdpRuleId).toBe(mapId);

    // deleteMapping on an uppercase-ID mapping with lowercase rule id must match and update (no stale post-update db.update)
    const upperPolicy: RealmPolicyRow = {
      ...makePolicy('rules', ''),
      spec: {
        defaultDeny: true,
        rules: [
          { id: 'idp-aaaaaaaa-1', action: 'allow' },
          { id: 'idp-bbbbbbbb-1', action: 'allow' },
        ],
      },
    };
    const delUpdate = jest.fn(() => Promise.resolve({ id: upperPolicy.id }));
    const delFix = makeFixture(netMapping, upperPolicy);
    const delSvc = new IdpService(
      delFix.db,
      config,
      {} as SealService,
      { update: delUpdate, remove: jest.fn() } as unknown as PoliciesService,
      {} as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    await delSvc.deleteMapping(mapId, {
      subject: 'admin',
      username: 'admin',
      sourceAddr: null,
    });
    expect(delUpdate).toHaveBeenCalledTimes(1);
    expect(
      delFix.updatedTables.filter((t) => t === realmPolicies),
    ).toHaveLength(0);
  });

  it('passes sourceIdpRuleId atomically on create and createAcl with no post-create realmPolicies update', async () => {
    const realmId = '22222222-2222-4222-8222-222222222222';
    const mapNet = {
      id: 'aaaaaaaa-1111-4111-8111-111111111111',
      connectorId: '11111111-1111-4111-8111-111111111111',
      realmId,
      groupName: 'secops',
      targetKind: 'network-rules' as const,
      targetKey: '',
      enabled: true,
      specTemplate: { action: 'allow', priority: 100 },
    };
    const mapAcl = {
      ...mapNet,
      id: 'bbbbbbbb-2222-4222-8222-222222222222',
      targetKind: 'data-acl' as const,
      targetKey: 'backups',
      specTemplate: { action: 'allow', ops: ['get'] },
    };
    const link = {
      id: '66666666-6666-4666-8666-666666666666',
      connectorId: mapNet.connectorId,
      realmId,
      nodeId: '77777777-7777-4777-8777-777777777777',
      anchorId: `anchor${'a'.repeat(51)}q`,
      groups: ['secops'],
      postureState: 'compliant',
      userDisabled: false,
    };

    const realmPolicyUpdates: Array<Record<string, unknown>> = [];
    let currentMapping: typeof mapNet | typeof mapAcl = mapNet;
    const db = {
      select: () => ({
        from: (table: unknown) => {
          if (table === idpPolicyMappings) {
            return {
              where: () => ({ limit: () => Promise.resolve([currentMapping]) }),
            };
          }
          if (table === idpIdentityLinks) {
            return { where: () => Promise.resolve([link]) };
          }
          return { where: () => ({ limit: () => Promise.resolve([]) }) };
        },
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === realmPolicies) realmPolicyUpdates.push(patch);
            return Promise.resolve(undefined);
          },
        }),
      }),
    } as unknown as Database;

    const policiesCreate = jest.fn(() => Promise.resolve({ id: 'pol-1' }));
    const dataCreateAcl = jest.fn(() => Promise.resolve({ id: 'acl-1' }));
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;
    const svc = new IdpService(
      db,
      config,
      {} as SealService,
      { create: policiesCreate } as unknown as PoliciesService,
      { createAcl: dataCreateAcl } as unknown as DataNodesService,
      {
        record: jest.fn(() => Promise.resolve()),
      } as unknown as ControlEventsService,
    );
    const actor = { subject: 'admin', username: 'admin', sourceAddr: null };

    await svc.compileMapping(mapNet.id, actor, false);
    currentMapping = mapAcl;
    await svc.compileMapping(mapAcl.id, actor, false);

    expect(realmPolicyUpdates).toHaveLength(0);
    expect(policiesCreate).toHaveBeenCalledWith(
      realmId,
      expect.anything(),
      actor,
      true,
      false,
      true,
      false,
      mapNet.id,
    );
    expect(dataCreateAcl).toHaveBeenCalledWith(
      realmId,
      expect.anything(),
      actor,
      true,
      false,
      mapAcl.id,
    );
  });

  it('deduplicates repeated Entra memberOf displayName entries during sync', async () => {
    const fetchSpy = jest
      .spyOn(idpUrl, 'safeHttpsFetch')
      .mockImplementation((url) => {
        if (url.includes('/oauth2/v2.0/token')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ access_token: 'tok' }),
            text: () => Promise.resolve(''),
          });
        }
        if (url.includes('/v1.0/users/delta')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              Promise.resolve({
                value: [
                  {
                    id: 'user-1',
                    userPrincipalName: 'alice@example.com',
                    accountEnabled: true,
                    memberOf: [
                      { displayName: 'secops' },
                      { displayName: 'secops' },
                      { displayName: '  secops  ' },
                      { id: 'grp-1' },
                      { id: 'grp-1' },
                      { displayName: 'admins' },
                    ],
                  },
                ],
              }),
            text: () => Promise.resolve(''),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ value: [] }),
          text: () => Promise.resolve(''),
        });
      });
    try {
      const adapter = new EntraIdpAdapter();
      const res = await adapter.syncIdentities({
        tenantId: 'tenant-1',
        clientId: 'client-1',
        clientSecret: 'secret-1',
        graphBaseUrl: 'https://graph.microsoft.com',
        issuerUrl: null,
        syncCursor: null,
      });
      expect(res.identities).toHaveLength(1);
      expect(res.identities[0].groups).toEqual(['secops', 'grp-1', 'admins']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('re-checks mapping existence inside deleteMapping lock before mutating policies or data ACLs', async () => {
    const mapId = 'AAAAAAAA-3333-4333-8333-333333333333';
    const realmId = '22222222-2222-4222-8222-222222222222';
    const baseTime = new Date('2020-01-01T00:00:00.000Z');
    const actor = { subject: 'admin', username: 'admin', sourceAddr: null };
    const config = {
      getOrThrow: (k: string) => {
        if (k === 'guardian.idpConnectors') return true;
        throw new Error(`unexpected config key: ${k}`);
      },
    } as unknown as ConfigService;

    const cases = [
      {
        targetKind: 'network-rules' as const,
        targetKey: '',
        kind: 'rules' as const,
        spec: {
          defaultDeny: true,
          rules: [
            { id: `idp-${mapId.slice(0, 8).toLowerCase()}-1`, action: 'allow' },
          ],
        },
      },
      {
        targetKind: 'data-acl' as const,
        targetKey: 'backups',
        kind: 'data-acl' as const,
        spec: {
          defaultDeny: true,
          rules: [
            { id: `idp-${mapId.slice(0, 8).toLowerCase()}-1`, action: 'allow' },
          ],
        },
      },
      {
        targetKind: 'network-rules' as const,
        targetKey: '',
        kind: 'rules' as const,
        spec: {
          defaultDeny: true,
          rules: [{ id: 'idp-bbbbbbbb-1', action: 'allow' }],
        },
      },
    ];

    for (const c of cases) {
      const mapping = {
        id: mapId,
        connectorId: '11111111-1111-4111-8111-111111111111',
        realmId,
        groupName: 'group-a',
        targetKind: c.targetKind,
        targetKey: c.targetKey,
        enabled: true,
        specTemplate: { action: 'allow', priority: 100 },
      };
      const policy: RealmPolicyRow = {
        id: '44444444-4444-4444-8444-444444444444',
        realmId,
        kind: c.kind,
        name: 'Target policy',
        targetKey: c.targetKey,
        targetSecondary: '',
        targetNodeId: null,
        status: 'active',
        notAfter: null,
        publishedAt: baseTime,
        reached: 1,
        sourceIdpRuleId: mapId,
        spec: c.spec,
        createdBySubject: 'sub-1',
        createdByUsername: 'alice',
        createdAt: baseTime,
        updatedBySubject: 'sub-1',
        updatedByUsername: 'alice',
        updatedAt: baseTime,
        deletedBySubject: null,
        deletedByUsername: null,
        deletedAt: null,
      };
      let mappingReads = 0;
      const updatedTables: unknown[] = [];
      const dbUpdate = jest.fn((table: unknown) => {
        updatedTables.push(table);
        return {
          set: () => ({
            where: () => {
              const p = Promise.resolve([{ id: policy.id }]) as Promise<
                Array<{ id: string }>
              > & { returning: () => Promise<Array<{ id: string }>> };
              p.returning = () => Promise.resolve([{ id: policy.id }]);
              return p;
            },
          }),
        };
      });
      const dbDelete = jest.fn(() => ({
        where: () => ({
          returning: () => Promise.resolve([]),
        }),
      }));
      const db = {
        select: () => ({
          from: (table: unknown) => {
            if (table === idpPolicyMappings) {
              mappingReads += 1;
              const rows = mappingReads === 1 ? [mapping] : [];
              return {
                where: () => ({ limit: () => Promise.resolve(rows) }),
              };
            }
            if (table === realmPolicies) {
              return {
                where: () => ({ limit: () => Promise.resolve([policy]) }),
              };
            }
            return {
              where: () => ({ limit: () => Promise.resolve([]) }),
            };
          },
        }),
        update: dbUpdate,
        delete: dbDelete,
      } as unknown as Database;

      const policiesUpdate = jest.fn(() => Promise.resolve({ id: policy.id }));
      const policiesRemove = jest.fn(() => Promise.resolve({ id: policy.id }));
      const dataUpdateAcl = jest.fn(() => Promise.resolve({ id: policy.id }));
      const dataDeleteAcl = jest.fn(() => Promise.resolve({ id: policy.id }));

      const svc = new IdpService(
        db,
        config,
        {} as SealService,
        {
          update: policiesUpdate,
          remove: policiesRemove,
        } as unknown as PoliciesService,
        {
          updateAcl: dataUpdateAcl,
          deleteAcl: dataDeleteAcl,
        } as unknown as DataNodesService,
        {
          record: jest.fn(() => Promise.resolve()),
        } as unknown as ControlEventsService,
      );

      await expect(svc.deleteMapping(mapId, actor)).rejects.toThrow(
        NotFoundException,
      );
      expect(mappingReads).toBe(2);
      expect(policiesUpdate).not.toHaveBeenCalled();
      expect(policiesRemove).not.toHaveBeenCalled();
      expect(dataUpdateAcl).not.toHaveBeenCalled();
      expect(dataDeleteAcl).not.toHaveBeenCalled();
      expect(updatedTables.filter((t) => t === realmPolicies)).toHaveLength(0);
      expect(dbDelete).not.toHaveBeenCalled();
    }
  });
});
