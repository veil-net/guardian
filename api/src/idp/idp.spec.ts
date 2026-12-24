import { createHmac } from 'node:crypto';

import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { Database } from '../database/database.module';
import type { SealService } from '../crypto/seal.service';
import type { DataNodesService } from '../data-nodes/data-nodes.service';
import type { PoliciesService } from '../policies/policies.service';
import type { JitService } from '../policies/jit.service';
import type { ControlEventsService } from '../realm-control/control-events.service';
import type { RealmControlService } from '../realm-control/realm-control.service';
import { verifyHmacWebhookSignature } from './idp.adapter';
import { toIdpConnectorView, toSiemForwarderView } from './idp.dto';
import { IdpEventsService } from './idp-events.service';
import { IdpService } from './idp.service';
import { validateHttpsEndpointUrl } from './idp.url';
import type { IdpConnectorRow, SiemForwarderRow } from '../database/schema';

describe('PR 5 IdP URL validation (SSRF guards)', () => {
  it('accepts public HTTPS URLs and refuses HTTP, credentials, fragments, localhost, and private/metadata IPs', () => {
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
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/scim',
      'https://172.16.0.1/siem',
      'https://192.168.1.1/siem',
      'https://[::1]/hook',
      'https://[fd00::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://bad\nexample.com',
    ]) {
      expect(validateHttpsEndpointUrl(bad, 'endpointUrl')).not.toBeNull();
    }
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
  it('refuses mutating IdP actions when GUARDIAN_IDP_CONNECTORS=off', async () => {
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

  it('rejects unsigned webhooks with 401 and dispatches valid posture + CAE events', async () => {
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
      openSecret: () => 'wh-secret',
    } as unknown as IdpService;
    const quarantine = jest.fn(() => Promise.resolve());
    const killFlows = jest.fn(() => Promise.resolve());
    const rekey = jest.fn(() => Promise.resolve());
    const block = jest.fn(() => Promise.resolve());
    const realmControl = {
      quarantine,
      killFlows,
      rekey,
      block,
    } as unknown as RealmControlService;
    const record = jest.fn(() => Promise.resolve());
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
    await expect(
      svc.handleWebhook(connector.id, raw, 'sha256=' + 'f'.repeat(64), payload),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const sig =
      'sha256=' + createHmac('sha256', 'wh-secret').update(raw).digest('hex');
    const res = await svc.handleWebhook(connector.id, raw, sig, payload);
    expect(res.actions).toEqual([`quarantine+kill+rekey:${link.nodeId}`]);
    expect(quarantine).toHaveBeenCalledTimes(1);
    expect(killFlows).toHaveBeenCalledTimes(1);
    expect(rekey).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'idp-key-rotation-required' }),
    );
  });
});
