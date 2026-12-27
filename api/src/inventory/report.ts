import { CATALOGUE, type EvidenceId, type Framework } from '../audit/catalogue';
import type { GuardianRole } from '../auth/roles';
import { slug } from '../common/files';
import {
  deadlinesFor,
  dueBy,
  type Deadline,
  type DeadlineScope,
} from '../config/deadlines';
import { PROFILE_NAME, type Profile } from '../config/profiles';
import type { CertificateView, EndpointView } from '../pki/pki.dto';
import type { NarrativeView } from './agent-plan.service';
import type {
  Change,
  InventoryQuery,
  InventoryView,
  MachineView,
  ServiceRow,
} from './inventory.dto';
import {
  belowTls13,
  byPlanOrder,
  planView,
  type ChangeKind,
  type PlanStep,
  type PolicyComparison,
} from './inventory.plan';
import {
  assessCertificate,
  assessEndpoint,
  type Blocker,
  type RiskCode,
} from './inventory.risk';
import {
  inventoryView,
  machinesView,
  detailIndex,
  serviceDetail,
  type DetailIndex,
  serviceRows,
  type CoverageScope,
} from './inventory.view';
import {
  FINDINGS,
  LEFT_OUT,
  type FindingSpec,
  type Severity,
} from './findings';

/**
 * The readiness report: everything Discover knows of one realm, or of every
 * realm, as one document an assessor reads -- an executive summary, the
 * scope and what was left out, the findings numbered by what the risk
 * function decided, the plan's steps against the profile's deadlines, what
 * already holds, the controls it evidences, and the coverage behind it.
 *
 * Pure, over what the routes already read: each realm's scope, composed by
 * `inventoryView`, `serviceRows`, `planView`, `machinesView` and
 * `serviceDetail`, guardian's probed endpoints and issued certificates, and
 * the AI agent's written sections when it carries them (`narrative`), shown
 * beside the figures as the agent's. No risk, plan or figure is worked out here a second time. The pair list
 * itself is the CBOM and the CSV, which the appendix names.
 */

export const REPORT_FORMAT = 'guardian-readiness-report/1';

/** At most this many example pairs in a finding. */
export const EXAMPLES = 3;

/** The evidence items whose controls a report names. */
const REPORT_EVIDENCE: EvidenceId[] = [
  'cbom',
  'tls-probes',
  'certificate-inventory',
  'monitoring-coverage',
];

/** The framework of the catalogue a profile's assessor reads first. */
const PROFILE_FRAMEWORK: Record<Profile, Framework['id']> = {
  'us-dod': 'nist-800-53',
  'au-ism': 'ism',
  'uk-mod': 'iso27001',
};

/** `pqc-<realm>-<date>`, the CBOM's and CSV's name, in characters no header or file system minds. */
export const exportName = (realm: string, at: Date): string =>
  `pqc-${slug(realm)}-${at.toISOString().slice(0, 10)}`;

/** One realm in scope, as the routes read it. */
export interface RealmScope {
  realm: { id: string; name: string; cidr: string };
  scope: CoverageScope;
}

export interface ReportInput {
  id: string;
  generatedAt: Date;
  q: InventoryQuery;
  profile: Profile;
  marking: string;
  /** What the guardian is called: who controls the report. */
  deployment: string;
  preparedBy: { username: string; role: GuardianRole | null };
  /** Every active realm was asked for, rather than one. */
  all: boolean;
  realms: RealmScope[];
  /** The active realms a one-realm report leaves out. */
  others: string[];
  endpoints: EndpointView[];
  certificates: CertificateView[];
  /** A manager's report: only the TLS endpoints and certificates they made. */
  madeByOnly?: boolean;
  /** The AI agent's written sections it carries, when an agent wrote them (`agent-plan.service.ts`). */
  narrative?: ReportNarrative | null;
}

/** An AI agent's written sections, shown beside the computed figures and labelled as its own. */
export type ReportNarrative = Omit<NarrativeView, 'realmId'>;

/** Where a finding or a step is due: now, a deadline, or nothing to fix. */
export type Due = 'now' | Deadline | null;

