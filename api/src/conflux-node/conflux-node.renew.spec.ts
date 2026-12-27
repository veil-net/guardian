import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  type HttpException,
  type INestApplication,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import type { AnchorClient } from '../anchor/anchor.client';
import { Capability } from '../anchor/gen/anchor/v1/credentials';
import { requestPipe } from '../common/dto';
import { sealedAt } from '../crypto/seal';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import { nodes, type RealmRow } from '../database/schema';
import type { RealmChainVerifier } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import { RenewNodeDto } from './conflux-node.dto';
import { ConfluxNodeMachineController } from './conflux-node.machine.controller';
import { ConfluxNodeService } from './conflux-node.service';

/**
 * What a machine presents, refused at the pipe unless it is an AnchorID as
 * anchor prints it: a refusal past it is recorded in the node's renewal
 * history, so nothing longer reaches that row.
 */
describe('RenewNodeDto', () => {
  it('takes an AnchorID only as anchor prints it', async () => {
    const id = `anchor${'a'.repeat(51)}q`;
    const problems = (anchorId: string) =>
      validate(plainToInstance(RenewNodeDto, { anchorId }));

    expect(await problems(id)).toEqual([]);
    for (const bad of [
      `anchor${'a'.repeat(54)}`,
      `${id}a`,
      `anchor${'a'.repeat(51)}b`,
      id.toUpperCase(),
      'anchornode',
    ]) {
      expect(await problems(bad)).not.toEqual([]);
    }
  });
});

/** An AnchorID as anchor prints it, which is all the route's pipe lets by. */
const ANCHOR = `anchor${'a'.repeat(51)}q`;

/** The node's secret sealed for its row, where a renewal opens it. */
const sealer = testSealer();
const NODE = {
  id: '6f1c2a5e-0000-4000-8000-000000000001',
  realmId: 'realm',
  name: 'gateway-1',
  anchorId: ANCHOR,
  status: 'active',
  renewalSecret: sealer.seal(
    Buffer.from('secret'),
    sealedAt(nodes.renewalSecret, ANCHOR),
  ),
  taints: null,
  observer: false,
  flows: true,
  defense: false,
  dataNode: false,
  notAfter: new Date(Date.now() + 86_400_000),
};
const REALM = {
  id: 'realm',
  name: 'office',
  status: 'active',
  parentRealmId: 'root',
  notAfter: new Date(Date.now() + 30 * 86_400_000),
  chain: Buffer.from('parent').toString('base64'),
};

/**
 * The service over a database that holds one node, or none (`node: null`),
 * and a signer that answers as told.
 *
 * `written` is what the guarded write finds still active: none when a revoke
 * committed while the chain was being signed.
 */
const setup = (
  written: { id: string }[],
  node: Record<string, unknown> | null = NODE,
  realm: Record<string, unknown> = REALM,
  sign: () => Promise<{ chain: Buffer }> = () =>
    Promise.resolve({ chain: Buffer.from('chain') }),
) => {
  const where = jest.fn(() => ({
    returning: jest.fn(() => Promise.resolve(written)),
  }));
  const sets: Record<string, unknown>[] = [];
  const set = (values: Record<string, unknown>) => {
    sets.push(values);
    return { where };
  };
  const recorded: Record<string, unknown>[] = [];
  const found = node ? [{ node, realm }] : [];
  const db = {
    select: () => ({
      from: () => ({
        // The renewal reads the node with its realm; the manifest, the node.
        innerJoin: () => ({
          where: () => ({ limit: () => Promise.resolve(found) }),
        }),
        where: () => ({ limit: () => Promise.resolve(node ? [node] : []) }),
      }),
    }),
    update: () => ({ set }),
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        recorded.push(row);
        return Promise.resolve();
      },
    }),
  };
  const anchor = { issueAnchorCred: jest.fn(sign) };
  // The real `resignable`, over a guardian realm that can re-sign.
  const realms = new RealmService(
    db as unknown as Database,
    {} as AnchorClient,
    {} as RealmChainVerifier,
    {} as SealService,
    {} as ConfigService,
  );
  jest.spyOn(realms, 'findActive').mockResolvedValue(realm as RealmRow);
  jest.spyOn(realms, 'rootSeed').mockReturnValue(Buffer.alloc(32));
  const root = jest
    .spyOn(realms, 'root')
    .mockResolvedValue({ pathLen: 1 } as RealmRow);
  const service = new ConfluxNodeService(
    db as unknown as Database,
    anchor as unknown as AnchorClient,
    realms,
    sealer,
    {
      getOrThrow: (key: string) =>
        key === 'guardian.idpConnectors' ? false : 90,
    } as unknown as ConfigService,
  );
  jest.spyOn(service, 'fleetPeers').mockResolvedValue({
    bootstrap: ['genesis-1:4700'],
    fallbackPeers: [`${ANCHOR}@tls://genesis-1:443`],
  });

  return {
    service,
    renew: () => service.renew(NODE.id, 'secret', NODE.anchorId, '10.0.0.9'),
    manifest: () => service.manifest(REALM.id, NODE.id),
    where,
    sets,
    recorded,
    anchor,
    root,
  };
};

