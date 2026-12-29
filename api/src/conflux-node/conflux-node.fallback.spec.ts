import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { AnchorClient } from '../anchor/anchor.client';
import { requestPipe } from '../common/dto';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import { accountEvents, type NodeFallback } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import {
  CommissionNodeDto,
  toNodeView,
  UpdateNodeDto,
} from './conflux-node.dto';
import {
  DEFAULT_GENESIS_FALLBACK,
  deriveFallbackPeers,
  isFallbackPeer,
  isValidFallbackDomain,
  isValidFallbackPath,
  normalizeNodeFallback,
  sameNodeFallback,
} from './conflux-node.fallback';
import { ConfluxNodeService } from './conflux-node.service';

const ANCHOR = `anchor${'a'.repeat(51)}q`;

describe('stream-fallback helpers', () => {
  it('validates fallback peer URIs identically to conflux ValidateFallbackPeer', () => {
    for (const good of [
      `${ANCHOR}@tls://gen1.example.gov:443`,
      `${ANCHOR.toUpperCase()}@tls://203.0.113.10:8443`,
      `${ANCHOR}@tls://[2001:db8::1]:443`,
      `${ANCHOR}@https://gen1.example.gov/anchor`,
      `${ANCHOR}@https://gen1.example.gov:8443/v1/stream`,
      `${ANCHOR}@https://gen1.example.gov`,
      `${ANCHOR}@https://[2001:db8::1]:443/anchor`,
    ]) {
      expect(isFallbackPeer(good)).toBe(true);
    }

    for (const bad of [
      '',
      'tls://gen1.example.gov:443',
      `badid@tls://gen1.example.gov:443`,
      `${ANCHOR}@tls://gen1.example.gov`,
      `${ANCHOR}@tls://gen1.example.gov:443/anchor`,
      `${ANCHOR}@tls://gen1.example.gov:0`,
      `${ANCHOR}@tls://gen1.example.gov:0443`,
      `${ANCHOR}@tls://gen1.example.gov:65536`,
      `${ANCHOR}@http://gen1.example.gov/anchor`,
      `${ANCHOR}@https://gen1.example.gov/anchor?x=1`,
      `${ANCHOR}@https://gen1.example.gov/anchor#frag`,
      `${ANCHOR}@https://user@gen1.example.gov/anchor`,
      `${ANCHOR}@https://gen1.example.gov/a b`,
      `${ANCHOR}@https://gen1.example.gov/café`,
      `${ANCHOR}@tls://gen1.example.gov\x0b:443`,
      `${ANCHOR}@tls://host%zz:443`,
      `${ANCHOR}@tls://host]bad:443`,
      `${ANCHOR}@tls://[2001:db8::1%eth0]:443`,
      `${ANCHOR}@tls://a:443,${ANCHOR}@tls://b:443`,
      `${ANCHOR}@https://2001:db8::1:443/anchor`,
    ]) {
      expect(isFallbackPeer(bad)).toBe(false);
    }
  });

  it('validates ACME domains and HTTPS paths', () => {
    expect(isValidFallbackDomain('gen1.example.gov')).toBe(true);
    for (const bad of [
      '',
      'localhost',
      '203.0.113.10',
      '2001:db8::1',
      '-bad.example.gov',
      'bad..example.gov',
      'bad.example.gov:443',
    ]) {
      expect(isValidFallbackDomain(bad)).toBe(false);
    }

    expect(isValidFallbackPath('/anchor')).toBe(true);
    expect(isValidFallbackPath('/v1/stream')).toBe(true);
    for (const bad of [
      '',
      '/',
      'anchor',
      '/a?b',
      '/a#b',
      '/a b',
      '/a,b',
      '/café',
      '/a\u0080b',
    ]) {
      expect(isValidFallbackPath(bad)).toBe(false);
    }
  });

  it('normalises valid fallback settings and rejects invalid combinations', () => {
    expect(normalizeNodeFallback({ carriers: 'both' })).toEqual({
      value: DEFAULT_GENESIS_FALLBACK,
    });
    expect(
      normalizeNodeFallback({
        carriers: 'https',
        listenPort: 443,
        tls: 'acme',
        domain: 'gen1.example.gov',
        path: '/stream',
      }),
    ).toEqual({
      value: {
        carriers: 'https',
        listenPort: 443,
        tls: 'acme',
        domain: 'gen1.example.gov',
        path: '/stream',
      },
    });
    // ACME requires domain and port 443 when active.
    expect(
      'error' in
        normalizeNodeFallback({
          carriers: 'both',
          listenPort: 443,
          tls: 'acme',
          path: '/anchor',
        }),
    ).toBe(true);
    expect(
      'error' in
        normalizeNodeFallback({
          carriers: 'both',
          listenPort: 8443,
          tls: 'acme',
          domain: 'gen1.example.gov',
          path: '/anchor',
        }),
    ).toBe(true);
    // Self-signed forbids domain.
    expect(
      'error' in
        normalizeNodeFallback({
          carriers: 'both',
          listenPort: 443,
          tls: 'self-signed',
          domain: 'gen1.example.gov',
          path: '/anchor',
        }),
    ).toBe(true);
  });

  it('derives fallbackPeers for active genesis nodes', () => {
    expect(
      deriveFallbackPeers({
        anchorId: ANCHOR,
        publicAddr: '203.0.113.10:4700',
        fallback: DEFAULT_GENESIS_FALLBACK,
      }),
    ).toEqual([
      `${ANCHOR}@tls://203.0.113.10:443`,
      `${ANCHOR}@https://203.0.113.10/anchor`,
    ]);

    expect(
      deriveFallbackPeers({
        anchorId: ANCHOR,
        publicAddr: '203.0.113.10:4700',
        fallback: {
          carriers: 'https',
          listenPort: 443,
          tls: 'acme',
          domain: 'gen1.example.gov',
          path: '/v1/anchor',
        },
      }),
    ).toEqual([`${ANCHOR}@https://gen1.example.gov/v1/anchor`]);

    expect(
      deriveFallbackPeers({
        anchorId: ANCHOR,
        publicAddr: '203.0.113.10:4700',
        fallback: {
          carriers: 'both',
          listenPort: 8443,
          tls: 'self-signed',
          path: '/anchor',
        },
      }),
    ).toEqual([
      `${ANCHOR}@tls://203.0.113.10:8443`,
      `${ANCHOR}@https://203.0.113.10:8443/anchor`,
    ]);

    expect(
      deriveFallbackPeers({
        anchorId: ANCHOR,
        publicAddr: '203.0.113.10:4700',
        fallback: { ...DEFAULT_GENESIS_FALLBACK, carriers: 'none' },
      }),
    ).toEqual([]);

    expect(
      sameNodeFallback(DEFAULT_GENESIS_FALLBACK, {
        ...DEFAULT_GENESIS_FALLBACK,
      }),
    ).toBe(true);
    expect(
      sameNodeFallback(DEFAULT_GENESIS_FALLBACK, {
        ...DEFAULT_GENESIS_FALLBACK,
        listenPort: 8443,
      }),
    ).toBe(false);
  });
});

