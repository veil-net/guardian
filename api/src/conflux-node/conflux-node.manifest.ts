import type { NodeRow, RealmRow } from '../database/schema';

/*
 * The documents guardian hands to conflux: **anchor's anchor manifest**, which
 * `conflux enrol` installs. Two kinds —
 *
 * - a commissioned machine's (`NodeManifest`), with the fields the issuing
 *   service supplies added: where and how to renew, and the telemetry suggestion;
 * - an operator's control manifest in CLI mode (`ControlManifest`): fixed-term,
 *   carrying the powers asked for, and nothing to renew with.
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

/**
 * What every manifest guardian writes carries: anchor's own fields, which
 * `conflux enrol` and `anchorctl start -manifest` read.
 */
export interface AnchorManifest {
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

  /**
   * The realm this machine is admitted to, as guardian names it: its realm ID.
   * anchor's own `mint-anchor` writes the issuing realm's public key here
   * instead. Nothing reads the field — anchor takes the realm from the chain,
   * and conflux carries it through untouched — so it is a label for a person
   * reading the document, and guardian's is the one its console shows.
   */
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

  /** The credential chain, base64. conflux rewrites a node's in place on renewal. */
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
   * first means a separated branch is still a working network with an address
   * to dial; the issuer's addresses follow, for while the link above holds.
   */
  bootstrap: string[];

  /**
   * Stream-fallback peers (`<AnchorID>@(tls|https)://...`) to dial when UDP is
   * blocked. Omitted when no genesis or upstream fallback peer is available.
   */
  fallbackPeers?: string[];

  /**
   * Compartment labels. Empty is the realm's default compartment. The chain
   * commits to exactly these, so the node starts under them and no others.
   */
  taints: string[];

  /**
   * Whether this machine sends its own internet traffic over the overlay
   * through an exit. **Always false here, and conflux obeys neither exit field
   * in a document anyway** — it passes both exit flags explicitly, because an
   * anchor whose routing changed because a document said so is the worst kind
   * of surprise; `exit` and `gateway` it reads only to print the exact `Next:`
   * command hint after `conflux enrol`. Written because the field is part of
   * anchor's shape.
   */
  useExit: false;
}

/** A commissioned machine's document: anchor's fields and the service's. */
export interface NodeManifest extends AnchorManifest {
  /**
   * Where to come back for a fresh chain. **Always set on a node's, never
   * conditional.**
   *
   * conflux treats a manifest with no renewal fields as fixed-term and lets it
   * lapse at the end of its first window — what an operator's control manifest
   * is meant to do, and a machine's never — and refuses one that names
   * `renewalAuth` but no URL. A test asserts it.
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
   * The UDP port a genesis node binds, from the port in its `publicAddr`.
   *
   * A genesis node is dialled at that address by every machine in the tree, so
   * it has to listen there; absent, anchor lets the kernel pick one. conflux
   * passes the manifest to `anchorctl start` and does not read this, so the
   * field is anchor's, and `conflux up --port` still overrides it. A member
   * node is dialled by nobody and has none.
   */
  listenPort?: number;

  /** `true` on genesis nodes: relay circuits for sub-realms (`conflux seed`). */
  relay?: true;

  /** `true` on forward-only gateway members (hint for `conflux enrol`). */
  gateway?: true;

  /** `true` on internet-exit gateway members (hint for `conflux enrol`). */
  exit?: true;

  /** `true` on PQC RAID data nodes (hint for `conflux enrol`; never carries S3 secrets). */
  dataNode?: true;

  /** TCP listen address for a genesis node's stream-fallback listener (e.g. `:443`). */
  fallbackListen?: string;

  /** ACME domain for a genesis node's stream-fallback TLS certificate. */
  fallbackDomain?: string;

  /** HTTPS path for a genesis node's stream-fallback listener (e.g. `/anchor`). */
  fallbackPath?: string;
}

/**
 * An operator's control manifest, in CLI mode: an anchor to send orders from,
 * installed with `conflux enrol` on the operator's own machine.
 *
 * Fixed-term, by having no renewal fields at all: conflux runs it to its expiry
 * and renews nothing, which is the point of a power handed out for a day at
 * most. Its own `guardian-cli-<hex>` compartment, so it exchanges data with
 * nothing; orders pass regardless. No `ipv4`, `export` or `listenPort`: it is
 * not a member anybody reaches, reports or dials.
 */
