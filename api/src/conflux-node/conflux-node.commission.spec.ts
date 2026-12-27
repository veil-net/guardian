import type { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import type { Database } from '../database/database.module';
import type { RealmRow } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import type { NodeManifest } from './conflux-node.manifest';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * What commissioning writes of a node's telemetry: the row's `exports`, which
 * the collector's file reads, its `flows`, which every later manifest reads,
 * and the block in the manifest handed over.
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
  const setup = (
    endpoint = 'guardian.example.gov:443',
    defenseGranted = true,
    dataNodeGranted = true,
  ) => {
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
    const generateIdentity = jest.fn(() =>
      Promise.resolve({ id: 'anchornew', identity: Buffer.alloc(64, 7) }),
    );
    const issueAnchorCred = jest.fn(() =>
      Promise.resolve({ chain: Buffer.from('chain') }),
    );
    const grantsFor = jest.fn(() =>
      Promise.resolve({
        telemetry: true,
        block: true,
        taint: true,
        subnets: true,
        policy: true,
        data: true,
        defense: defenseGranted,
        discovery: true,
        protect: true,
        dataNode: dataNodeGranted,
      }),
    );
    const service = new ConfluxNodeService(
      {
        transaction: (run: (t: typeof tx) => unknown) => run(tx),
      } as unknown as Database,
      {
        generateIdentity,
        issueAnchorCred,
      } as unknown as AnchorClient,
      {
        rootSeed: () => Buffer.alloc(32),
        resignable: () => Promise.resolve(true),
        grantsFor,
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
    jest.spyOn(hidden, 'guardianRow').mockResolvedValue({
      genesis: 'ab'.repeat(32),
      bootstrap: [],
      fallbackPeers: [],
    });
    jest.spyOn(hidden, 'allocateAddress').mockResolvedValue('10.20.0.9');
    jest.spyOn(service, 'fleetPeers').mockResolvedValue({
      bootstrap: ['genesis-1:4700'],
      fallbackPeers: [],
    });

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

    return { commission, generateIdentity, grantsFor, issueAnchorCred };
  };

  it('writes the export block with flow records on, and off where the operator turned them off', async () => {
    const { row, manifest } = await setup().commission();

    expect(row).toMatchObject({ role: 'member', exports: true, flows: true });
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

    // No collector: the row says so, and the manifest carries no block.
    expect(row).toMatchObject({ exports: false, flows: false });
    expect(manifest).not.toHaveProperty('export');
  });

  it('commissions a genesis node with relay, default fallback, and no overlay IPv4', async () => {
    const ROOT_REALM = {
      ...OFFICE,
      id: 'realm-root',
      name: 'guardian',
      parentRealmId: null,
    } as unknown as RealmRow;

    const { row, manifest } = await setup().commission({
      realm: ROOT_REALM,
      name: 'genesis-1',
      publicAddr: 'gen1.example.gov:4700',
    });

    expect(row).toMatchObject({
      role: 'genesis',
      address: null,
      gateway: false,
      exit: false,
      fallback: {
        carriers: 'both',
        listenPort: 443,
        tls: 'self-signed',
        path: '/anchor',
      },
    });
    expect(manifest.relay).toBe(true);
    expect(manifest.listenPort).toBe(4700);
    expect(manifest.fallbackListen).toBe(':443');
    expect(manifest.fallbackPath).toBe('/anchor');
    expect(manifest).not.toHaveProperty('ipv4');

    // Disabled fallback omits fallbackListen/fallbackDomain/fallbackPath.
    const disabled = await setup().commission({
      realm: ROOT_REALM,
      name: 'genesis-2',
      publicAddr: 'gen2.example.gov:4700',
      fallback: { carriers: 'none' },
    });
    expect(disabled.manifest).not.toHaveProperty('fallbackListen');
    expect(disabled.manifest).not.toHaveProperty('fallbackDomain');
    expect(disabled.manifest).not.toHaveProperty('fallbackPath');

    // Genesis refuses gateway, exit, and overlay IPv4 address.
    await expect(
      setup().commission({
        realm: ROOT_REALM,
        name: 'genesis-3',
        publicAddr: 'gen3.example.gov:4700',
        gateway: true,
      }),
    ).rejects.toThrow(/seed\/relay/);
    await expect(
      setup().commission({
        realm: ROOT_REALM,
        name: 'genesis-3',
        publicAddr: 'gen3.example.gov:4700',
        address: '10.0.0.5',
      }),
    ).rejects.toThrow(/no overlay IPv4/);
  });

  it('commissions a gateway/exit member without overlay IPv4 and refuses invalid shapes', async () => {
    const { row, manifest } = await setup().commission({
      name: 'gw-1',
      gateway: true,
      exit: true,
    });

    expect(row).toMatchObject({
      role: 'member',
      address: null,
      gateway: true,
      exit: true,
      fallback: null,
    });
    expect(manifest.gateway).toBe(true);
    expect(manifest.exit).toBe(true);
    expect(manifest).not.toHaveProperty('ipv4');

    await expect(setup().commission({ exit: true })).rejects.toThrow(
      /exit requires gateway/,
    );
    await expect(
      setup().commission({ gateway: true, address: '10.20.0.5' }),
    ).rejects.toThrow(/no overlay IPv4/);
    await expect(
      setup().commission({ fallback: { carriers: 'both' } }),
    ).rejects.toThrow(/member nodes/);
  });

  it('commissions an observer: a member that runs conflux observe, with no overlay IPv4, flows on', async () => {
    const { row, manifest } = await setup().commission({
      name: 'scan-01',
      observer: true,
    });

    expect(row).toMatchObject({
      role: 'member',
      address: null,
      gateway: false,
      observer: true,
      flows: true,
    });
    // The manifest is a member's as ever, with no address to hold: its export records flows.
    expect(manifest).not.toHaveProperty('ipv4');
    expect(manifest).not.toHaveProperty('gateway');
    expect(manifest.export).toMatchObject({ flows: true });

    for (const shape of [
      { gateway: true },
      { address: '10.20.0.5' },
      { flows: false },
    ]) {
      await expect(
        setup().commission({ observer: true, ...shape }),
      ).rejects.toThrow(/observer/);
    }
    // A genesis node seeds the tree; it is never an observer alone.
    await expect(
      setup().commission({
        realm: { ...OFFICE, parentRealmId: null } as unknown as RealmRow,
        publicAddr: 'g.example.gov:4700',
        observer: true,
      }),
    ).rejects.toThrow(/observer/);
    // Without a collector, an observer would record for no one.
    await expect(setup('').commission({ observer: true })).rejects.toThrow(
      /observer/,
    );
  });

  it('commissions defense nodes with CAPABILITY_DEFENSE and refuses when delegation lacks defense or node is observer', async () => {
    const env = setup();
    const node = await env.commission({
      name: 'sensor-01',
      defense: true,
    });
    expect(node.row).toMatchObject({ defense: true });
    expect(node.manifest).not.toHaveProperty('defense');
    expect(env.grantsFor).toHaveBeenCalledWith(OFFICE);
    expect(env.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        caps: [
          Capability.CAPABILITY_PROTECT,
          Capability.CAPABILITY_DISCOVERY,
          Capability.CAPABILITY_DEFENSE,
        ],
      }),
    );

    const noGrantSub = setup('guardian.example.gov:443', false);
    await expect(
      noGrantSub.commission({ name: 'sensor-denied', defense: true }),
    ).rejects.toThrow(/delegation chain does not grant defense/i);
    expect(noGrantSub.generateIdentity).not.toHaveBeenCalled();
    expect(noGrantSub.issueAnchorCred).not.toHaveBeenCalled();

    const noGrantRoot = setup('guardian.example.gov:443', false);
    await expect(
      noGrantRoot.commission({
        realm: { ...OFFICE, parentRealmId: null } as unknown as RealmRow,
        publicAddr: 'g.example.gov:4700',
        name: 'genesis-denied',
        defense: true,
      }),
    ).rejects.toThrow(/guardian's delegation does not grant defense/i);
    expect(noGrantRoot.generateIdentity).not.toHaveBeenCalled();
    expect(noGrantRoot.issueAnchorCred).not.toHaveBeenCalled();

    await expect(
      setup().commission({ observer: true, defense: true }),
    ).rejects.toThrow(/observer/i);
  });

  it('passes only runtime mode capabilities for each commissioned role', async () => {
    const cases: Array<{
      label: string;
      endpoint?: string;
      options: Partial<Parameters<ConfluxNodeService['commission']>[0]>;
      caps: Capability[];
    }> = [
      {
        label: 'member with flows',
        options: { flows: true },
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      },
      {
        label: 'member without flows',
        options: { flows: false },
        caps: [Capability.CAPABILITY_PROTECT],
      },
      {
        label: 'member without collector',
        endpoint: '',
        options: { flows: true },
        caps: [Capability.CAPABILITY_PROTECT],
      },
      {
        label: 'observer',
        options: { observer: true },
        caps: [Capability.CAPABILITY_DISCOVERY],
      },
      {
        label: 'defense member',
        options: { defense: true, flows: true },
        caps: [
          Capability.CAPABILITY_PROTECT,
          Capability.CAPABILITY_DISCOVERY,
          Capability.CAPABILITY_DEFENSE,
        ],
      },
      {
        label: 'non-defense member',
        options: { defense: false, flows: true },
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      },
      {
        label: 'data node',
        options: { dataNode: true, flows: false },
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DATA_NODE],
      },
      {
        label: 'genesis',
        options: {
          realm: { ...OFFICE, parentRealmId: null },
          publicAddr: 'g.example.gov:4700',
          flows: true,
        },
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      },
    ];

    for (const c of cases) {
      const env = setup(c.endpoint);
      await env.commission({ name: 'node-caps', ...c.options });
      expect([
        c.label,
        (
          env.issueAnchorCred.mock.calls.at(-1) as unknown as [
            { caps: Capability[] },
          ]
        )[0].caps,
      ]).toEqual([c.label, c.caps]);
    }
  });

  it('commissions dataNode on member, gateway, and genesis nodes, refuses observer and invalid S3 hints', async () => {
    const member = await setup().commission({
      name: 'store-01',
      dataNode: true,
      dataZone: 'hq-rack-a',
      dataS3Endpoint: 'overlay:9000',
    });
    expect(member.row).toMatchObject({
      dataNode: true,
      dataZone: 'hq-rack-a',
      dataS3Endpoint: 'overlay:9000',
    });
    expect(member.manifest.dataNode).toBe(true);
    expect(member.manifest).not.toHaveProperty('dataZone');
    expect(member.manifest).not.toHaveProperty('dataS3Endpoint');

    const gen = await setup().commission({
      realm: { ...OFFICE, parentRealmId: null } as unknown as RealmRow,
      name: 'genesis-store',
      publicAddr: 'g.example.gov:4700',
      dataNode: true,
      dataS3Endpoint: '127.0.0.1:9000',
    });
    expect(gen.row).toMatchObject({
      role: 'genesis',
      dataNode: true,
      dataS3Endpoint: '127.0.0.1:9000',
    });
    expect(gen.manifest.dataNode).toBe(true);
    expect(gen.manifest.relay).toBe(true);

    const gw = await setup().commission({
      name: 'gw-store',
      gateway: true,
      dataNode: true,
    });
    expect(gw.row).toMatchObject({ gateway: true, dataNode: true });
    expect(gw.manifest.gateway).toBe(true);
    expect(gw.manifest.dataNode).toBe(true);

    await expect(
      setup().commission({ observer: true, dataNode: true }),
    ).rejects.toThrow(/observer/i);
    await expect(setup().commission({ dataZone: 'rack-a' })).rejects.toThrow(
      /dataNode/i,
    );
    await expect(
      setup().commission({ dataS3Endpoint: 'overlay:9000' }),
    ).rejects.toThrow(/dataNode/i);
    for (const bad of [
      '0.0.0.0:9000',
      '[::]:9000',
      'overlay:0',
      '224.0.0.1:9000',
      'https://key:secret@127.0.0.1:9000',
      'not-an-endpoint',
    ]) {
      await expect(
        setup().commission({ dataNode: true, dataS3Endpoint: bad }),
      ).rejects.toThrow(/S3/i);
    }
  });

  it('rejects invalid dataZone before calling grantsFor when defense is true', async () => {
    const env = setup();
    await expect(
      env.commission({
        defense: true,
        dataNode: true,
        dataZone: 'a'.repeat(65),
      }),
    ).rejects.toThrow(/64 bytes/i);
    expect(env.grantsFor).not.toHaveBeenCalled();
  });

  it('refuses dataNode commissioning when delegation lacks data-node (root and sub-realm)', async () => {
    const noGrantSub = setup('guardian.example.gov:443', true, false);
    await expect(
      noGrantSub.commission({ name: 'store-denied', dataNode: true }),
    ).rejects.toThrow(/delegation chain does not grant data-node/i);
    expect(noGrantSub.generateIdentity).not.toHaveBeenCalled();
    expect(noGrantSub.issueAnchorCred).not.toHaveBeenCalled();

    const noGrantRoot = setup('guardian.example.gov:443', true, false);
    await expect(
      noGrantRoot.commission({
        realm: { ...OFFICE, parentRealmId: null } as unknown as RealmRow,
        name: 'genesis-store-denied',
        publicAddr: 'g.example.gov:4700',
        dataNode: true,
      }),
    ).rejects.toThrow(/guardian's delegation does not grant data-node/i);
    expect(noGrantRoot.generateIdentity).not.toHaveBeenCalled();
    expect(noGrantRoot.issueAnchorCred).not.toHaveBeenCalled();

    const combined = setup('guardian.example.gov:443', true, false);
    await expect(
      combined.commission({
        name: 'def-and-store-denied',
        defense: true,
        dataNode: true,
      }),
    ).rejects.toThrow(/delegation chain does not grant data-node/i);
    expect(combined.grantsFor).toHaveBeenCalledTimes(1);
    expect(combined.generateIdentity).not.toHaveBeenCalled();
    expect(combined.issueAnchorCred).not.toHaveBeenCalled();
  });
});