export interface ReportExample {
  realm: string;
  service: string;
  application: string | null;
  appProtocol: string | null;
  /** Its verdict's code: what the key exchange is said to be (`unreadable` for one it cannot read). */
  riskCode: RiskCode;
  protocol: string | null;
  tlsVersion: string | null;
  keyExchange: string;
  group: string | null;
  seenBy: string[];
  why: string;
}

export interface ReportEndpoint {
  host: string;
  port: number;
  serverName: string | null;
  outcome: EndpointView['outcome'];
  probedAt: string | null;
  version: string | null;
  group: string | null;
  signature: string | null;
  /** Its rating, from its last probe; null for one not probed or unreachable. */
  code: RiskCode | null;
  /** A finding already counting it: a server the flows saw too. */
  alsoIn: string | null;
}

export interface ReportCertificate {
  serial: string;
  commonName: string;
  issuer: string;
  keyAlgorithm: string;
  keyClass: CertificateView['keyClass'];
  notAfter: string;
  status: CertificateView['status'];
}

export interface ReportFinding {
  id: string;
  title: string;
  severity: Severity;
  /** Guardian's endpoints and certificates, whatever the realm scope. */
  guardianWide: boolean;
  /** What it counts: pairs, or endpoints and certificates. */
  count: number;
  pairs: number;
  endpoints: number;
  certificates: number;
  /** Nodes that saw its pairs. */
  nodes: number;
  realms: string[];
  /** Its pairs by who must change, and its certificates by the issuer. */
  who: Partial<Record<Blocker | 'issuer', number>>;
  owner: string;
  steps: string[];
  due: Due;
  description: string;
  significance: string;
  remediation: string;
  fixCheck: string;
  examples: ReportExample[];
  /** Its endpoints, and certificates, by name. */
  affected: { endpoints: ReportEndpoint[]; certificates: ReportCertificate[] };
  /** Findings that count what it also found. */
  seeAlso: string[];
}

export interface ReportStep extends Omit<
  PlanStep,
  'key' | 'kind' | 'who' | 'worst' | 'phase'
> {
  id: string;
  /** Its realm, or null for guardian's own endpoints and certificates. */
  realm: string | null;
  kind: ChangeKind | 'reissue';
  who: Blocker | 'issuer';
  worst: 'critical' | 'high' | 'medium';
  phase: 'now' | 'later' | 'signatures';
  findings: string[];
  due: Due;
}

export interface ReadinessReport {
  format: typeof REPORT_FORMAT;
  id: string;
  generatedAt: string;
  /** The newest record any node in scope sent. */
  asOf: string | null;
  profile: { id: Profile; name: string };
  marking: string;
  deployment: string;
  preparedBy: ReportInput['preparedBy'];
  window: InventoryQuery['window'];
  source: InventoryQuery['source'];
  policy: InventoryQuery['policy'];
  period: { from: string; to: string };
  scope: {
    all: boolean;
    realms: { id: string; name: string; cidr: string }[];
    coverage: InventoryView['coverage'];
    endpoints: { watched: number; probed: number };
    certificates: number;
    exclusions: { what: string; why: string }[];
  };
  summary: InventoryView['summary'];
  posture: {
    /** The worst open finding's, or `clear` with none at risk. */
    level: Exclude<Severity, 'informational'> | 'clear';
    /** Open findings at each severity, by what they count. */
    open: Record<Severity, number>;
    /** Pairs that carry cryptography, and of them the quantum-safe. */
    cryptographic: number;
    safe: number;
  };
  findings: ReportFinding[];
  steps: ReportStep[];
  deadlines: Deadline[];
  /**
   * What each severity is to be acted on by, for the method's rating
   * criteria: the soonest due of the findings it rates under this policy.
   */
  actBy: Record<Exclude<Severity, 'informational'>, Due>;
  /** What the other policy would move. */
  other: Pick<PolicyComparison, 'policy' | 'pairs'>;
  holding: {
    overlaySafe: number;
    groups: { group: string; pairs: number }[];
    endpoints: { holding: number; probed: number };
    certificates: { pqc: number; live: number };
  };
  changes: Record<
    keyof InventoryView['changes'],
    (Change & { realm: string })[]
  >;
  trend: InventoryView['trend'];
  compliance: {
    framework: Framework['id'];
    frameworkName: string;
    control: string;
    title: string;
    evidence: EvidenceId[];
  }[];
  /** The AI agent's sections, beside the computed figures; null when no agent wrote any. */
  narrative: ReportNarrative | null;
  appendix: {
    nodes: (MachineView & { realm: string })[];
    endpoints: ReportEndpoint[];
    certificates: ReportCertificate[];
    files: { cbom: string; csv: string[] };
  };
}

