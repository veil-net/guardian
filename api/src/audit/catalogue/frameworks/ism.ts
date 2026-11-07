import type { Framework } from '../types';

/**
 * The ASD Information Security Manual, by guideline topic: control numbers
 * are revised every quarter, so the mapping is held at the level a quarter
 * does not move, and the controls under each are the assessor's to pick.
 */
export const ISM: Framework = {
  id: 'ism',
  name: 'ASD ISM',
  edition: 'Information Security Manual, guidelines as of 2026',
  controls: [
    {
      id: 'access',
      title: 'Access to systems is granted, reviewed and withdrawn',
      coverage: 'evidence',
      evidence: [
        'people-roles',
        'access-changes',
        'privileged-accounts',
        'access-review',
      ],
      tests: ['fewest-admins', 'no-self-change', 'changes-by-admins'],
      gaps: [],
    },
    {
      id: 'authentication',
      title: 'People authenticate with more than a password',
      coverage: 'evidence',
      evidence: ['people-roles', 'sign-ins'],
      tests: ['everyone-has-an-authenticator'],
      gaps: [14],
    },
    {
      id: 'cryptography',
      title: 'Approved cryptography protects data in transit',
      coverage: 'evidence',
      evidence: [
        'cbom',
        'tls-probes',
        'certificate-inventory',
        'key-management-record',
      ],
      tests: [
        'no-weak-transport',
        'endpoints-hold-pqc',
        'certificates-on-quantum-safe-keys',
        'authorities-sign-with-ml-dsa',
      ],
      gaps: [2, 7],
    },
    {
      id: 'logging',
      title: 'Events are logged and monitored',
      coverage: 'evidence',
      evidence: [
        'sign-ins',
        'keycloak-changes',
        'access-changes',
        'network-control-changes',
        'monitoring-coverage',
      ],
      tests: ['no-refused-renewals'],
      gaps: [],
    },
    {
      id: 'networking',
      title: 'Networks are segmented and their boundaries controlled',
      coverage: 'evidence',
      evidence: [
        'blocks-in-force',
        'network-control-changes',
        'platform-configuration',
      ],
      tests: ['blocks-have-reasons'],
      gaps: [],
    },
    {
      id: 'administration',
      title: 'Systems are administered and changed under control',
      coverage: 'evidence',
      evidence: [
        'network-control-changes',
        'key-management-record',
        'platform-configuration',
      ],
      tests: ['changes-settled'],
      gaps: [],
    },
  ],
  outside: [
    'governance',
    'physical',
    'personnel',
    'communications',
    'ict-equipment',
    'media',
    'software-development',
    'email',
    'data-transfers',
    'outsourcing',
  ],
};
