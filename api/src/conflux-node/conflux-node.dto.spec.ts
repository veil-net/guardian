import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { requestPipe } from '../common/dto';
import { testSealer } from '../testing/sealer';
import type { Database } from '../database/database.module';
import { controlEvents, nodes } from '../database/schema';
import { sealedAt } from '../crypto/seal';
import type { RealmService } from '../realm/realm.service';
import { ConfluxNodeController } from './conflux-node.controller';
import {
  toNodeView,
  UpdateNodeDto,
  validateDataMaxSize,
} from './conflux-node.dto';
import { ConfluxNodeService } from './conflux-node.service';

const REALM_ID = '22222222-2222-4222-8222-222222222222';
const NODE_ID = '44444444-4444-4444-8444-444444444444';
const ANCHOR_ID = `anchor${'a'.repeat(51)}q`;
const ACTOR = { subject: 'u-1', username: 'alice', sourceAddr: '127.0.0.1' };

describe('conflux-node storage quota DTO & view', () => {
  it('validates dataMaxSize identically to anchor dataspec.ParseByteSize (positive only)', () => {
    for (const ok of [
      '1',
      '500B',
      '10kb',
      '256 MB',
      '100GB',
      '2TB',
      '1PB',
      '4KiB',
      '512MiB',
      '50GiB',
      '10TiB',
      '1PiB',
      '18446744073709551615',
    ]) {
      expect(validateDataMaxSize(ok)).toBeNull();
    }

    for (const bad of [
      '',
      '   ',
      '0',
      '0GiB',
      '-10GiB',
      '10XB',
      '10constructor',
      '10Constructor',
      '10CONSTRUCTOR',
      '10toString',
      '1.5GiB',
      '18446744073709551616',
      '20000PiB',
      '1'.repeat(33),
    ]) {
      expect(validateDataMaxSize(bad)).not.toBeNull();
    }
  });

  it('accepts dataZone, dataS3Endpoint, and dataMaxSize (including null to clear) in UpdateNodeDto', async () => {
    const pipe = requestPipe();
    await expect(
      pipe.transform(
        {
          dataZone: 'eu-west-1',
          dataS3Endpoint: 'overlay:9000',
          dataMaxSize: '100GiB',
        },
        { type: 'body', metatype: UpdateNodeDto },
      ),
    ).resolves.toMatchObject({
      dataZone: 'eu-west-1',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '100GiB',
    });

    await expect(
      pipe.transform(
        { dataZone: null, dataS3Endpoint: null, dataMaxSize: null },
        { type: 'body', metatype: UpdateNodeDto },
      ),
    ).resolves.toMatchObject({
      dataZone: null,
      dataS3Endpoint: null,
      dataMaxSize: null,
    });
  });

  it('Limit 3 control: NodeView exposes quota, overlayIpv6, access key ID, and hasSavedS3Credentials, never sealed secret', () => {
    const sealer = testSealer();
    const secret = sealer.seal(
      Buffer.from('super-secret-access-key-material'),
      sealedAt(nodes.dataS3SecretSealed, ANCHOR_ID),
    );
    const view = toNodeView(
      {
        id: NODE_ID,
        realmId: REALM_ID,
        name: 'store-1',
        description: '',
        anchorId: ANCHOR_ID,
        role: 'member',
        publicAddr: null,
        address: '10.9.0.10',
        gateway: false,
        exit: false,
        observer: false,
        dataNode: true,
        defense: false,
        dataZone: 'rack-a',
        dataS3Endpoint: 'overlay:9000',
        dataMaxSize: '200GiB',
        dataS3AccessKeyId: 'AKIAEXAMPLE1',
        dataS3SecretSealed: secret,
        fallback: null,
        notAfter: new Date('2027-01-01T00:00:00Z'),
        exports: true,
        flows: true,
        status: 'active',
        issuedBy: 'u-1',
        issuedAt: new Date('2026-01-01T00:00:00Z'),
        revokedBy: null,
        revokedAt: null,
        lastRenewedAt: null,
        ownerSubject: 'u-1',
        ownerUsername: 'alice',
      } as never,
      'fd78:cee2:d50e:7201:7cad:bded:6f5d:7937',
    );

    expect(view).toMatchObject({
      dataMaxSize: '200GiB',
      overlayIpv6: 'fd78:cee2:d50e:7201:7cad:bded:6f5d:7937',
      dataS3AccessKeyId: 'AKIAEXAMPLE1',
      hasSavedS3Credentials: true,
    });
    const raw = JSON.stringify(view);
    expect(raw).not.toContain('super-secret-access-key-material');
    expect(raw).not.toContain('dataS3SecretSealed');
    expect('dataS3SecretSealed' in view).toBe(false);
    expect('secretAccessKey' in view).toBe(false);
  });
});