export interface ControlManifest extends AnchorManifest {
  /**
   * `false`: it carries no circuits for other members. anchor's manifest field,
   * which `anchorctl start` applies and conflux passes through; absent would
   * leave the anchor to decide from its own reachability, and an operator's
   * machine is nobody's relay. Whether it looks for peers on its LAN
   * (`lanDiscovery`) is that network's call, not the issuer's — the operator
   * passes `conflux up --lan-discovery no` for that.
   */
  relay: false;
}

/** What the caller supplies that is not on a row. */
export interface ManifestInputs {
  node: NodeRow;
  realm: RealmRow;
  genesis: string;
  identitySeed: Buffer;
  renewalSecret: string;
  /** The compartments this machine belongs in, already unsealed. */
  taints: string[];
  /** This guardian's genesis nodes as `host:port`, then the issuer's. */
  bootstrap: string[];
  /** This guardian's genesis fallback peers, then the issuer's. */
  fallbackPeers?: string[];
  apiUrl: string;
  /**
   * This deployment's collector and the node's own secret for it, or null
   * when no collector is configured.
   */
  collector: { settings: ExportSettings; secret: string } | null;
}

/** anchor's fields, which every document here starts from. */
interface AnchorFields {
  realm: Pick<RealmRow, 'realmId'>;
  genesis: string;
  identitySeed: Buffer;
  chain: string;
  notAfter: Date;
  /** When the chain was signed. */
  issuedAt: Date;
  bootstrap: string[];
  fallbackPeers?: string[];
  taints: string[];
}

function anchorManifest(fields: AnchorFields): Omit<AnchorManifest, 'useExit'> {
  return {
    formatVersion: 1,
    kind: 'anchor',
    realm: fields.realm.realmId,
    genesis: fields.genesis,
    identity: fields.identitySeed.toString('hex'),
    chain: fields.chain,
    notAfter: fields.notAfter.toISOString(),
    issuedAt: fields.issuedAt.toISOString(),
    bootstrap: fields.bootstrap,
    ...(fields.fallbackPeers?.length
      ? { fallbackPeers: fields.fallbackPeers }
      : {}),
    taints: fields.taints,
  };
}

/**
 * Builds a machine's document. One function, so there is one place that
 * decides what a machine is told.
 */
export function buildManifest(inputs: ManifestInputs): NodeManifest {
  const manifest: NodeManifest = {
    ...anchorManifest({
      ...inputs,
      chain: inputs.node.chain,
      notAfter: inputs.node.notAfter,
      // When the chain in this document was signed, which is what conflux
      // schedules its next renewal from: the last renewal, or commissioning.
      issuedAt: inputs.node.lastRenewedAt ?? inputs.node.issuedAt,
    }),
    renewalUrl: renewalUrl(inputs.apiUrl, inputs.node.id),
    renewalAuth: 'node-secret',
    renewalSecret: inputs.renewalSecret,
    useExit: false,
  };

  // IPv4 only for standard member nodes: genesis nodes run headless `conflux seed`
  // and forward-only gateway members skip overlay IPv4 allocation.
  if (
    inputs.node.role !== 'genesis' &&
    !inputs.node.gateway &&
    inputs.node.address &&
    !inputs.node.address.includes(':')
  ) {
    manifest.ipv4 = `${inputs.node.address}/${prefixLength(inputs.realm.cidr)}`;
  }

  if (inputs.node.role === 'genesis') {
    manifest.relay = true;
    const port = inputs.node.publicAddr
      ? dialPort(inputs.node.publicAddr)
      : null;
    if (port) {
      manifest.listenPort = port;
    }
    const fb = inputs.node.fallback;
    if (fb && fb.carriers !== 'none') {
      manifest.fallbackListen = `:${fb.listenPort}`;
      if (fb.tls === 'acme' && fb.domain) {
        manifest.fallbackDomain = fb.domain;
      }
      if (fb.carriers === 'https' || fb.carriers === 'both') {
        manifest.fallbackPath = fb.path;
      }
    }
  } else {
    if (inputs.node.gateway) manifest.gateway = true;
    if (inputs.node.exit) manifest.exit = true;
  }

  if (inputs.node.dataNode) {
    manifest.dataNode = true;
  }

  if (inputs.collector) {
    manifest.export = exportBlock({
      node: inputs.node,
      realm: inputs.realm,
      settings: inputs.collector.settings,
      collectorSecret: inputs.collector.secret,
    });
  }

  return manifest;
}

