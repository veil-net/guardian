import { createHash } from 'node:crypto';

import type { InventoryFlowRow } from '../database/schema';
import { appProtocolOf } from './app-protocols';
import type {
  Change,
  InventoryQuery,
  InventoryView,
  MachineView,
  ServiceDetail,
  ServiceRow,
} from './inventory.dto';
import {
  assess,
  atRisk,
  blockerOf,
  SEVERITY,
  worse,
  type Assessment,
  type Blocker,
  type Policy,
  type Risk,
} from './inventory.risk';
import { why } from './inventory.why';

/**
 * What the inventory routes answer, from the rows of one realm's nodes: pure,
 * so every figure the console shows is tested without a database.
 */

/** The most service pairs one inventory answer lists; `total` counts the rest. */
export const MAX_SERVICES = 1000;

/** The most entries in each list of changes. */
export const MAX_CHANGES = 20;

/** A pair not seen for this long is "no longer observed". */
export const QUIET_MS = 86_400_000;

/** A node of the realm, as the views name it. */
export interface ScopeNode {
  id: string;
  name: string;
  realmId: string;
  flows: boolean;
}

/** What one realm's routes read: its active nodes, and their rows in the window. */
export interface Scope {
  nodes: ScopeNode[];
  /** Every row of those nodes last seen in the window, from either source. */
  rows: InventoryFlowRow[];
  now: number;
  /** The window's start, ms. */
  since: number;
}

/** The scope, and when each node last reported: what coverage and the machines say. */
export interface CoverageScope extends Scope {
  /** The newest row of each node, whatever the window. */
  lastRecord: Map<string, Date>;
}

/** A row and its risk. */
interface Assessed extends Assessment {
  row: InventoryFlowRow;
}

/** A service pair: an application reaching a service, on any of the realm's machines. */
interface Pair {
  id: string;
  rows: Assessed[];
  /**
   * The row its risk is read from: the worst assessed, the most recent of those
   * that names its blocker.
   */
  worst: Assessed;
  blocker: Blocker | null;
  firstSeen: Date;
  lastSeen: Date;
}

/** A pair's id: stable across reads, windows and policies. */
export function pairId(
  row: Pick<
    InventoryFlowRow,
    | 'source'
    | 'server'
    | 'serverPort'
    | 'transport'
    | 'protocol'
    | 'application'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.source,
        row.server,
        row.serverPort,
        row.transport,
        row.protocol ?? '',
        row.application ?? '',
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}

const assessRow = (row: InventoryFlowRow, policy: Policy): Assessment =>
  assess(row, policy);

/** A server as a client reaches it, whichever application does. */
const serverKey = (
  row: Pick<InventoryFlowRow, 'server' | 'serverPort' | 'transport'>,
) => JSON.stringify([row.server, row.serverPort, row.transport]);

/** The rows grouped into pairs, each with its risk. */
function pairsOf(rows: InventoryFlowRow[], policy: Policy): Pair[] {
  const byId = new Map<string, Assessed[]>();
  for (const row of rows) {
    const id = pairId(row);
    const list = byId.get(id) ?? [];
    list.push({ row, ...assessRow(row, policy) });
    byId.set(id, list);
  }

  return [...byId.entries()].map(([id, list]) => {
    let worst = list[0];
    for (const a of list) {
      if (
        worse(a.risk, worst.risk) ||
        (a.risk === worst.risk && a.row.lastSeen > worst.row.lastSeen)
      ) {
        worst = a;
      }
    }

    // Who must change, from every row at the worst risk: a server seen
    // refusing post-quantum it was offered is the decisive fact, then a client
    // that offered none. The pair is then read from the latest row that says
    // so, so its group, its evidence and its sentence are that row's.
    const tier = list.filter((a) => a.risk === worst.risk);
    const lagging = tier.some((a) => a.row.lagging === 'server')
      ? 'server'
      : tier.some((a) => a.row.lagging === 'client')
        ? 'client'
        : null;
    if (lagging && worst.row.lagging !== lagging) {
      worst = tier
        .filter((a) => a.row.lagging === lagging)
        .reduce((l, a) => (a.row.lastSeen > l.row.lastSeen ? a : l));
    }

    return {
      id,
      rows: list,
      worst,
      blocker: blockerOf(worst.risk, lagging, worst.row.protocol),
      firstSeen: list.reduce(
        (t, a) => (a.row.firstSeen < t ? a.row.firstSeen : t),
        list[0].row.firstSeen,
      ),
      lastSeen: list.reduce(
        (t, a) => (a.row.lastSeen > t ? a.row.lastSeen : t),
        list[0].row.lastSeen,
      ),
    };
  });
}

