import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PgDialect } from 'drizzle-orm/pg-core';

import { sealedAt } from '../crypto/seal';
import type { SealService } from '../crypto/seal.service';
import type { Database } from '../database/database.module';
import { guardian } from '../database/schema';
import type { RealmService } from '../realm/realm.service';
import { testSealer } from '../testing/sealer';
import { GuardianService, usableNodeQuota } from './guardian.service';

/**
 * The one outbound call, against a stub built from traveller's contract.
 *
 * `POST /guardians/:id/delegation`, `Authorization: Bearer <id>.<secret>`, no
 * body, answered with `GuardianDelegationResponseSchema`. The stub is a local
 * HTTP server so every answer traveller can give — and a few it should not —
 * is exercised for real through `fetch`, and the database and realm service
 * are reduced to what records the outcome. The e2e suite runs the same exchange
 * over HTTPS against the deployed stack.
 */
describe('GuardianService.renewDelegation', () => {
  const ID = 'G01HZYABCDEFGHJKMNPQ';
  const TOKEN = `${ID}.c2VjcmV0`;

  let server: Server;
  let base: string;
  let answer: (res: ServerResponse) => void;
  let seen: { method?: string; url?: string; auth?: string; body: string }[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          body,
        });
        answer(res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const json =
    (status: number, body: unknown, headers = {}) =>
    (res: ServerResponse) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };

  const contract = {
    chain: Buffer.from('a renewed chain').toString('base64'),
    link: Buffer.from('a link').toString('base64'),
    notAfter: '2027-01-01T00:00:00.000Z',
    severedAt: null,
    // An alpha fleet node by AnchorID, then an API instance bare, as traveller
    // lists them.
    bootstrap: [
      `anchor${'a'.repeat(51)}q@alpha.example.com:4700`,
      'api.example.com:4700',
    ],
  };

  /** The service, with a row holding `renewal` and a recorder for updates. */
  const service = (
    renewal: { url: string; token: string } | null,
    adopt: (
      chain: string,
      notAfter: Date,
      severedAt: Date | null,
    ) => Promise<boolean> = () => Promise.resolve(true),
  ) => {
    const updates: Record<string, unknown>[] = [];
    // Sealed where ingestion seals it, so the bearer sent is the one opened
    // from there.
    const sealer = testSealer();
    const row = {
      id: 'row',
      renewalUrl: renewal?.url ?? null,
      renewalToken: renewal
        ? sealer.seal(
            Buffer.from(renewal.token, 'utf8'),
            sealedAt(guardian.renewalToken, 'guardian'),
          )
        : null,
    };
    const db = {
      select: () => ({ from: () => ({ limit: () => Promise.resolve([row]) }) }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            updates.push(values);
            return Promise.resolve();
          },
        }),
      }),
    } as unknown as Database;
    const realms = {
      adoptRenewedChain: jest.fn(
        async (
          chain: string,
          notAfter: Date,
          severedAt: Date | null,
          onWrite?: (tx: Database) => Promise<void>,
        ) => {
          await adopt(chain, notAfter, severedAt);
          if (onWrite) await onWrite(db);
        },
      ),
    };

    return {
      guardian: new GuardianService(
        db,
        realms as unknown as RealmService,
        sealer,
        {} as ConfigService,
      ),
      updates,
      realms,
    };
  };

  const online = () => ({
    url: `${base}/guardians/${ID}/delegation`,
    token: TOKEN,
  });

  beforeEach(() => {
    seen = [];
  });

  it('asks as the contract says, and adopts and records what it is given', async () => {
    answer = json(200, contract);
    const { guardian, updates, realms } = service(online());

    await expect(guardian.renewDelegation()).resolves.toEqual({
      renewed: true,
    });

    expect(seen).toEqual([
      {
        method: 'POST',
        url: `/guardians/${ID}/delegation`,
        auth: `Bearer ${TOKEN}`,
        body: '',
      },
    ]);
    expect(realms.adoptRenewedChain).toHaveBeenCalledWith(
      contract.chain,
      new Date(contract.notAfter),
      null,
      expect.any(Function),
    );
    expect(updates.at(-1)).toMatchObject({
      severedAt: null,
      bootstrap: contract.bootstrap,
      lastRenewalError: null,
    });
  });

  it('keeps the issuer list it holds when an answer names none', async () => {
    answer = json(200, { ...contract, bootstrap: undefined });
    const { guardian, updates } = service(online());

    await expect(guardian.renewDelegation()).resolves.toEqual({
      renewed: true,
    });
    expect(updates.at(-1)).not.toHaveProperty('bootstrap');
    expect(updates.at(-1)).not.toHaveProperty('fallbackPeers');
  });

  it('adopts fallbackPeers from renewal and clears them on an explicit empty array', async () => {
    const peer = `anchor${'a'.repeat(51)}q@tls://alpha.example.com:443`;
    answer = json(200, { ...contract, fallbackPeers: [peer] });
    const first = service(online());
    await expect(first.guardian.renewDelegation()).resolves.toEqual({
      renewed: true,
    });
    expect(first.updates.at(-1)).toMatchObject({ fallbackPeers: [peer] });

    answer = json(200, { ...contract, fallbackPeers: [] });
    const second = service(online());
    await expect(second.guardian.renewDelegation()).resolves.toEqual({
      renewed: true,
    });
    expect(second.updates.at(-1)).toMatchObject({ fallbackPeers: [] });
  });

  it('records a refusal as not worth retrying soon', async () => {
    answer = json(403, { statusCode: 403, message: 'Not renewable' });
    const { guardian, updates, realms } = service(online());

    const outcome = await guardian.renewDelegation();

    expect(outcome).toMatchObject({ renewed: false, retryable: false });
    expect(updates.at(-1)?.lastRenewalError).toMatch(
      /^403 from .*Not renewable/,
    );
    expect(updates.at(-1)?.lastRenewalError).not.toMatch(/tier0/);
    expect(realms.adoptRenewedChain).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'a malformed bearer, or a token naming another guardian', false],
    [409, 'the alpha ghost realm is missing', true],
    [500, 'a daemon, Firestore or Stripe error', true],
    [503, 'the issuer down for a moment', true],
  ])(
    'records a %i — %s — as retryable: %s',
    async (status, _what, retryable) => {
      answer = json(status, { statusCode: status, message: 'no' });
      const { guardian, updates, realms } = service(online());

      await expect(guardian.renewDelegation()).resolves.toMatchObject({
        renewed: false,
        retryable,
      });
      expect(updates.at(-1)?.lastRenewalError).toMatch(
        new RegExp(`^${status} from `),
      );
      expect(realms.adoptRenewedChain).not.toHaveBeenCalled();
    },
  );

  it('retries a rate limit when traveller says to', async () => {
    answer = json(429, { message: 'slow down' }, { 'retry-after': '30' });
    const { guardian } = service(online());

    await expect(guardian.renewDelegation()).resolves.toMatchObject({
      renewed: false,
      retryable: true,
      retryAfterMs: 30_000,
    });
  });

  it('gives up on a slow traveller at its deadline, as a failure worth retrying', async () => {
    // Unref'd, so the answer that never arrives in time holds nothing open.
    answer = (res) => setTimeout(() => json(200, contract)(res), 2_000).unref();
    const { guardian, realms } = service(online());

    const outcome = await guardian.renewDelegation(200);

    expect(outcome).toMatchObject({ renewed: false, retryable: true });
    expect(realms.adoptRenewedChain).not.toHaveBeenCalled();
  });

  it('follows no redirect, so the bearer goes nowhere else', async () => {
    answer = (res) => {
      res.writeHead(307, { location: 'https://elsewhere.example.com/x' });
      res.end();
    };
    const { guardian } = service(online());

    await expect(guardian.renewDelegation()).resolves.toMatchObject({
      renewed: false,
    });
    expect(seen).toHaveLength(1);
  });

  it('refuses an answer larger than a renewal can be', async () => {
    answer = json(200, {
      ...contract,
      bootstrap: ['x'.repeat(2 * 1024 * 1024)],
    });
    const { guardian, realms } = service(online());

    const outcome = await guardian.renewDelegation();

    expect(outcome.reason).toMatch(/larger than/);
    expect(realms.adoptRenewedChain).not.toHaveBeenCalled();
  });

  it('refuses an answer the contract does not describe', async () => {
    answer = json(200, { ...contract, chain: 'not base64!' });
    const { guardian } = service(online());

    const outcome = await guardian.renewDelegation();
    expect(outcome).toMatchObject({ renewed: false, retryable: false });
    expect(outcome.reason).toMatch(/no base64 chain/);
  });

  it('records a chain that does not verify as a failed renewal, not half of one', async () => {
    answer = json(200, contract);
    const { guardian, updates } = service(online(), () =>
      Promise.reject(new Error('admits another realm')),
    );

    const outcome = await guardian.renewDelegation();

    expect(outcome.renewed).toBe(false);
    expect(outcome.retryable).toBe(false);
    expect(updates).toHaveLength(1);
    expect(updates[0].lastRenewalError).toMatch(/admits another realm/);
  });

  it('retries soon when the signer could not verify the chain just then', async () => {
    answer = json(200, contract);
    const { guardian, updates } = service(online(), () =>
      Promise.reject(new ServiceUnavailableException('anchord is restarting')),
    );

    const outcome = await guardian.renewDelegation();

    expect(outcome).toMatchObject({ renewed: false, retryable: true });
    expect(updates[0].lastRenewalError).toMatch(
      /the renewed delegation could not be verified/,
    );
  });

  it('asks nobody when the credential carries no renewal pair', async () => {
    const { guardian, updates } = service(null);

    await expect(guardian.renewDelegation()).resolves.toEqual({
      renewed: false,
      reason: 'offline',
    });
    expect(seen).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });
});