/** Where and how this deployment's nodes export: its collector, as configured. */
export interface ExportSettings {
  /** `host:port`, as `GUARDIAN_OTLP_ENDPOINT` names the collector. */
  endpoint: string;
  insecure: boolean;
  /** The stack CA's PEM, or null: see `exportCaCert`. */
  caCert: string | null;
  metricIntervalSeconds: number;
}

/** anchor's own metric export interval, which a block leaves unsaid. */
const DEFAULT_METRIC_INTERVAL_SECONDS = 60;

/**
 * A node's collector token: the credential half of its `Basic` header, and one
 * line of the collector's file. One function for both, so the line the
 * collector compares and the value the node sends cannot drift apart.
 */
export function collectorToken(nodeId: string, secret: string): string {
  return Buffer.from(`${nodeId}:${secret}`, 'utf8').toString('base64');
}

/**
 * A node's export block: `anchor.v1.ExportConfig`, field for field.
 *
 * Metrics, and flow records where the node was commissioned with them. Traces
 * and daemon logs are available and are not on: a daemon's logs are already on
 * the machine's own journal, and control-plane spans are a debugging tool
 * rather than something an operator reads. The block is seeded on the machine
 * at enrolment and never again, so changing any of it later is an edit to
 * `conflux.json` on the node and a restart.
 *
 * `headers` is how the node identifies itself to the collector:
 * `Authorization: Basic base64(nodeId:secret)`, which the collector's
 * `bearertokenauth` compares against one line per exporting node in a file this
 * guardian writes, so revoking a node removes its line and the collector
 * refuses it on the next connection. Per node rather than per realm, because
 * per realm makes revoking one node mean rotating every node in its realm, and
 * rotating means restarting each of them. It is a credential, and reaches the
 * manifest and nothing else.
 */
export function exportBlock(options: {
  node: Pick<NodeRow, 'id' | 'name' | 'role' | 'flows'>;
  realm: Pick<RealmRow, 'realmId' | 'name'>;
  settings: ExportSettings;
  /** The node's own collector secret, unsealed. */
  collectorSecret: string;
}): Record<string, unknown> {
  const { node, realm, settings } = options;

  return {
    enabled: true,
    endpoint: settings.endpoint,
    insecure: settings.insecure,
    // The stack's CA, under GUARDIAN_TLS=internal: what lets a node verify
    // caddy at the endpoint with nothing installed, which matters most behind
    // a tunnel, where the endpoint is this host's IP and everything else
    // presents Cloudflare's certificate.
    ...exportCaCert(settings.caCert, settings.insecure),
    metrics: true,
    // Flow records: one per flow per interval, with both ends, the
    // destination port and the bytes each way. The collector turns them into
    // counters (collector/config.yaml); docs/observability.md says what they
    // reveal and who may read them.
    flows: node.flows,
    // anchor's own default is 60 s, and a block at the default says nothing.
    // The system suite runs at 5 s.
    ...(settings.metricIntervalSeconds === DEFAULT_METRIC_INTERVAL_SECONDS
      ? {}
      : {
          metricIntervalNanos: settings.metricIntervalSeconds * 1_000_000_000,
        }),
    serviceName: 'anchord',
    headers: {
      authorization: `Basic ${collectorToken(node.id, options.collectorSecret)}`,
    },

    /**
     * **Without these, every node's metrics are indistinguishable.**
     *
     * anchor exports the `anchor_*` series under its own names and nothing
     * else; the collector turns resource attributes into labels, and they are
     * the only thing that says which node a series came from. A fleet
     * reporting into one Prometheus with no labels is one time series per
     * metric, overwritten by whichever node scraped last — which looks like
     * working telemetry right up until somebody asks about a specific node.
     *
     * Underscored keys rather than the dotted convention OpenTelemetry
     * prefers, because these become Prometheus label names directly and a
     * dot is not one. Letting the exporter sanitise them would work and would
     * mean the name an operator queries is not the name written here.
     *
     * `guardian_node` is the one guardian reads, and the collector replaces it
     * with the node its credential names. The rest are labels for a reader.
     */
    resourceAttributes: {
      guardian_node: node.id,
      guardian_node_name: node.name,
      guardian_realm: realm.realmId,
      guardian_realm_name: realm.name,
      guardian_role: node.role,
    },
  };
}

/** Builds an operator's control manifest: anchor's fields, and `relay: false`. */
export function controlManifest(
  fields: Omit<AnchorFields, 'taints'> & { taint: string },
): ControlManifest {
  return {
    ...anchorManifest({ ...fields, taints: [fields.taint] }),
    relay: false,
    useExit: false,
  };
}

