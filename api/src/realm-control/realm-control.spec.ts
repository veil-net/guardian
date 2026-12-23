import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { BinaryWriter } from '@bufbuild/protobuf/wire';

import {
  ALLOW_ROLES_KEY,
  HUMAN_ONLY_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../auth/decorators';
import { GuardianRole } from '../auth/roles';
import { Reason, reasonToJSON } from '../anchor/gen/anchor/v1/common';
import type { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import type { AdminNodeService } from '../observability/admin-node.service';
import type { RealmService } from '../realm/realm.service';
import type {
  ControlEntry,
  ControlEventsService,
} from './control-events.service';
import { RealmControlController } from './realm-control.controller';
import { RealmControlService } from './realm-control.service';

/** anchord's refusal, with its `ErrorInfo` reason, as anchor.errors.spec.ts encodes it. */
function refusal(code: number, details: string, reason: Reason): ServiceError {
  const info = new BinaryWriter()
    .uint32(10)
    .string(reasonToJSON(reason))
    .uint32(18)
    .string('anchor.v1')
    .finish();
  const any = new BinaryWriter()
    .uint32(10)
    .string('type.googleapis.com/google.rpc.ErrorInfo')
    .uint32(18)
    .bytes(info)
    .finish();
  const metadata = new Metadata();
  metadata.set(
    'grpc-status-details-bin',
    Buffer.from(new BinaryWriter().uint32(26).bytes(any).finish()),
  );

  return Object.assign(new Error(details), { code, details, metadata });
}

describe('RealmControlService', () => {
  const NODE = {
    id: 'node-1',
    realmId: 'realm-1',
    name: 'db',
    anchorId: 'anchordb',
    status: 'active',
  };
  const ACTOR = { subject: 'sub-1', username: 'rhea', sourceAddr: '10.0.0.9' };

  const setup = (
    orders: Record<string, jest.Mock>,
    options: {
      running?: boolean;
      status?: string;
      consoleActs?: boolean;
      grants?: Partial<Record<string, boolean>>;
      realmStatus?: string;
    } = {},
  ) => {
    // Every block connects first: a connection is what proves the target's
    // realm to anchor.
    const client = {
      connectPeer: jest.fn(() => Promise.resolve({})),
      ...orders,
    };
    const mintControlAnchor = jest.fn(() =>
      Promise.resolve({
        anchorId: 'anchoroperator',
        identitySeed: Buffer.alloc(32, 7),
        chain: 'Y2hhaW4=',
        issuedAt: new Date('2030-01-01T00:00:00Z'),
        notAfter: new Date('2030-01-01T02:00:00Z'),
      }),
    );
    const recorded: ControlEntry[] = [];
    const node = { ...NODE, status: options.status ?? NODE.status };
    const recordTaintMove = jest.fn(
      (row: typeof NODE, move: { gen: bigint; taints: string[] }) =>
        Promise.resolve({ ...row, moved: move }),
    );
    const compartmentsOf = jest.fn(
      (row: { moved?: { gen: bigint; taints: string[] } }) => ({
        commissioned: [],
        moved: row.moved
          ? {
              taints: row.moved.taints,
              gen: row.moved.gen.toString(),
              at: new Date('2030-01-01T00:00:00Z'),
              by: 'sub-1',
            }
          : null,
      }),
    );
    const withPower = jest.fn(
      (_realm: string, _power: string, fn: (c: unknown) => Promise<unknown>) =>
        options.running === false
          ? Promise.reject(
              new ServiceUnavailableException(
                "The admin node of this realm is not running: the admin node's anchor did not start.",
              ),
            )
          : fn(client),
    );
    const service = new RealmControlService(
      {
        findOne: jest.fn(() =>
          Promise.resolve({
            id: 'realm-1',
            name: 'office',
            realmId: 'realm9',
            status: options.realmStatus ?? 'active',
          }),
        ),
        grants: jest.fn(() =>
          Promise.resolve({
            telemetry: true,
            block: true,
            taint: true,
            subnets: true,
            policy: true,
            data: true,
            ...options.grants,
          }),
        ),
        genesis: jest.fn(() => Promise.resolve('ab'.repeat(32))),
        mintControlAnchor,
      } as unknown as RealmService,
      {
        findOne: jest.fn(() => Promise.resolve(node)),
        roster: jest.fn(() => Promise.resolve([node])),
        placements: jest.fn(() => Promise.resolve([node])),
        compartmentsOf,
        recordTaintMove,
        fleetPeers: jest.fn(() =>
          Promise.resolve({ bootstrap: ['genesis-1:4700'], fallbackPeers: [] }),
        ),
      } as unknown as ConfluxNodeService,
      {
        withPower,
        adminNodeFor: jest.fn(() =>
          options.running === false ? null : client,
        ),
        stateOf: jest.fn(() => ({
          state: 'failed',
          reason: "the admin node's anchor did not start",
        })),
        anchorIdOf: jest.fn(() => 'anchoradmin'),
        consoleActs: options.consoleActs ?? true,
      } as unknown as AdminNodeService,
      {
        record: jest.fn((entry: ControlEntry) => {
          recorded.push(entry);
          return Promise.resolve();
        }),
      } as unknown as ControlEventsService,
    );

    return {
      service,
      withPower,
      recorded,
      recordTaintMove,
      mintControlAnchor,
      client,
    };
  };

  it('reads every active node’s compartments in one go, from the record alone', async () => {
    const { service, withPower } = setup({});

    await expect(service.realmCompartments('realm-1')).resolves.toEqual([
      { nodeId: 'node-1', name: 'db', commissioned: [], moved: null },
    ]);
    // Guardian's record answers it: no power is held and no machine asked.
    expect(withPower).not.toHaveBeenCalled();
  });

  it('blocks through the admin node holding block, and records how far it reached', async () => {
    const blockPeer = jest.fn(() => Promise.resolve({ reached: 14 }));
    const { service, withPower, recorded, client } = setup({ blockPeer });
    const until = new Date('2030-01-01T00:00:00Z');

    const answer = await service.block(
      'realm-1',
      'node-1',
      { reason: 'lost in transit', notAfter: until },
      ACTOR,
    );

    // Connected first, before the power is lent, then blocked under it.
    expect(client.connectPeer).toHaveBeenCalledWith('anchordb', 10_000);
    expect(client.connectPeer.mock.invocationCallOrder[0]).toBeLessThan(
      withPower.mock.invocationCallOrder[0],
    );
    expect(withPower).toHaveBeenCalledWith(
      'realm-1',
      'block',
      expect.any(Function),
    );
    expect(blockPeer).toHaveBeenCalledWith(
      'anchordb',
      {
        reason: 'lost in transit',
        notAfterUnixNanos: BigInt(until.getTime()) * 1_000_000n,
      },
      60_000,
    );
    expect(answer).toEqual({
      nodeId: 'node-1',
      anchorId: 'anchordb',
      reason: 'lost in transit',
      until: '2030-01-01T00:00:00.000Z',
      reached: 14,
    });
    expect(recorded).toEqual([
      {
        actor: ACTOR,
        realmId: 'realm-1',
        nodeId: 'node-1',
        action: 'blocked',
        outcome: 'done',
        details: {
          reason: 'lost in transit',
          notAfter: '2030-01-01T00:00:00.000Z',
          reached: 14,
        },
      },
    ]);
  });

  it('blocks until unblocked when no end is given', async () => {
    const blockPeer = jest.fn(() => Promise.resolve({ reached: 3 }));
    const { service } = setup({ blockPeer });

    await service.block(
      'realm-1',
      'node-1',
      { reason: 'x', notAfter: null },
      ACTOR,
    );

    expect(blockPeer).toHaveBeenCalledWith(
      'anchordb',
      { reason: 'x', notAfterUnixNanos: 0n },
      60_000,
    );
  });

  it('records a refusal in anchor’s words, and answers 409 with them', async () => {
    const words = 'nothing here has proved which realm db is in';
    const blockPeer = jest.fn(() =>
      Promise.reject(
        refusal(status.PERMISSION_DENIED, words, Reason.REASON_BLOCK_REFUSED),
      ),
    );
    const { service, recorded } = setup({ blockPeer });

    await expect(
      service.block(
        'realm-1',
        'node-1',
        { reason: 'x', notAfter: null },
        ACTOR,
      ),
    ).rejects.toThrow(ConflictException);
    expect(recorded).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        message: words,
        action: 'blocked',
      }),
    ]);
  });

  it('records a failure when the admin node is not running', async () => {
    const { service, recorded } = setup({}, { running: false });

    await expect(service.unblock('realm-1', 'node-1', ACTOR)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(recorded).toEqual([
      expect.objectContaining({ action: 'unblocked', outcome: 'failed' }),
    ]);
  });

  it('unblocks, and records how far it reached', async () => {
    const unblockPeer = jest.fn(() => Promise.resolve({ reached: 9 }));
    const { service, recorded } = setup({ unblockPeer });

    expect(await service.unblock('realm-1', 'node-1', ACTOR)).toEqual({
      nodeId: 'node-1',
      reached: 9,
    });
    expect(recorded[0]).toEqual(
      expect.objectContaining({
        action: 'unblocked',
        outcome: 'done',
        details: { reached: 9 },
      }),
    );
  });

  it('lists the blocks in force, matched to nodes, and those of anchors it does not know', async () => {
    const listBlocks = jest.fn(() =>
      Promise.resolve({
        blocks: [
          {
            peer: 'anchordb',
            issuer: 'anchoradmin',
            sinceUnixNanos: 1_700_000_000_000_000_000n,
            notAfterUnixNanos: 0n,
            reason: 'lost',
          },
          {
            peer: 'anchorstranger',
            issuer: 'anchorcli',
            sinceUnixNanos: 1_700_000_000_000_000_000n,
            notAfterUnixNanos: 1_800_000_000_000_000_000n,
            reason: 'from the CLI',
          },
        ],
      }),
    );
    const { service } = setup({ listBlocks });

    expect(await service.blocks('realm-1')).toEqual([
      {
        anchorId: 'anchordb',
        nodeId: 'node-1',
        nodeName: 'db',
        issuer: 'anchoradmin',
        since: '2023-11-14T22:13:20.000Z',
        until: null,
        reason: 'lost',
      },
      {
        anchorId: 'anchorstranger',
        nodeId: null,
        nodeName: null,
        issuer: 'anchorcli',
        since: '2023-11-14T22:13:20.000Z',
        until: '2027-01-15T08:00:00.000Z',
        reason: 'from the CLI',
      },
    ]);
  });

  it('says why when the admin node is not running to list blocks', async () => {
    const { service } = setup({}, { running: false });

    await expect(service.blocks('realm-1')).rejects.toThrow(
      /the admin node's anchor did not start/,
    );
  });

  it('says an archived realm is archived, not that its admin node will be up soon', async () => {
    const { service } = setup({}, { running: false, realmStatus: 'archived' });

    await expect(service.blocks('realm-1')).rejects.toThrow(
      new ConflictException('Realm is archived'),
    );
  });

  it('moves a node through the admin node holding taint, and keeps the move, never the names in the record', async () => {
    const setPeerTaints = jest.fn(() => Promise.resolve({ gen: 4n }));
    const { service, withPower, recorded, recordTaintMove } = setup({
      setPeerTaints,
    });

    const answer = await service.moveTaints(
      'realm-1',
      'node-1',
      ['finance'],
      ACTOR,
    );

    expect(withPower).toHaveBeenCalledWith(
      'realm-1',
      'taint',
      expect.any(Function),
    );
    expect(setPeerTaints).toHaveBeenCalledWith('anchordb', ['finance'], 30_000);
    expect(recordTaintMove).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'node-1' }),
      { gen: 4n, taints: ['finance'], by: 'sub-1' },
    );
    expect(answer).toEqual({
      nodeId: 'node-1',
      commissioned: [],
      moved: {
        taints: ['finance'],
        gen: '4',
        at: '2030-01-01T00:00:00.000Z',
        by: 'sub-1',
      },
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        action: 'taints-moved',
        outcome: 'done',
        details: { count: 1, gen: '4' },
      }),
    ]);
    expect(JSON.stringify(recorded)).not.toContain('finance');
  });

  it('keeps nothing when anchor refuses a move, and records the refusal', async () => {
    const words = 'db is at generation 5, past the grant at 4';
    const setPeerTaints = jest.fn(() =>
      Promise.reject(
        refusal(status.FAILED_PRECONDITION, words, Reason.REASON_ORDER_REFUSED),
      ),
    );
    const { service, recorded, recordTaintMove } = setup({ setPeerTaints });

    await expect(
      service.moveTaints('realm-1', 'node-1', [], ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(recordTaintMove).not.toHaveBeenCalled();
    expect(recorded).toEqual([
      expect.objectContaining({
        action: 'taints-moved',
        outcome: 'refused',
        message: words,
        details: { count: 0 },
      }),
    ]);
  });

  it('neither moves nor rearranges a revoked node, and sends nothing', async () => {
    const setPeerTaints = jest.fn();
    const setPeerSubnets = jest.fn();
    const { service, withPower, recorded } = setup(
      { setPeerTaints, setPeerSubnets },
      { status: 'revoked' },
    );

    await expect(
      service.moveTaints('realm-1', 'node-1', [], ACTOR),
    ).rejects.toThrow(/db is revoked and cannot be moved\. Block it/);
    await expect(
      service.setSubnets('realm-1', 'node-1', [], ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(withPower).not.toHaveBeenCalled();
    // Refusals, on the record like any other (AU-2).
    expect(recorded).toEqual([
      expect.objectContaining({ action: 'taints-moved', outcome: 'refused' }),
      expect.objectContaining({ action: 'subnets-set', outcome: 'refused' }),
    ]);
  });

  it('issues no control credential for an archived realm, and records the refusal', async () => {
    const { service, recorded } = setup(
      {},
      { consoleActs: false, realmStatus: 'archived' },
    );

    await expect(
      service.issueCredential('realm-1', { powers: ['block'] }, ACTOR, [
        GuardianRole.Admin,
      ]),
    ).rejects.toThrow(/archived/);
    expect(recorded).toEqual([
      expect.objectContaining({
        action: 'credential-issued',
        outcome: 'refused',
      }),
    ]);
  });

  it('reads what a node serves, and whose list it is', async () => {
    const readPeerSubnets = jest
      .fn()
      .mockResolvedValueOnce({
        subnets: {
          entries: ['lan0'],
          by: 'anchoradmin',
          atUnixNanos: 1_700_000_000_000_000_000n,
          withheld: [],
          offered: ['192.168.77.0/24'],
        },
      })
      .mockResolvedValueOnce({
        subnets: {
          entries: ['eth1'],
          by: '',
          atUnixNanos: 0n,
          withheld: ['eth1'],
          offered: [],
        },
      })
      .mockResolvedValueOnce({
        subnets: {
          entries: ['*'],
          by: 'anchorcli',
          atUnixNanos: 1_700_000_000_000_000_000n,
          withheld: [],
          offered: [],
        },
      });
    const { service, withPower } = setup({ readPeerSubnets });

    expect(await service.subnets('realm-1', 'node-1')).toEqual({
      nodeId: 'node-1',
      entries: ['lan0'],
      source: 'console',
      by: 'anchoradmin',
      at: '2023-11-14T22:13:20.000Z',
      withheld: [],
      offered: ['192.168.77.0/24'],
    });
    expect(withPower).toHaveBeenCalledWith(
      'realm-1',
      'subnets',
      expect.any(Function),
    );
    expect(readPeerSubnets).toHaveBeenCalledWith('anchordb', 30_000);
    expect(await service.subnets('realm-1', 'node-1')).toEqual(
      expect.objectContaining({ source: 'machine', by: null, at: null }),
    );
    expect(await service.subnets('realm-1', 'node-1')).toEqual(
      expect.objectContaining({ source: 'cli', by: 'anchorcli' }),
    );
  });

  it('sets what a node serves, and records the list and what came of it', async () => {
    const setPeerSubnets = jest.fn(() =>
      Promise.resolve({
        subnets: {
          entries: ['lan0'],
          by: 'anchoradmin',
          atUnixNanos: 1_700_000_000_000_000_000n,
          withheld: [],
          offered: ['192.168.77.0/24'],
        },
      }),
    );
    const { service, recorded } = setup({ setPeerSubnets });

    expect(
      await service.setSubnets('realm-1', 'node-1', ['lan0'], ACTOR),
    ).toEqual(
      expect.objectContaining({
        entries: ['lan0'],
        source: 'console',
        offered: ['192.168.77.0/24'],
      }),
    );
    expect(setPeerSubnets).toHaveBeenCalledWith('anchordb', ['lan0'], 30_000);
    expect(recorded).toEqual([
      expect.objectContaining({
        action: 'subnets-set',
        outcome: 'done',
        details: {
          subnets: ['lan0'],
          offered: ['192.168.77.0/24'],
          withheld: [],
        },
      }),
    ]);
  });

  it('answers 400 with anchor’s words for a list it will not take', async () => {
    const words =
      'setting subnets: entry "8.8.8.0/24" is not a private network';
    const setPeerSubnets = jest.fn(() =>
      Promise.reject(
        Object.assign(new Error(words), {
          code: status.INVALID_ARGUMENT,
          details: words,
          metadata: new Metadata(),
        }),
      ),
    );
    const { service, recorded } = setup({ setPeerSubnets });

    await expect(
      service.setSubnets('realm-1', 'node-1', ['8.8.8.0/24'], ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(recorded).toEqual([
      expect.objectContaining({ outcome: 'refused', message: words }),
    ]);
  });

  it('records which networks were served and how many compartments each was bound to, never which', async () => {
    const setPeerSubnets = jest.fn(() =>
      Promise.resolve({
        subnets: {
          entries: ['lan0@finance+ops', 'lan1'],
          by: 'anchoradmin',
          atUnixNanos: 1_700_000_000_000_000_000n,
          withheld: ['lan1'],
          offered: ['lan0@finance+ops'],
        },
      }),
    );
    const { service, recorded } = setup({ setPeerSubnets });

    await service.setSubnets(
      'realm-1',
      'node-1',
      ['lan0@finance+ops', 'lan1'],
      ACTOR,
    );

    expect(recorded[0].details).toEqual({
      subnets: ['lan0 (2 compartments)', 'lan1'],
      offered: ['lan0 (2 compartments)'],
      withheld: ['lan1'],
    });
    expect(JSON.stringify(recorded)).not.toMatch(/finance|ops/);
  });

  it('keeps a bound compartment out of anchor’s words too, when it refuses', async () => {
    const words =
      'setting subnets: entry "lan9@finance" names no interface here';
    const setPeerSubnets = jest.fn(() =>
      Promise.reject(
        Object.assign(new Error(words), {
          code: status.INVALID_ARGUMENT,
          details: words,
          metadata: new Metadata(),
        }),
      ),
    );
    const { service, recorded } = setup({ setPeerSubnets });

    await expect(
      service.setSubnets('realm-1', 'node-1', ['lan9@finance'], ACTOR),
    ).rejects.toThrow(BadRequestException);
    expect(JSON.stringify(recorded)).not.toContain('finance');
  });

  describe('control credentials, in CLI mode', () => {
    const ASK = { powers: ['block' as const], hours: 2 };
    const ADMIN = [GuardianRole.Admin, GuardianRole.Manager];
    const MANAGER = [GuardianRole.Manager];
    const decode = (manifest: string) =>
      JSON.parse(Buffer.from(manifest, 'base64').toString('utf8')) as Record<
        string,
        unknown
      >;

    it('mints an anchor in a compartment of its own and answers with its fixed-term conflux manifest', async () => {
      const { service, mintControlAnchor } = setup({}, { consoleActs: false });

      const issued = await service.issueCredential(
        'realm-1',
        ASK,
        ACTOR,
        ADMIN,
      );

      expect(issued.taint).toMatch(/^guardian-cli-[0-9a-f]{32}$/);
      expect(mintControlAnchor).toHaveBeenCalledWith(
        { id: 'realm-1', name: 'office', realmId: 'realm9', status: 'active' },
        { taint: issued.taint, powers: ['block'], days: 2 / 24 },
      );
      expect(issued).toEqual({
        realmId: 'realm-1',
        anchorId: 'anchoroperator',
        powers: ['block'],
        taint: issued.taint,
        notAfter: '2030-01-01T02:00:00.000Z',
        manifest: expect.any(String) as unknown,
      });
      // What conflux enrol installs: anchor's fields, relay off, and nothing to
      // renew with, so it runs to its expiry.
      expect(decode(issued.manifest)).toEqual({
        formatVersion: 1,
        kind: 'anchor',
        realm: 'realm9',
        genesis: 'ab'.repeat(32),
        identity: '07'.repeat(32),
        chain: 'Y2hhaW4=',
        notAfter: '2030-01-01T02:00:00.000Z',
        issuedAt: '2030-01-01T00:00:00.000Z',
        bootstrap: ['genesis-1:4700'],
        taints: [issued.taint],
        relay: false,
        useExit: false,
      });
    });

    it('records the anchor it minted, and nothing that would let anyone act as it', async () => {
      const { service, recorded } = setup({}, { consoleActs: false });

      const issued = await service.issueCredential(
        'realm-1',
        ASK,
        ACTOR,
        ADMIN,
      );

      expect(recorded).toEqual([
        {
          actor: ACTOR,
          realmId: 'realm-1',
          nodeId: null,
          action: 'credential-issued',
          outcome: 'done',
          details: {
            powers: ['block'],
            hours: 2,
            anchorId: 'anchoroperator',
            notAfter: '2030-01-01T02:00:00.000Z',
          },
        },
      ]);
      const kept = JSON.stringify(recorded);
      for (const secret of [
        'Y2hhaW4=',
        '07'.repeat(32),
        issued.taint,
        issued.manifest,
      ]) {
        expect(kept).not.toContain(secret);
      }
    });

    it('is an hour unless asked', async () => {
      const { service, mintControlAnchor } = setup({}, { consoleActs: false });

      await service.issueCredential(
        'realm-1',
        { powers: ['subnets'] },
        ACTOR,
        MANAGER,
      );

      expect(mintControlAnchor).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ powers: ['subnets'], days: 1 / 24 }),
      );
    });

    it('refuses while the console acts, and records the refusal', async () => {
      const { service, recorded, mintControlAnchor } = setup({});

      await expect(
        service.issueCredential('realm-1', ASK, ACTOR, ADMIN),
      ).rejects.toThrow(/Console control is enabled/);
      expect(mintControlAnchor).not.toHaveBeenCalled();
      expect(recorded).toEqual([
        expect.objectContaining({
          action: 'credential-issued',
          outcome: 'refused',
        }),
      ]);
    });

    it('holds block and taint to an admin, as the console does', async () => {
      const { service, recorded, mintControlAnchor } = setup(
        {},
        { consoleActs: false },
      );

      await expect(
        service.issueCredential(
          'realm-1',
          { powers: ['subnets', 'taint'] },
          ACTOR,
          MANAGER,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mintControlAnchor).not.toHaveBeenCalled();
      expect(recorded[0]).toEqual(
        expect.objectContaining({ outcome: 'refused' }),
      );
    });

    it('refuses a power the delegation withholds', async () => {
      const { service, mintControlAnchor } = setup(
        {},
        { consoleActs: false, grants: { block: false } },
      );

      await expect(
        service.issueCredential('realm-1', ASK, ACTOR, ADMIN),
      ).rejects.toThrow(/does not grant block/);
      expect(mintControlAnchor).not.toHaveBeenCalled();
    });

    it('lets an admin mint policy and data control credentials when delegated', async () => {
      const { service, mintControlAnchor } = setup({}, { consoleActs: false });

      const issued = await service.issueCredential(
        'realm-1',
        { powers: ['policy', 'data'], hours: 4 },
        ACTOR,
        ADMIN,
      );

      expect(issued.powers).toEqual(['policy', 'data']);
      expect(mintControlAnchor).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ powers: ['policy', 'data'], days: 4 / 24 }),
      );
    });

    it('holds policy and data to an admin, refusing managers with 403 and a clear list', async () => {
      const { service, recorded, mintControlAnchor } = setup(
        {},
        { consoleActs: false },
      );

      for (const [powers, expectedMessage] of [
        [['data'], 'Only an admin can grant the data power.'],
        [
          ['policy', 'data'],
          'Only an admin can grant the policy and data powers.',
        ],
        [
          ['block', 'taint', 'policy'],
          'Only an admin can grant the block, taint and policy powers.',
        ],
        [
          ['block', 'taint', 'policy', 'data'],
          'Only an admin can grant the block, taint, policy and data powers.',
        ],
      ] as const) {
        const err = await service
          .issueCredential('realm-1', { powers: [...powers] }, ACTOR, MANAGER)
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ForbiddenException);
        expect((err as Error).message).toBe(expectedMessage);
      }
      expect(mintControlAnchor).not.toHaveBeenCalled();
      expect(recorded).toHaveLength(4);
      for (const entry of recorded) {
        expect(entry).toEqual(expect.objectContaining({ outcome: 'refused' }));
      }
    });

    it('refuses policy or data when the delegation withholds them', async () => {
      const { service, mintControlAnchor } = setup(
        {},
        {
          consoleActs: false,
          grants: { block: false, policy: false, data: false },
        },
      );

      await expect(
        service.issueCredential(
          'realm-1',
          { powers: ['policy'] },
          ACTOR,
          ADMIN,
        ),
      ).rejects.toThrow("This guardian's delegation does not grant policy.");
      await expect(
        service.issueCredential(
          'realm-1',
          { powers: ['policy', 'data'] },
          ACTOR,
          ADMIN,
        ),
      ).rejects.toThrow(
        "This guardian's delegation does not grant policy or data.",
      );
      await expect(
        service.issueCredential(
          'realm-1',
          { powers: ['block', 'policy', 'data'] },
          ACTOR,
          ADMIN,
        ),
      ).rejects.toThrow(
        "This guardian's delegation does not grant block, policy or data.",
      );
      expect(mintControlAnchor).not.toHaveBeenCalled();
    });
  });
});

