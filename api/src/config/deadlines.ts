import type { Profile } from './profiles';

/**
 * The dates a deployment's post-quantum migration is measured against, by its
 * profile: the migration plan shows them, and a readiness report places each
 * of its steps against the first that applies. Each says what it applies to:
 *
 * - `tls`: moving off TLS 1.2 and older;
 * - `key-exchange`: a post-quantum key exchange, ML-KEM;
 * - `signatures`: post-quantum signatures, ML-DSA, on certificates and chains;
 * - `cnsa`: CNSA 2.0's ML-KEM-1024, under that policy alone;
 * - `all`: whatever remains.
 */
export type DeadlineScope =
  'tls' | 'key-exchange' | 'signatures' | 'cnsa' | 'all';

export interface Deadline {
  /** Stable within a profile. */
  key: string;
  /** What must be done by then, in a few words. */
  label: string;
  /** The day it falls on, UTC (`YYYY-MM-DD`); a year alone is its last day. */
  at: string;
  /** As its source writes it: `2 Jan 2030`, `End of 2030`, `2035`. */
  text: string;
  /** Who set it. */
  source: string;
  applies: DeadlineScope[];
  /** Only under this policy. */
  policy?: 'cnsa';
}

/**
 * - **us-dod:** OMB M-26-15 (TLS 1.3 by 2 January 2030, the migration done by
 *   2035) and EO 14412 (post-quantum key establishment by the end of 2030,
 *   signatures by the end of 2031); under the CNSA 2.0 policy, NSA's CNSA 2.0
 *   alone in servers and cloud services by 2033.
 * - **au-ism:** the ASD ISM: traditional asymmetric cryptography (RSA, ECDH,
 *   ECDSA) is no longer used after 2030.
 * - **uk-mod:** the NCSC's timelines: discovery and a plan by 2028, the
 *   highest-priority migrations by 2031, everything by 2035.
 */
export const DEADLINES: Record<Profile, Deadline[]> = {
  'us-dod': [
    {
      key: 'tls-1.3',
      label: 'TLS 1.3 required',
      at: '2030-01-02',
      text: '2 Jan 2030',
      source: 'OMB M-26-15',
      applies: ['tls'],
    },
    {
      key: 'key-establishment',
      label: 'Post-quantum key establishment',
      at: '2030-12-31',
      text: '31 Dec 2030',
      source: 'EO 14412',
      applies: ['key-exchange'],
    },
    {
      key: 'signatures',
      label: 'Post-quantum signatures',
      at: '2031-12-31',
      text: '31 Dec 2031',
      source: 'EO 14412',
      applies: ['signatures'],
    },
    {
      key: 'cnsa',
      label: 'CNSA 2.0 alone in servers and cloud services',
      at: '2033-12-31',
      text: '2033',
      source: 'CNSA 2.0',
      applies: ['cnsa'],
      policy: 'cnsa',
    },
    {
      key: 'complete',
      label: 'Migration complete',
      at: '2035-12-31',
      text: '2035',
      source: 'OMB M-26-15',
      applies: ['all'],
    },
  ],
  'au-ism': [
    {
      key: 'traditional-asymmetric',
      label: 'Traditional asymmetric cryptography no longer used',
      at: '2030-12-31',
      text: 'End of 2030',
      source: 'ASD ISM',
      applies: ['tls', 'key-exchange', 'signatures', 'all'],
    },
  ],
  'uk-mod': [
    {
      key: 'discovery',
      label: 'Discovery done and a migration plan',
      at: '2028-12-31',
      text: '2028',
      source: 'NCSC',
      applies: [],
    },
    {
      key: 'priority',
      label: 'Highest-priority migrations done',
      at: '2031-12-31',
      text: '2031',
      source: 'NCSC',
      applies: ['tls', 'key-exchange'],
    },
    {
      key: 'complete',
      label: 'Migration complete',
      at: '2035-12-31',
      text: '2035',
      source: 'NCSC',
      applies: ['signatures', 'all'],
    },
  ],
};

/** A profile's deadlines under a policy, soonest first. */
export function deadlinesFor(
  profile: Profile,
  policy: 'nist' | 'cnsa',
): Deadline[] {
  return DEADLINES[profile]
    .filter((d) => !d.policy || d.policy === policy)
    .sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * When a change is due: the first deadline that applies to any of `scopes`,
 * or else the first that applies to everything; null when the profile sets
 * neither.
 */
export function dueBy(
  deadlines: Deadline[],
  scopes: DeadlineScope[],
): Deadline | null {
  return (
    deadlines.find((d) => d.applies.some((a) => scopes.includes(a))) ??
    deadlines.find((d) => d.applies.includes('all')) ??
    null
  );
}
