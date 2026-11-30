import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import type { Database } from '../database/database.module';
import type { RealmRow } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import type { NodeManifest } from './conflux-node.manifest';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * What commissioning writes for a machine and for a phone, and what it refuses.
 *
 * A node's kind is stated, and everything else that differs is derived from
 * it: the row's `exports` and `flows`, and the manifest's `relay` and labels.
 */
describe('commissioning a machine, and a phone', () => {
  const OFFICE = {
    id: 'realm-1',
    realmId: 'realmoffice',
    name: 'office',
    cidr: '10.20.0.0/24',
    parentRealmId: 'root',
    notAfter: new Date(Date.now() + 365 * 86_400_000),
    chain: Buffer.from('parent').toString('base64'),
  } as unknown as RealmRow;
  const GUARDIAN = { ...OFFICE, id: 'root', parentRealmId: null } as RealmRow;
  const OWNER = { subject: 'sub-mgr', username: 'mo' };

  /** A deployment with a collector, unless `endpoint` is empty. */
  const setup = (endpoint = 'guardian.example.gov:443') => {
    const inserted: Record<string, unknown>[] = [];
    const tx = {
      // The owner's lock, and the read for a deletion of their account.
      execute: () => Promise.resolve({ rows: [] }),
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          inserted.push(row);
          return {
            returning: () =>
              Promise.resolve([
                {
                  id: '6f1c2a5e-0000-4000-8000-000000000001',
                  description: '',
                  status: 'active',
                  issuedAt: new Date(),
                  lastRenewedAt: null,
                  ...row,
                },
              ]),
          };
        },
      }),
    };
    const settings: Record<string, unknown> = {
      'guardian.nodeCredentialDays': 90,
      'guardian.otlpEndpoint': endpoint,
      'guardian.otlpInsecure': false,
      'guardian.metricIntervalSeconds': 60,
      'guardian.apiUrl': 'https://guardian.example.gov',
    };
    const service = new ConfluxNodeService(
      {
        transaction: (run: (t: typeof tx) => unknown) => run(tx),
      } as unknown as Database,
      {
        generateIdentity: () =>
          Promise.resolve({ id: 'anchornew', identity: Buffer.alloc(64, 7) }),
        issueAnchorCred: () => Promise.resolve({ chain: Buffer.from('chain') }),
      } as unknown as AnchorClient,
      {
        rootSeed: () => Buffer.alloc(32),
        resignable: () => Promise.resolve(true),
        lockForAllocation: () =>
          Promise.resolve({ id: OFFICE.id, cidr: OFFICE.cidr }),
      } as unknown as RealmService,
      testSealer(),
      {
        getOrThrow: (key: string) => settings[key],
        get: () => null,
      } as unknown as ConfigService,
    );
    const hidden = service as unknown as {
      guardianRow: () => Promise<unknown>;
      allocateAddress: () => Promise<string>;
    };
    jest
      .spyOn(hidden, 'guardianRow')
      .mockResolvedValue({ genesis: 'ab'.repeat(32), bootstrap: [] });
    jest.spyOn(hidden, 'allocateAddress').mockResolvedValue('10.20.0.9');
    jest.spyOn(service, 'bootstrap').mockResolvedValue(['genesis-1:4700']);

    const commission = async (
      options: Partial<Parameters<ConfluxNodeService['commission']>[0]> = {},
    ) => {
      const { manifest } = await service.commission({
        realm: OFFICE,
        name: 'node-1',
        description: '',
        issuedBy: OWNER,
        ...options,
      });

      return {
        row: inserted.at(-1)!,
        manifest: JSON.parse(
          Buffer.from(manifest, 'base64').toString('utf8'),
        ) as NodeManifest & { export?: Record<string, unknown> },
      };
    };

    return { commission, inserted };
  };

  it('writes a machine unless told: export and flows on, and nothing said of relaying', async () => {
    const { row, manifest } = await setup().commission();

    expect(row).toMatchObject({
      kind: 'machine',
      role: 'member',
      exports: true,
      flows: true,
    });
    expect(manifest).not.toHaveProperty('relay');
    expect(manifest).not.toHaveProperty('listenPort');
    expect(manifest.export).toMatchObject({
      flows: true,
      resourceAttributes: { guardian_kind: 'machine' },
    });
  });

  it('writes a phone that relays for nobody, exports, and observes nothing unless asked', async () => {
    const { row, manifest } = await setup().commission({ kind: 'phone' });

    expect(row).toMatchObject({ kind: 'phone', exports: true, flows: false });
    expect(manifest.relay).toBe(false);
    expect(manifest).not.toHaveProperty('listenPort');
    expect(manifest.useExit).toBe(false);
    expect(manifest.export).toMatchObject({
      enabled: true,
      metrics: true,
      flows: false,
      resourceAttributes: { guardian_kind: 'phone', guardian_role: 'member' },
    });

    const asked = await setup().commission({ kind: 'phone', flows: true });
    expect(asked.row).toMatchObject({ flows: true });
    expect(asked.manifest.export).toMatchObject({ flows: true });
  });

  it('leaves the export block out of a phone’s manifest when asked, whatever collector is configured', async () => {
    const { row, manifest } = await setup().commission({
      kind: 'phone',
      exports: false,
    });

    // The column the collector's file reads is the one the manifest reads.
    expect(row).toMatchObject({ exports: false, flows: false });
    expect(manifest).not.toHaveProperty('export');
    expect(manifest.relay).toBe(false);
  });

  it('writes no block for anybody where no collector is configured', async () => {
    const { row, manifest } = await setup('').commission({ kind: 'phone' });

    expect(row).toMatchObject({ exports: false, flows: false });
    expect(manifest).not.toHaveProperty('export');
  });

  it('refuses a phone in the guardian realm, a machine without its export block, and flows without one', async () => {
    const { commission, inserted } = setup();

    await expect(
      commission({
        realm: GUARDIAN,
        kind: 'phone',
        publicAddr: 'gen1.example.gov:4700',
      }),
    ).rejects.toThrow(/A phone cannot be one/);
    await expect(commission({ exports: false })).rejects.toThrow(
      /Every machine is commissioned with the export block/,
    );
    await expect(
      commission({ kind: 'phone', exports: false, flows: true }),
    ).rejects.toThrow(/Flow records travel in the export block/);
    for (const refusal of [
      commission({ realm: GUARDIAN, kind: 'phone' }),
      commission({ exports: false }),
    ]) {
      await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    }
    // Refused before an identity is drawn or a row written.
    expect(inserted).toEqual([]);
  });
});