/**
 * What the console's first-boot screen rests on: "not adopted" means no realm
 * root yet, and nothing else does.
 */
describe('GuardianService.status', () => {
  /** A deployment's own windows, none of them the defaults. */
  const settings: Record<string, number> = {
    'guardian.nodeCredentialDays': 30,
    'guardian.delegationDays': 60,
    'guardian.renewalLeadDays': 7,
    'guardian.recordRetentionDays': 21,
  };
  const status = (root: () => Promise<unknown>) => {
    const db = {
      select: () => ({ from: () => ({ limit: () => Promise.resolve([]) }) }),
    } as unknown as Database;
    const realms = { root: jest.fn(root) } as unknown as RealmService;
    const config = {
      getOrThrow: (key: string) => settings[key],
    } as unknown as ConfigService;

    return new GuardianService(db, realms, {} as SealService, config).status();
  };

  it('says not adopted while there is no realm root, with the windows it signs with', async () => {
    await expect(
      status(() =>
        Promise.reject(new ServiceUnavailableException('no credential')),
      ),
    ).resolves.toEqual({
      adopted: false,
      nodeCredentialDays: 30,
      delegationDays: 60,
      renewalLeadDays: 7,
      recordRetentionDays: 21,
      credentialRefused: null,
      credentialUnchecked: null,
    });
  });

  it('fails when the database cannot be read, rather than saying not adopted', async () => {
    await expect(
      status(() => Promise.reject(new Error('connection refused'))),
    ).rejects.toThrow('connection refused');
  });
});

