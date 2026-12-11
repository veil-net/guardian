import { deadlinesFor, type Deadline } from '../config/deadlines';
import type { Profile } from '../config/profiles';
import type {
  InventoryQuery,
  InventoryView,
  ServiceRow,
} from './inventory.dto';
import {
  SEVERITY,
  type Blocker,
  type Policy,
  type Risk,
} from './inventory.risk';
import { serviceRows, type Scope } from './inventory.view';

/**
 * The migration plan, worked out from one realm's inventory: every pair at
 * critical or high risk, gathered into the changes that fix them (one per
 * server that must change or tunnel that must be replaced, one per
 * application that must change), in two phases:
 * what is exposed now (critical) first, then what is open to harvest now,
 * decrypt later (high), each ranked by the at-risk flows its change fixes.
 * Pure, over the pairs `serviceRows` answers, so the plan is tested without a
 * database.
 */

/** The plan's two phases, in the order they are done. */
export type Phase = 'now' | 'later';

/**
 * What the change is: move off old TLS or RSA, offer a hybrid group, update a
 * client, replace a protocol that cannot be upgraded, or find out.
 */
export type ChangeKind =
  'upgrade' | 'hybrid' | 'client' | 'replace' | 'unclear';

/**
 * A pair as a step names it: its id, which the inventory and the detail
 * sheet know it by, and the facts the step's line says of it.
 */
export type PlanPair = Pick<
  ServiceRow,
  | 'id'
  | 'server'
  | 'port'
  | 'transport'
  | 'protocol'
  | 'tlsVersion'
  | 'application'
  | 'appProtocol'
  | 'keyExchange'
  | 'group'
  | 'serverReady'
>;

/** One change, and the pairs it fixes, worst first. */
export interface PlanStep {
  /** Unique in the realm: who must change, and what. */
  key: string;
  kind: ChangeKind;
  who: Blocker;
  /** The server's `name:port`, or the application. */
  subject: string;
  worst: 'critical' | 'high';
  /** Exposed now when any of its pairs is critical; else harvest now, decrypt later. */
  phase: Phase;
  flows: number;
  /** The most nodes any one of its pairs was observed on: at least this many. */
  machines: number;
  /** Only the client must change, and a server it reaches already negotiates post-quantum. */
  quickWin: boolean;
  pairs: PlanPair[];
}

/**
 * The pairs whose verdict the other policy moves: quantum-safe under NIST and
 * not under CNSA 2.0, which is what one policy would add to the plan and the
 * other take away. Grouped by what their key exchange agreed, as NIST reads
 * them: a group when one was named, else the kind of key exchange.
 */
export interface PolicyComparison {
  /** The policy the comparison is against: the one not asked for. */
  policy: Policy;
  pairs: number;
  /** Most pairs first. */
  groups: { group: string | null; keyExchange: string; pairs: number }[];
}

/** `GET /realms/:realmId/inventory/plan`. */
export interface PlanView extends Pick<
  InventoryView,
  'window' | 'source' | 'policy'
> {
  /** In the order to make them: exposed now first, then each phase by flows. */
  steps: PlanStep[];
  /** Pairs at critical or high risk, every one of which a step names. */
  atRisk: number;
  /** Their flows. */
  flows: number;
  other: PolicyComparison;
  /** The profile's dates under the policy, soonest first (`deadlines.ts`). */
  deadlines: Deadline[];
}

/**
 * What the plan fixes: critical and high, the tiers that have a blocker.
 * Medium -- post-quantum, but not NIST's or below CNSA 2.0 -- is at risk to
 * the inventory's figures (`inventory.risk.ts`), and no change on this plan.
 */
const planned = (s: ServiceRow) => s.risk === 'critical' || s.risk === 'high';

/** "1.3" from "TLS 1.3", "DTLS 1.2" or a bare "1.3": anchor writes crypto/tls's names. */
const versionNumber = (v: string) => v.replace(/^d?tls\s*v?/i, '');

/**
 * Whether a (D)TLS version is older than 1.3: a server on one is upgraded
 * before it can offer a hybrid exchange. The plan's rule, and the report's
 * for a probed endpoint.
 */
export const belowTls13 = (version: string) => versionNumber(version) !== '1.3';

function kindOf(who: Blocker, pairs: PlanPair[]): ChangeKind {
  if (who === 'client') return 'client';
  if (who === 'replace') return 'replace';
  if (who === 'unclear') return 'unclear';
  const oldTls = pairs.some(
    (s) =>
      (s.protocol === 'tls' || s.protocol === 'dtls') &&
      s.tlsVersion !== null &&
      belowTls13(s.tlsVersion),
  );
  if (oldTls || pairs.some((s) => s.group === 'rsa')) return 'upgrade';
  return 'hybrid';
}