const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'informational'];

/** A realm's pairs, rated, with what each was read from. */
interface Rated {
  realm: RealmScope;
  rows: ServiceRow[];
  view: InventoryView;
  steps: PlanStep[];
  other: PolicyComparison;
  machines: MachineView[];
}

const key = (realmId: string, id: string) => `${realmId}|${id}`;

/** What a change of each kind is due by, after the critical. */
const STEP_SCOPES: Record<ReportStep['kind'], DeadlineScope[]> = {
  upgrade: ['tls', 'key-exchange'],
  hybrid: ['key-exchange'],
  client: ['key-exchange'],
  replace: ['key-exchange'],
  unclear: ['key-exchange'],
  reissue: ['signatures'],
};

export function readinessReport(input: ReportInput): ReadinessReport {
  const { q } = input;
  const deadlines = deadlinesFor(input.profile, q.policy);
  const due = (scopes: DeadlineScope[]): Due => dueBy(deadlines, scopes);

  // Each realm's rows by pair and by server, read once for every finding's
  // nodes and examples.
  const indexes = new Map<RealmScope, DetailIndex>(
    input.realms.map((r) => [r, detailIndex(r.scope, q)]),
  );

  const rated: Rated[] = input.realms.map((r) => {
    const rows = serviceRows(r.scope, q);
    const plan = planView(r.scope, q, input.profile, rows);
    return {
      realm: r,
      rows,
      view: inventoryView(r.scope, q),
      steps: plan.steps,
      other: plan.other,
      machines: machinesView(r.scope, q),
    };
  });

  // Guardian's own: each endpoint by its last probe, each live certificate.
  // A server the flows already count at PQ-07 is counted there, not twice.
  const classicalServers = new Set(
    rated.flatMap(({ rows }) =>
      rows
        .filter((s) => s.riskCode === 'classical')
        .map((s) => `${s.server}:${s.port}`),
    ),
  );
  const endpoints = input.endpoints.map((e): ReportEndpoint => {
    const r = e.report;
    const code =
      e.outcome === 'holds' || e.outcome === 'fails'
        ? assessEndpoint({
            groupClass: r?.groupClass ?? '',
            signatureClass: r?.signatureClass ?? null,
          }).code
        : null;
    return {
      host: e.host,
      port: e.port,
      serverName: e.serverName,
      outcome: e.outcome,
      probedAt: e.probedAt,
      version: r?.version ?? null,
      group: r?.group ?? null,
      signature: r?.signature ?? null,
      code,
      alsoIn:
        code === 'endpoint-classical' &&
        [e.host, e.serverName]
          .filter((s): s is string => Boolean(s))
          .some((h) => classicalServers.has(`${h}:${e.port}`))
          ? 'PQ-07'
          : null,
    };
  });
  const live = input.certificates
    .filter((c) => c.status === 'valid' || c.status === 'expiring')
    .map((c) => ({
      certificate: {
        serial: c.serial,
        commonName: c.commonName,
        issuer: c.issuer,
        keyAlgorithm: c.keyAlgorithm,
        keyClass: c.keyClass,
        notAfter: c.notAfter,
        status: c.status,
      } satisfies ReportCertificate,
      code: assessCertificate(c.keyClass).code,
    }));

  // The steps: each realm's plan, then guardian's own, in the plan's order.
  const planned = rated.flatMap(({ realm, steps }) =>
    steps.map((s) => ({ realm, step: s })),
  );
  interface Drafted {
    step: Omit<ReportStep, 'id' | 'findings' | 'due'>;
    /** What it fixes: its pairs, its endpoints, the signatures. */
    pairKeys: string[];
    endpointKeys: string[];
    signatures: boolean;
  }
  const drafts: Drafted[] = planned.map(({ realm, step }) => ({
    step: { ...step, realm: realm.realm.name },
    pairKeys: step.pairs.map((p) => key(realm.realm.id, p.id)),
    endpointKeys: [],
    signatures: false,
  }));
  // A failing endpoint is its server's step where the flows made one, and a
  // step of its own where they did not.
  for (const e of endpoints) {
    if (e.code !== 'endpoint-classical') continue;
    const ek = `${e.host}:${e.port}`;
    const names = [e.host, e.serverName]
      .filter((s): s is string => Boolean(s))
      .map((h) => `${h}:${e.port}`);
    const existing = drafts.find(
      (d) => d.step.who === 'server' && names.includes(d.step.subject),
    );
    if (existing) {
      existing.endpointKeys.push(ek);
      continue;
    }
    drafts.push({
      step: {
        realm: null,
        kind: e.version && belowTls13(e.version) ? 'upgrade' : 'hybrid',
        who: 'server',
        subject: ek,
        worst: 'high',
        phase: 'later',
        flows: 0,
        machines: 0,
        quickWin: false,
        pairs: [],
      },
      pairKeys: [],
      endpointKeys: [ek],
      signatures: false,
    });
  }
  const unsigned = live.filter((c) => c.code === 'classical-signature');
  const chains = endpoints.filter((e) => e.code === 'classical-signature');
  if (unsigned.length + chains.length > 0) {
    drafts.push({
      step: {
        realm: null,
        kind: 'reissue',
        who: 'issuer',
        subject: [
          unsigned.length ? plural(unsigned.length, 'certificate') : '',
          chains.length ? plural(chains.length, 'endpoint') : '',
        ]
          .filter(Boolean)
          .join(' and '),
        worst: 'medium',
        phase: 'signatures',
        flows: 0,
        machines: 0,
        quickWin: false,
        pairs: [],
      },
      pairKeys: [],
      endpointKeys: chains.map((e) => `${e.host}:${e.port}`),
      signatures: true,
    });
  }
  drafts.sort((a, b) => byPlanOrder(a.step, b.step));

  // The findings, by code, in the order they are numbered.
  const pairsOf = new Map<string, { realm: RealmScope; row: ServiceRow }[]>();
  for (const { realm, rows } of rated) {
    for (const row of rows) {
      const list = pairsOf.get(row.riskCode) ?? [];
      list.push({ realm, row });
      pairsOf.set(row.riskCode, list);
    }
  }
  const stepId = (i: number) => `S-${String(i + 1).padStart(2, '0')}`;

  const findings: ReportFinding[] = [];
  for (const spec of FINDINGS) {
    const pairs = spec.codes.flatMap((c) => pairsOf.get(c) ?? []);
    const ownEndpoints = endpoints.filter(
      (e) => e.code !== null && spec.codes.includes(e.code),
    );
    const ownCertificates =
      spec.on === 'signatures'
        ? live.filter((c) => spec.codes.includes(c.code))
        : [];
    if (pairs.length + ownEndpoints.length + ownCertificates.length === 0)
      continue;

    const keys = new Set(pairs.map((p) => key(p.realm.realm.id, p.row.id)));
    const endpointKeys = new Set(
      ownEndpoints.map((e) => `${e.host}:${e.port}`),
    );
    const steps = drafts
      .map((d, i) => ({ d, id: stepId(i) }))
      .filter(
        ({ d }) =>
          d.pairKeys.some((k) => keys.has(k)) ||
          d.endpointKeys.some((k) => endpointKeys.has(k)) ||
          (d.signatures && spec.on === 'signatures'),
      )
      .map(({ id }) => id);

    const counted = ownEndpoints.filter((e) => !e.alsoIn);
    const who: ReportFinding['who'] = {};
    for (const { row } of pairs) {
      if (row.blocker) who[row.blocker] = (who[row.blocker] ?? 0) + 1;
    }
    if (ownCertificates.length) who.issuer = ownCertificates.length;
    if (counted.length) who.server = (who.server ?? 0) + counted.length;

    findings.push({
      id: spec.id,
      title: spec.title,
      severity: spec.severity,
      guardianWide: spec.on !== 'pairs',
      count: pairs.length + counted.length + ownCertificates.length,
      pairs: pairs.length,
      endpoints: ownEndpoints.length,
      certificates: ownCertificates.length,
      nodes: nodesOf(pairs, indexes),
      realms: [...new Set(pairs.map((p) => p.realm.realm.name))],
      who,
      owner: spec.owner,
      steps,
      due: dueOf(spec, due),
      description: spec.description,
      significance: spec.significance,
      remediation: spec.remediation,
      fixCheck: spec.fixCheck,
      examples: examples(pairs, q, indexes),
      affected: {
        endpoints: ownEndpoints,
        certificates: ownCertificates.map((c) => c.certificate),
      },
      seeAlso: [...new Set(ownEndpoints.flatMap((e) => e.alsoIn ?? []))],
    });
  }
  findings.sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      a.id.localeCompare(b.id),
  );

  const steps = drafts.map(({ step }, i): ReportStep => ({
    ...step,
    id: stepId(i),
    findings: findings
      .filter((f) => f.steps.includes(stepId(i)))
      .map((f) => f.id),
    due: step.phase === 'now' ? 'now' : due(STEP_SCOPES[step.kind]),
  }));

  // The figures, every realm's summed as Discover sums them.
  const summary = sumSummaries(rated.map((r) => r.view.summary));
  const coverage = sumCoverage(rated.map((r) => r.view.coverage));
  const open = Object.fromEntries(
    SEVERITIES.map((s) => [
      s,
      findings.filter((f) => f.severity === s).reduce((n, f) => n + f.count, 0),
    ]),
  ) as Record<Severity, number>;
  const worst = SEVERITIES.find((s) => s !== 'informational' && open[s] > 0) as
    Exclude<Severity, 'informational'> | undefined;

  const scope = input.realms[0]?.scope;
  const now = scope?.now ?? input.generatedAt.getTime();
  const since = scope?.since ?? now;
  const safeRows = rated.flatMap((r) =>
    r.rows.filter((s) => s.risk === 'safe'),
  );
  const probed = endpoints.filter(
    (e) => e.outcome === 'holds' || e.outcome === 'fails',
  );

  return {
    format: REPORT_FORMAT,
    id: input.id,
    generatedAt: input.generatedAt.toISOString(),
    asOf: coverage.lastRecordAt,
    profile: { id: input.profile, name: PROFILE_NAME[input.profile] },
    marking: input.marking,
    deployment: input.deployment,
    preparedBy: input.preparedBy,
    window: q.window,
    source: q.source,
    policy: q.policy,
    period: {
      from: new Date(since).toISOString(),
      to: new Date(now).toISOString(),
    },
    scope: {
      all: input.all,
      realms: input.realms.map((r) => r.realm),
      coverage,
      endpoints: { watched: endpoints.length, probed: probed.length },
      certificates: live.length,
      exclusions: exclusions(input, rated, endpoints, summary),
    },
    summary,
    narrative: input.narrative ?? null,
    posture: {
      level: worst ?? 'clear',
      open,
      cryptographic: summary.pairs - summary.none,
      safe: summary.safe,
    },
    findings,
    steps,
    deadlines,
    other: {
      policy: q.policy === 'nist' ? 'cnsa' : 'nist',
      pairs: rated.reduce((n, r) => n + r.other.pairs, 0),
    },
    actBy: actBy(due),
    holding: {
      overlaySafe: safeRows.filter((s) => s.source === 'overlay').length,
      groups: groupsOf(safeRows),
      endpoints: {
        holding: probed.filter((e) => e.outcome === 'holds').length,
        probed: probed.length,
      },
      certificates: {
        pqc: live.filter((c) => c.code === 'pqc-signature').length,
        live: live.length,
      },
    },
    changes: changesOf(rated),
    trend: trendOf(rated),
    compliance: compliance(input.profile),
    appendix: {
      nodes: rated.flatMap(({ realm, machines }) =>
        machines.map((m) => ({ ...m, realm: realm.realm.name })),
      ),
      endpoints,
      certificates: live.map((c) => c.certificate),
      files: {
        cbom: `${exportName(input.all ? 'all realms' : (input.realms[0]?.realm.name ?? 'realm'), input.generatedAt)}-cbom.json`,
        csv: input.realms.map(
          (r) => `${exportName(r.realm.name, input.generatedAt)}-inventory.csv`,
        ),
      },
    },
  };
}