describe('RealmControlController permissions', () => {
  const perms = (method: keyof RealmControlController) =>
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      Object.getOwnPropertyDescriptor(RealmControlController.prototype, method)!
        .value as object,
    ) as string[];
  const allowRoles = (method: keyof RealmControlController) =>
    Reflect.getMetadata(
      ALLOW_ROLES_KEY,
      Object.getOwnPropertyDescriptor(RealmControlController.prototype, method)!
        .value as object,
    ) as GuardianRole[] | undefined;
  const humanOnly = (method: keyof RealmControlController) =>
    Reflect.getMetadata(
      HUMAN_ONLY_KEY,
      Object.getOwnPropertyDescriptor(RealmControlController.prototype, method)!
        .value as object,
    ) as boolean | undefined;

  it('lets users and auditors read the blocks, auditors and managers the control record, and only an admin block', () => {
    expect(perms('blocks')).toEqual([
      'node-control:read',
      'nodes:read',
      'telemetry:read',
    ]);
    expect(allowRoles('blocks')).toBeUndefined();
    expect(perms('controlEvents')).toEqual([
      'node-control:read',
      'audit-logs:read',
    ]);
    expect(perms('block')).toEqual(['node-control:write']);
    expect(perms('unblock')).toEqual(['node-control:write']);
  });

  it('keeps compartments an admin’s and networks served a manager’s', () => {
    expect(perms('compartments')).toEqual(['node-control:write']);
    expect(perms('realmCompartments')).toEqual(['node-control:write']);
    expect(perms('moveTaints')).toEqual(['node-control:write']);
    expect(perms('subnets')).toEqual(['nodes:write', 'node-control:write']);
    expect(perms('setSubnets')).toEqual(['nodes:write', 'node-control:write']);
  });

  it('opens control credentials to human managers, block and taint left to the service', () => {
    expect(perms('issueCredential')).toEqual(['nodes:write']);
    expect(humanOnly('issueCredential')).toBe(true);
  });
});