const planPair = (s: ServiceRow): PlanPair => ({
  id: s.id,
  server: s.server,
  port: s.port,
  transport: s.transport,
  protocol: s.protocol,
  tlsVersion: s.tlsVersion,
  application: s.application,
  appProtocol: s.appProtocol,
  keyExchange: s.keyExchange,
  group: s.group,
  serverReady: s.serverReady,
});

/**
 * The plan's order: exposed now first, then the change that fixes the most
 * flows, then by subject. The console puts several realms' steps in the same,
 * and a readiness report its own steps among them.
 */
export const byPlanOrder = (
  a: Pick<PlanStep, 'flows' | 'subject'> & { worst: Risk },
  b: Pick<PlanStep, 'flows' | 'subject'> & { worst: Risk },
): number =>
  SEVERITY[a.worst] - SEVERITY[b.worst] ||
  b.flows - a.flows ||
  a.subject.localeCompare(b.subject);

/**
 * The plan over a realm's pairs, worst first as `serviceRows` gives them:
 * its steps, and the at-risk pairs and flows they cover.
 */
export function planOf(services: ServiceRow[]): {
  steps: PlanStep[];
  atRisk: number;
  flows: number;
} {
  const risky = services.filter(planned);
  const groups = new Map<
    string,
    { who: Blocker; subject: string; pairs: ServiceRow[] }
  >();
  for (const s of risky) {
    const who = s.blocker ?? 'unclear';
    const subject =
      who === 'client'
        ? (s.application ?? 'an unidentified application')
        : `${s.server}:${s.port}`;
    const key = `${who}|${subject}`;
    const g = groups.get(key) ?? { who, subject, pairs: [] };
    g.pairs.push(s);
    groups.set(key, g);
  }

  const steps = [...groups.entries()].map(([key, g]): PlanStep => {
    const pairs = g.pairs.map(planPair);
    const worst = g.pairs.some((s) => s.risk === 'critical')
      ? 'critical'
      : 'high';
    return {
      key,
      kind: kindOf(g.who, pairs),
      who: g.who,
      subject: g.subject,
      worst,
      phase: worst === 'critical' ? 'now' : 'later',
      flows: g.pairs.reduce((n, s) => n + s.flows, 0),
      machines: Math.max(...g.pairs.map((s) => s.machines)),
      quickWin: g.who === 'client' && g.pairs.some((s) => s.serverReady),
      pairs,
    };
  });
  steps.sort(byPlanOrder);

  return {
    steps,
    atRisk: risky.length,
    flows: risky.reduce((n, s) => n + s.flows, 0),
  };
}

/**
 * What separates the two policies over the same pairs: those quantum-safe
 * under NIST and not under CNSA 2.0, by what NIST read of their key exchange,
 * most first and, among equals, in the order the pairs were listed.
 */
export function comparisonOf(
  nist: ServiceRow[],
  cnsa: ServiceRow[],
  policy: Policy,
): PolicyComparison {
  const safeUnderCnsa = new Set(
    cnsa.filter((s) => s.risk === 'safe').map((s) => s.id),
  );
  const moved = nist.filter(
    (s) => s.risk === 'safe' && !safeUnderCnsa.has(s.id),
  );
  const groups = new Map<
    string,
    { group: string | null; keyExchange: string; pairs: number }
  >();
  for (const s of moved) {
    // A named group is the agreement; without one, the kind of key exchange.
    const key = s.group !== null ? `group:${s.group}` : `kex:${s.keyExchange}`;
    const g = groups.get(key) ?? {
      group: s.group,
      keyExchange: s.keyExchange,
      pairs: 0,
    };
    g.pairs += 1;
    groups.set(key, g);
  }

  return {
    policy,
    pairs: moved.length,
    groups: [...groups.values()].sort((a, b) => b.pairs - a.pairs),
  };
}

/**
 * `GET /realms/:realmId/inventory/plan`: the plan over every pair in the
 * query's source, never only the `MAX_SERVICES` an inventory lists, the same
 * rows under the other policy for the comparison, and the deployment's
 * profile's deadlines. The rows are read once, by the caller; each policy only
 * assesses them again.
 */
export function planView(
  scope: Scope,
  q: InventoryQuery,
  profile: Profile,
  precomputed?: ServiceRow[],
): PlanView {
  const other: Policy = q.policy === 'nist' ? 'cnsa' : 'nist';
  const asked = precomputed ?? serviceRows(scope, q);
  const otherwise = serviceRows(scope, { ...q, policy: other });
  const [nist, cnsa] =
    q.policy === 'nist' ? [asked, otherwise] : [otherwise, asked];

  return {
    window: q.window,
    source: q.source,
    policy: q.policy,
    ...planOf(asked),
    other: comparisonOf(nist, cnsa, other),
    deadlines: deadlinesFor(profile, q.policy),
  };
}
