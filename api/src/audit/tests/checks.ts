import type { AccountView } from '../../accounts/accounts.dto';
import { GuardianRole } from '../../auth/roles';
import type { AuditTest, TestId } from '../catalogue';
import type {
  AuthorityView,
  CertificateView,
  EndpointView,
} from '../../pki/pki.dto';
import { tlsVersion, type RiskCode } from '../../inventory/inventory.risk';
import type { NodeKind } from '../../database/schema';
import type { BlockView } from '../../realm-control/realm-control.dto';

/** What a test found: passing, something to look at, or a control not holding. */
export type TestStatus = 'passing' | 'attention' | 'failing';

/** One thing a test found wanting. */
export interface TestItem {
  label: string;
  detail: string;
}

export interface TestResult {
  status: TestStatus;
  /** How many it looked at: machines, people, certificates. */
  total: number;
  /** What it found wanting; empty when passing. */
  items: TestItem[];
}

/** Everything one run reads, gathered once. */
export interface Gathered {
  now: Date;
  accounts: AccountView[] | null;
  accountEvents: {
    actorSubject: string;
    actorUsername: string | null;
    targetSubject: string;
    targetUsername: string;
    action: string;
    at: Date;
    outcome: string;
  }[];
  machines: {
    realm: string;
    name: string;
    /** What the node is: a machine, or a phone (`nodes.kind`). */
    kind: NodeKind;
    status: string;
    notAfter: Date | null;
    issuedBy: string;
    revokedAt: Date | null;
  }[];
  /** Refused renewals in the last day. */
  refusedRenewals: {
    realm: string;
    machine: string;
    at: Date;
    reason: string | null;
  }[];
  /** Renewals granted to a machine after it was revoked: there should be none. */
  renewedAfterRevocation: { realm: string; machine: string; at: Date }[];
  revokedMachines: number;
  /** Services the observers saw, per realm, with their risk. */
  services:
    | {
        realm: string;
        server: string;
        port: number;
        risk: string;
        tlsVersion: string | null;
        protocol: string | null;
        riskCode: RiskCode;
        reason: string;
      }[]
    | null;
  blocks: { realm: string; block: BlockView }[] | null;
  /** Each null when it could not be read this run: never an empty list. */
  certificates: CertificateView[] | null;
  authorities: AuthorityView[] | null;
  endpoints: EndpointView[] | null;
}

const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const result = (
  total: number,
  items: TestItem[],
  whenFound: Exclude<TestStatus, 'passing'>,
): TestResult => ({
  status: items.length ? whenFound : 'passing',
  total,
  items,
});

/** No account list from Keycloak: the test cannot say, and says so. */
const unread = (what: string): TestResult => ({
  status: 'attention',
  total: 0,
  items: [{ label: what, detail: 'Could not be read during this run.' }],
});

/** An account change as an item reads it: "Role changed by alice". */
const ACTION_WORDS: Record<string, string> = {
  created: 'Created',
  'role-changed': 'Role changed',
  disabled: 'Disabled',
  enabled: 'Enabled',
  'password-reset': 'Password reset',
  deleted: 'Deleted',
  'signed-out': 'Signed out',
  unlocked: 'Unlocked',
};
const actionWords = (action: string) => ACTION_WORDS[action] ?? action;

/**
 * Each test, as a statement that should hold over guardian's records. A
 * failing test is a control not holding; one needing attention is something a
 * person should look at.
 */
