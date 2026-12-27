import { ConfigService } from '@nestjs/config';

import type { AnchorClient } from '../anchor/anchor.client';
import {
  Capability,
  CredentialLink_Kind,
} from '../anchor/gen/anchor/v1/credentials';
import { sealedAt } from '../crypto/seal';
import { givenCredential } from '../testing/credential';
import { testSealer } from '../testing/sealer';
import { startSigner } from '../testing/signer';
import type { Database } from '../database/database.module';
import { adminNodes, realms, type RealmRow } from '../database/schema';
import { RealmChainVerifier, type Grants } from './realm.chain';
import { RealmService } from './realm.service';

/**
 * What `prepareAdminNode` signs and `insertAdminNode` stores for a realm's
 * admin node, against a real signer: an identity of its own, a compartment of
 * its own, and a standing credential carrying telemetry when the chain grants
 * it and no power otherwise — never a power that acts on members. And what
 * `mintControlAnchor` signs for an operator in CLI mode: the powers asked for
 * plus `CAPABILITY_PROTECT` for `conflux up --no-ipv4`, and no others. The
 * pinned pair, beneath the given credential's realm
 * (`src/testing/credential.ts`).
 */
jest.setTimeout(60_000);

const given = givenCredential();
const inline = (value: Uint8Array) => ({
  source: { $case: 'inline' as const, inline: Buffer.from(value) },
});
const nanos = (ms: number) => BigInt(ms) * 1_000_000n;
const TELEMETRY = 1n << 16n;
const SUBNETS = 1n << 17n;
const BLOCK = 1n << 18n;
const POLICY = 1n << 20n;
const DATA = 1n << 21n;
const PROTECT = 1n << 24n;

