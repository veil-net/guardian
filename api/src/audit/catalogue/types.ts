/**
 * The control catalogue's shape. Everything in it is data, versioned with
 * guardian: which requirement of which framework guardian holds evidence for,
 * what evidence, which of guardian's own tests bear on it, and which of its
 * known gaps touch it.
 *
 * Titles are in guardian's own words. No framework's text is reproduced:
 * identifiers, which are facts, are; what a control says is the framework's,
 * and an auditor reads it there.
 */

/** One of the evidence items guardian can hand an auditor (`evidence.ts`). */
export type EvidenceId =
  | 'people-roles'
  | 'access-changes'
  | 'privileged-accounts'
  | 'machine-inventory'
  | 'credential-renewals'
  | 'revocations'
  | 'network-control-changes'
  | 'blocks-in-force'
  | 'cbom'
  | 'certificate-inventory'
  | 'key-management-record'
  | 'tls-probes'
  | 'monitoring-coverage'
  | 'platform-configuration'
  | 'sign-ins'
  | 'keycloak-changes'
  | 'access-review'
  | 'known-gaps';

/** One of the tests guardian runs on its own records (`tests.ts`). */
export type TestId =
  | 'no-weak-transport'
  | 'no-expired-machine-credential'
  | 'everyone-has-an-authenticator'
  | 'endpoints-hold-pqc'
  | 'certificates-on-quantum-safe-keys'
  | 'no-refused-renewals'
  | 'fewest-admins'
  | 'no-self-change'
  | 'changes-settled'
  | 'named-commissioner'
  | 'revoked-refused'
  | 'blocks-have-reasons'
  | 'revocation-lists-current'
  | 'no-expired-certificate'
  | 'authorities-sign-with-ml-dsa'
  | 'changes-by-admins';

/** What guardian can show for a requirement. */
export type Coverage =
  /** Guardian's records evidence it, as far as guardian's part goes. */
  | 'evidence'
  /** Guardian's records evidence part of it; the rest is the deployer's. */
  | 'partial';

export interface Control {
  /** The framework's own identifier: `CC6.1`, `5.15`, `AC-2(4)`. */
  id: string;
  /** In guardian's own words. */
  title: string;
  coverage: Coverage;
  evidence: EvidenceId[];
  tests: TestId[];
  /** Known gaps (`docs/compliance.md`) by number. */
  gaps: number[];
  /** What the deployer adds, or how guardian's part should be read. */
  note?: string;
}

export interface Framework {
  id: 'soc2' | 'iso27001' | 'cps234' | 'cps230' | 'ism' | 'nist-800-53';
  name: string;
  /** The edition this mapping was made against. */
  edition: string;
  /** Requirements guardian holds evidence for. */
  controls: Control[];
  /**
   * The framework's other requirements, by identifier: outside what guardian
   * can see -- governance, people, premises, suppliers -- and the deployer's
   * own evidence. Listed so a page can say how many, never which are met.
   */
  outside: string[];
}

export interface EvidenceItem {
  id: EvidenceId;
  name: string;
  /** A snapshot is as at the moment it is made; a log covers a period. */
  kind: 'snapshot' | 'log' | 'document';
  description: string;
}

export interface AuditTest {
  id: TestId;
  title: string;
  /** Where in the console it is put right. */
  area: 'discover' | 'protect' | 'manage';
}

export interface Gap {
  /** As numbered in `docs/compliance.md`. */
  number: number;
  /** The heading, less its status. */
  title: string;
  status: 'open' | 'accepted' | 'by design' | 'closed';
  /** The requirements it is against, as `framework:control`. */
  against: string[];
}

export interface Catalogue {
  /** Bumped whenever a mapping changes, so a pack says which it used. */
  version: string;
  frameworks: Framework[];
  evidence: EvidenceItem[];
  tests: AuditTest[];
  gaps: Gap[];
}
