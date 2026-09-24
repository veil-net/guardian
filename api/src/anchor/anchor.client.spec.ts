import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AnchorClient } from './anchor.client';
import { type AnchorConfig, loadAnchorConfig } from './anchor.config';
import { AnchorDaemon } from './anchor.daemon';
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
 * It needs `bin/anchord-linux-amd64`, which `setup.sh` checks for and the API
 * image bakes in. Missing, this fails rather than skips: a suite that silently
 * covers nothing on the machine where the binary is absent is a suite that
 * covers nothing on CI the day somebody forgets it.
 */
jest.setTimeout(60_000);

const BINARY = join(__dirname, '..', '..', '..', 'bin', 'anchord-linux-amd64');

describe('AnchorClient against a real anchord', () => {
  let runtimeDir: string;
  let daemon: AnchorDaemon;
  let client: AnchorClient;

  beforeAll(async () => {
    runtimeDir = mkdtempSync(join(tmpdir(), 'guardian-anchor-'));

    const config: AnchorConfig = {
      ...loadAnchorConfig({}),
      binary: BINARY,
      runtimeDir,
      credentialsDir: join(runtimeDir, 'creds'),
      socketPath: join(runtimeDir, 'd.sock'),
      tokenFile: join(runtimeDir, 'token'),
      pidFile: join(runtimeDir, 'anchord.pid'),
    };

    daemon = new AnchorDaemon(config);
    client = new AnchorClient(daemon, config);

    await client.ready();
  });

  afterAll(async () => {
    await daemon?.onApplicationShutdown();
    if (runtimeDir) rmSync(runtimeDir, { recursive: true, force: true });
  });

  it('draws an identity whose seed comes back inline', async () => {
    const identity = await client.generateIdentity();

    // Inline, and 32 bytes of it. The manifest carries this verbatim because
    // conflux hands the whole document to `anchorctl start -manifest -`; a seed
    // written to a file and named with -identity is refused as "file is
    // corrupt", which is a confusing way to learn the wrong format was made.
    expect(Buffer.from(identity.identity).length).toBe(32);
    expect(identity.id).toMatch(/^anchor/);

    // Nothing was written. The daemon keeps no copy, which is what lets the
    // seed be sealed into Postgres and exist on this host at no other point.
    expect(identity.savedTo).toBe('');
  });

  it('derives the same AnchorID from the same seed, twice', async () => {
    const identity = await client.generateIdentity();

    const derived = await client.deriveAnchorId({
      identity: { source: { $case: 'inline', inline: identity.identity } },
      identityPassphrase: undefined,
      realmRoot: undefined,
      staticIpv4: '',
    });

    // The address survives a reboot because it is derived rather than
    // assigned. This is that property, asserted once rather than assumed
    // everywhere.
    expect(derived.id).toBe(identity.id);
  });

  it('signs a chain that verifies against its root and not against another', async () => {
    const root = await client.generateRealmRoot();
    const other = await client.generateRealmRoot();
    const member = await client.generateIdentity();

    const { chain } = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: root.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      member: member.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(30),
      admin: false,
    });

    const good = await client.inspectCredential(Buffer.from(chain), {
      source: { $case: 'inline', inline: root.publicKey },
    });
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
    const genesis = await client.generateRealmRoot();
    const guardianRealm = await client.generateRealmRoot();

    const delegation = await client.issueRealmCred({
      root: { source: { $case: 'inline', inline: genesis.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      subjectPublicKey: guardianRealm.publicKey,
      pathLen: 1,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(30),
    });

    const parsedOnly = await client.inspectCredential(
      Buffer.from(delegation.chain),
      { source: { $case: 'inline', inline: genesis.publicKey } },
    );

    expect(parsedOnly.verified).toBe(false);
    expect(parsedOnly.verifyReason).toContain(
      'does not end in an anchor credential',
    );

    // And yet it reports a pathLen. Reading this one would be reading the
    // document rather than the tree.
    expect(parsedOnly.links.at(-1)?.pathLen).toBe(1);

    // The probe: one throwaway anchor under the delegated realm.
    const probe = await client.generateIdentity();
    const probed = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: guardianRealm.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.from(delegation.chain),
      member: probe.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(30),
      admin: false,
    });

    const verified = await client.inspectCredential(Buffer.from(probed.chain), {
      source: { $case: 'inline', inline: genesis.publicKey },
    });

    expect(verified.verified).toBe(true);
    expect(verified.realmPath).toEqual([
      genesis.realmId,
      guardianRealm.realmId,
    ]);
    expect(verified.cutDepth).toBe(0);

    // The signed budget, now read off a chain that was actually checked. This
    // is the number guardian enforces sub-realm minting against -- not `tier`,
    // which is a field in a JSON document guardian was handed.
    const delegationLink = verified.links.find(
      (l) => l.kind === CredentialLink_Kind.KIND_REALM,
    );
    expect(delegationLink?.pathLen).toBe(1);
  });

  /**
   * `notAfterUnixNanos` on the reply is the *earliest* expiry anywhere in the
   * chain, which is how guardian computes the date it cannot move: renewing its
   * own delegation does not change a shorter link above it.
   */
  it('reports the earliest expiry in the chain rather than the last link', async () => {
    const genesis = await client.generateRealmRoot();
    const realm = await client.generateRealmRoot();

    const delegation = await client.issueRealmCred({
      root: { source: { $case: 'inline', inline: genesis.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      subjectPublicKey: realm.publicKey,
      pathLen: 0,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(10),
    });

    const member = await client.generateIdentity();
    const { chain } = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: realm.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.from(delegation.chain),
      member: member.id,
      // Sixty days against a parent good for ten. anchor signs it -- a child
      // may be issued for longer than the parent that signed it, and usually
      // should be. What it does not do is *reach* longer.
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: inDays(60),
      admin: false,
    });

    const read = await client.inspectCredential(Buffer.from(chain), {
      source: { $case: 'inline', inline: genesis.publicKey },
    });

    const earliest = Number(read.notAfterUnixNanos / 1_000_000n);
    const credential = Number(read.anchorCredNotAfterUnixNanos / 1_000_000n);

    expect(credential).toBeGreaterThan(earliest);
    expect(earliest).toBeLessThan(Date.now() + 11 * 86_400_000);
  });

  /**
   * No ceiling, asserted rather than taken from prose.
   *
   * anchor used to refuse any credential past ninety days (`MaxCredLifetime`),
   * and Guardian leaned on that. anchor #31 removed it: a lifetime is the
   * issuer's to choose. So the ninety-day bound on GUARDIAN_NODE_CREDENTIAL_DAYS
   * is Guardian's own policy now -- nothing below it would stop a longer window
   * -- and this pins that, so the day anchor changes its mind again is a red
   * test rather than a surprise at issuance.
   */
  it("signs a credential past ninety days: the lifetime is the issuer's", async () => {
    const root = await client.generateRealmRoot();
    const member = await client.generateIdentity();
    const notAfter = inDays(91);

    const cred = await client.issueAnchorCred({
      root: { source: { $case: 'inline', inline: root.seed } },
      rootPassphrase: undefined,
      parentChain: Buffer.alloc(0),
      member: member.id,
      notBeforeUnixNanos: now(),
      notAfterUnixNanos: notAfter,
      admin: false,
    });

    // Signed in whole seconds, so compared to the second.
    expect(cred.notAfterUnixNanos / 1_000_000_000n).toBe(
      notAfter / 1_000_000_000n,
    );
  });

  /** What anchor kept when it dropped the ceiling: an expiry after the start. */
  it('still refuses a credential that expires before it starts', async () => {
    const root = await client.generateRealmRoot();
    const member = await client.generateIdentity();

    await expect(
      client.issueAnchorCred({
        root: { source: { $case: 'inline', inline: root.seed } },
        rootPassphrase: undefined,
        parentChain: Buffer.alloc(0),
        member: member.id,
        notBeforeUnixNanos: now(),
        notAfterUnixNanos: inDays(-1),
        admin: false,
      }),
    ).rejects.toThrow(/must be after not_before/);
  });
});

const now = (): bigint => BigInt(Date.now()) * 1_000_000n;
const inDays = (n: number): bigint =>
  BigInt(Date.now() + n * 86_400_000) * 1_000_000n;