/**
 * Whether a client-blocked pair's server was seen quantum-safe with another
 * application, or from another machine: fix the client and it goes safe.
 */
function serverReady(
  pair: Pair,
  safeByServer: Map<string, Assessed[]>,
): boolean {
  if (pair.blocker !== 'client') return false;
  const app = pair.worst.row.application;
  const blockedOn = new Set(
    pair.rows.filter((a) => atRisk(a.risk)).map((a) => a.row.nodeId),
  );
  return (safeByServer.get(serverKey(pair.worst.row)) ?? []).some(
    (s) => s.row.application !== app || !blockedOn.has(s.row.nodeId),
  );
}

function safeByServer(rows: InventoryFlowRow[], policy: Policy) {
  const out = new Map<string, Assessed[]>();
  for (const row of rows) {
    const a = { row, ...assessRow(row, policy) };
    if (a.risk !== 'safe') continue;
    const key = serverKey(row);
    const list = out.get(key);
    if (list) list.push(a);
    else out.set(key, [a]);
  }
  return out;
}

function serviceRow(pair: Pair, ready: boolean): ServiceRow {
  const w = pair.worst.row;
  return {
    id: pair.id,
    server: w.server,
    port: w.serverPort,
    transport: w.transport,
    protocol: w.protocol,
    tlsVersion: w.tlsVersion,
    application: w.application,
    appProtocol: appProtocolOf(w.evidence),
    source: w.source as ServiceRow['source'],
    risk: pair.worst.risk,
    riskCode: pair.worst.code,
    riskReason: pair.worst.reason,
    keyExchange: w.keyExchange,
    group: w.group,
    blocker: pair.blocker,
    serverReady: ready,
    machines: new Set(pair.rows.map((a) => a.row.nodeId)).size,
    flows: pair.rows.reduce((n, a) => n + a.row.flows, 0),
    firstSeen: pair.firstSeen.toISOString(),
    lastSeen: pair.lastSeen.toISOString(),
  };
}

/** Worst risk first, then the most recently seen. */
const byUrgency = (a: ServiceRow, b: ServiceRow) =>
  SEVERITY[a.risk] - SEVERITY[b.risk] || b.lastSeen.localeCompare(a.lastSeen);

const inSource = (q: InventoryQuery) => (row: InventoryFlowRow) =>
  q.source === 'all' || row.source === q.source;

/** Every pair in the query's source, as rows, worst first. */
export function serviceRows(scope: Scope, q: InventoryQuery): ServiceRow[] {
  const ready = safeByServer(scope.rows, q.policy);
  return pairsOf(scope.rows.filter(inSource(q)), q.policy)
    .map((pair) => serviceRow(pair, serverReady(pair, ready)))
    .sort(byUrgency);
}

/** `GET /realms/:realmId/inventory`. */
export function inventoryView(
  scope: CoverageScope,
  q: InventoryQuery,
): InventoryView {
  const ready = safeByServer(scope.rows, q.policy);
  const pairs = pairsOf(scope.rows.filter(inSource(q)), q.policy);
  const services = pairs
    .map((pair) => serviceRow(pair, serverReady(pair, ready)))
    .sort(byUrgency);

  const summary = {
    pairs: services.length,
    safe: 0,
    critical: 0,
    high: 0,
    medium: 0,
    unassessed: 0,
    none: 0,
    blockedByServer: 0,
    blockedByClient: 0,
    blockedByProtocol: 0,
    blockedUnclear: 0,
    // Counted over every pair, not the `MAX_SERVICES` listed.
    serverReady: 0,
  };
  for (const s of services) {
    summary[s.risk] += 1;
    if (s.blocker === 'server') summary.blockedByServer += 1;
    else if (s.blocker === 'client') summary.blockedByClient += 1;
    else if (s.blocker === 'replace') summary.blockedByProtocol += 1;
    else if (s.blocker === 'unclear') summary.blockedUnclear += 1;
    if (s.serverReady) summary.serverReady += 1;
  }

  const reporting = new Set(scope.rows.map((r) => r.nodeId));
  const lastRecord = scope.nodes.reduce<Date | null>((t, n) => {
    const at = scope.lastRecord.get(n.id);
    return at && (!t || at > t) ? at : t;
  }, null);

  return {
    window: q.window,
    source: q.source,
    policy: q.policy,
    coverage: {
      machines: scope.nodes.length,
      observing: scope.nodes.filter((n) => n.flows).length,
      reporting: scope.nodes.filter((n) => reporting.has(n.id)).length,
      lastRecordAt: lastRecord?.toISOString() ?? null,
    },
    summary,
    services: services.slice(0, MAX_SERVICES),
    total: services.length,
    changes: changes(pairs, scope.now),
    trend: trend(pairs, scope),
  };
}

