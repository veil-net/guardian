import type { Gap } from './types';

/**
 * Guardian's known gaps, as `docs/compliance.md` numbers and names them, each
 * against the requirements it falls short of. A spec holds this to the
 * document: a gap added, renamed or closed there and not here fails.
 */
export const GAPS: Gap[] = [
  {
    number: 1,
    title: 'Internal hops behind caddy use plaintext HTTP',
    status: 'open',
    against: ['nist-800-53:SC-8', 'iso27001:8.24'],
  },
  {
    number: 2,
    title: 'OS-layer FIPS validation is not claimed',
    status: 'open',
    against: ['nist-800-53:SC-13', 'ism:cryptography'],
  },
  {
    number: 3,
    title: 'Encryption at rest is asserted, not enforced',
    status: 'open',
    against: ['nist-800-53:SC-28'],
  },
  {
    number: 4,
    title: 'Revocation checking may fail closed in an air-gapped site',
    status: 'open',
    against: ['nist-800-53:IA-5(2)'],
  },
  {
    number: 5,
    title: 'Audit log forwarding is not implemented',
    status: 'open',
    against: [
      'nist-800-53:AU-9',
      'iso27001:8.15',
      'soc2:CC7.2',
      'cps234:incidents',
    ],
  },
  {
    number: 6,
    title:
      'The renewal endpoint, CA distribution point and collector are reachable from the network',
    status: 'open',
    against: ['nist-800-53:SC-7', 'iso27001:8.20', 'soc2:CC6.6'],
  },
  {
    number: 7,
    title: 'anchord signs outside the validated provider',
    status: 'accepted',
    against: ['nist-800-53:SC-13', 'ism:cryptography'],
  },
  {
    number: 8,
    title: 'Collector credentials are stored unhashed',
    status: 'by design',
    against: ['nist-800-53:IA-5(1)'],
  },
  {
    number: 9,
    title: 'A revoked node keeps overlay access until its credential expires',
    status: 'open',
    against: ['nist-800-53:IA-5', 'soc2:CC6.5'],
  },
  {
    number: 10,
    title: "A schema change resets guardian's database",
    status: 'closed',
    against: ['nist-800-53:CP-10', 'nist-800-53:CM-3', 'cps230:continuity'],
  },
  {
    number: 11,
    title: 'Renewal history grows without a retention policy',
    status: 'open',
    against: ['nist-800-53:AU-11'],
  },
  {
    number: 12,
    title: 'Source addresses are as observed by caddy',
    status: 'closed',
    against: ['nist-800-53:AU-3'],
  },
  {
    number: 13,
    title:
      'Account management uses service accounts from a single API instance',
    status: 'open',
    against: ['nist-800-53:AU-9', 'nist-800-53:AC-2(4)', 'iso27001:8.15'],
  },
  {
    number: 14,
    title: 'Smartcard sign-in does not reach Keycloak behind caddy',
    status: 'open',
    against: ['nist-800-53:IA-2(12)', 'ism:authentication'],
  },
  {
    number: 15,
    title: 'Edge and database TLS run outside a validated module',
    status: 'open',
    against: ['nist-800-53:SC-13', 'nist-800-53:SC-8(1)'],
  },
  {
    number: 16,
    title: "Keycloak's administration console is reachable at the edge",
    status: 'open',
    against: ['nist-800-53:AC-17', 'nist-800-53:SC-7'],
  },
  {
    number: 17,
    title: 'The sealing key cannot be rotated in place',
    status: 'open',
    against: ['nist-800-53:SC-12', 'iso27001:8.24'],
  },
  {
    number: 18,
    title:
      'Certificates: no OCSP, revocation lists over HTTPS, ML-DSA outside the validated module',
    status: 'open',
    against: ['nist-800-53:SC-17', 'iso27001:8.24'],
  },
  {
    number: 19,
    title:
      "Keycloak sign-in records are retained past Keycloak's expiry, but not for the master realm",
    status: 'open',
    against: ['nist-800-53:AU-11', 'nist-800-53:AU-2', 'iso27001:8.15'],
  },
  {
    number: 20,
    title: 'Evidence packs are signed by keys guardian itself holds',
    status: 'open',
    against: ['nist-800-53:AU-9', 'nist-800-53:SC-12'],
  },
  {
    number: 21,
    title: 'The readiness report is unsigned',
    status: 'open',
    against: ['nist-800-53:CA-7'],
  },
];