/**
 * A mounted credential refused at boot is said where operators look, not only
 * logged: the realm already held runs on, and the status route names the
 * refusal.
 */
describe('GuardianService, booting with another realm’s credential', () => {
  const ANOTHER =
    'The mounted credential is for realm realmother, but this guardian runs ' +
    'realm realmheld.';
  const mounted = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      kind: 'realm',
      realmId: 'realmother',
      genesis: '00112233445566778899aabbccddeeff',
      parent: 'realmparent',
      pub: 'aabbccdd',
      key: 'ffeeddcc',
      chain: 'Y2hhaW4=',
      notAfter: '2027-01-01T00:00:00.000Z',
      severedAt: null,
      bootstrap: [],
      issuedAt: '2026-11-01T00:00:00.000Z',
    }),
    'utf8',
  ).toString('base64');

  it('runs the realm it holds, and answers the refusal on the status route', async () => {
    const held = {
      id: 'row',
      guardianId: null,
      guardianName: 'Held',
      genesis: '00112233445566778899aabbccddeeff',
      parent: 'realmparent',
      severedAt: null,
      renewalUrl: null,
      lastRenewalAt: null,
      lastRenewalError: null,
      issuedAt: new Date('2026-10-01T00:00:00.000Z'),
    };
    const db = {
      select: () => ({
        from: () => ({
          limit: () => Promise.resolve([held]),
          where: () => Promise.resolve([{ n: 3 }]),
        }),
      }),
    } as unknown as Database;
    const realms = {
      adopted: () => Promise.resolve(true),
      refuseAnotherRealm: () => Promise.reject(new Error(ANOTHER)),
      root: () =>
        Promise.resolve({
          realmId: 'realmheld',
          pathLen: 1,
          notAfter: new Date('2027-01-01T00:00:00.000Z'),
        }),
      chainInfo: () =>
        Promise.resolve({
          grants: {
            telemetry: true,
            block: true,
            taint: true,
            subnets: true,
            policy: true,
            data: false,
            defense: true,
            discovery: true,
            protect: true,
            dataNode: false,
          },
          maxRealms: 5,
          maxNodes: 56,
        }),
    } as unknown as RealmService;
    const settings: Record<string, unknown> = {
      'guardian.credential': mounted,
      'guardian.nodeCredentialDays': 90,
      'guardian.delegationDays': 180,
      'guardian.renewalLeadDays': 14,
      'guardian.consoleControl': true,
    };
    const config = {
      get: (key: string) => settings[key],
      getOrThrow: (key: string) => settings[key],
    } as unknown as ConfigService;
    const guardian = new GuardianService(db, realms, {} as SealService, config);

    await guardian.ready();

    await expect(guardian.status()).resolves.toMatchObject({
      adopted: true,
      realmId: 'realmheld',
      credentialRefused: {
        message: ANOTHER,
        at: expect.any(String) as unknown,
      },
    });
  });
});

