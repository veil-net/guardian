import { randomUUID } from 'node:crypto';

import type { InventoryFlowRow } from '../database/schema';
import type { InventoryQuery, ServiceRow } from './inventory.dto';
import { pairId, serviceRows, type Scope } from './inventory.view';

/**
 * The inventory as a CycloneDX 1.6 cryptography bill of materials: a
 * `cryptographic-asset` component for each protocol and each key exchange
 * seen, each service pair a component of its own, and the dependency graph
 * joining a pair to the protocol and key exchange it was seen with. A pair's
 * risk, blocker and the rest are properties, under `guardian:inventory:`.
 *
 * Validated against the official schema in the spec
 * (`testdata/cyclonedx/bom-1.6.schema.json`).
 */

const NS = 'guardian:inventory:';

/**
 * CycloneDX 1.6's protocol types, by anchor's protocol names; the rest,
 * QUIC, DTLS, OpenVPN and WireGuard among them, are `other`.
 */
const PROTOCOL_TYPES: Record<string, string> = {
  tls: 'tls',
  ssh: 'ssh',
  ikev2: 'ike',
  esp: 'ipsec',
};

type Property = { name: string; value: string };

interface Component {
  type: string;
  'bom-ref': string;
  name: string;
  description?: string;
  cryptoProperties?: Record<string, unknown>;
  properties?: Property[];
}

export interface CycloneDx {
  bomFormat: 'CycloneDX';
  specVersion: '1.6';
  serialNumber: string;
  version: 1;
  metadata: Record<string, unknown>;
  components: Component[];
  dependencies: { ref: string; dependsOn?: string[] }[];
}

const properties = (
  values: Record<string, string | number | boolean | null>,
): Property[] =>
  Object.entries(values)
    .filter(([, v]) => v !== null && v !== '')
    .map(([k, v]) => ({ name: NS + k, value: String(v) }));

/**
 * A protocol asset's identity: the protocol, and the version a TLS or DTLS
 * server chose. QUIC's handshake is TLS 1.3's, which its cipher suites say.
 */
function protocolOf(
  row: InventoryFlowRow,
): { ref: string; name: string; type: string; version?: string } | null {
  if (!row.protocol || row.keyExchange === 'none') return null;
  const p = row.protocol;
  if (
    p === 'tls' &&
    row.tlsVersion &&
    /^(3(\.0)?|ssl.*|0x0300)$/i.test(row.tlsVersion.trim())
  ) {
    return {
      ref: 'crypto/protocol/ssl@3',
      name: 'SSL 3',
      type: PROTOCOL_TYPES.tls,
      version: '3',
    };
  }
  const version =
    p === 'ssh' || p === 'ikev2'
      ? '2'
      : p === 'tls' || p === 'dtls'
        ? versionNumber(row.tlsVersion)
        : null;
  const names: Record<string, string> = {
    tls: version ? `TLS ${version}` : 'TLS',
    dtls: version ? `DTLS ${version}` : 'DTLS',
    quic: 'QUIC',
    ssh: 'SSH 2',
    ikev2: 'IKEv2',
    openvpn: 'OpenVPN',
    wireguard: 'WireGuard',
  };

  return {
    ref: `crypto/protocol/${p}${version ? `@${version}` : ''}`,
    name: names[p] ?? p.toUpperCase(),
    type: PROTOCOL_TYPES[p] ?? 'other',
    ...(version ? { version } : {}),
  };
}

/** `1.3` out of `TLS 1.3` or `DTLS 1.2`, or null. */
function versionNumber(label: string | null): string | null {
  return label ? (/(\d+\.\d+)$/.exec(label)?.[1] ?? null) : null;
}

/** A key exchange asset's ref, for a row that agreed one with a named group. */
function algorithmRef(row: InventoryFlowRow): string | null {
  if (!row.group || !['pqc', 'hybrid', 'classical'].includes(row.keyExchange)) {
    return null;
  }
  return `crypto/algorithm/${row.group}`;
}

function algorithm(row: InventoryFlowRow): Component {
  const group = row.group!;
  const pq = row.keyExchange === 'pqc' || row.keyExchange === 'hybrid';
  const size = /ml-?kem-?(512|768|1024)/i.exec(group)?.[1];
  const level = size ? { '512': 1, '768': 3, '1024': 5 }[size] : undefined;
  const primitive = pq
    ? 'kem'
    : group === 'rsa' || group === 'rsa_psk'
      ? 'pke'
      : 'key-agree';

  return {
    type: 'cryptographic-asset',
    'bom-ref': algorithmRef(row)!,
    name: group,
    cryptoProperties: {
      assetType: 'algorithm',
      algorithmProperties: {
        primitive,
        ...(size ? { parameterSetIdentifier: size } : {}),
        // NIST's categories for ML-KEM; none for a classical group, which a
        // quantum computer breaks; unsaid for a post-quantum group NIST did
        // not standardise.
        ...(!pq
          ? { nistQuantumSecurityLevel: 0 }
          : row.standing === 'nist' && level !== undefined
            ? { nistQuantumSecurityLevel: level }
            : {}),
        cryptoFunctions:
          primitive === 'kem'
            ? ['keygen', 'encapsulate', 'decapsulate']
            : primitive === 'pke'
              ? ['encrypt', 'decrypt']
              : ['keygen', 'keyderive'],
      },
    },
    properties: properties({
      keyExchange: row.keyExchange,
      standing: row.standing,
    }),
  };
}

