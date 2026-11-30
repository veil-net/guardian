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
      'Every account with its role, sign-in status, authenticator setup and last sign-in.',
  },
  {
    id: 'access-changes',
    name: 'Access changes',
    kind: 'log',
    description:
      'Account changes (created, role changed, disabled, enabled, password reset, deleted, signed out, unlocked), with the actor, source address and Keycloak outcome.',
  },
  {
    id: 'privileged-accounts',
    name: 'Privileged accounts',
    kind: 'snapshot',
    description:
      'Admin and manager accounts, with the nodes each commissioned and the certificates each issued.',
  },
  {
    id: 'machine-inventory',
    name: 'Node inventory',
    kind: 'snapshot',
    description:
      'Every commissioned node with its realm, what it is (a machine or a phone), address, owner, commissioner, credential and expiry.',
  },
  {
    id: 'credential-renewals',
    name: 'Credential renewals',
    kind: 'log',
    description:
      "Every node's renewal attempts, with the reason and source address of each refusal.",
  },
  {
    id: 'revocations',
    name: 'Revocations',
    kind: 'log',
    description:
      'Revoked nodes and certificates, with the actor, time and reason.',
  },
  {
    id: 'network-control-changes',
    name: 'Network control changes',
    kind: 'log',
    description:
      "Blocks, compartment changes, served networks, control credentials issued, changes of a node's owner and manifest links issued for phones, with the actor and outcome.",
  },
  {
    id: 'blocks-in-force',
    name: 'Blocks in force',
    kind: 'snapshot',
    description:
      'Nodes currently blocked from the overlay, with the start time and reason.',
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
      'Every certificate guardian issued, with its key, validity period and revocation status.',
  },
  {
    id: 'key-management-record',
    name: 'Key management record',
    kind: 'log',
    description:
      'Certificate authorities created and changed; certificates issued, renewed and revoked; revocation lists published.',
  },
  {
    id: 'tls-probes',
    name: 'Encryption-in-transit tests',
    kind: 'snapshot',
    description:
      'The latest probe of each watched TLS endpoint: protocol version, key exchange and certificate.',
  },
  {
    id: 'monitoring-coverage',
    name: 'Monitoring coverage',
    kind: 'snapshot',
    description:
      'Which nodes were commissioned to export telemetry, which to observe flows, and what each reported.',
  },
  {
    id: 'platform-configuration',
    name: 'Platform configuration',
    kind: 'document',
    description:
      'Published ports, conflux release, control mode and stack components, as declared by setup.sh.',
  },
  {
    id: 'sign-ins',
    name: 'Sign-ins',
    kind: 'log',
    description:
      'Every successful and failed sign-in recorded by Keycloak, as retained by guardian.',
  },
  {
    id: 'keycloak-changes',
    name: 'Identity provider changes',
    kind: 'log',
    description:
      "Every change made through Keycloak's admin API, from guardian or from the Keycloak admin console.",
  },
  {
    id: 'access-review',
    name: 'Access review',
    kind: 'document',
    description:
      "Each recorded periodic access review: every account, its role and access, and the reviewer's decision.",
  },
  {
    id: 'known-gaps',
    name: 'Known gaps',
    kind: 'document',
    description:
      "Limitations documented in guardian's compliance document, each mapped to the requirements it affects.",
  },
];