/**
 * Only the credential's own fault is a refusal: the console tells an operator
 * to replace a refused one, and a signer that did not answer says nothing about
 * it. It is read again until the signer answers.
 */
describe('GuardianService, booting when the credential cannot be checked', () => {
  const mounted = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      kind: 'realm',
      realmId: 'realmfirst',
      genesis: '00112233445566778899aabbccddeeff',
      parent: 'realmparent',
      pub: 'aabbccdd',
      key: 'ffeeddcc',
      chain: 'Y2hhaW4=',
      notAfter: '2027-01-01T00:00:00.000Z',
      severedAt: null,
      bootstrap: [],
      issuedAt: '2026-11-01T00:00:00.000Z',
    }),
    'utf8',
  ).toString('base64');

  /** A first boot, its credential's verification answered by `verify`. */
  const boot = async (
    verify: () => Promise<never>,
    /** The mounted credential; null for none. */
    credential: string | null = mounted,
  ) => {
    const db = {
      select: () => ({ from: () => ({ limit: () => Promise.resolve([]) }) }),
    } as unknown as Database;
    const realms = {
      adopted: () => Promise.resolve(false),
      verifyCredential: verify,
      root: () => Promise.reject(new ServiceUnavailableException('none')),
    } as unknown as RealmService;
    const settings: Record<string, unknown> = {
      'guardian.credential': credential ?? undefined,
      'guardian.nodeCredentialDays': 90,
      'guardian.delegationDays': 180,
      'guardian.renewalLeadDays': 14,
    };
    const config = {
      get: (key: string) => settings[key],
      getOrThrow: (key: string) => settings[key],
    } as unknown as ConfigService;
    const guardian = new GuardianService(db, realms, {} as SealService, config);
    await guardian.ready();

    return guardian;
  };

  /** Whether `settled` has settled, once what is queued has run. */
  const hasSettled = async (guardian: GuardianService) => {
    let settled = false;
    void guardian.settled().then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    return settled;
  };

  /** What the status route says of the mounted credential. */
  const said = async (guardian: GuardianService) => {
    const { credentialRefused, credentialUnchecked } = await guardian.status();

    return { credentialRefused, credentialUnchecked };
  };

  afterEach(() => jest.useRealTimers());

  it.each([
    [
      'restarting',
      new ServiceUnavailableException('The anchor is not reachable'),
    ],
    ['slow', new GatewayTimeoutException('The anchor did not respond in time')],
  ])(
    'refuses nothing when the signer is %s, and says it is unchecked',
    async (_, unanswered) => {
      const guardian = await boot(() => Promise.reject(unanswered));

      await expect(said(guardian)).resolves.toEqual({
        credentialRefused: null,
        credentialUnchecked: {
          message: unanswered.message,
          at: expect.any(String) as unknown,
        },
      });
      await guardian.onModuleDestroy();
    },
  );

  it('reads it again once the signer answers, and keeps to its verdict', async () => {
    jest.useFakeTimers();
    const message =
      'The delegation does not verify against the genesis root it names';
    const answers = [
      new ServiceUnavailableException('The anchor is not reachable'),
      new GatewayTimeoutException('The anchor did not respond in time'),
      new Error(message),
    ];
    let asked = 0;
    const guardian = await boot(() => Promise.reject(answers[asked++]));
    const first = (await said(guardian)).credentialUnchecked;
    expect(first).not.toBeNull();
    expect(await hasSettled(guardian)).toBe(false);

    // Unanswered again: still unchecked, since the first time, in its latest words.
    await jest.advanceTimersByTimeAsync(400);
    expect(asked).toBe(2);
    await expect(said(guardian)).resolves.toEqual({
      credentialRefused: null,
      credentialUnchecked: {
        message: 'The anchor did not respond in time',
        at: first!.at,
      },
    });

    // Answered: refused for its own fault, and read no more.
    await jest.advanceTimersByTimeAsync(700);
    expect(asked).toBe(3);
    expect(await hasSettled(guardian)).toBe(true);
    await expect(said(guardian)).resolves.toEqual({
      credentialRefused: { message, at: expect.any(String) as unknown },
      credentialUnchecked: null,
    });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(asked).toBe(3);
  });

  it('is read no more once the API stops', async () => {
    jest.useFakeTimers();
    let asked = 0;
    const guardian = await boot(() => {
      asked++;
      return Promise.reject(new ServiceUnavailableException('down'));
    });

    await guardian.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(60_000);

    expect(asked).toBe(1);
    // No verdict, and none to wait for.
    expect(await hasSettled(guardian)).toBe(false);
  });

  it('adopts it at a later reading, and reads it no more', async () => {
    jest.useFakeTimers();
    const guardian = await boot(() =>
      Promise.reject(new ServiceUnavailableException('down')),
    );
    const ingest = jest
      .spyOn(guardian, 'ingest')
      .mockResolvedValue({} as never);
    let settled = false;
    void guardian.settled().then(() => (settled = true));
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await jest.advanceTimersByTimeAsync(400);

    expect(ingest).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
    expect(guardian.checking).toBe(false);
    await expect(said(guardian)).resolves.toEqual({
      credentialRefused: null,
      credentialUnchecked: null,
    });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(ingest).toHaveBeenCalledTimes(1);
  });

  /** A first boot the signer did not answer, its next reading held on `ingest` until the spec settles it. */
  const heldReading = async () => {
    jest.useFakeTimers();
    const guardian = await boot(() =>
      Promise.reject(new ServiceUnavailableException('down')),
    );
    const settle: { adopt?: () => void; fail?: (error: Error) => void } = {};
    jest.spyOn(guardian, 'ingest').mockReturnValue(
      new Promise((resolve, reject) => {
        settle.adopt = () => resolve({} as never);
        settle.fail = reject;
      }),
    );
    await jest.advanceTimersByTimeAsync(400);

    return { guardian, ...(settle as Required<typeof settle>) };
  };

  it("holds the scheduler's work until a reading under way has ended", async () => {
    const { guardian, adopt } = await heldReading();
    const ran: string[] = [];

    const tick = guardian.exclusively(() => {
      ran.push('tick');
      return Promise.resolve();
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(ran).toEqual([]);

    adopt();
    await tick;
    expect(ran).toEqual(['tick']);
  });

  it('says nothing of a reading the API stopped under, the database going with it', async () => {
    const { guardian, fail } = await heldReading();

    const destroying = guardian.onModuleDestroy();
    fail(new Error('Cannot use a pool after calling end on the pool'));
    await jest.advanceTimersByTimeAsync(0);
    await destroying;

    await expect(said(guardian)).resolves.toMatchObject({
      credentialRefused: null,
    });
  });

  it('awaits in-flight turns in onModuleDestroy() and aborts DB writes if stopped during verifyCredential()', async () => {
    let resolveVerify!: (v: unknown) => void;
    const transaction = jest.fn();
    const prepareAdminNode = jest.fn();
    const db = {
      select: () => ({ from: () => ({ limit: () => Promise.resolve([]) }) }),
      transaction,
    } as unknown as Database;
    const realms = {
      adopted: () => Promise.resolve(false),
      verifyCredential: () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        }),
      prepareAdminNode,
      root: () => Promise.reject(new ServiceUnavailableException('none')),
    } as unknown as RealmService;
    const settings: Record<string, unknown> = {
      'guardian.credential': mounted,
      'guardian.nodeCredentialDays': 90,
      'guardian.delegationDays': 180,
      'guardian.renewalLeadDays': 14,
    };
    const config = {
      get: (key: string) => settings[key],
      getOrThrow: (key: string) => settings[key],
    } as unknown as ConfigService;

    const guardian = new GuardianService(db, realms, {} as SealService, config);
    const booting = guardian.ready();
    await new Promise((resolve) => setImmediate(resolve));

    let destroyResolved = false;
    const destroying = Promise.resolve(guardian.onModuleDestroy()).then(() => {
      destroyResolved = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(destroyResolved).toBe(false);

    resolveVerify({
      realmId: 'realmfirst',
      notAfter: new Date('2027-01-01T00:00:00.000Z'),
      pathLen: 1,
      grants: {},
    });
    await destroying;
    await booting;

    expect(destroyResolved).toBe(true);
    expect(prepareAdminNode).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses a credential whose chain does not verify', async () => {
    const message =
      'The delegation does not verify against the genesis root it names';

    const guardian = await boot(() => Promise.reject(new Error(message)));

    await expect(said(guardian)).resolves.toEqual({
      credentialRefused: { message, at: expect.any(String) as unknown },
      credentialUnchecked: null,
    });
    expect(await hasSettled(guardian)).toBe(true);
  });

  it('has its verdict at once when no credential is mounted', async () => {
    const guardian = await boot(
      () => Promise.reject(new Error('asked of no credential')),
      null,
    );

    expect(guardian.checking).toBe(false);
    expect(await hasSettled(guardian)).toBe(true);
  });
});