function service(s: ServiceRow, systems: string[]): Component {
  return {
    type: 'application',
    'bom-ref': `service/${s.id}`,
    name: `${s.server}:${s.port}`,
    description:
      `${s.application ?? 'An unidentified application'} connecting to ` +
      `${s.server}:${s.port}/${s.transport}${s.protocol ? ` over ${s.protocol}` : ''}`,
    properties: properties({
      server: s.server,
      port: s.port,
      transport: s.transport,
      protocol: s.protocol,
      tlsVersion: s.tlsVersion,
      application: s.application,
      source: s.source,
      risk: s.risk,
      riskReason: s.riskReason,
      blocker: s.blocker,
      serverReady: s.serverReady,
      keyExchange: s.keyExchange,
      group: s.group,
      nodes: systems.join(', '),
      flows: s.flows,
      firstSeen: s.firstSeen,
      lastSeen: s.lastSeen,
    }),
  };
}

/** `GET /realms/:realmId/inventory/cbom`. */
export function cbom(
  scope: Scope,
  q: InventoryQuery,
  realm: { id: string; name: string },
): CycloneDx {
  const rows = scope.rows.filter(
    (r) => q.source === 'all' || r.source === q.source,
  );
  const services = serviceRows(scope, q);
  const names = new Map(scope.nodes.map((n) => [n.id, n.name]));

  const protocols = new Map<
    string,
    {
      name: string;
      type: string;
      version?: string;
      ciphers: Set<string>;
      algorithms: Set<string>;
    }
  >();
  const algorithms = new Map<string, Component>();
  const uses = new Map<string, Set<string>>();
  const systems = new Map<string, Set<string>>();

  for (const row of rows) {
    const id = pairId(row);
    const used = uses.get(id) ?? new Set<string>();
    uses.set(id, used);
    const seenBy = systems.get(id) ?? new Set<string>();
    seenBy.add(names.get(row.nodeId) ?? row.nodeId);
    systems.set(id, seenBy);

    const alg = algorithmRef(row);
    if (alg) {
      used.add(alg);
      if (!algorithms.has(alg)) algorithms.set(alg, algorithm(row));
    }

    const p = protocolOf(row);
    if (!p) continue;
    used.add(p.ref);
    const entry = protocols.get(p.ref) ?? {
      name: p.name,
      type: p.type,
      version: p.version,
      ciphers: new Set<string>(),
      algorithms: new Set<string>(),
    };
    if (row.cipher) entry.ciphers.add(row.cipher);
    if (alg) entry.algorithms.add(alg);
    protocols.set(p.ref, entry);
  }

  const sorted = <T>(m: Map<string, T>) =>
    [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const protocolComponents: Component[] = sorted(protocols).map(([ref, p]) => ({
    type: 'cryptographic-asset',
    'bom-ref': ref,
    name: p.name,
    cryptoProperties: {
      assetType: 'protocol',
      protocolProperties: {
        type: p.type,
        ...(p.version ? { version: p.version } : {}),
        ...(p.ciphers.size
          ? { cipherSuites: [...p.ciphers].sort().map((name) => ({ name })) }
          : {}),
        ...(p.algorithms.size
          ? { cryptoRefArray: [...p.algorithms].sort() }
          : {}),
      },
    },
  }));

  const serviceComponents = services.map((s) =>
    service(s, [...(systems.get(s.id) ?? [])].sort()),
  );
  const realmRef = `realm/${realm.id}`;

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date(scope.now).toISOString(),
      tools: {
        components: [
          {
            type: 'application',
            name: 'guardian',
            description:
              'VEILNET guardian post-quantum cryptographic inventory',
          },
        ],
      },
      component: {
        type: 'platform',
        'bom-ref': realmRef,
        name: realm.name,
        description:
          "Key exchanges observed in traffic from this realm's nodes",
      },
      properties: properties({
        realm: realm.id,
        window: q.window,
        source: q.source,
        policy: q.policy,
      }),
    },
    components: [
      ...protocolComponents,
      ...sorted(algorithms).map(([, c]) => c),
      ...serviceComponents,
    ],
    dependencies: [
      { ref: realmRef, dependsOn: services.map((s) => `service/${s.id}`) },
      ...services.map((s) => ({
        ref: `service/${s.id}`,
        dependsOn: [...(uses.get(s.id) ?? [])].sort(),
      })),
      ...protocolComponents.map((c) => ({ ref: c['bom-ref'] })),
      ...sorted(algorithms).map(([ref]) => ({ ref })),
    ],
  };
}

