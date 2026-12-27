import { X509Certificate, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { AnchorClient } from '../anchor/anchor.client';
import type { InspectCredentialResponse } from '../anchor/gen/anchor/v1/credentials';
import type { NodeRow, RealmRow } from '../database/schema';
import { inline, toNanos } from '../realm/realm.chain';
import { SUB_REALM_CAPS } from '../realm/realm.service';
import { givenCredential, ROOT } from '../testing/credential';
import { startSigner } from '../testing/signer';
import {
  issueNodeCredential,
  nodeCapabilities,
} from './conflux-node.credential';
import {
  buildManifest,
  encodeManifest,
  type NodeManifest,
} from './conflux-node.manifest';

/**
 * The sample node manifest consumers test against
 * (`docs/contracts/samples/node.manifest.b64`, contract "A sample").
 *
 * **A real document, and nobody's.** It is what guardian writes for a member
 * node, built by `buildManifest` and signed by the pinned `anchord` beneath
 * the CI tree (`ci/tree/`), whose keys are committed because nothing real
 * trusts them: every `anchord` anchor or conflux publishes is pinned to the
 * production or the dev genesis, and refuses this chain. Its node id is in no
 * database, its bearer and collector secret were drawn for it and open
 * nothing, and its `renewalUrl` names `guardian.example`, a reserved name
 * (RFC 2606) that is nobody's host.
 *
 * So a consumer can decode it, read every field, rewrite it as a renewal does
 * and round-trip the rest; it can start an anchor under it only with a build
 * pinned to the CI tree, which is a test build.
 *
 * This spec is what keeps it true. It mints one afresh on every run, so the
 * way it was made is exercised wherever the suite runs, and holds the
 * committed file to it: the same shape, a chain the signer verifies carrying
 * link for link the powers guardian delegates a sub-realm and admits a node
 * with, an identity that is the chain's subject, and the very bytes the
 * builder writes for its contents. A change to what guardian writes for a
 * node, or to those powers, fails here until the sample is made again:
 *
 *   ci/run.sh node:26-trixie-slim api env GUARDIAN_WRITE_SAMPLE=1 \
 *     pnpm test src/conflux-node/conflux-node.sample.spec.ts
 */
jest.setTimeout(120_000);

const SAMPLE = join(ROOT, 'docs', 'contracts', 'samples', 'node.manifest.b64');

/** The sample's own node id, which no deployment's database holds. */
const NODE_ID = 'c0ffee00-0000-4000-8000-000000000001';
/** Inside the CI tree's own delegation, which ends on 2036-11-01. */
const UNTIL = new Date('2036-10-31T00:00:00.000Z');
const REALM_NAME = 'field';
const CIDR = '10.30.0.0/24';
const API_URL = 'https://guardian.example';
const SETTINGS = {
  endpoint: 'guardian.example:443',
  insecure: false,
  metricIntervalSeconds: 60,
  /**
   * A self-signed certificate made for this file with `openssl req -x509`, its
   * key never kept: the shape of the stack CA a deployment under
   * `GUARDIAN_TLS=internal` writes here, and the CA of nothing.
   */
  caCert: `-----BEGIN CERTIFICATE-----
MIIB4TCCAWagAwIBAgIUBkBD2ztiKriv25hdb35WtHDW5EYwCgYIKoZIzj0EAwIw
JzElMCMGA1UEAwwcZ3VhcmRpYW4gc2FtcGxlIGNvbGxlY3RvciBDQTAeFw0yNjEx
MzAwNzUyNTNaFw0zNjExMjcwNzUyNTNaMCcxJTAjBgNVBAMMHGd1YXJkaWFuIHNh
bXBsZSBjb2xsZWN0b3IgQ0EwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAASFwbRaHwQ5
aYkspcmeaqZrv9gw6Eqwpl4vBct28k6Rp0lmPkc0YCYEVdD5hd+dGcj4aQeVwj0O
5m2dPdZtVj5ZfgRe27E5VmjG1pciwZhrxAEiYJHMJ8htyJJndILHRNKjUzBRMB0G
A1UdDgQWBBQWkkhFAkIC/QRgNcFGgn7n2S6D8zAfBgNVHSMEGDAWgBQWkkhFAkIC
/QRgNcFGgn7n2S6D8zAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA2kAMGYC
MQDPtQgjGcjR4/syhiw5x0Zrp/KFnkxFA3J8ow48b267PPTO3+IXKiUbE7M8Spzj
aaMCMQDQHfJyuWBW9XJqeM7YPFdsySbWqdgqwpnAUWL0/QlWaq8jV9iT/Jv2iICA
xEDZGnY=
-----END CERTIFICATE-----`,
};

type ExportBlock = {
  flows: boolean;
  serviceName: string;
  headers: { authorization: string };
  caCert: { inline: string };
  resourceAttributes: Record<string, string>;
};
type SampleManifest = NodeManifest & { export: ExportBlock };

const given = givenCredential();
const genesis = inline(given.genesis);
const open = (manifest: string) =>
  JSON.parse(
    Buffer.from(manifest, 'base64').toString('utf8'),
  ) as SampleManifest;

/** A document's fields by name, its export block's and its labels' among them. */
const shape = (doc: SampleManifest) => ({
  manifest: Object.keys(doc),
  export: Object.keys(doc.export),
  labels: Object.keys(doc.export.resourceAttributes),
});

/** The node's row and its realm's, as far as a manifest reads them. */
const rows = (of: {
  realmId: string;
  chain: string;
  notAfter: Date;
  issuedAt: Date;
}) => ({
  node: {
    id: NODE_ID,
    name: 'node-sample',
    role: 'member',
    flows: true,
    address: '10.30.0.20',
    publicAddr: null,
    chain: of.chain,
    notAfter: of.notAfter,
    issuedAt: of.issuedAt,
    lastRenewedAt: null,
  } as unknown as NodeRow,
  realm: { realmId: of.realmId, name: REALM_NAME, cidr: CIDR } as RealmRow,
});

/** The document `ConfluxNodeService.manifestFor` writes from those rows. */
const write = (
  of: Parameters<typeof rows>[0] & {
    genesis?: string;
    identity: Buffer;
    renewalSecret: string;
    collectorSecret: string;
  },
) => {
  const { node, realm } = rows(of);

  return encodeManifest(
    buildManifest({
      node,
      realm,
      genesis: of.genesis ?? given.credential.genesis,
      identitySeed: of.identity,
      renewalSecret: of.renewalSecret,
      taints: [REALM_NAME],
      bootstrap: ['genesis-1.guardian.example:4700'],
      apiUrl: API_URL,
      collector: { settings: SETTINGS, secret: of.collectorSecret },
    }),
  );
};

describe('the sample node manifest', () => {
  let client: AnchorClient;
  let stop: () => Promise<void>;
  let anchorIdOf: (identity: Buffer) => Promise<string>;
  /** One made on this run, as the committed one was made. */
  let minted: string;
  let sample: string;
  /** Each one's chain as the signer reads it beneath the CI tree's genesis. */
  let read: {
    sample: InspectCredentialResponse;
    minted: InspectCredentialResponse;
  };

  /**
   * A sub-realm beneath the CI tree's guardian realm, delegated as guardian
   * delegates one; a member admitted to it as guardian admits a node; and its
   * document. Signed to the tree's own end, where a deployment signs ninety
   * days: a sample that lapsed would be one no consumer's test could load.
   */
  const mint = async () => {
    const sub = await client.generateRealmRoot();
    // One level below the guardian realm's own, read from its verified
    // chain, as `RealmService.mint` signs a sub-realm.
    const above = await client.inspectCredential(given.chain, genesis);
    const delegation = await client.issueRealmCred({
      root: inline(given.key),
      rootPassphrase: undefined,
      parentChain: given.chain,
      subjectPublicKey: sub.publicKey,
      pathLen: above.links.at(-1)!.pathLen - 1,
      notBeforeUnixNanos: toNanos(new Date()),
      notAfterUnixNanos: toNanos(UNTIL),
      caps: SUB_REALM_CAPS,
      maxRealms: 0,
      maxNodes: 0,
    });
    const identity = await client.generateIdentity();
    // Any number of days: the realm's own date is the nearer, and clamps it.
    const credential = await issueNodeCredential({
      client,
      realm: {
        parentRealmId: 'guardian',
        notAfter: UNTIL,
        chain: Buffer.from(delegation.chain).toString('base64'),
      } as RealmRow,
      rootSeed: sub.seed,
      anchorId: identity.id,
      taints: [REALM_NAME],
      caps: nodeCapabilities({
        observer: false,
        flows: true,
        dataNode: false,
      }),
      days: 36_500,
      resignable: true,
    });

    return write({
      realmId: sub.realmId,
      chain: credential.chain,
      notAfter: new Date(credential.notAfter),
      issuedAt: new Date(credential.issuedAt),
      identity: Buffer.from(identity.identity),
      renewalSecret: `${NODE_ID}.${randomBytes(32).toString('base64url')}`,
      collectorSecret: randomBytes(32).toString('base64url'),
    });
  };

  beforeAll(async () => {
    ({ client, stop, anchorIdOf } = await startSigner('sample'));
    minted = await mint();

    if (process.env.GUARDIAN_WRITE_SAMPLE === '1') {
      mkdirSync(dirname(SAMPLE), { recursive: true });
      writeFileSync(SAMPLE, minted);
    }
    if (!existsSync(SAMPLE)) {
      throw new Error(
        `No sample at ${SAMPLE}. Make it: GUARDIAN_WRITE_SAMPLE=1 pnpm test ` +
          'src/conflux-node/conflux-node.sample.spec.ts',
      );
    }
    sample = readFileSync(SAMPLE, 'utf8');

    const inspect = (manifest: string, root: ReturnType<typeof inline>) =>
      client.inspectCredential(
        Buffer.from(open(manifest).chain, 'base64'),
        root,
      );
    const sampleGenesis = inline(Buffer.from(open(sample).genesis, 'hex'));
    const [ofSample, ofMinted] = await Promise.all([
      inspect(sample, sampleGenesis),
      inspect(minted, genesis),
    ]);
    read = { sample: ofSample, minted: ofMinted };
  });

  afterAll(() => stop?.());

  it('has every field guardian writes for a member node today, and no other', () => {
    expect(shape(open(sample))).toEqual(shape(open(minted)));
  });

  it('is byte for byte what the builder writes for its contents', () => {
    const doc = open(sample);
    const [id, collectorSecret] = Buffer.from(
      doc.export.headers.authorization.replace(/^Basic /, ''),
      'base64',
    )
      .toString('utf8')
      .split(':');

    expect(id).toBe(NODE_ID);
    expect(
      write({
        genesis: doc.genesis,
        realmId: doc.realm,
        chain: doc.chain,
        notAfter: new Date(doc.notAfter),
        issuedAt: new Date(doc.issuedAt),
        identity: Buffer.from(doc.identity, 'hex'),
        renewalSecret: doc.renewalSecret,
        collectorSecret,
      }),
    ).toBe(sample);
  });

  it('says what the contract says of a member node’s manifest', () => {
    const doc = open(sample);

    // §1: the envelope, compared for equality on the other side.
    expect(doc.formatVersion).toBe(1);
    expect(doc.kind).toBe('anchor');
    expect(doc.identity).toMatch(/^[0-9a-f]{128}$/);
    expect(doc.genesis).toMatch(/^[0-9a-f]{5184}$/);
    expect(open(minted).genesis).toBe(given.credential.genesis);
    // §2, §3: where it renews, and with what. The bearer names the node the
    // URL names; the host is nobody's.
    expect(doc.renewalUrl).toBe(`${API_URL}/nodes/${NODE_ID}/credential`);
    expect(doc.renewalAuth).toBe('node-secret');
    expect(doc.renewalSecret).toMatch(
      new RegExp(`^${NODE_ID}\\.[A-Za-z0-9_-]{43}$`),
    );
    // §1: a member is dialled by nobody, and is told no exit.
    expect(doc).not.toHaveProperty('listenPort');
    expect(doc.useExit).toBe(false);
    expect(doc.ipv4).toBe('10.30.0.20/24');
    expect(doc.taints).toEqual([REALM_NAME]);
    // §5: its block, with flow records on, labelled with the node.
    expect(doc.export.flows).toBe(true);
    expect(doc.export.serviceName).toBe('anchord');
    expect(doc.export.resourceAttributes).toMatchObject({
      guardian_node: NODE_ID,
      guardian_node_name: 'node-sample',
      guardian_role: 'member',
    });
    // anchor's Secret: base64 of the PEM, which parses as a certificate.
    const ca = new X509Certificate(
      Buffer.from(doc.export.caCert.inline, 'base64'),
    );
    expect(ca.subject).toBe('CN=guardian sample collector CA');
  });

  it('carries a chain the pinned signer verifies beneath the CI tree, to the date it says', async () => {
    for (const which of ['sample', 'minted'] as const) {
      const doc = open(which === 'sample' ? sample : minted);
      const chain = read[which];

      expect(chain.verified).toBe(true);
      expect(chain.cutDepth).toBe(0);
      // The realm the document names is the realm the chain admits it to.
      expect(chain.realmPath.at(-1)).toBe(doc.realm);
      expect(chain.anchorCredNotAfterUnixNanos).toBe(
        toNanos(new Date(doc.notAfter)),
      );
      expect(Date.parse(doc.notAfter)).toBe(UNTIL.getTime());
      // And the identity beside it is the anchor the chain admits: what a
      // build pinned to this tree starts as.
      expect(chain.links.at(-1)!.subject).toBe(
        await anchorIdOf(Buffer.from(doc.identity, 'hex')),
      );
    }
  });

  it('carries the powers guardian delegates a sub-realm and admits a node with, link for link', () => {
    const sameGenesis = open(sample).genesis === open(minted).genesis;
    const links = (chain: InspectCredentialResponse) =>
      chain.links.map((link) => ({
        kind: link.kind,
        pathLen: link.pathLen,
        caps: link.caps,
        // Taint tags are derived under the genesis pin, so digests match byte
        // for byte when both chains share a genesis and are checked for
        // presence/width when the committed sample comes from ci/tree/.
        taints: sameGenesis
          ? link.taintDigest.toString('hex')
          : link.taintDigest.length,
      }));

    // `SUB_REALM_CAPS` and what `issueNodeCredential` asks for: a change to
    // either makes a chain the committed one no longer matches.
    expect(links(read.sample)).toEqual(links(read.minted));
  });
});