// Compartments that will not unseal (a rotated key, a damaged row, another
// node's copied onto this one) have no safe stand-in: empty is the realm's
// default compartment, a wider set than the one the node was commissioned
// into.
const unreadable = {
  ...NODE,
  taints: sealer.seal(
    Buffer.from(JSON.stringify(['finance'])),
    sealedAt(nodes.taints, `anchor${'b'.repeat(51)}q`),
  ),
};

/**
 * A renewal racing a revoke. The chain is signed between reading the node and
 * writing it back, so a revoke can commit in between; the write is the one
 * that decides, and a node it no longer finds active is refused, with nothing
 * handed over.
 */
describe('ConfluxNodeService.renew, against a revoke', () => {
  it('hands the chain over while the node is still active', async () => {
    const { renew, recorded } = setup([{ id: NODE.id }]);

    await expect(renew()).resolves.toMatchObject({
      chain: Buffer.from('chain').toString('base64'),
    });
    expect(recorded).toEqual([expect.objectContaining({ outcome: 'renewed' })]);
  });

  it('reads the guardian realm only for a sub-realm, the one whose window it clamps', async () => {
    const genesis = setup([{ id: NODE.id }], NODE, {
      ...REALM,
      parentRealmId: null,
    });
    await expect(genesis.renew()).resolves.toMatchObject({});
    expect(genesis.root).not.toHaveBeenCalled();

    const member = setup([{ id: NODE.id }]);
    await expect(member.renew()).resolves.toMatchObject({});
    expect(member.root).toHaveBeenCalledTimes(1);
  });

  it('refuses, and records why, when a revoke committed while it signed', async () => {
    const { renew, where, recorded } = setup([]);

    await expect(renew()).rejects.toThrow(ForbiddenException);
    expect(where).toHaveBeenCalledTimes(1);
    expect(recorded).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        reason: 'node was revoked during renewal',
      }),
    ]);
  });

  it('hands no re-signed manifest over for a node a revoke reached while it signed', async () => {
    // Lapsed, so the manifest is re-signed first; the revoke commits in
    // between, and the guarded write finds nothing active.
    const { manifest, recorded } = setup([], {
      ...NODE,
      notAfter: new Date(Date.now() - 86_400_000),
    });

    await expect(manifest()).rejects.toThrow(ConflictException);
    expect(recorded).toEqual([]);
  });

  it('re-signs an expired manifest with runtime mode capabilities including CAPABILITY_DEFENSE when defense is true', async () => {
    const expired = {
      ...NODE,
      defense: true,
      dataNode: true,
      notAfter: new Date(Date.now() - 86_400_000),
    };
    const { service, manifest, anchor } = setup([expired], expired);
    jest
      .spyOn(
        service as unknown as { manifestFor: () => Promise<string> },
        'manifestFor',
      )
      .mockResolvedValue('manifest');

    await expect(manifest()).resolves.toBe('manifest');
    expect(anchor.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        caps: [
          Capability.CAPABILITY_PROTECT,
          Capability.CAPABILITY_DISCOVERY,
          Capability.CAPABILITY_DATA_NODE,
          Capability.CAPABILITY_DEFENSE,
        ],
      }),
    );
  });

  it('re-signs an expired manifest without CAPABILITY_DEFENSE when defense is false', async () => {
    const expired = {
      ...NODE,
      defense: false,
      dataNode: false,
      notAfter: new Date(Date.now() - 86_400_000),
    };
    const { service, manifest, anchor } = setup([expired], expired);
    jest
      .spyOn(
        service as unknown as { manifestFor: () => Promise<string> },
        'manifestFor',
      )
      .mockResolvedValue('manifest');

    await expect(manifest()).resolves.toBe('manifest');
    expect(anchor.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      }),
    );
  });

  it('includes CAPABILITY_DEFENSE on renew() only when node.defense is true', async () => {
    const envDefense = setup([{ id: NODE.id }], { ...NODE, defense: true });
    await envDefense.renew();
    expect(envDefense.anchor.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        caps: [
          Capability.CAPABILITY_PROTECT,
          Capability.CAPABILITY_DISCOVERY,
          Capability.CAPABILITY_DEFENSE,
        ],
      }),
    );

    const envPlain = setup([{ id: NODE.id }], { ...NODE, defense: false });
    await envPlain.renew();
    expect(envPlain.anchor.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      }),
    );
  });

  it('signs nothing, and records why, for a node whose compartments will not unseal', async () => {
    const { renew, anchor, recorded, where } = setup(
      [{ id: NODE.id }],
      unreadable,
    );

    await expect(renew()).rejects.toThrow(ForbiddenException);
    expect(anchor.issueAnchorCred).not.toHaveBeenCalled();
    expect(where).not.toHaveBeenCalled();
    expect(recorded).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        reason: 'node compartments could not be read',
      }),
    ]);
  });

  it('issues no manifest, re-signed or not, for a node whose compartments will not unseal', async () => {
    for (const notAfter of [
      new Date(Date.now() + 86_400_000),
      new Date(Date.now() - 86_400_000),
    ]) {
      const { manifest, anchor } = setup([{ id: NODE.id }], {
        ...unreadable,
        notAfter,
      });

      await expect(manifest()).rejects.toThrow(InternalServerErrorException);
      expect(anchor.issueAnchorCred).not.toHaveBeenCalled();
    }
  });
});

