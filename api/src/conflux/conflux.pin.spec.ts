import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { status } from '@grpc/grpc-js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AnchorClient } from '../anchor/anchor.client';
import { loadAnchorConfig, type AnchorConfig } from '../anchor/anchor.config';
import { AnchorDaemon } from '../anchor/anchor.daemon';
import { mapGrpcError } from '../anchor/anchor.errors';
import { Reason } from '../anchor/gen/anchor/v1/common';
import { RealmChainVerifier } from '../realm/realm.chain';
import type { RealmService } from '../realm/realm.service';
import { refusal } from '../testing/anchord.errors';
import { givenCredential, PINNED_ANCHORD, ROOT } from '../testing/credential';
import { ConfluxPin, PinRefused, realmIdOf, type Tree } from './conflux.pin';

const CI_TREE = join(ROOT, 'ci', 'tree');

describe('realmIdOf', () => {
  it('is the realm id the CI tree’s genesis was pinned to', () => {
    // genesis.pin is what CI compiles into its pair, written by anchor's own
    // Makefile from the same key: an answer this derivation did not produce.
    expect(
      realmIdOf(readFileSync(join(CI_TREE, 'genesis.pub'), 'utf8').trim()),
    ).toBe(readFileSync(join(CI_TREE, 'genesis.pin'), 'utf8').trim());
  });

  it('refuses a key no suite has', () => {
    expect(() => realmIdOf('00'.repeat(32))).toThrow(/32-byte genesis key/);
  });
});

/**
 * The proof against the real, CI-pinned anchord in `bin/`, beneath the guardian
 * realm of the given credential: what a boot and a trial ask of a release.
 */
