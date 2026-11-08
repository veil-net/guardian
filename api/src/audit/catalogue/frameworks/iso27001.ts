import type { Framework } from '../types';

const range = (prefix: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);

/** ISO/IEC 27001:2022, the Annex A controls guardian's records bear on. */
const MAPPED = [
  {
    id: '5.9',
    title: 'Assets are inventoried with assigned owners',
    coverage: 'evidence',
    evidence: ['machine-inventory', 'certificate-inventory', 'cbom'],
    tests: ['named-commissioner'],
    gaps: [],
  },
  {
    id: '5.15',
    title: 'Access is controlled by defined rules',
    coverage: 'evidence',
    evidence: ['people-roles', 'platform-configuration'],
    tests: [],
    gaps: [],
  },
  {
    id: '5.16',
    title: 'Identities are managed throughout their lifecycle',
    coverage: 'evidence',
    evidence: ['people-roles', 'access-changes'],
    tests: ['changes-settled'],
    gaps: [],
  },
  {
    id: '5.17',
    title: 'Authentication information is issued and stored securely',
    coverage: 'evidence',
    evidence: ['people-roles', 'credential-renewals'],
    tests: ['everyone-has-an-authenticator', 'no-expired-machine-credential'],
    gaps: [],
  },
  {
    id: '5.18',
    title: 'Access rights are granted, reviewed and removed',
    coverage: 'evidence',
    evidence: ['access-changes', 'access-review', 'revocations'],
    tests: ['no-self-change', 'changes-settled'],
    gaps: [],
  },
  {
    id: '8.2',
    title: 'Privileged access is restricted and managed',
    coverage: 'evidence',
    evidence: ['privileged-accounts'],
    tests: ['fewest-admins', 'changes-by-admins'],
    gaps: [],
  },
  {
    id: '8.5',
    title: 'Authentication is secure',
    coverage: 'evidence',
    evidence: ['sign-ins', 'people-roles'],
    tests: ['everyone-has-an-authenticator'],
    gaps: [],
  },
  {
    id: '8.8',
    title: 'Technical vulnerabilities are identified and managed',
    coverage: 'partial',
    evidence: ['cbom'],
    tests: ['no-weak-transport', 'endpoints-hold-pqc'],
    gaps: [],
    note: "Covers cryptographic weaknesses in traffic the overlay carries; patching is the entity's responsibility.",
  },
  {
    id: '8.9',
    title: 'Configurations are defined and maintained',
    coverage: 'evidence',
    evidence: ['platform-configuration'],
    tests: [],
    gaps: [],
  },
  {
    id: '8.15',
    title: 'Activity is logged and logs are protected',
    coverage: 'evidence',
    evidence: [
      'access-changes',
      'network-control-changes',
      'key-management-record',
      'sign-ins',
      'keycloak-changes',
      'credential-renewals',
    ],
    tests: [],
    gaps: [5, 13, 19],
  },
  {
    id: '8.16',
    title: 'Networks and systems are monitored',
    coverage: 'evidence',
    evidence: ['monitoring-coverage', 'credential-renewals'],
    tests: ['no-refused-renewals'],
    gaps: [],
  },
  {
    id: '8.20',
    title: 'Networks are secured',
    coverage: 'evidence',
    evidence: ['blocks-in-force', 'platform-configuration'],
    tests: ['blocks-have-reasons'],
    gaps: [6],
  },
  {
    id: '8.22',
    title: 'Networks are segregated',
    coverage: 'evidence',
    evidence: ['network-control-changes', 'machine-inventory'],
    tests: [],
    gaps: [],
  },
  {
    id: '8.24',
    title: 'Cryptography is used according to defined rules',
    coverage: 'evidence',
    evidence: [
      'cbom',
      'certificate-inventory',
      'key-management-record',
      'tls-probes',
    ],
    tests: [
      'no-weak-transport',
      'endpoints-hold-pqc',
      'certificates-on-quantum-safe-keys',
      'no-expired-certificate',
      'authorities-sign-with-ml-dsa',
      'revocation-lists-current',
    ],
    gaps: [1, 17, 18],
  },
  {
    id: '8.32',
    title: 'Changes are controlled',
    coverage: 'evidence',
    evidence: ['network-control-changes', 'keycloak-changes'],
    tests: [],
    gaps: [],
  },
] satisfies Framework['controls'];

const ALL = [
  ...range('5.', 1, 37),
  ...range('6.', 1, 8),
  ...range('7.', 1, 14),
  ...range('8.', 1, 34),
];

export const ISO27001: Framework = {
  id: 'iso27001',
  name: 'ISO/IEC 27001',
  edition: 'ISO/IEC 27001:2022, Annex A',
  controls: MAPPED,
  outside: ALL.filter((id) => !MAPPED.some((c) => c.id === id)),
};
