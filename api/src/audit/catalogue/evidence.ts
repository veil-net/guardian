import type { EvidenceItem } from './types';

/**
 * Everything guardian can hand an auditor. Each item is produced from
 * guardian's own records (the evidence registry); here they are named and
 * described so the catalogue can say which supports what.
 */
export const EVIDENCE: EvidenceItem[] = [
  {
    id: 'people-roles',
    name: 'People and roles',
    kind: 'snapshot',
    description:
      'Every account, its role, whether it may sign in, its sign-in setup and last sign-in.',
  },
  {
    id: 'access-changes',
    name: 'Access changes',
    kind: 'log',
    description:
      'Accounts made, re-roled, disabled, enabled, reset, deleted, signed out and unlocked: by whom, from where, and how Keycloak answered.',
  },
  {
    id: 'privileged-accounts',
    name: 'Privileged accounts',
    kind: 'snapshot',
    description: 'Admins and managers, and what each commissioned and issued.',
  },
  {
    id: 'machine-inventory',
    name: 'Machine inventory',
    kind: 'snapshot',
    description:
      'Every commissioned machine: realm, address, who owns it, who commissioned it, its credential and when it lapses.',
  },
  {
    id: 'credential-renewals',
    name: 'Credential renewals',
    kind: 'log',
    description:
      "Every machine's renewal attempts, the refused ones with the reason and where they came from.",
  },
  {
    id: 'revocations',
    name: 'Revocations',
    kind: 'log',
    description: 'Machines and certificates revoked: by whom, when and why.',
  },
  {
    id: 'network-control-changes',
    name: 'Network control changes',
    kind: 'log',
    description:
      'Blocks, compartments, networks served and control credentials issued: by whom, and with what outcome.',
  },
  {
    id: 'blocks-in-force',
    name: 'Blocks in force',
    kind: 'snapshot',
    description: 'Who is cut off the overlay now, since when and why.',
  },
  {
    id: 'cbom',
    name: 'Cryptographic inventory',
    kind: 'snapshot',
    description:
      'A CycloneDX CBOM per realm: every key exchange observed, and its risk to a quantum-capable adversary.',
  },
  {
    id: 'certificate-inventory',
    name: 'Certificate inventory',
    kind: 'snapshot',
    description:
      'Every certificate issued here: its key, validity and revocation.',
  },
  {
    id: 'key-management-record',
    name: 'Key management record',
    kind: 'log',
    description:
      'Authorities made and changed, certificates issued, renewed and revoked, lists published.',
  },
  {
    id: 'tls-probes',
    name: 'Encryption-in-transit tests',
    kind: 'snapshot',
    description:
      "Each watched TLS endpoint's latest probe: protocol, key exchange, certificate.",
  },
  {
    id: 'monitoring-coverage',
    name: 'Monitoring coverage',
    kind: 'snapshot',
    description: 'Which machines report telemetry, and which observe flows.',
  },
  {
    id: 'platform-configuration',
    name: 'Platform configuration',
    kind: 'document',
    description:
      'Published ports, the conflux release, control mode and the stack, as declared by setup.sh.',
  },
  {
    id: 'sign-ins',
    name: 'Sign-ins',
    kind: 'log',
    description:
      "Keycloak's record of every sign-in and failed one, as guardian keeps it.",
  },
  {
    id: 'keycloak-changes',
    name: 'Identity provider changes',
    kind: 'log',
    description:
      "Every change made through Keycloak's admin API, here or in Keycloak's own console.",
  },
  {
    id: 'access-review',
    name: 'Access review',
    kind: 'document',
    description:
      "A recorded periodic review: each person, their role and access, and the reviewer's decision.",
  },
  {
    id: 'known-gaps',
    name: 'Known gaps',
    kind: 'document',
    description:
      'What guardian itself does not do, from its own compliance document, each with the requirement it is against.',
  },
];
