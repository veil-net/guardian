import type { NodeRow, RealmRow } from '../database/schema';

/**
 * The document a commissioned machine is handed: **anchor's anchor manifest**,
 * with the fields the issuing service supplies added to it.
 *
 * The contract is `docs/contracts/guardian-node.md`, which two repositories
 * implement and neither owns. Anything here that disagrees with that document is
 * a bug here.
 *
 * `conflux/internal/enrol/manifest.go` is the consumer and holds it as
 * `map[string]json.RawMessage` — so every field conflux has no opinion about is
 * **round-tripped untouched** through a renewal, and guardian may add fields
 * that conflux ignores. What guardian must never do is add one conflux has to
 * *read* in order to work: a field older builds lack cannot become required
 * without a coordinated release, which is what `formatVersion` is for.
 */
export interface NodeManifest {
  /** `1`, compared for equality by conflux and by anchor. */
  formatVersion: 1;

  /**
   * `"anchor"`, also compared for equality.
   *
   * A `realm` manifest is refused by name — "a realm manifest mints anchors and
   * does not start one". Both are base64 of JSON holding a private key, so they
   * are indistinguishable at a glance, which is exactly why the field exists.
   */
  kind: 'anchor';

  /** anchor's name for the realm this machine is admitted to. */
  realm: string;

  /** Hex. The genesis root this machine pins, and the only trust anchor it has. */
  genesis: string;

  /**
   * The identity seed, hex — **inline, never a path.**
   *
   * conflux hands the whole document to `anchorctl start -manifest -` on stdin,
   * where it becomes an inline secret on the wire and never appears in a `ps`
   * listing. Decomposed to a file and named with `-identity` it is refused as
   * `identity: file is corrupt`, because anchorctl reads a path as an encrypted
   * container and an inline value as raw bytes.
   */
  identity: string;

  /** The credential chain, base64. conflux rewrites this in place on renewal. */
  chain: string;

  notAfter: string;
  issuedAt: string;

  /**
   * The genesis nodes of this guardian's own realm.
   *
   * **This is why the genesis tier exists.** A bootstrap list pointing at
   * whoever delegated this guardian stops answering the moment that delegation
   * lapses — and a fleet that cannot find a peer cannot be told anything,
   * including that it should renew. Pointing at the operator's own machines
   * means a separated branch is still a working network with an address to dial.
   */
  bootstrap: string[];

  /** Compartment labels. Empty unless the operator set some. */
  taints: string[];

  /**
   * The secret this anchor answers in-band telemetry under, hex.
   *
   * One value for the whole tree, generated once. Without it an anchor reports
   * to nobody at all, its own parent included — collection is default-closed in
   * anchor, and this is the half of the gate a signature cannot express.
   */
  telemetrySecret: string;

  /**
   * Where to come back for a fresh chain. **Always set, never conditional.**
   *
   * conflux defaults to `<apiBaseUrl>/ghosts/alpha/renew` when the field is
   * absent, which is correct for the public realm and catastrophic here: this
   * guardian serves no such route, so an omitted field would send its own nodes
   * to a 404 on its own host until their credentials lapsed. A test asserts it.
   */
  renewalUrl: string;

  /** `"node-secret"`. See the contract; conflux refuses an unknown value. */
  renewalAuth: 'node-secret';

  /** The complete `<nodeId>.<secret>` bearer, sent verbatim. */
  renewalSecret: string;

  /**
   * The overlay IPv4 this node was allocated, as a prefix.
   *
   * Optional, because anchor derives an IPv6 address from the identity and needs
   * no allocator. conflux reads this **once at import** and writes it into its
   * own configuration; it is not re-read on a later start.
   */
  ipv4?: string;

  /** `anchor.v1.ExportConfig`, field for field. Also seeded once at import. */
  export?: Record<string, unknown>;

  /**
   * Whether this machine offers itself as a way out to the public internet.
   *
   * **Always false here, and conflux would ignore it anyway.** conflux passes
   * both exit flags explicitly in whichever direction its own configuration sets
   * them, because "an anchor that became an internet exit because a document
   * said so is the worst kind of surprise". It is written because the field is
   * part of the shape, not because it decides anything.
   */
  useExit: false;
}

/** What the caller supplies that is not on a row. */
export interface ManifestInputs {
  node: NodeRow;
  realm: RealmRow;
  genesis: string;
  telemetrySecret: string;
  identitySeed: Buffer;
  renewalSecret: string;
  /**
   * The compartments this machine belongs in, already unsealed.
   *
   * Empty is a real answer: conflux reads it as "the issuer did not decide",
   * keeps no taint in its configuration, and mints one at first start while
   * saying so. Sending one is how a fleet ends up able to talk to itself — every
   * machine minting its own would be a set of one-machine networks.
   */
  taints: string[];
  /** `host:port` of every active genesis node. */
  bootstrap: string[];
  publicUrl: string;
  /** Null when this deployment has no collector configured. */
  exportConfig: Record<string, unknown> | null;
}

/**
 * Builds the document. One function, so there is one place that decides what a
 * machine is told.
 */
export function buildManifest(inputs: ManifestInputs): NodeManifest {
  const manifest: NodeManifest = {
    formatVersion: 1,
    kind: 'anchor',
    realm: inputs.realm.realmId,
    genesis: inputs.genesis,
    identity: inputs.identitySeed.toString('hex'),
    chain: inputs.node.chain,
    notAfter: inputs.node.notAfter.toISOString(),
    issuedAt: inputs.node.issuedAt.toISOString(),
    bootstrap: inputs.bootstrap,
    taints: inputs.taints,
    telemetrySecret: inputs.telemetrySecret,
    renewalUrl: renewalUrl(inputs.publicUrl, inputs.node.id),
    renewalAuth: 'node-secret',
    renewalSecret: inputs.renewalSecret,
    useExit: false,
  };

  if (inputs.node.address) {
    manifest.ipv4 = `${inputs.node.address}/${prefixLength(inputs.realm.cidr)}`;
  }

  if (inputs.exportConfig) {
    manifest.export = inputs.exportConfig;
  }

  return manifest;
}

/**
 * The renewal endpoint for one node.
 *
 * The node id is in the path **and** in the bearer, and guardian requires the
 * two to agree. That costs an honest caller nothing — the manifest carries both
 * — and means a token cannot be pointed at another node to see how the answer
 * differs.
 */
export function renewalUrl(publicUrl: string, nodeId: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/nodes/${nodeId}/credential`;
}

/**
 * Base64 of the JSON, which is packaging rather than protection.
 *
 * It carries an identity seed and a renewal bearer, so it is as secret as
 * anything this API emits. Encoding it keeps a single opaque string for an
 * operator to be handed rather than a JSON document somebody is tempted to
 * hand-edit — and conflux refuses a decomposed one anyway.
 */
export function encodeManifest(manifest: NodeManifest): string {
  return Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64');
}

/** `10.20.0.0/24` → `24`. The realm's range is where a node's prefix comes from. */
function prefixLength(cidr: string): string {
  return cidr.split('/')[1] ?? '32';
}