describe('ConfluxPin against a real anchord', () => {
  const given = givenCredential();
  let runtimeDir: string;
  let daemon: AnchorDaemon;
  let client: AnchorClient;
  let pin: ConfluxPin;

  const tree: Tree = {
    genesis: given.credential.genesis,
    chain: given.chain,
    rootSeed: given.key,
  };

  beforeAll(async () => {
    runtimeDir = mkdtempSync(join(tmpdir(), 'guardian-pin-'));
    const config: AnchorConfig = {
      ...loadAnchorConfig({}),
      binary: PINNED_ANCHORD,
      runtimeDir,
      credentialsDir: join(runtimeDir, 'creds'),
      socketPath: join(runtimeDir, 'd.sock'),
      tokenFile: join(runtimeDir, 'token'),
      pidFile: join(runtimeDir, 'anchord.pid'),
    };
    daemon = new AnchorDaemon(config);
    client = new AnchorClient(daemon, config);
    await client.ready();
    pin = new ConfluxPin(
      client,
      new RealmChainVerifier(client),
      {} as RealmService,
      new ConfigService({}),
    );
  });

  afterAll(async () => {
    await daemon?.onApplicationShutdown();
    if (runtimeDir) rmSync(runtimeDir, { recursive: true, force: true });
  });

  it('derives the realm id anchord gives a root it draws', async () => {
    const root = await client.generateRealmRoot();

    expect(realmIdOf(root.publicKey.toString('hex'))).toBe(root.realmId);
  });

  it('proves the anchord pinned to the genesis this guardian’s realm descends from', async () => {
    const proven = await pin.prove(tree, 'a'.repeat(64));

    expect(proven).toBe(realmIdOf(given.credential.genesis));
    expect(pin.pinOf('a'.repeat(64))).toBe(proven);
    expect(pin.pinOf('b'.repeat(64))).toBeNull();
  });

  it('logs no fault for the refusal it asks for, at every boot and trial', async () => {
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    try {
      await pin.prove(tree, 'a'.repeat(64));

      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it('refuses it for a realm under another genesis, naming both', async () => {
    const other = await client.generateRealmRoot();
    const elsewhere = { ...tree, genesis: other.publicKey.toString('hex') };

    const proof = pin.prove(elsewhere, 'c'.repeat(64));

    await expect(proof).rejects.toBeInstanceOf(PinRefused);
    await expect(proof).rejects.toThrow(
      `its anchord is pinned to ${realmIdOf(given.credential.genesis)}, and ` +
        `this guardian's realm descends from ${other.realmId}`,
    );
    expect(pin.pinOf('c'.repeat(64))).toBeNull();
  });
});

/** What is refused, with the daemon's answers stood in for. */
describe('ConfluxPin refusals', () => {
  const genesis = readFileSync(join(CI_TREE, 'genesis.pub'), 'utf8').trim();
  const expected = realmIdOf(genesis);
  const tree: Tree = {
    genesis,
    chain: Buffer.from('chain'),
    rootSeed: Buffer.from('seed'),
  };
  const pinned = (details: string) =>
    mapGrpcError(
      refusal(
        status.INVALID_ARGUMENT,
        details,
        Reason.REASON_REALM_ROOT_PINNED,
      ),
    );

  const build = (options: {
    stranger: () => Promise<unknown>;
    verify: () => Promise<{ realmPath: string[] }>;
  }) =>
    new ConfluxPin(
      {
        generateIdentity: () => Promise.resolve({ id: 'anchorprobe' }),
        generateRealmRoot: () =>
          Promise.resolve({ seed: Buffer.from('stranger') }),
        issueAnchorCred: options.stranger,
      } as unknown as AnchorClient,
      { verify: options.verify } as unknown as RealmChainVerifier,
      {} as RealmService,
      new ConfigService({}),
    );

  it('refuses an anchord that signs as a genesis for any root: it is pinned to nothing', async () => {
    const pin = build({
      stranger: () => Promise.resolve({ chain: Buffer.from('signed') }),
      verify: () => Promise.resolve({ realmPath: [expected] }),
    });

    await expect(pin.prove(tree, 'd'.repeat(64))).rejects.toThrow(
      new PinRefused(
        'its anchord is not pinned to a genesis, so it would sign for any realm root',
      ),
    );
  });

  it('refuses one that will not sign beneath this realm, when its refusal names no genesis', async () => {
    const pin = build({
      stranger: () =>
        Promise.reject(pinned('realm root is not the pinned genesis')),
      verify: () =>
        Promise.reject(
          pinned('issuing: the parent chain does not begin at realmother'),
        ),
    });

    await expect(pin.prove(tree, 'd'.repeat(64))).rejects.toThrow(
      new PinRefused(
        `its anchord is pinned to another genesis, and this guardian's realm ` +
          `descends from ${expected}`,
      ),
    );
  });

  it('passes anything that is not the pin through as it came: a daemon not answering is no verdict', async () => {
    const down = new Error('anchord is restarting');
    const pin = build({
      stranger: () => Promise.reject(down),
      verify: () => Promise.resolve({ realmPath: [expected] }),
    });

    await expect(pin.prove(tree, 'd'.repeat(64))).rejects.toBe(down);
  });
});

describe('ConfluxPin.tree', () => {
  const given = givenCredential();

  it('is the realm held, once one has been ingested', async () => {
    const pin = new ConfluxPin(
      {} as AnchorClient,
      {} as RealmChainVerifier,
      {
        adopted: () => Promise.resolve(true),
        root: () => Promise.resolve({ chain: 'Y2hhaW4=' }),
        genesis: () => Promise.resolve('abcd'),
        rootSeed: () => Buffer.from('seed'),
      } as unknown as RealmService,
      new ConfigService({}),
    );

    await expect(pin.tree()).resolves.toEqual({
      genesis: 'abcd',
      chain: Buffer.from('chain'),
      rootSeed: Buffer.from('seed'),
    });
  });

  it('is the mounted credential’s before one has, and nothing without one', async () => {
    const realms = {
      adopted: () => Promise.resolve(false),
    } as unknown as RealmService;
    const mounted = new ConfluxPin(
      {} as AnchorClient,
      {} as RealmChainVerifier,
      realms,
      new ConfigService({ guardian: { credential: given.text } }),
    );
    const none = new ConfluxPin(
      {} as AnchorClient,
      {} as RealmChainVerifier,
      realms,
      new ConfigService({ guardian: { credential: null } }),
    );

    await expect(mounted.tree()).resolves.toEqual({
      genesis: given.credential.genesis,
      chain: given.chain,
      rootSeed: given.key,
    });
    await expect(none.tree()).resolves.toBeNull();
  });
});
