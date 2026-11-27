import {
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { AnchorClient } from '../anchor/anchor.client';
import { sealedAt } from '../crypto/seal';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import { nodes, type RealmRow } from '../database/schema';
import type { RealmChainVerifier } from '../realm/realm.chain';
import { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import { RenewNodeDto } from './conflux-node.dto';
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

/**
 * A renewal racing a revoke. The chain is signed between reading the node and
 * writing it back, so a revoke can commit in between; the write is the one
 * that decides, and a node it no longer finds active is refused, with nothing
 * handed over.
 */
describe('ConfluxNodeService.renew, against a revoke', () => {
  /** The node's secret sealed for its row, where a renewal opens it. */
  const sealer = testSealer();
  const NODE = {
    id: '6f1c2a5e-0000-4000-8000-000000000001',
    realmId: 'realm',
    name: 'gateway-1',
    anchorId: 'anchornode',
    status: 'active',
    renewalSecret: sealer.seal(
      Buffer.from('secret'),
      sealedAt(nodes.renewalSecret, 'anchornode'),
    ),
    taints: null,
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

  const setup = (
    written: { id: string }[],
    node: Record<string, unknown> = NODE,
    realm: Record<string, unknown> = REALM,
  ) => {
    const where = jest.fn(() => ({
      returning: jest.fn(() => Promise.resolve(written)),
    }));
    const recorded: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          // The renewal reads the node with its realm; the manifest, the node.
          innerJoin: () => ({
            where: () => ({
              limit: () => Promise.resolve([{ node, realm }]),
            }),
          }),
          where: () => ({ limit: () => Promise.resolve([node]) }),
        }),
      }),
      update: () => ({ set: () => ({ where }) }),
      insert: () => ({
        values: (row: unknown) => {
          recorded.push(row);
          return Promise.resolve();
        },
      }),
    };
    const anchor = {
      issueAnchorCred: jest.fn(() =>
        Promise.resolve({ chain: Buffer.from('chain') }),
      ),
    };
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
      { getOrThrow: () => 90 } as unknown as ConfigService,
    );
    jest.spyOn(service, 'bootstrap').mockResolvedValue([]);

    return {
      renew: () => service.renew(NODE.id, 'secret', NODE.anchorId, '10.0.0.9'),
      manifest: () => service.manifest(REALM.id, NODE.id),
      where,
      recorded,
      anchor,
      root,
    };
  };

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

  // Compartments that will not unseal (a rotated key, a damaged row, another
  // node's copied onto this one) have no safe stand-in: empty is the realm's
  // default compartment, a wider set than the one the node was commissioned
  // into.
  const unreadable = {
    ...NODE,
    taints: sealer.seal(
      Buffer.from(JSON.stringify(['finance'])),
      sealedAt(nodes.taints, 'anchorother'),
    ),
  };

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