/**
 * Every realm's CBOM in one: `GET /inventory/cbom`. One platform component
 * per realm, each realm's services qualified by it (`realm/<id>/service/…`) so
 * the same pair in two realms stays two, and the cryptographic assets --
 * algorithms and protocols, which are the same thing wherever they are seen --
 * once each, their cipher suites and algorithms the union of every realm's.
 * Its metadata says how many realms, and the window, source and policy they
 * were read under.
 */
export function mergeBoms(
  boms: { realm: { id: string; name: string }; bom: CycloneDx }[],
  deployment: { name: string; at: Date },
  q: InventoryQuery,
): CycloneDx {
  const assets = new Map<string, Component>();
  const services: Component[] = [];
  const realms: Component[] = [];
  const dependencies: CycloneDx['dependencies'] = [];
  const assetDeps = new Set<string>();

  for (const { realm, bom } of boms) {
    const realmRef = `realm/${realm.id}`;
    const qualify = (ref: string) =>
      ref.startsWith('service/') ? `${realmRef}/${ref}` : ref;
    realms.push({
      type: 'platform',
      'bom-ref': realmRef,
      name: realm.name,
      description: "Key exchanges observed in traffic from this realm's nodes",
    });
    for (const c of bom.components) {
      if (c['bom-ref'].startsWith('service/')) {
        services.push({ ...c, 'bom-ref': qualify(c['bom-ref']) });
        continue;
      }
      const held = assets.get(c['bom-ref']);
      assets.set(c['bom-ref'], held ? mergeAsset(held, c) : c);
    }
    for (const d of bom.dependencies) {
      if (d.ref === realmRef || d.ref.startsWith('service/')) {
        dependencies.push({
          ref: qualify(d.ref),
          ...(d.dependsOn ? { dependsOn: d.dependsOn.map(qualify) } : {}),
        });
      } else {
        assetDeps.add(d.ref);
      }
    }
  }

  const sortedAssets = [...assets.values()].sort((a, b) =>
    a['bom-ref'] < b['bom-ref'] ? -1 : a['bom-ref'] > b['bom-ref'] ? 1 : 0,
  );
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: deployment.at.toISOString(),
      tools: {
        components: [
          {
            type: 'application',
            name: 'guardian',
            description:
              'VEILNET guardian post-quantum cryptographic inventory',
          },
        ],
      },
      component: {
        type: 'platform',
        'bom-ref': 'guardian',
        name: deployment.name,
        description: 'Every realm this guardian manages',
      },
      // What was asked, as each realm's own says it, beside how many.
      properties: properties({
        realms: boms.length,
        window: q.window,
        source: q.source,
        policy: q.policy,
      }),
    },
    components: [...realms, ...sortedAssets, ...services],
    dependencies: [
      { ref: 'guardian', dependsOn: realms.map((r) => r['bom-ref']) },
      ...dependencies,
      ...[...assetDeps].sort().map((ref) => ({ ref })),
    ],
  };
}

/** A protocol asset's properties, as `cbom` writes them. */
interface ProtocolProperties {
  type?: string;
  version?: string;
  cipherSuites?: { name: string }[];
  cryptoRefArray?: string[];
}

/** The same protocol seen in two realms: one asset, every cipher suite and algorithm. */
function mergeAsset(a: Component, b: Component): Component {
  const of = (c: Component): ProtocolProperties | null =>
    (c.cryptoProperties?.protocolProperties as
      ProtocolProperties | undefined) ?? null;
  const pa = of(a);
  const pb = of(b);
  if (!pa || !pb) return a;
  const ciphers = [
    ...new Set(
      [...(pa.cipherSuites ?? []), ...(pb.cipherSuites ?? [])].map(
        (c) => c.name,
      ),
    ),
  ].sort();
  const refs = [
    ...new Set([...(pa.cryptoRefArray ?? []), ...(pb.cryptoRefArray ?? [])]),
  ].sort();
  const merged: ProtocolProperties = {
    ...pa,
    ...(ciphers.length
      ? { cipherSuites: ciphers.map((name) => ({ name })) }
      : {}),
    ...(refs.length ? { cryptoRefArray: refs } : {}),
  };
  return {
    ...a,
    cryptoProperties: { ...a.cryptoProperties, protocolProperties: merged },
  };
}