describe('ConfluxNodeService.updateNode storage settings', () => {
  function makeService(row: Record<string, unknown>) {
    const events: Array<Record<string, unknown>> = [];
    const current = { ...row };
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: () => Promise.resolve([{ ...current }]),
            }),
          }),
        }),
      }),
      update: () => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              Object.assign(current, patch);
              return Promise.resolve([{ ...current }]);
            },
          }),
        }),
      }),
      insert: (table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          if (table === controlEvents) events.push(vals);
          return Promise.resolve([]);
        },
      }),
    };
    const db = {
      transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
    } as unknown as Database;

    const service = new ConfluxNodeService(
      db,
      {} as AnchorClient,
      {} as RealmService,
      testSealer(),
      { getOrThrow: () => '' } as unknown as ConfigService,
    );
    return { service, events, current };
  }

  it('updates dataZone, dataS3Endpoint, dataMaxSize on an active dataNode and records storage-changed', async () => {
    const { service, events } = makeService({
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'store-1',
      anchorId: ANCHOR_ID,
      role: 'member',
      status: 'active',
      dataNode: true,
      dataZone: 'rack-a',
      dataS3Endpoint: null,
      dataMaxSize: null,
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
      fallback: null,
    });

    const updated = await service.updateNode(
      REALM_ID,
      NODE_ID,
      {
        dataZone: 'rack-b',
        dataS3Endpoint: 'overlay:9000',
        dataMaxSize: '50GiB',
      },
      ACTOR,
    );

    expect(updated).toMatchObject({
      dataZone: 'rack-b',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '50GiB',
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'storage-changed',
      outcome: 'done',
      realmId: REALM_ID,
      nodeId: NODE_ID,
    });
  });

  it('returns 409 when updating storage fields on non-dataNode or revoked node', async () => {
    const nonData = makeService({
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'member-1',
      anchorId: ANCHOR_ID,
      role: 'member',
      status: 'active',
      dataNode: false,
      dataZone: null,
      dataS3Endpoint: null,
      dataMaxSize: null,
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
      fallback: null,
    });
    await expect(
      nonData.service.updateNode(
        REALM_ID,
        NODE_ID,
        { dataMaxSize: '50GiB' },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const revoked = makeService({
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'store-old',
      anchorId: ANCHOR_ID,
      role: 'member',
      status: 'revoked',
      dataNode: true,
      dataZone: null,
      dataS3Endpoint: null,
      dataMaxSize: null,
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
      fallback: null,
    });
    await expect(
      revoked.service.updateNode(
        REALM_ID,
        NODE_ID,
        { dataMaxSize: '50GiB' },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('ConfluxNodeController.commission uses overlayIpv6 returned by service without re-querying genesisHex', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const row = {
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'store-1',
      description: '',
      anchorId: ANCHOR_ID,
      role: 'member',
      publicAddr: null,
      address: '10.9.0.10',
      gateway: false,
      exit: false,
      observer: false,
      dataNode: true,
      defense: false,
      dataZone: null,
      dataS3Endpoint: null,
      dataMaxSize: '100GiB',
      dataS3AccessKeyId: null,
      fallback: null,
      notAfter: at,
      exports: false,
      flows: false,
      status: 'active',
      issuedBy: 'u-1',
      issuedAt: at,
      revokedBy: null,
      revokedAt: null,
      lastRenewedAt: null,
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
    };
    const genesisHex = jest.fn();
    const controller = new ConfluxNodeController(
      {
        commission: jest.fn().mockResolvedValue({
          node: row,
          manifest: 'bWFuaWZlc3Q=',
          overlayIpv6: 'fd78:cee2:d50e:7201:7cad:bded:6f5d:7937',
        }),
        genesisHex,
        renewalUrlFor: () => 'https://example.test/renew',
      } as unknown as ConfluxNodeService,
      {
        findActive: jest.fn().mockResolvedValue({ id: REALM_ID }),
      } as unknown as RealmService,
      { rewrite: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      { assertRealmAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    const res = await controller.commission(
      REALM_ID,
      { name: 'store-1', dataNode: true, dataMaxSize: '100GiB' } as never,
      { subject: 'u-1', username: 'alice', roles: [] as never[] } as never,
      ACTOR,
    );
    expect(res.node.overlayIpv6).toBe('fd78:cee2:d50e:7201:7cad:bded:6f5d:7937');
    expect(genesisHex).not.toHaveBeenCalled();
  });

  it('clears storage settings to null with from->null audit, skips no-op re-send, rejects dataMaxSize on dataNode:false, and guards empty update', async () => {
    // 1. Clear to null records from -> null in storage-changed
    const { service, events } = makeService({
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'store-1',
      anchorId: ANCHOR_ID,
      role: 'member',
      status: 'active',
      dataNode: true,
      dataZone: 'rack-a',
      dataS3Endpoint: 'overlay:9000',
      dataMaxSize: '100GiB',
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
      fallback: null,
    });

    // No-op re-send emits zero storage-changed events
    await service.updateNode(
      REALM_ID,
      NODE_ID,
      {
        dataZone: 'rack-a',
        dataS3Endpoint: 'overlay:9000',
        dataMaxSize: '100GiB',
      },
      ACTOR,
    );
    expect(events).toHaveLength(0);

    // Clear all three to null
    const cleared = await service.updateNode(
      REALM_ID,
      NODE_ID,
      { dataZone: null, dataS3Endpoint: null, dataMaxSize: null },
      ACTOR,
    );
    expect(cleared).toMatchObject({
      dataZone: null,
      dataS3Endpoint: null,
      dataMaxSize: null,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'storage-changed',
      details: {
        from: {
          dataZone: 'rack-a',
          dataS3Endpoint: 'overlay:9000',
          dataMaxSize: '100GiB',
        },
        to: {
          dataZone: null,
          dataS3Endpoint: null,
          dataMaxSize: null,
        },
      },
    });

    // 2. commission rejects dataMaxSize on dataNode: false
    await expect(
      service.commission({
        realm: {
          id: REALM_ID,
          name: 'sub',
          parentRealmId: '11111111-1111-4111-8111-111111111111',
        } as never,
        name: 'member-1',
        description: '',
        dataNode: false,
        dataMaxSize: '50GiB',
        issuedBy: { subject: 'u-1', username: 'alice' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 3. ConfluxNodeController.update rejects empty body and returns overlayIpv6 on storage-only update
    const at = new Date('2026-01-01T00:00:00Z');
    const genesisHex = 'ab'.repeat(2592);
    const updatedRow = {
      id: NODE_ID,
      realmId: REALM_ID,
      name: 'store-1',
      description: '',
      anchorId: ANCHOR_ID,
      role: 'member',
      publicAddr: null,
      address: '10.9.0.10',
      gateway: false,
      exit: false,
      observer: false,
      dataNode: true,
      defense: false,
      dataZone: 'rack-z',
      dataS3Endpoint: null,
      dataMaxSize: '250GiB',
      dataS3AccessKeyId: null,
      fallback: null,
      notAfter: at,
      exports: false,
      flows: false,
      status: 'active',
      issuedBy: 'u-1',
      issuedAt: at,
      revokedBy: null,
      revokedAt: null,
      lastRenewedAt: null,
      ownerSubject: 'u-1',
      ownerUsername: 'alice',
    };
    const controller = new ConfluxNodeController(
      {
        updateNode: jest.fn().mockResolvedValue(updatedRow),
        genesisHex: jest.fn().mockResolvedValue(genesisHex),
      } as unknown as ConfluxNodeService,
      {} as RealmService,
      {} as never,
      {} as never,
      { assertRealmAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const caller = {
      subject: 'u-1',
      username: 'alice',
      roles: [] as never[],
    } as never;

    await expect(
      controller.update(REALM_ID, NODE_ID, {} as never, caller, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);

    const view = await controller.update(
      REALM_ID,
      NODE_ID,
      { dataZone: 'rack-z', dataMaxSize: '250GiB' } as never,
      caller,
      ACTOR,
    );
    expect(view.dataZone).toBe('rack-z');
    expect(view.dataMaxSize).toBe('250GiB');
    expect(view.overlayIpv6).toMatch(/^fd[0-9a-f:]+$/);
  });
});