describe('usableNodeQuota and GuardianService.renewNow', () => {
  it('subtracts Traveller admin-node overhead (1 + maxRealms) for finite limits', () => {
    expect(usableNodeQuota(0, 5)).toBe(0);
    expect(usableNodeQuota(56, 5)).toBe(50);
    expect(usableNodeQuota(4, 10)).toBe(0);
    expect(usableNodeQuota(2, 0)).toBe(1);
  });

  it('excludes observer nodes when counting activeNodes toward anchor quota', async () => {
    const capturedWheres: unknown[] = [];
    let selectCall = 0;
    const db = {
      select: () => ({
        from: () => {
          selectCall += 1;
          if (selectCall === 1) {
            return {
              limit: () =>
                Promise.resolve([
                  {
                    id: 'g',
                    guardianId: 'grd_1',
                    guardianName: 'North',
                    genesis: false,
                    parent: 'root',
                    renewalUrl: null,
                    renewalToken: null,
                    lastRenewalAt: null,
                    lastRenewalError: null,
                    issuedAt: new Date('2026-01-01T00:00:00Z'),
                    severedAt: null,
                  },
                ]),
            };
          }
          return {
            where: (cond: unknown) => {
              capturedWheres.push(cond);
              return Promise.resolve([{ n: selectCall === 2 ? 4 : 1 }]);
            },
          };
        },
      }),
    } as unknown as Database;
    const realms = {
      root: () =>
        Promise.resolve({
          id: 'r0',
          realmId: 'realm0',
          depth: 0,
          pathLen: 1,
          notAfter: new Date('2027-01-01T00:00:00Z'),
        }),
      chainInfo: () => Promise.resolve({ maxNodes: 20, maxRealms: 3 }),
      rootCapabilities: () => Promise.resolve(null),
    } as unknown as RealmService;
    const cfg = {
      get: () => undefined,
      getOrThrow: () => 0,
    } as unknown as ConfigService;
    const svc = new GuardianService(db, realms, {} as SealService, cfg);
    Object.assign(svc, {
      nodeDays: 90,
      delegationDays: 180,
      renewalLeadDays: 14,
      recordRetentionDays: 14,
      control: 'console',
      refused: null,
      unchecked: null,
    });
    const out = await svc.status();
    expect(out.quotas?.activeNodes).toBe(4);
    expect(out.quotas?.maxNodes).toBe(16);
    expect(capturedWheres[0]).toBeDefined();
    const compiled = new PgDialect().sqlToQuery(capturedWheres[0] as never);
    expect(compiled.sql).toContain('"status"');
    expect(compiled.sql).toContain('"observer"');
    expect(compiled.params).toEqual(['active', false]);
  });

  it('refuses manual renewal with 409 Conflict when offline', async () => {
    const db = {
      select: () => ({
        from: () => ({
          limit: () =>
            Promise.resolve([
              { id: 'g', renewalUrl: null, renewalToken: null },
            ]),
        }),
      }),
    } as unknown as Database;
    const svc = new GuardianService(
      db,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    await expect(svc.renewNow()).rejects.toThrow(/offline/i);
  });

  it('throws 503 when upstream renewal fails and returns status on success', async () => {
    const svc = new GuardianService(
      {} as Database,
      {} as RealmService,
      {} as SealService,
      {} as ConfigService,
    );
    jest
      .spyOn(svc, 'renewDelegation')
      .mockResolvedValueOnce({ renewed: false, reason: '502 upstream down' });
    await expect(svc.renewNow()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    const refreshed = { adopted: true, guardianName: 'Northern' };
    jest.spyOn(svc, 'renewDelegation').mockResolvedValueOnce({ renewed: true });
    jest.spyOn(svc, 'status').mockResolvedValueOnce(refreshed as never);
    await expect(svc.renewNow()).resolves.toEqual(refreshed);
  });
});
