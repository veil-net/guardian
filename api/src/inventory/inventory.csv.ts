import { csvLine } from '../common/files';
import type { InventoryQuery } from './inventory.dto';
import type { Blocker, Risk } from './inventory.risk';
import { pairId, serviceRows, type Scope } from './inventory.view';

/**
 * The inventory as CSV, one line per service pair, in the spirit of OMB
 * M-23-02's cryptographic inventory: which systems, which service, how its
 * keys are agreed, and how exposed that is.
 *
 * RFC 4180: CRLF between records, a header first, and a field quoted — its
 * quotes doubled — when it holds a comma, a quote, a CR or an LF.
 *
 * **Server names and application names are what the observed traffic said**,
 * so a field is never left to start a spreadsheet formula: one beginning with
 * `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'` (OWASP's
 * CSV-injection advice). No real server or process name begins with one.
 */

export const CSV_HEADER = [
  'Nodes',
  'Service',
  'Port',
  'Protocol',
  'TLS version',
  'Application',
  'Key exchange',
  'Group',
  'Risk',
  'Reason',
  'Remediation',
  'First seen',
  'Last seen',
  'Application protocol',
] as const;

/** The console's words for a risk, which the CSV is read beside. */
const RISK_WORDS: Record<Risk, string> = {
  critical: 'Critical risk',
  high: 'High risk',
  medium: 'Medium risk',
  safe: 'Quantum-safe',
  unassessed: 'Not assessed',
  none: 'No cryptography',
};

const BLOCKER_WORDS: Record<Blocker, string> = {
  server: 'Server',
  client: 'Client',
  replace: 'Replace',
  unclear: 'Undetermined',
};

/** `GET /realms/:realmId/inventory/csv`. */
export function csv(scope: Scope, q: InventoryQuery): string {
  const names = new Map(scope.nodes.map((n) => [n.id, n.name]));
  const systems = new Map<string, Set<string>>();
  for (const row of scope.rows) {
    const id = pairId(row);
    const seen = systems.get(id) ?? new Set<string>();
    seen.add(names.get(row.nodeId) ?? row.nodeId);
    systems.set(id, seen);
  }

  const lines = serviceRows(scope, q).map((s) =>
    csvLine([
      [...(systems.get(s.id) ?? [])].sort().join('; '),
      s.server,
      s.port,
      s.protocol,
      s.tlsVersion,
      s.application,
      s.keyExchange,
      s.group,
      RISK_WORDS[s.risk],
      s.riskReason,
      s.blocker ? BLOCKER_WORDS[s.blocker] : null,
      s.firstSeen,
      s.lastSeen,
      s.appProtocol,
    ]),
  );

  return csvLine([...CSV_HEADER]) + lines.join('');
}
