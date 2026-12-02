import { IsIn, IsOptional } from 'class-validator';

import {
  POLICIES,
  type Blocker,
  type Policy,
  type Risk,
  type RiskCode,
} from './inventory.risk';

/** How far back a view reads, by the last time a row was seen. */
export const WINDOWS = {
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
} as const;
export type InventoryWindow = keyof typeof WINDOWS;

/** Where the flows were seen: the host's interfaces, its anchor's overlay, or both. */
export const SOURCES = ['interfaces', 'overlay', 'all'] as const;
export type InventorySource = (typeof SOURCES)[number];

/**
 * `?window&source&policy`, each optional: `7d`, `interfaces` and `nist` when
 * absent. Every inventory route takes all three, and one that has no use for
 * one (`machines` for `source` and `policy`, a service for `source`, whose id
 * already names it) ignores it rather than refusing it.
 */
export class InventoryQueryDto {
  @IsOptional()
  @IsIn(Object.keys(WINDOWS))
  window?: InventoryWindow;

  @IsOptional()
  @IsIn(SOURCES)
  source?: InventorySource;

  @IsOptional()
  @IsIn(POLICIES)
  policy?: Policy;
}

/** The query with its defaults applied. */
export interface InventoryQuery {
  window: InventoryWindow;
  source: InventorySource;
  policy: Policy;
}

export const withDefaults = (q: InventoryQueryDto): InventoryQuery => ({
  window: q.window ?? '7d',
  source: q.source ?? 'interfaces',
  policy: q.policy ?? 'nist',
});

/**
 * One service pair — an application reaching a service — across the
 * machines that saw it in the window.
 */
export interface ServiceRow {
  /** Stable: a hash of source, server, port, transport, protocol and application. */
  id: string;
  server: string;
  port: number;
  transport: string;
  protocol: string | null;
  tlsVersion: string | null;
  application: string | null;
  /**
   * The application protocol anchor named (`postgres`, `modbus`), read from
   * the worst row's evidence (`app-protocols.ts`); null where it named none.
   */
  appProtocol: string | null;
  source: 'interfaces' | 'overlay';
  /** The worst assessed row's; "unassessed" only when no row was assessed. */
  risk: Risk;
  /** Why, as a stable code (`inventory.risk.ts`); `riskReason` says it in words. */
  riskCode: RiskCode;
  riskReason: string;
  keyExchange: string;
  group: string | null;
  /** Who must change, for critical and high only. */
  blocker: Blocker | null;
  /** Client-blocked, and the server was seen quantum-safe with another application or machine. */
  serverReady: boolean;
  machines: number;
  flows: number;
  firstSeen: string;
  lastSeen: string;
}

export interface Change {
  id: string;
  server: string;
  port: number;
  application: string | null;
  at: string;
}

export interface InventoryView {
  window: InventoryWindow;
  source: InventorySource;
  policy: Policy;
  coverage: {
    /** Active nodes in the realm. */
    machines: number;
    /** Of them, commissioned with flows on (`nodes.flows`). */
    observing: number;
    /** Of them, with any record in the window, from either source. */
    reporting: number;
    /** The newest record kept from any of them, from either source. */
    lastRecordAt: string | null;
  };
  summary: {
    pairs: number;
    safe: number;
    critical: number;
    high: number;
    medium: number;
    unassessed: number;
    /** Pairs that carry no cryptographic protocol: not at risk, not quantum-safe. */
    none: number;
    blockedByServer: number;
    blockedByClient: number;
    /** At critical or high risk on a protocol that cannot be upgraded: replaced, not changed. */
    blockedByProtocol: number;
    /** At critical or high risk with neither end shown to be the one behind. */
    blockedUnclear: number;
    /** Blocked by the client alone, with a server already quantum-safe: the quickest fixes. */
    serverReady: number;
  };
  /** Worst risk first, then the most recently seen; at most `MAX_SERVICES`. */
  services: ServiceRow[];
  /** Every pair, when `services` is cut. */
  total: number;
  changes: {
    becameSafe: Change[];
    regressed: Change[];
    noLongerObserved: Change[];
  };
  trend: { day: string; pairs: number; safe: number }[];
}

/** One machine that saw a service pair. */
export interface ServiceSighting {
  nodeId: string;
  name: string;
  realmId: string;
  flows: number;
  lastSeen: string;
  /** The anchor at the overlay's far side, for an overlay pair. */
  peer: string | null;
}

/**
 * One pair in full, for the detail sheet. `machines` is the list of machines
 * here, where the row has their count.
 */
export type ServiceDetail = Omit<ServiceRow, 'machines'> & {
  /** One sentence: why this risk, and who must change. */
  why: string;
  /** The worst row's latest handshake facts, named as `EVIDENCE` names them. */
  evidence: Record<string, string | number | boolean | string[]>;
  /**
   * Whether the server was seen agreeing a classical key exchange, with any
   * client in the realm: a hybrid flow is no proof it refuses one. Null when
   * nothing it agreed was assessed.
   */
  acceptsClassical: boolean | null;
  bytesToServer: number;
  bytesToClient: number;
  machines: ServiceSighting[];
};

export interface MachineView {
  nodeId: string;
  name: string;
  realmId: string;
  /** Whether it was commissioned to observe: its manifest's flows. */
  flows: boolean;
  /** Reporting in the window; asked to and silent; or neither. */
  state: 'observing' | 'not-observing' | 'silent';
  /** The newest record kept from it, whatever the window. */
  lastRecordAt: string | null;
  /** Flows recorded in the rows it reported in the window. */
  records: number;
  /**
   * Of the service pairs it saw in the window, the share quantum-safe, 0–100,
   * rounded down: 100 only when every one is. Null when it saw none.
   */
  safePct: number | null;
}