/**
 * The port in a genesis node's `host:port`, or null when it is not one anchor
 * dials and conflux keeps.
 *
 * Every manifest's bootstrap list carries these, and conflux validates a renewed
 * list as a whole (`ValidatePeer`): one entry with a comma, an `@` that is not
 * an AnchorID, or a port that is not 1 to 65535 and it keeps the list it had,
 * for every machine. The same port is the genesis node's `listenPort`, which
 * anchord refuses past 65535. No IPv6 literal: the host takes no `:`.
 */
/**
 * Splits a validated genesis `publicAddr` (`host:port`, no IPv6 literals, port 1..65535).
 */
export function parseDialAddr(
  publicAddr: string,
): { host: string; port: number } | null {
  const match = /^([^\s:,@]+):(\d{1,5})$/.exec(publicAddr);
  if (!match) return null;
  const port = Number(match[2]);
  return port >= 1 && port <= 65_535 ? { host: match[1], port } : null;
}

export function dialPort(publicAddr: string): number | null {
  return parseDialAddr(publicAddr)?.port ?? null;
}

/**
 * An AnchorID as anchor prints it (`internal/id`): `anchor`, then 32 bytes in
 * unpadded lower-case base32, whose last character carries one bit. Exact, as
 * a node renewing presents it and its row is compared.
 */
export const ANCHOR_ID = /^anchor[a-z2-7]{51}[aq]$/;

/** As conflux's `ValidateAnchorID` reads one in a bootstrap entry: any case. */
export const PEER_ANCHOR_ID = new RegExp(ANCHOR_ID.source, 'i');

/**
 * Whether conflux keeps a bootstrap entry the issuer handed us: its
 * `ValidatePeer`, `[<AnchorID>@]host:port` with no comma and a decimal 16-bit
 * port, the host bracketed when it is an IPv6 literal. One entry it cannot read
 * and it keeps the list it had for every machine, so an issuer's entry that
 * fails this is left out rather than passed on.
 */
export function isPeer(entry: string): boolean {
  if (!entry || entry.includes(',')) return false;

  const at = entry.lastIndexOf('@');
  if (at >= 0 && !PEER_ANCHOR_ID.test(entry.slice(0, at))) {
    return false;
  }

  const hostPort = /^(?:\[([^\]]*)\]|([^:[\]]*)):(\d+)$/.exec(
    entry.slice(at + 1),
  );

  return !!(hostPort?.[1] || hostPort?.[2]) && Number(hostPort[3]) <= 65_535;
}

/**
 * The renewal endpoint for one node.
 *
 * The node id is in the path **and** in the bearer, and guardian requires the
 * two to agree. That costs an honest caller nothing — the manifest carries both
 * — and means a token cannot be pointed at another node to see how the answer
 * differs.
 */
export function renewalUrl(apiUrl: string, nodeId: string): string {
  return `${apiUrl.replace(/\/+$/, '')}/nodes/${nodeId}/credential`;
}

/**
 * The export block's `caCert`: the CA a node verifies the collector against,
 * carried inline so the machine needs nothing installed.
 *
 * anchor's `Secret` is protojson, so `inline` is the PEM's bytes in base64, not
 * the PEM text, and anchord reads it as PEM once decoded. Nothing for a
 * plaintext export, which has no certificate to verify, or with no CA
 * configured, which leaves anchord on the system pool.
 */
export function exportCaCert(
  pem: string | null,
  insecure: boolean,
): { caCert?: { inline: string } } {
  if (!pem || insecure) return {};

  return {
    caCert: { inline: Buffer.from(`${pem}\n`, 'utf8').toString('base64') },
  };
}

/**
 * Base64 of the JSON, which is packaging rather than protection.
 *
 * It carries an identity seed — and a node's a renewal bearer, an operator's a
 * credential with powers — so it is as secret as anything this API emits.
 * Encoding it keeps a single opaque string for an operator to be handed rather
 * than a JSON document somebody is tempted to hand-edit — and conflux refuses a
 * decomposed one anyway.
 */
export function encodeManifest(manifest: AnchorManifest): string {
  return Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64');
}

/** `10.20.0.0/24` → `24`. The realm's range is where a node's prefix comes from. */
function prefixLength(cidr: string): string {
  return cidr.split('/')[1] ?? '32';
}