/**
 * The route as a node meets it, over HTTP, with the pipe every request goes
 * through (`requestPipe`).
 */
describe('POST /nodes/:id/credential', () => {
  const apps: INestApplication<App>[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  /** The route over a service set up as above. */
  const route = async (...fleet: Parameters<typeof setup>) => {
    const made = setup(...fleet);
    const moduleRef = await Test.createTestingModule({
      controllers: [ConfluxNodeMachineController],
      providers: [{ provide: ConfluxNodeService, useValue: made.service }],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    // As main.ts has it: one hop in front, and every body held to its DTO.
    app.set('trust proxy', 1);
    app.useGlobalPipes(requestPipe());
    await app.init();
    apps.push(app);

    const post = (
      options: {
        secret?: string;
        anchorId?: string;
        from?: string;
        body?: Record<string, unknown>;
        authorization?: string;
      } = {},
    ) =>
      supertest(app.getHttpServer())
        .post(`/nodes/${NODE.id}/credential`)
        .set('X-Forwarded-For', options.from ?? '203.0.113.7')
        .set(
          'Authorization',
          options.authorization ??
            `Bearer ${NODE.id}.${options.secret ?? 'secret'}`,
        )
        .send(
          options.body ?? {
            anchorId: options.anchorId ?? NODE.anchorId,
            taints: [],
          },
        );

    return { ...made, post };
  };

  it('renews a node whose credential lapsed months ago, from wherever it is now', async () => {
    const lapsed = {
      ...NODE,
      notAfter: new Date(Date.now() - 120 * 86_400_000),
      lastRenewedAt: new Date(Date.now() - 180 * 86_400_000),
    };
    const { post, sets, recorded } = await route([{ id: NODE.id }], lapsed);

    // A node back from a shelf, on one network today and another tomorrow:
    // nothing ties a node to an address, or to having asked in time.
    const first = await post({ from: '198.51.100.20' }).expect(200);
    await post({ from: '2001:db8:20::7' }).expect(200);

    const answer = first.body as {
      chain: string;
      notAfter: string;
      bootstrap: string[];
      fallbackPeers: string[];
    };
    expect(Object.keys(answer).sort()).toEqual([
      'bootstrap',
      'chain',
      'fallbackPeers',
      'notAfter',
    ]);
    expect(answer.chain).toBe(Buffer.from('chain').toString('base64'));
    expect(answer.notAfter).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
    expect(answer.bootstrap).toEqual(['genesis-1:4700']);
    expect(answer.fallbackPeers).toEqual([`${ANCHOR}@tls://genesis-1:443`]);
    expect(Date.parse(answer.notAfter)).toBeGreaterThan(Date.now());
    const written = sets[0];
    expect(written.chain).toBe(Buffer.from('chain').toString('base64'));
    expect(written.lastRenewedAt).toBeInstanceOf(Date);
    expect(recorded).toEqual([
      expect.objectContaining({
        outcome: 'renewed',
        sourceAddr: '198.51.100.20',
      }),
      expect.objectContaining({
        outcome: 'renewed',
        sourceAddr: '2001:db8:20::7',
      }),
    ]);
  });

  it('takes the body a node sends, the taints its credential grants among it, and acts on none of them', async () => {
    const { post, anchor } = await route([{ id: NODE.id }]);

    await post({
      body: { anchorId: NODE.anchorId, taints: ['finance', 'field'] },
    }).expect(200);
    // The renewed credential commits to the set the node was commissioned with
    // and carries its runtime mode capabilities, never cross-node control powers.
    expect(anchor.issueAnchorCred).toHaveBeenCalledWith(
      expect.objectContaining({
        taints: [],
        caps: [Capability.CAPABILITY_PROTECT, Capability.CAPABILITY_DISCOVERY],
      }),
    );
  });

  it('carries the time of the answer, which a node sets its clock check by, on a refusal as on a renewal', async () => {
    const { post } = await route([{ id: NODE.id }]);

    for (const answer of [
      await post().expect(200),
      await post({ secret: 'wrong' }).expect(403),
    ]) {
      const at = Date.parse(String(answer.headers.date));
      expect(Math.abs(Date.now() - at)).toBeLessThan(60_000);
    }
  });

  /**
   * **Every refusal is the one 403.** Which nodes exist, which were revoked,
   * and what the signer thought of a request are not things the holder of a
   * bearer learns from the answer: the status and the body are the same bytes
   * every time, and the reason is in the node's renewal record, for an
   * operator.
   */
  it('answers every refusal with the same status and the same bytes, and records why', async () => {
    const signer = (refusal: HttpException) => () => Promise.reject(refusal);
    const lapsedRealm = { ...REALM, notAfter: new Date(Date.now() - 1_000) };
    const active = [{ id: NODE.id }];
    const refusals: [
      string,
      Awaited<ReturnType<typeof route>>,
      Parameters<Awaited<ReturnType<typeof route>>['post']>[0],
      RegExp | null,
    ][] = [
      ['no such node', await route(active, null), {}, null],
      [
        'a wrong secret',
        await route(active),
        { secret: 'wrong' },
        /secret did not match/,
      ],
      [
        'another anchor',
        await route(active),
        { anchorId: `anchor${'c'.repeat(51)}q` },
        /names anchor/,
      ],
      [
        'a revoked node',
        await route(active, { ...NODE, status: 'revoked' }),
        {},
        /revoked/,
      ],
      [
        'an archived realm',
        await route(active, NODE, { ...REALM, status: 'archived' }),
        {},
        /archived/,
      ],
      [
        'compartments that will not unseal',
        await route(active, unreadable),
        {},
        /compartments/,
      ],
      [
        'a sub-realm whose delegation lapsed',
        await route(active, NODE, lapsedRealm),
        {},
        /delegation expired/,
      ],
      [
        'a signer that will not sign it (409)',
        await route(
          active,
          NODE,
          REALM,
          signer(new ConflictException('precondition')),
        ),
        {},
        /precondition/,
      ],
      [
        'a signer that calls it a bad request (400)',
        await route(
          active,
          NODE,
          REALM,
          signer(new BadRequestException('bad taints')),
        ),
        {},
        /bad taints/,
      ],
      [
        'a signer that forbids it (403)',
        await route(
          active,
          NODE,
          REALM,
          signer(new ForbiddenException('outside the directory')),
        ),
        {},
        /outside the directory/,
      ],
      [
        'a signer that finds nothing (404)',
        await route(
          active,
          NODE,
          REALM,
          signer(new NotFoundException('no such key')),
        ),
        {},
        /no such key/,
      ],
      [
        'a revoke that committed while it signed',
        await route([]),
        {},
        /revoked during renewal/,
      ],
    ];

    const answers = new Set<string>();
    for (const [what, made, request, reason] of refusals) {
      const answer = await made.post(request);

      expect([what, answer.status]).toEqual([what, 403]);
      answers.add(answer.text);
      // Recorded for a node that exists, with the reason no caller is told.
      expect([what, made.recorded.length]).toEqual([what, reason ? 1 : 0]);
      if (reason) {
        expect(made.recorded[0].outcome).toBe('refused');
        expect(made.recorded[0].reason).toMatch(reason);
        expect(answer.text).not.toMatch(reason);
      }
    }
    expect([...answers]).toEqual([
      JSON.stringify({
        message: 'Not renewable',
        error: 'Forbidden',
        statusCode: 403,
      }),
    ]);
  });

  it('answers a request that is not well formed with a 400, and reads no node for it', async () => {
    const { post, recorded, anchor } = await route([{ id: NODE.id }]);

    for (const malformed of [
      { authorization: 'Bearer no-dot-here' },
      { authorization: `Basic ${NODE.id}.secret` },
      // A bearer naming another node than the path.
      { authorization: 'Bearer 00000000-0000-4000-8000-000000000000.secret' },
      { body: {} },
      { body: { anchorId: 'anchornode' } },
      { body: { anchorId: NODE.anchorId, taints: 'finance' } },
      // A field the exchange does not name is refused, not dropped.
      { body: { anchorId: NODE.anchorId, taints: [], extra: true } },
    ]) {
      await post(malformed).expect(400);
    }
    expect(recorded).toEqual([]);
    expect(anchor.issueAnchorCred).not.toHaveBeenCalled();
  });

  it('answers a signer that is down as a failure, and records no refusal for it', async () => {
    const { post, recorded } = await route([{ id: NODE.id }], NODE, REALM, () =>
      Promise.reject(new ServiceUnavailableException('not reachable')),
    );

    await post().expect(503);
    expect(recorded).toEqual([]);
  });

  it('checks IdP realm settings and linked connectors in parallel and enforces posture over disabled connectors', async () => {
    const recorded: Record<string, unknown>[] = [];
    let selectCalls = 0;
    let bothStarted = false;
    let releaseSettings!: () => void;
    let releaseLinks!: () => void;
    const settingsGate = new Promise<void>((r) => (releaseSettings = r));
    const linksGate = new Promise<void>((r) => (releaseLinks = r));
    const db = {
      select: () => {
        const call = ++selectCalls;
        return {
          from: () => ({
            // 1: node + realm join; 3: idpIdentityLinks INNER JOIN idpConnectors
            innerJoin: () => ({
              where: () => {
                if (call === 1) {
                  return {
                    limit: () =>
                      Promise.resolve([{ node: NODE, realm: REALM }]),
                  };
                }
                bothStarted = selectCalls === 3;
                releaseSettings();
                return settingsGate.then(() => {
                  releaseLinks();
                  return [
                    {
                      failMode: 'fail-open-offline',
                      lastSyncStatus: 'ok',
                      enabled: false,
                      postureState: 'non_compliant',
                      userDisabled: false,
                    },
                  ];
                });
              },
            }),
            // 2: idpRealmSettings
            where: () => ({
              limit: () =>
                linksGate.then(() => [
                  {
                    credentialLifetimeHours: null,
                    requireCompliantPostureOnRenew: true,
                  },
                ]),
            }),
          }),
        };
      },
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const realms = new RealmService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      realms,
      sealer,
      {
        getOrThrow: (key: string) =>
          key === 'guardian.idpConnectors' ? true : 90,
      } as unknown as ConfigService,
    );

    await expect(
      service.renew(NODE.id, 'secret', NODE.anchorId, '10.0.0.9'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(selectCalls).toBe(3);
    expect(bothStarted).toBe(true);
    expect(recorded[0]).toMatchObject({
      outcome: 'refused',
      reason: 'linked IdP device posture is not compliant',
    });
  });

  it('enforces IdP posture and credentialLifetimeHours when manifest() re-signs an expired credential', async () => {
    const expiredNode = {
      ...NODE,
      notAfter: new Date(Date.now() - 60_000),
      address: '10.0.0.2',
      role: 'member',
      exports: false,
      chain: Buffer.from('old').toString('base64'),
    };
    const recorded: Record<string, unknown>[] = [];
    let postureState: 'non_compliant' | 'compliant' = 'non_compliant';
    let selectCall = 0;
    const db = {
      select: () => {
        const call = ++selectCall;
        return {
          from: () => ({
            innerJoin: () => ({
              where: () =>
                Promise.resolve([
                  {
                    failMode: 'fail-open-offline',
                    lastSyncStatus: 'ok',
                    enabled: true,
                    postureState,
                    userDisabled: false,
                  },
                ]),
            }),
            where: () => ({
              limit: () => {
                // Call 1 (and 4 on 2nd run) is findOne(nodes); call 2 (and 5) is idpRealmSettings
                if (call === 1 || call === 4) {
                  return Promise.resolve([expiredNode]);
                }
                return Promise.resolve([
                  {
                    credentialLifetimeHours: 24,
                    requireCompliantPostureOnRenew: true,
                  },
                ]);
              },
            }),
          }),
        };
      },
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({
            returning: () => Promise.resolve([{ ...expiredNode, ...values }]),
          }),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const issueAnchorCred = jest.fn(() =>
      Promise.resolve({ chain: Buffer.from('fresh-chain') }),
    );
    const realms = new RealmService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmChainVerifier,
      {} as SealService,
      {} as ConfigService,
    );
    jest.spyOn(realms, 'findActive').mockResolvedValue(REALM as RealmRow);
    jest.spyOn(realms, 'rootSeed').mockReturnValue(Buffer.alloc(32));
    jest.spyOn(realms, 'root').mockResolvedValue({ pathLen: 1 } as RealmRow);
    const service = new ConfluxNodeService(
      db as unknown as Database,
      { issueAnchorCred } as unknown as AnchorClient,
      realms,
      sealer,
      {
        getOrThrow: (key: string) => {
          if (key === 'guardian.idpConnectors') return true;
          if (key === 'guardian.nodeCredentialDays') return 90;
          if (key === 'guardian.apiUrl') return 'https://guardian.example';
          return 90;
        },
      } as unknown as ConfigService,
    );
    jest
      .spyOn(
        service as unknown as { manifestFor: () => Promise<string> },
        'manifestFor',
      )
      .mockResolvedValue('manifest-doc');

    // Non-compliant posture must be refused without calling anchor.issueAnchorCred
    await expect(service.manifest(REALM.id, NODE.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(issueAnchorCred).not.toHaveBeenCalled();
    expect(recorded[0]).toMatchObject({
      outcome: 'refused',
      reason: 'linked IdP device posture is not compliant',
    });

    // Compliant posture signs with credentialLifetimeHours (24h = 1 day), not 90 days
    postureState = 'compliant';
    await expect(service.manifest(REALM.id, NODE.id)).resolves.toBe(
      'manifest-doc',
    );
    expect(issueAnchorCred).toHaveBeenCalledTimes(1);
    const signedReq = (
      issueAnchorCred.mock.calls as unknown as Array<
        [{ notBeforeUnixNanos?: bigint; notAfterUnixNanos?: bigint }]
      >
    )[0][0];
    const windowHours =
      Number(
        (signedReq.notAfterUnixNanos ?? 0n) -
          (signedReq.notBeforeUnixNanos ?? 0n),
      ) /
      1e9 /
      3600;
    expect(windowHours).toBeCloseTo(24, 0);
  });
});
