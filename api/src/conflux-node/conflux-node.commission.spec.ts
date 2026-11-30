import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import type { Database } from '../database/database.module';
import type { RealmRow } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import type { NodeManifest } from './conflux-node.manifest';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * What commissioning writes of a node's telemetry: the row's `exports` and
 * `flows`, which the collector's file and every later manifest read, and the
 * block in the manifest handed over.
 */
describe('commissioning a node', () => {
  const OFFICE = {
    id: 'realm-1',
    realmId: 'realmoffice',
    name: 'office',
    cidr: '10.20.0.0/24',
    parentRealmId: 'root',
    notAfter: new Date(Date.now() + 365 * 86_400_000),
    chain: Buffer.from('parent').toString('base64'),
  } as unknown as RealmRow;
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

  it('writes the export block with flow records on, and off where the operator turned them off', async () => {
    const { row, manifest } = await setup().commission();

    expect(row).toMatchObject({ role: 'member', exports: true, flows: true });
    // A member is dialled by nobody, and its anchor decides its own relaying.
    expect(manifest).not.toHaveProperty('listenPort');
    expect(manifest).not.toHaveProperty('relay');
    expect(manifest.useExit).toBe(false);
    expect(manifest.export).toMatchObject({
      enabled: true,
      metrics: true,
      flows: true,
      resourceAttributes: { guardian_role: 'member' },
    });

    const quiet = await setup().commission({ flows: false });
    expect(quiet.row).toMatchObject({ exports: true, flows: false });
    expect(quiet.manifest.export).toMatchObject({
      metrics: true,
      flows: false,
    });
  });

  it('writes no block where no collector is configured, whatever was asked', async () => {
    const { row, manifest } = await setup('').commission({ flows: true });

    // The column the collector's file reads is the one the manifest reads.
    expect(row).toMatchObject({ exports: false, flows: false });
    expect(manifest).not.toHaveProperty('export');
  });
});