export const CHECKS: Record<TestId, (g: Gathered) => TestResult> = {
  'no-weak-transport': (g) => {
    if (!g.services) return unread('Observed services');
    return result(
      g.services.length,
      g.services
        // A NULL cipher by its code, and an old version as the risk function
        // reads one (SSL, TLS 1.1 or older, DTLS 1.0), resumed sessions
        // included, whose key exchange the risk function cannot rate.
        .filter(
          (s) =>
            s.riskCode === 'null-cipher' || !!tlsVersion(s.tlsVersion)?.legacy,
        )
        .map((s) => ({
          label: `${s.server}:${s.port}`,
          detail: `${s.realm}: ${s.reason}`,
        })),
      'failing',
    );
  },

  'endpoints-hold-pqc': (g) => {
    if (!g.endpoints) return unread('Watched TLS endpoints');
    const probed = g.endpoints.filter((e) => e.report?.groupClass);
    return result(
      probed.length,
      probed
        .filter((e) => !['pqc', 'hybrid'].includes(e.report!.groupClass!))
        .map((e) => ({
          label: `${e.host}:${e.port}`,
          detail: `Key exchange ${e.report!.group ?? 'unknown'} (${e.report!.groupClass})`,
        })),
      'attention',
    );
  },

  // A machine's alone. A phone lapses while it is off, admits nothing while
  // lapsed, and renews at its next start: it is away, and no control has failed.
  'no-expired-machine-credential': (g) => {
    const active = g.machines.filter(
      (m) => m.status === 'active' && m.kind === 'machine',
    );
    return result(
      active.length,
      active
        .filter((m) => m.notAfter && m.notAfter.getTime() < g.now.getTime())
        .map((m) => ({
          label: m.name,
          detail: `${m.realm}: credential expired ${m.notAfter!.toISOString()}`,
        })),
      'failing',
    );
  },

  'no-refused-renewals': (g) =>
    result(
      g.refusedRenewals.length,
      g.refusedRenewals.map((r) => ({
        label: r.machine,
        detail: `${r.realm}: refused ${r.at.toISOString()}${r.reason ? `, ${r.reason}` : ''}`,
      })),
      'attention',
    ),

  'named-commissioner': (g) =>
    result(
      g.machines.length,
      g.machines
        .filter((m) => !UUID.test(m.issuedBy))
        .map((m) => ({
          label: m.name,
          detail: `${m.realm}: commissioned by ${m.issuedBy || 'no recorded person'}`,
        })),
      'failing',
    ),

  'revoked-refused': (g) =>
    result(
      g.revokedMachines,
      g.renewedAfterRevocation.map((r) => ({
        label: r.machine,
        detail: `${r.realm}: renewed ${r.at.toISOString()}, after revocation`,
      })),
      'failing',
    ),

  'blocks-have-reasons': (g) => {
    if (!g.blocks) return unread('Blocks');
    return result(
      g.blocks.length,
      g.blocks
        .filter((b) => !b.block.reason.trim())
        .map((b) => ({
          label: b.block.nodeName ?? b.block.anchorId,
          detail: `${b.realm}: blocked since ${b.block.since} without a reason`,
        })),
      'failing',
    );
  },

  'everyone-has-an-authenticator': (g) => {
    if (!g.accounts) return unread('Accounts');
    const local = g.accounts.filter((a) => a.enabled && !a.federated);
    return result(
      local.length,
      local
        .filter((a) => a.pending.includes('CONFIGURE_TOTP'))
        .map((a) => ({
          label: a.username,
          detail: 'No authenticator configured',
        })),
      'attention',
    );
  },

  'certificates-on-quantum-safe-keys': (g) => {
    if (!g.certificates) return unread('Certificates');
    const live = g.certificates.filter(
      (c) => c.status === 'valid' || c.status === 'expiring',
    );
    return result(
      live.length,
      live
        .filter((c) => c.keyClass !== 'pqc')
        .map((c) => ({
          label: c.commonName,
          detail: `${c.serial}: ${c.keyAlgorithm}`,
        })),
      'attention',
    );
  },

  'fewest-admins': (g) => {
    if (!g.accounts) return unread('Accounts');
    const admins = g.accounts.filter(
      (a) => a.enabled && a.role === GuardianRole.Admin,
    );
    return result(
      admins.length,
      admins.length > 2
        ? admins.map((a) => ({
            label: a.username,
            detail: a.protected ?? 'Admin',
          }))
        : [],
      'attention',
    );
  },

  'no-self-change': (g) =>
    result(
      g.accountEvents.length,
      g.accountEvents
        .filter((e) => e.actorSubject === e.targetSubject)
        .map((e) => ({
          label: e.targetUsername,
          detail: `${actionWords(e.action)} by the account itself ${e.at.toISOString()}`,
        })),
      'failing',
    ),

  'changes-settled': (g) => {
    const stale = new Date(g.now.getTime() - 10 * 60_000);
    const unsettled = g.accountEvents.filter(
      (e) =>
        e.outcome === 'failed' || (e.outcome === 'pending' && e.at < stale),
    );
    return {
      status: unsettled.some((e) => e.outcome === 'pending')
        ? 'failing'
        : unsettled.length
          ? 'attention'
          : 'passing',
      total: g.accountEvents.length,
      items: unsettled.map((e) => ({
        label: e.targetUsername,
        detail: `${actionWords(e.action)} by ${e.actorUsername ?? e.actorSubject}: ${e.outcome === 'pending' ? 'not confirmed by Keycloak' : 'refused by Keycloak'}`,
      })),
    };
  },

  'changes-by-admins': (g) => {
    if (!g.accounts) return unread('Accounts');
    const admins = new Set(
      g.accounts.filter((a) => a.role === GuardianRole.Admin).map((a) => a.id),
    );
    return result(
      g.accountEvents.length,
      g.accountEvents
        .filter((e) => !admins.has(e.actorSubject))
        .map((e) => ({
          label: e.targetUsername,
          detail: `${actionWords(e.action)} by ${e.actorUsername ?? e.actorSubject}, who is not currently an admin`,
        })),
      'attention',
    );
  },

  'revocation-lists-current': (g) => {
    if (!g.authorities) return unread('Certificate authorities');
    return result(
      g.authorities.length,
      g.authorities
        .filter((a) => new Date(a.crl.nextUpdate).getTime() < g.now.getTime())
        .map((a) => ({
          label: a.name,
          detail: `Revocation list overdue since ${a.crl.nextUpdate}`,
        })),
      'failing',
    );
  },

  'no-expired-certificate': (g) => {
    if (!g.certificates) return unread('Certificates');
    return result(
      g.certificates.length,
      g.certificates
        .filter(
          (c) =>
            c.status === 'expired' && !c.replacedBy && c.servedOn.length > 0,
        )
        .map((c) => ({
          label: c.commonName,
          detail: `${c.serial}: expired ${c.notAfter}, still served by an endpoint`,
        })),
      'failing',
    );
  },

  'authorities-sign-with-ml-dsa': (g) => {
    if (!g.authorities) return unread('Certificate authorities');
    return result(
      g.authorities.length,
      g.authorities
        .filter((a) => a.tiers.some((t) => !/^ML-DSA/i.test(t.algorithm)))
        .map((a) => ({
          label: a.name,
          detail: a.tiers.map((t) => `${t.role} ${t.algorithm}`).join(', '),
        })),
      'attention',
    );
  },
};

/** Whether a test's deadline, counted from when it went wrong, has passed. */
export function overdue(
  status: TestStatus,
  since: Date | null,
  deadlineDays: number | null,
  now: Date,
): boolean {
  return (
    status !== 'passing' &&
    since !== null &&
    deadlineDays !== null &&
    now.getTime() - since.getTime() > deadlineDays * DAY
  );
}

/** A control's status from its tests' latest: the worst of them, or untested. */
export function controlStatus(
  tests: TestId[],
  latest: Map<string, TestStatus>,
): TestStatus | 'untested' {
  const statuses = tests
    .map((t) => latest.get(t))
    .filter((s): s is TestStatus => !!s);
  if (!statuses.length) return 'untested';
  if (statuses.includes('failing')) return 'failing';
  if (statuses.includes('attention')) return 'attention';
  return 'passing';
}

export type { AuditTest };