describe('RealmService admitting an admin node, against a real signer', () => {
  /** Each realm's seed sealed for its row, and each admin node's opened from its own. */
  const sealer = testSealer();
  let signer: AnchorClient;
  let stop: () => Promise<void>;

  beforeAll(async () => {
    ({ client: signer, stop } = await startSigner('realm'));
  });

  afterAll(() => stop?.());

  /** A sub-realm of the given realm, delegated every power as `mint` does. */
  const subRealm = async () => {
    const sub = await signer.generateRealmRoot();
    const { chain } = await signer.issueRealmCred({
      root: inline(given.key),
      rootPassphrase: undefined,
      parentChain: given.chain,
      subjectPublicKey: sub.publicKey,
      pathLen: 0,
      notBeforeUnixNanos: nanos(Date.now()),
      notAfterUnixNanos: nanos(Date.now() + 86_400_000),
      caps: [
        Capability.CAPABILITY_TELEMETRY,
        Capability.CAPABILITY_BLOCK,
        Capability.CAPABILITY_TAINT,
        Capability.CAPABILITY_SUBNETS,
        Capability.CAPABILITY_POLICY,
        Capability.CAPABILITY_DATA,
        Capability.CAPABILITY_DEFENSE,
        Capability.CAPABILITY_DISCOVERY,
        Capability.CAPABILITY_PROTECT,
        Capability.CAPABILITY_DATA_NODE,
      ],
      maxRealms: 0,
      maxNodes: 0,
    });

    const realm = {
      id: 'realm-1',
      name: 'office',
      parentRealmId: 'root',
      realmId: sub.realmId,
      notAfter: new Date(Date.now() + 86_400_000),
      chain: Buffer.from(chain).toString('base64'),
      rootSeed: sealer.seal(sub.seed, sealedAt(realms.rootSeed, sub.realmId)),
    } as unknown as RealmRow;

    return { realm };
  };

  /**
   * An insert that returns what it was given. `resignable` is whether the
   * guardian can still re-sign the sub-realm.
   */
  const service = (resignable = true) => {
    const inserted: Record<string, unknown>[] = [];
    const tx = {
      insert: () => ({
        values: (row: Record<string, unknown>) => {
          inserted.push(row);
          return { returning: () => Promise.resolve([row]) };
        },
      }),
    } as unknown as Pick<Database, 'insert'>;

    const service = new RealmService(
      {} as Database,
      signer,
      new RealmChainVerifier(signer),
      sealer,
      new ConfigService({}),
    );
    // Read from the guardian realm's row, which this suite has no database for.
    jest.spyOn(service, 'resignable').mockResolvedValue(resignable);

    return { realms: service, tx, inserted };
  };

  const grantsWith = (telemetry: boolean): Grants => ({
    telemetry,
    block: true,
    taint: true,
    subnets: true,
    policy: true,
    data: true,
    defense: true,
    discovery: true,
    protect: true,
    dataNode: true,
  });

  it('admits it in a compartment of its own, holding telemetry and nothing that acts', async () => {
    const { realm } = await subRealm();
    const { realms, tx, inserted } = service();

    const row = await realms.insertAdminNode(
      tx,
      realm,
      await realms.prepareAdminNode(realm, grantsWith(true)),
    );

    expect(inserted).toHaveLength(1);
    expect(row.realmId).toBe('realm-1');
    expect(row.taint).toMatch(/^guardian-admin-[0-9a-f]{32}$/);
    // Its seed sealed for its own row, where the admin node service opens it.
    expect(
      sealer.open(
        row.identitySeed,
        sealedAt(adminNodes.identitySeed, row.anchorId),
      ),
    ).toHaveLength(64);
    expect(row.notAfter.getTime()).toBeGreaterThan(Date.now());

    const read = await signer.inspectCredential(
      Buffer.from(row.chain, 'base64'),
      inline(given.genesis),
    );
    expect(read.verified).toBe(true);
    const leaf = read.links.find(
      (link) => link.kind === CredentialLink_Kind.KIND_ANCHOR,
    );
    expect(leaf?.subject).toBe(row.anchorId);
    // Telemetry, and only telemetry: block, taint, subnets, policy and data are
    // given for the length of an action and never stored.
    expect(leaf?.caps).toBe(TELEMETRY);
  });

  it('mints an operator’s control anchor holding exactly the powers asked, for the hours asked', async () => {
    const { realm } = await subRealm();
    const { realms } = service();

    const minted = await realms.mintControlAnchor(realm, {
      taint: 'guardian-cli-00ff',
      powers: ['block', 'subnets'],
      days: 2 / 24,
    });

    expect(minted.identitySeed).toHaveLength(64);
    const read = await signer.inspectCredential(
      Buffer.from(minted.chain, 'base64'),
      inline(given.genesis),
    );
    expect(read.verified).toBe(true);
    const leaf = read.links.find(
      (link) => link.kind === CredentialLink_Kind.KIND_ANCHOR,
    );
    expect(leaf?.subject).toBe(minted.anchorId);
    expect(leaf?.caps).toBe(BLOCK | SUBNETS | PROTECT);
    // anchor keeps whole seconds.
    expect(leaf?.notAfterUnixNanos).toBe(
      BigInt(Math.floor(minted.notAfter.getTime() / 1000)) * 1_000_000_000n,
    );
    expect(minted.notAfter.getTime() - minted.issuedAt.getTime()).toBe(
      2 * 3_600_000,
    );
  });

  it('mints an operator’s control anchor carrying policy and data bits when asked', async () => {
    const { realm } = await subRealm();
    const { realms } = service();

    const minted = await realms.mintControlAnchor(realm, {
      taint: 'guardian-cli-00fe',
      powers: ['policy', 'data'],
      days: 1 / 24,
    });

    const read = await signer.inspectCredential(
      Buffer.from(minted.chain, 'base64'),
      inline(given.genesis),
    );
    expect(read.verified).toBe(true);
    const leaf = read.links.find(
      (link) => link.kind === CredentialLink_Kind.KIND_ANCHOR,
    );
    expect(leaf?.subject).toBe(minted.anchorId);
    expect(leaf?.caps).toBe(POLICY | DATA | PROTECT);
  });

  /**
   * The run cut, against the real signer: a sub-realm this guardian can no
   * longer re-sign does not end its credentials with its delegation, and anchor
   * signs and verifies one that outlives it.
   */
  it('clamps to a sub-realm delegation it can renew, and signs past one it cannot', async () => {
    const { realm } = await subRealm();
    const asked = () => ({
      taint: 'guardian-cli-00ff',
      powers: ['block' as const],
      days: 3,
    });

    const clamped = await service(true).realms.mintControlAnchor(
      realm,
      asked(),
    );
    expect(clamped.notAfter.getTime()).toBe(
      Math.floor(realm.notAfter.getTime() / 1000) * 1000,
    );

    const cut = await service(false).realms.mintControlAnchor(realm, asked());
    expect(cut.notAfter.getTime()).toBeGreaterThan(realm.notAfter.getTime());
    expect(cut.notAfter.getTime() - cut.issuedAt.getTime()).toBe(
      3 * 86_400_000,
    );
    const read = await signer.inspectCredential(
      Buffer.from(cut.chain, 'base64'),
      inline(given.genesis),
    );
    expect(read.verified).toBe(true);
  });

  it('holds no power at all when the chain withholds telemetry', async () => {
    const { realm } = await subRealm();
    const { realms, tx } = service();

    const row = await realms.insertAdminNode(
      tx,
      realm,
      await realms.prepareAdminNode(realm, grantsWith(false)),
    );

    const read = await signer.inspectCredential(
      Buffer.from(row.chain, 'base64'),
      inline(given.genesis),
    );
    expect(read.verified).toBe(true);
    expect(
      read.links.find((link) => link.kind === CredentialLink_Kind.KIND_ANCHOR)
        ?.caps,
    ).toBe(0n);
  });
});
