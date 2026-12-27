import { givenCredential } from '../testing/credential';
import { startSigner } from '../testing/signer';
import type { AnchorClient } from './anchor.client';
import { CredentialLink_Kind } from './gen/anchor/v1/credentials';

/**
 * Against a real `anchord`, because there is nothing here worth testing against
 * a fake one.
 *
 * Every assertion below is about the daemon's behaviour rather than ours: that
 * a seed comes back inline when no `savePath` is given, that a chain verifies
 * against the root that signed it and not against another, that `pathLen` is
 * read back from a signed structure. A mock would be this file asserting what
 * it had just been told to return.
 *
 * The pinned pair, issuing beneath the given credential's realm as a
 * deployment does: a pinned `anchord` signs beneath its own genesis and no
 * other (`src/testing/credential.ts`).
 */
jest.setTimeout(60_000);

const given = givenCredential();
/** The given realm as a signer: its seed, beneath the delegation it holds. */
const realm = {
  root: { source: { $case: 'inline' as const, inline: given.key } },
  rootPassphrase: undefined,
  parentChain: given.chain,
};
const genesis = { source: { $case: 'inline' as const, inline: given.genesis } };

describe('AnchorClient against a real anchord', () => {
  let client: AnchorClient;
  let stop: () => Promise<void>;

  beforeAll(async () => {
    ({ client, stop } = await startSigner('anchor'));
  });

  afterAll(() => stop?.());

  it('draws an identity whose seed comes back inline', async () => {
    const identity = await client.generateIdentity();

    // Inline, and 64 bytes of it: the signing seed and the transport secret beside
    // it, as anchor's GenerateIdentity has given since the two halves split. The
    // manifest carries this verbatim because
    // conflux hands the whole document to `anchorctl start -manifest -`; a seed
    // written to a file and named with -identity is refused as "file is
    // corrupt", which is a confusing way to learn the wrong format was made.
    expect(Buffer.from(identity.identity).length).toBe(64);
    expect(identity.id).toMatch(/^anchor/);

    // Nothing was written. The daemon keeps no copy, which is what lets the
    // seed be sealed into Postgres and exist on this host at no other point.
    expect(identity.savedTo).toBe('');
  });

  it('signs a chain that verifies against its root and not against another', async () => {
    const other = await client.generateRealmRoot();
    const member = await client.generateIdentity();

    const { chain } = await client.issueAnchorCred({
      ...realm,
      member: member.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(30),
      caps: [],
      taints: [],
    });

    const good = await client.inspectCredential(Buffer.from(chain), genesis);
    expect(good.verified).toBe(true);

    // The point of passing a root at all. Without one the daemon parses and
    // checks nothing, so a caller rendering `realmPath` or `pathLen` as fact
    // would be stating whatever the chain's author chose.
    const bad = await client.inspectCredential(Buffer.from(chain), {
      source: { $case: 'inline', inline: other.publicKey },
    });
    expect(bad.verified).toBe(false);
    expect(bad.verifyReason).toContain('issued by a different root');
  });

  /**
   * **A delegation chain on its own cannot be verified, and this is why
   * guardian mints a probe credential when it ingests one.**
   *
   * `CheckChain` binds a chain to the AnchorID it admits, so a chain that ends
   * in a realm credential has no subject and the daemon says exactly that:
   * "the chain does not end in an anchor credential, so there is no subject to
   * bind it to and nothing to check it for". It still parses, and `pathLen`
   * still comes back — which is the trap, because a caller that reads that
   * number is reading whatever the document's author wrote.
   *
   * Appending one throwaway anchor credential turns it into a chain that can be
   * checked, and checking it against the *genesis* key proves every link
   * including the delegations above. That is a real verification rather than a
   * parse, and it costs one signature at ingestion.
   */
  it('cannot verify a delegation chain until an anchor is appended to it', async () => {
    const parsedOnly = await client.inspectCredential(given.chain, genesis);

    expect(parsedOnly.verified).toBe(false);
    expect(parsedOnly.verifyReason).toContain(
      'does not end in an anchor credential',
    );

    // And yet it reports a pathLen. Reading this one would be reading the
    // document rather than the tree.
    const claimed = parsedOnly.links.at(-1)?.pathLen;
    expect(claimed).toBeGreaterThan(0);

    // The probe: one anchor under the delegated realm.
    const probe = await client.generateIdentity();
    const probed = await client.issueAnchorCred({
      ...realm,
      member: probe.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(30),
      caps: [],
      taints: [],
    });

    const verified = await client.inspectCredential(
      Buffer.from(probed.chain),
      genesis,
    );

    expect(verified.verified).toBe(true);
    // The genesis, the realm above, and this one.
    expect(verified.realmPath.at(-2)).toBe(given.credential.parent);
    expect(verified.cutDepth).toBe(0);

    // The signed budget, now read off a chain that was actually checked. This
    // is the number guardian enforces sub-realm minting against -- never an
    // unsigned JSON field in the credential document.
    const delegationLink = verified.links.findLast(
      (l) => l.kind === CredentialLink_Kind.KIND_REALM,
    );
    expect(delegationLink?.pathLen).toBe(claimed);
  });

  /**
   * `notAfterUnixNanos` on the reply is the *earliest* expiry anywhere in the
   * chain, which is how guardian computes the date it cannot move: renewing its
   * own delegation does not change a shorter link above it.
   */
  it('reports the earliest expiry in the chain rather than the last link', async () => {
    const sub = await client.generateRealmRoot();

    const delegation = await client.issueRealmCred({
      ...realm,
      subjectPublicKey: sub.publicKey,
      pathLen: 0,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(10),
      caps: [],
      maxRealms: 0,
      maxNodes: 0,
    });

    const member = await client.generateIdentity();
    const { chain } = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: sub.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.from(delegation.chain),
      member: member.id,
      // Sixty days against a parent good for ten. anchor signs it -- a child
      // may be issued for longer than the parent that signed it, and usually
      // should be. What it does not do is *reach* longer.
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(60),
      caps: [],
      taints: [],
    });

    const read = await client.inspectCredential(Buffer.from(chain), genesis);

    const earliest = Number(read.notAfterUnixNanos / 1_000_000n);
    const credential = Number(read.anchorCredNotAfterUnixNanos / 1_000_000n);

    expect(credential).toBeGreaterThan(earliest);
    expect(earliest).toBeLessThan(Date.now() + 11 * 86_400_000);
  });

  /**
   * No ceiling, asserted rather than taken from prose.
   *
   * anchor has no lifetime ceiling: a lifetime is the issuer's to choose. So
   * the ninety-day bound on GUARDIAN_NODE_CREDENTIAL_DAYS is guardian's own
   * policy -- nothing below it would stop a longer window -- and this pins
   * that, so the day anchor changes its mind is a red test rather than a
   * surprise at issuance.
   */
  it("signs a credential past ninety days: the lifetime is the issuer's", async () => {
    const member = await client.generateIdentity();
    const notAfter = inDays(91);

    const cred = await client.issueAnchorCred({
      ...realm,
      member: member.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: notAfter,
      caps: [],
      taints: [],
    });

    // Signed in whole seconds, so compared to the second.
    expect(cred.notAfterUnixNanos / 1_000_000_000n).toBe(
      notAfter / 1_000_000_000n,
    );
  });

  /**
   * With `caps: []`, the link commits to its taints (all zero digest for the
   * default compartment, non-zero otherwise) and grants no capability. Fleet
   * nodes separately pass only their local runtime mode bits via
   * `nodeCapabilities`, never cross-node control powers.
   */
  it('commits a credential to its taints, with no capability', async () => {
    const issue = async (taints: string[]) => {
      const member = await client.generateIdentity();
      const { chain } = await client.issueAnchorCred({
        ...realm,
        member: member.id,
        notBeforeUnixNanos: now(),
        notAfterUnixNanos: inDays(30),
        caps: [],
        taints,
      });
      const read = await client.inspectCredential(Buffer.from(chain), genesis);
      expect(read.verified).toBe(true);
      return read.links.at(-1)!;
    };

    const plain = await issue([]);
    const tainted = await issue(['lab']);

    expect(plain.caps).toBe(0n);
    expect(tainted.caps).toBe(0n);
    expect(Buffer.from(plain.taintDigest).every((b) => b === 0)).toBe(true);
    expect(Buffer.from(tainted.taintDigest).some((b) => b !== 0)).toBe(true);
  });

  /**
   * Expiry cuts and freezes new issuance — anchor's half of it (`realm.CanIssue`
   * and `CheckChain`):
   * - an anchor issued while its parent delegation was still live continues to
   *   verify against the genesis with `cutDepth > 0` once that delegation lapses;
   * - issuing a new anchor credential beneath an already-expired delegation is
   *   refused (`ErrCredExpired`).
   */
  it('verifies a pre-lapse chain as cut once its delegation expires, and refuses new issuance beneath a lapsed delegation', async () => {
    const sub = await client.generateRealmRoot();

    // 1. Pre-lapse chain verifies as cut after its delegation expires.
    const shortLived = await client.issueRealmCred({
      ...realm,
      subjectPublicKey: sub.publicKey,
      pathLen: 1,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: BigInt(Date.now() + 2_000) * 1_000_000n,
      caps: [],
      maxRealms: 0,
      maxNodes: 0,
    });

    const member = await client.generateIdentity();
    const { chain } = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: sub.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.from(shortLived.chain),
      member: member.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(90),
      caps: [],
      taints: [],
    });

    await new Promise((resolve) => setTimeout(resolve, 2_200));

    const read = await client.inspectCredential(Buffer.from(chain), genesis);
    expect(read.verified).toBe(true);
    expect(read.cutDepth).toBeGreaterThan(0);
    expect(read.realmPath.at(-1)).toBe(sub.realmId);

    // 2. New issuance beneath an already-expired delegation is refused.
    const second = await client.generateIdentity();
    await expect(
      client.issueAnchorCred({
        root: { source: { $case: 'inline', inline: sub.seed } },
        rootPassphrase: undefined,
        parentChain: Buffer.from(shortLived.chain),
        member: second.id,
        notBeforeUnixNanos: now(),
        notAfterUnixNanos: inDays(90),
        caps: [],
        taints: [],
      }),
    ).rejects.toThrow(/expired/i);
  });

  /**
   * Fresh adoption verifies a realm credential by signing a throwaway probe
   * anchor beneath it (`RealmChainVerifier.verify`). Because `anchord` refuses
   * to issue beneath an already-expired delegation, fresh ingestion of an
   * expired credential is refused rather than adopted.
   */
  it('refuses signing the verification probe for an already-expired delegation (fresh ingestion)', async () => {
    const expiredSub = await client.generateRealmRoot();
    // Issue a short-lived delegation and let it lapse, matching how a stale
    // credential arrives at fresh ingestion.
    const expired = await client.issueRealmCred({
      ...realm,
      subjectPublicKey: expiredSub.publicKey,
      pathLen: 1,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: BigInt(Date.now() + 1_500) * 1_000_000n,
      caps: [],
      maxRealms: 0,
      maxNodes: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    const probe = await client.generateIdentity();

    await expect(
      client.issueAnchorCred({
        root: { source: { $case: 'inline', inline: expiredSub.seed } },
        rootPassphrase: undefined,
        parentChain: Buffer.from(expired.chain),
        member: probe.id,
        notBeforeUnixNanos: now(),
        notAfterUnixNanos: BigInt(Date.now() + 60_000) * 1_000_000n,
        caps: [],
        taints: [],
      }),
    ).rejects.toThrow(/expired/i);
  });

  /** What anchor kept when it dropped the ceiling: an expiry after the start. */
  it('still refuses a credential that expires before it starts', async () => {
    const member = await client.generateIdentity();

    await expect(
      client.issueAnchorCred({
        ...realm,
        member: member.id,
        notBeforeUnixNanos: now(),
        notAfterUnixNanos: inDays(-1),
        caps: [],
        taints: [],
      }),
    ).rejects.toThrow(/must be after not_before/);
  });
});

const now = (): bigint => BigInt(Date.now()) * 1_000_000n;
const inDays = (n: number): bigint =>
  BigInt(Date.now() + n * 86_400_000) * 1_000_000n;