function dueOf(spec: FindingSpec, due: (s: DeadlineScope[]) => Due): Due {
  if (spec.due === null) return null;
  return spec.due === 'now' ? 'now' : due(spec.due);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

/** `21 Sep 2026`, in UTC, as the report's words date a day. */
const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/**
 * Each severity's soonest due among the findings it rates, `now` before any
 * date, a date before none. A CNSA 2.0 finding under the NIST policy is dated
 * by the migration's end, which is never the soonest.
 */
function actBy(due: (s: DeadlineScope[]) => Due): ReadinessReport['actBy'] {
  const at = (d: Due) => (d === 'now' ? '' : (d?.at ?? '\uffff'));
  const out: ReadinessReport['actBy'] = {
    critical: null,
    high: null,
    medium: null,
  };
  for (const spec of FINDINGS) {
    if (spec.severity === 'informational') continue;
    const d = dueOf(spec, due);
    if (at(d) < at(out[spec.severity])) out[spec.severity] = d;
  }
  return out;
}

/** The nodes that saw any of these pairs. */
function nodesOf(
  pairs: { realm: RealmScope; row: ServiceRow }[],
  indexes: Map<RealmScope, DetailIndex>,
): number {
  const ids = new Set<string>();
  for (const { realm, row } of pairs) {
    for (const r of indexes.get(realm)!.byPair.get(row.id) ?? []) {
      ids.add(r.nodeId);
    }
  }
  return ids.size;
}

/** Up to `EXAMPLES` of a finding's pairs, the busiest first, each in full. */
function examples(
  pairs: { realm: RealmScope; row: ServiceRow }[],
  q: InventoryQuery,
  indexes: Map<RealmScope, DetailIndex>,
): ReportExample[] {
  return [...pairs]
    .sort((a, b) => b.row.flows - a.row.flows)
    .slice(0, EXAMPLES)
    .flatMap(({ realm, row }) => {
      const detail = serviceDetail(realm.scope, q, row.id, indexes.get(realm));
      if (!detail) return [];
      return [
        {
          realm: realm.realm.name,
          service: `${detail.server}:${detail.port}`,
          application: detail.application,
          appProtocol: detail.appProtocol,
          riskCode: detail.riskCode,
          protocol: detail.protocol,
          tlsVersion: detail.tlsVersion,
          keyExchange: detail.keyExchange,
          group: detail.group,
          seenBy: detail.machines.map((m) => m.name),
          why: detail.why,
        },
      ];
    });
}

/** What the report leaves out, and why. */
function exclusions(
  input: ReportInput,
  rated: Rated[],
  endpoints: ReportEndpoint[],
  summary: InventoryView['summary'],
): { what: string; why: string }[] {
  const out: { what: string; why: string }[] = [];
  for (const { realm, machines } of rated) {
    const where = input.realms.length > 1 ? ` (${realm.realm.name})` : '';
    for (const m of machines) {
      if (m.state === 'silent') {
        out.push({
          what: `${m.name}${where}`,
          why: m.lastRecordAt
            ? LEFT_OUT.silentSince(day(m.lastRecordAt))
            : LEFT_OUT.silentNever,
        });
      } else if (m.state === 'not-observing') {
        out.push({
          what: `${m.name}${where}`,
          why: LEFT_OUT.notObserving,
        });
      }
    }
  }
  if (summary.none > 0) {
    out.push({
      what: plural(summary.none, 'pair') + ' with no cryptographic protocol',
      why: LEFT_OUT.noCryptography,
    });
  }
  if (input.q.source !== 'all') {
    out.push({
      what:
        input.q.source === 'interfaces'
          ? 'Traffic on the overlay'
          : "Traffic on the hosts' own networks",
      why: LEFT_OUT.networkFilter,
    });
  }
  if (input.others.length > 0) {
    out.push({
      what: `${input.others.length === 1 ? 'Realm' : 'Realms'} ${input.others.join(', ')}`,
      why: LEFT_OUT.otherRealms,
    });
  }
  if (input.madeByOnly) {
    out.push({
      what: 'TLS endpoints and certificates other people made',
      why: LEFT_OUT.othersMade,
    });
  }
  for (const e of endpoints) {
    if (e.outcome === 'unreachable') {
      out.push({
        what: `${e.host}:${e.port}, unreachable at its last probe`,
        why: LEFT_OUT.noHandshake,
      });
    } else if (e.outcome === null) {
      out.push({
        what: `${e.host}:${e.port}, not yet probed`,
        why: LEFT_OUT.noHandshake,
      });
    }
  }
  return out;
}

/** The groups the quantum-safe pairs agreed, most first. */
function groupsOf(rows: ServiceRow[]): { group: string; pairs: number }[] {
  const by = new Map<string, number>();
  for (const s of rows) {
    const g = s.group ?? s.keyExchange;
    by.set(g, (by.get(g) ?? 0) + 1);
  }
  return [...by.entries()]
    .map(([group, pairs]) => ({ group, pairs }))
    .sort((a, b) => b.pairs - a.pairs || a.group.localeCompare(b.group));
}

function sumSummaries(
  all: InventoryView['summary'][],
): InventoryView['summary'] {
  const out = {
    pairs: 0,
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
    serverReady: 0,
  };
  for (const s of all) {
    for (const k of Object.keys(out) as (keyof typeof out)[]) out[k] += s[k];
  }
  return out;
}

function sumCoverage(
  all: InventoryView['coverage'][],
): InventoryView['coverage'] {
  return all.reduce(
    (t, c) => ({
      machines: t.machines + c.machines,
      observing: t.observing + c.observing,
      reporting: t.reporting + c.reporting,
      lastRecordAt:
        c.lastRecordAt && (!t.lastRecordAt || c.lastRecordAt > t.lastRecordAt)
          ? c.lastRecordAt
          : t.lastRecordAt,
    }),
    { machines: 0, observing: 0, reporting: 0, lastRecordAt: null },
  );
}

/** Every realm's changes, named by realm, newest first. */
function changesOf(rated: Rated[]): ReadinessReport['changes'] {
  const of = (k: keyof InventoryView['changes']) =>
    rated
      .flatMap(({ realm, view }) =>
        view.changes[k].map((c) => ({ ...c, realm: realm.realm.name })),
      )
      .sort((a, b) => b.at.localeCompare(a.at));
  return {
    becameSafe: of('becameSafe'),
    regressed: of('regressed'),
    noLongerObserved: of('noLongerObserved'),
  };
}

/** The realms' trends, summed day by day. */
function trendOf(rated: Rated[]): InventoryView['trend'] {
  const by = new Map<string, { pairs: number; safe: number }>();
  for (const { view } of rated) {
    for (const t of view.trend) {
      const d = by.get(t.day) ?? { pairs: 0, safe: 0 };
      d.pairs += t.pairs;
      d.safe += t.safe;
      by.set(t.day, d);
    }
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => ({ day, ...d }));
}

/**
 * The catalogue's controls this report evidences: those calling on the
 * inventory, the probes, the certificates or the coverage, the profile's
 * framework first.
 */
function compliance(profile: Profile): ReadinessReport['compliance'] {
  const first = PROFILE_FRAMEWORK[profile];
  const frameworks = [
    ...CATALOGUE.frameworks.filter((f) => f.id === first),
    ...CATALOGUE.frameworks.filter((f) => f.id !== first),
  ];
  return frameworks.flatMap((f) =>
    f.controls
      .filter((c) => c.evidence.some((e) => REPORT_EVIDENCE.includes(e)))
      .map((c) => ({
        framework: f.id,
        frameworkName: f.name,
        control: c.id,
        title: c.title,
        evidence: c.evidence.filter((e) => REPORT_EVIDENCE.includes(e)),
      })),
  );
}