/**
 * What changed in the window, per pair.
 *
 * Became quantum-safe: the pair's latest assessed row is safe, and a row that
 * began before it was at risk; regressed, the reverse — a possible downgrade.
 * Either is dated when the latest row was first seen. No longer observed: last
 * seen more than a day ago, which is never "fixed": it may only have gone
 * quiet.
 */
function changes(pairs: Pair[], now: number): InventoryView['changes'] {
  const becameSafe: Change[] = [];
  const regressed: Change[] = [];
  const noLongerObserved: Change[] = [];

  for (const pair of pairs) {
    const change = (at: Date): Change => ({
      id: pair.id,
      server: pair.worst.row.server,
      port: pair.worst.row.serverPort,
      application: pair.worst.row.application,
      at: at.toISOString(),
    });

    if (now - pair.lastSeen.getTime() > QUIET_MS) {
      noLongerObserved.push(change(pair.lastSeen));
    }

    const assessed = pair.rows.filter((a) => a.risk !== 'unassessed');
    if (assessed.length < 2) continue;
    const latest = assessed.reduce((l, a) =>
      a.row.lastSeen > l.row.lastSeen ? a : l,
    );
    const earlier = assessed.filter(
      (a) => a.row.firstSeen < latest.row.firstSeen,
    );
    if (latest.risk === 'safe' && earlier.some((a) => atRisk(a.risk))) {
      becameSafe.push(change(latest.row.firstSeen));
    } else if (atRisk(latest.risk) && earlier.some((a) => a.risk === 'safe')) {
      regressed.push(change(latest.row.firstSeen));
    }
  }

  const newest = (list: Change[]) =>
    list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_CHANGES);

  return {
    becameSafe: newest(becameSafe),
    regressed: newest(regressed),
    noLongerObserved: newest(noLongerObserved),
  };
}

/**
 * Pairs seen, and quantum-safe, on each day of the window (UTC). A row counts
 * on every day between its first and last sighting, since the table keeps no
 * finer record of when; a pair's risk on a day is the worst of its rows that
 * day, as it is across the window.
 */
function trend(pairs: Pair[], scope: Scope): InventoryView['trend'] {
  const out: InventoryView['trend'] = [];
  const day = 86_400_000;
  const first = Math.floor(scope.since / day) * day;

  for (let start = first; start <= scope.now; start += day) {
    const end = start + day;
    let seen = 0;
    let safe = 0;
    for (const pair of pairs) {
      let risk: Risk | null = null;
      for (const a of pair.rows) {
        if (
          a.row.firstSeen.getTime() < end &&
          a.row.lastSeen.getTime() >= start &&
          (risk === null || worse(a.risk, risk))
        ) {
          risk = a.risk;
        }
      }
      // A pair with no cryptography is outside the share, as in the summary.
      if (risk === null || risk === 'none') continue;
      seen += 1;
      if (risk === 'safe') safe += 1;
    }
    out.push({
      day: new Date(start).toISOString().slice(0, 10),
      pairs: seen,
      safe,
    });
  }

  return out;
}