describe('node fallback DTOs and PATCH updates', () => {
  const GENESIS_NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm-root',
    name: 'genesis-1',
    anchorId: ANCHOR,
    role: 'genesis',
    publicAddr: 'gen1.example.gov:4700',
    address: null,
    gateway: false,
    exit: false,
    observer: false,
    fallback: DEFAULT_GENESIS_FALLBACK,
    status: 'active',
    ownerSubject: 'sub-mgr',
    ownerUsername: 'mo',
  };
  const ACTOR = { subject: 'sub-mgr', username: 'mo', sourceAddr: '10.0.0.9' };

  const setup = (node: Record<string, unknown> | null = GENESIS_NODE) => {
    const written: Record<string, unknown>[] = [];
    const recorded: Record<string, unknown>[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: () => Promise.resolve(node ? [node] : []),
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ ...node, ...values }]),
            }),
          };
        },
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const db = {
      transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    return { service, written, recorded };
  };

  it('requires all four core fields on PATCH UpdateNodeDto.fallback', async () => {
    expect(
      await validate(
        plainToInstance(UpdateNodeDto, { fallback: { carriers: 'tls' } }),
      ),
    ).not.toEqual([]);

    expect(
      await validate(
        plainToInstance(UpdateNodeDto, {
          fallback: {
            carriers: 'tls',
            listenPort: 8443,
            tls: 'self-signed',
            path: '/anchor',
          },
        }),
      ),
    ).toEqual([]);

    expect(
      await validate(
        plainToInstance(CommissionNodeDto, {
          name: 'genesis-1',
          publicAddr: 'gen1.example.gov:4700',
          fallback: { carriers: 'none' },
        }),
      ),
    ).toEqual([]);
  });

  it('updates an active genesis node fallback and records fallback-changed', async () => {
    const { service, written, recorded } = setup();
    const next: NodeFallback = {
      carriers: 'https',
      listenPort: 443,
      tls: 'acme',
      domain: 'gen1.example.gov',
      path: '/stream',
    };

    const updated = await service.updateNode(
      'realm-root',
      GENESIS_NODE.id,
      { fallback: next },
      ACTOR,
    );

    expect(written).toEqual([{ fallback: next }]);
    expect(recorded).toEqual([
      {
        actorSubject: 'sub-mgr',
        actorUsername: 'mo',
        realmId: 'realm-root',
        nodeId: GENESIS_NODE.id,
        action: 'fallback-changed',
        outcome: 'done',
        details: { from: DEFAULT_GENESIS_FALLBACK, to: next },
        sourceAddr: '10.0.0.9',
      },
    ]);
    expect(updated.fallback).toEqual(next);
  });

  it('is a no-op when fallback matches what is already stored', async () => {
    const { service, written, recorded } = setup();
    await service.updateNode(
      'realm-root',
      GENESIS_NODE.id,
      { fallback: { ...DEFAULT_GENESIS_FALLBACK } },
      ACTOR,
    );
    expect(written).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it('refuses member nodes, revoked nodes, missing nodes, and invalid fallback', async () => {
    await expect(
      setup({
        ...GENESIS_NODE,
        role: 'member',
        fallback: null,
      }).service.updateNode(
        'realm-root',
        GENESIS_NODE.id,
        { fallback: DEFAULT_GENESIS_FALLBACK },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      setup({ ...GENESIS_NODE, status: 'revoked' }).service.updateNode(
        'realm-root',
        GENESIS_NODE.id,
        { fallback: DEFAULT_GENESIS_FALLBACK },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      setup(null).service.updateNode(
        'realm-root',
        GENESIS_NODE.id,
        { fallback: DEFAULT_GENESIS_FALLBACK },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      setup().service.updateNode(
        'realm-root',
        GENESIS_NODE.id,
        {
          fallback: {
            carriers: 'both',
            listenPort: 8443,
            tls: 'acme',
            domain: 'gen1.example.gov',
            path: '/anchor',
          },
        },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exposes gateway, exit, and fallback on NodeView', () => {
    const at = new Date('2030-01-01T00:00:00Z');
    const view = toNodeView(
      {
        ...GENESIS_NODE,
        dataNode: false,
        defense: false,
        dataZone: null,
        dataS3Endpoint: null,
        dataMaxSize: null,
        dataS3AccessKeyId: null,
        description: '',
        exports: true,
        flows: true,
        issuedBy: 'sub-mgr',
        issuedAt: at,
        notAfter: at,
        revokedBy: null,
        revokedAt: null,
        lastRenewedAt: null,
      },
      null,
    );
    expect(view.gateway).toBe(false);
    expect(view.exit).toBe(false);
    expect(view.fallback).toEqual(DEFAULT_GENESIS_FALLBACK);
  });

  it('rejects explicit null and unknown nested fields through requestPipe', async () => {
    const pipe = requestPipe();
    for (const bad of [
      { fallback: null },
      { owner: null },
      { fallback: [] },
      {
        fallback: {
          carriers: 'tls',
          listenPort: 443,
          tls: 'self-signed',
          path: '/anchor',
          extra: true,
        },
      },
    ]) {
      await expect(
        pipe.transform(bad, { type: 'body', metatype: UpdateNodeDto }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    await expect(
      pipe.transform(
        { name: 'member-1', fallback: null },
        { type: 'body', metatype: CommissionNodeDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Trimming whitespace-only domain clears it when switching to self-signed.
    const cleaned = (await pipe.transform(
      {
        fallback: {
          carriers: 'tls',
          listenPort: 8443,
          tls: 'self-signed',
          domain: '   ',
          path: '/anchor',
        },
      },
      { type: 'body', metatype: UpdateNodeDto },
    )) as UpdateNodeDto;
    expect(cleaned.fallback?.domain).toBe('');
    expect(normalizeNodeFallback(cleaned.fallback!)).toEqual({
      value: {
        carriers: 'tls',
        listenPort: 8443,
        tls: 'self-signed',
        path: '/anchor',
      },
    });
  });

  it('applies combined owner and fallback updates atomically in updateNode', async () => {
    const written: Record<string, unknown>[] = [];
    const recorded: Record<string, unknown>[] = [];
    const tx = {
      execute: () => Promise.resolve({ rows: [] }),
      select: () => ({
        from: (table: unknown) => ({
          where: () =>
            table === accountEvents
              ? Object.assign(Promise.resolve([]), {
                  limit: () => Promise.resolve([]),
                })
              : {
                  limit: () => ({
                    for: () => Promise.resolve([GENESIS_NODE]),
                  }),
                },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          return {
            where: () => ({
              returning: () =>
                Promise.resolve([{ ...GENESIS_NODE, ...values }]),
            }),
          };
        },
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const service = new ConfluxNodeService(
      {
        transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      } as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

    const nextFallback: NodeFallback = {
      carriers: 'tls',
      listenPort: 8443,
      tls: 'self-signed',
      path: '/anchor',
    };
    const updated = await service.updateNode(
      'realm-root',
      GENESIS_NODE.id,
      {
        owner: { subject: 'sub-ops', username: 'ops' },
        fallback: nextFallback,
      },
      ACTOR,
    );

    expect(written).toEqual([
      {
        ownerSubject: 'sub-ops',
        ownerUsername: 'ops',
        fallback: nextFallback,
      },
    ]);
    expect(recorded.map((r) => r.action)).toEqual([
      'owner-changed',
      'fallback-changed',
    ]);
    expect(updated.fallback).toEqual(nextFallback);
  });

  it('reads the issuer’s lists from the guardian row when none are passed, with no genesis node of its own', async () => {
    const issuerPeer = `${ANCHOR}@tls://genesis.issuer.example:443`;
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: () => Promise.resolve([]) }),
          limit: () =>
            Promise.resolve([
              {
                genesis: 'ab'.repeat(32),
                bootstrap: ['genesis.issuer.example:4747', 'not a peer'],
                fallbackPeers: [issuerPeer, 'not-a-valid-peer'],
              },
            ]),
        }),
      }),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

    expect(await service.fleetPeers()).toEqual({
      bootstrap: ['genesis.issuer.example:4747'],
      fallbackPeers: [issuerPeer],
      genesis: 'ab'.repeat(32),
    });
  });

  it('merges own genesis fallback peers before valid upstream peers and drops bad entries', async () => {
    const other = `anchor${'b'.repeat(51)}q`;
    const ownRows = [
      {
        anchorId: ANCHOR,
        publicAddr: 'gen1.example.gov:4700',
        fallback: DEFAULT_GENESIS_FALLBACK,
      },
      {
        anchorId: other,
        publicAddr: 'gen2.example.gov:4700',
        fallback: { ...DEFAULT_GENESIS_FALLBACK, carriers: 'none' },
      },
    ];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => Promise.resolve(ownRows),
          }),
          limit: () => Promise.resolve([{ fallbackPeers: [] }]),
        }),
      }),
    };
    const service = new ConfluxNodeService(
      db as unknown as Database,
      {} as AnchorClient,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );

    const upstream = [
      `${ANCHOR}@tls://gen1.example.gov:443`, // duplicate of own
      `${other}@https://upstream.example.com/anchor`, // valid upstream
      'not-a-valid-peer', // dropped
      `${other}@tls://bad.example.com:0443`, // dropped (leading zero)
    ];

    expect((await service.genesisPeers()).fallbackPeers).toEqual([
      `${ANCHOR}@tls://gen1.example.gov:443`,
      `${ANCHOR}@https://gen1.example.gov/anchor`,
    ]);
    expect(
      (
        await service.fleetPeers({
          bootstrap: [],
          fallbackPeers: upstream,
        })
      ).fallbackPeers,
    ).toEqual([
      `${ANCHOR}@tls://gen1.example.gov:443`,
      `${ANCHOR}@https://gen1.example.gov/anchor`,
      `${other}@https://upstream.example.com/anchor`,
    ]);
  });
});