/** `GET /realms/:realmId/inventory/services/:id`, or null for an id not in scope. */
export function serviceDetail(
  scope: Scope,
  q: InventoryQuery,
  id: string,
  /** The scope read once for many details (the report's); one detail reads only what it needs. */
  index?: DetailIndex,
): ServiceDetail | null {
  const rows = index
    ? (index.byPair.get(id) ?? [])
    : scope.rows.filter((r) => pairId(r) === id);
  const pair = pairsOf(rows, q.policy)[0];
  if (!pair) return null;

  const ready = serverReady(
    pair,
    index?.safe ?? safeByServer(scope.rows, q.policy),
  );

  const names = new Map(scope.nodes.map((n) => [n.id, n]));
  const sightings = new Map<string, ServiceDetail['machines'][number]>();
  for (const { row: r } of [...pair.rows].sort(
    (a, b) => a.row.lastSeen.getTime() - b.row.lastSeen.getTime(),
  )) {
    const node = names.get(r.nodeId);
    const seen = sightings.get(r.nodeId) ?? {
      nodeId: r.nodeId,
      name: node?.name ?? r.nodeId,
      realmId: node?.realmId ?? '',
      flows: 0,
      lastSeen: r.lastSeen.toISOString(),
      peer: null,
    };
    seen.flows += r.flows;
    seen.lastSeen = r.lastSeen.toISOString();
    seen.peer = r.source === 'overlay' ? (r.peer ?? seen.peer) : null;
    sightings.set(r.nodeId, seen);
  }

  const key = serverKey(pair.worst.row);
  const server = index
    ? (index.byServer.get(key) ?? [])
    : scope.rows.filter((r) => serverKey(r) === key);
  const acceptsClassical = server.some((r) => r.keyExchange === 'classical')
    ? true
    : server.some((r) => r.keyExchange === 'pqc' || r.keyExchange === 'hybrid')
      ? false
      : null;

  return {
    ...serviceRow(pair, ready),
    why: why(pair.worst, pair.blocker, ready, q.policy),
    evidence: pair.worst.row.evidence,
    acceptsClassical,
    bytesToServer: pair.rows.reduce((n, a) => n + a.row.bytesToServer, 0),
    bytesToClient: pair.rows.reduce((n, a) => n + a.row.bytesToClient, 0),
    machines: [...sightings.values()].sort((a, b) =>
      b.lastSeen.localeCompare(a.lastSeen),
    ),
  };
}

/**
 * What `serviceDetail` reads of a scope, read once however many details are
 * asked of it (the readiness report asks for several a finding): its rows by
 * pair and by server, and each server's safe rows. One detail (the route's)
 * reads without it, and an unknown pair stops before the server is read.
 */
export interface DetailIndex {
  byPair: Map<string, InventoryFlowRow[]>;
  byServer: Map<string, InventoryFlowRow[]>;
  safe: ReturnType<typeof safeByServer>;
}

export function detailIndex(scope: Scope, q: InventoryQuery): DetailIndex {
  const byPair = new Map<string, InventoryFlowRow[]>();
  const byServer = new Map<string, InventoryFlowRow[]>();
  const add = (
    into: Map<string, InventoryFlowRow[]>,
    key: string,
    row: InventoryFlowRow,
  ) => {
    const list = into.get(key);
    if (list) list.push(row);
    else into.set(key, [row]);
  };
  for (const row of scope.rows) {
    add(byPair, pairId(row), row);
    add(byServer, serverKey(row), row);
  }
  return { byPair, byServer, safe: safeByServer(scope.rows, q.policy) };
}

/** `GET /realms/:realmId/inventory/machines`: every active node, by name. */
export function machinesView(
  scope: CoverageScope,
  q: InventoryQuery,
): MachineView[] {
  const byNode = new Map<string, InventoryFlowRow[]>();
  for (const row of scope.rows) {
    const list = byNode.get(row.nodeId);
    if (list) list.push(row);
    else byNode.set(row.nodeId, [row]);
  }

  return scope.nodes
    .map((node): MachineView => {
      const rows = byNode.get(node.id) ?? [];
      const pairs = pairsOf(rows, q.policy);
      const assessed = pairs.filter((p) => p.worst.risk !== 'none');
      const last = scope.lastRecord.get(node.id);
      return {
        nodeId: node.id,
        name: node.name,
        realmId: node.realmId,
        flows: node.flows,
        // What arrived is what arrived: a machine whose conflux.json turned the
        // observer on after commissioning is observing all the same.
        state:
          rows.length > 0
            ? 'observing'
            : node.flows
              ? 'silent'
              : 'not-observing',
        lastRecordAt: last ? last.toISOString() : null,
        records: rows.reduce((n, r) => n + r.flows, 0),
        safePct: assessed.length
          ? Math.floor(
              (100 * assessed.filter((p) => p.worst.risk === 'safe').length) /
                assessed.length,
            )
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
