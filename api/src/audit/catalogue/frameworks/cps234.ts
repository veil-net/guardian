import type { Framework } from '../types';

/**
 * APRA CPS 234 Information Security (July 2019), by its sections: guardian
 * cites a section, never a paragraph's words.
 */
export const CPS234: Framework = {
  id: 'cps234',
  name: 'APRA CPS 234',
  edition: 'CPS 234 Information Security (effective 1 July 2019)',
  controls: [
    {
      id: 'assets',
      title: 'Information assets are identified and classified',
      coverage: 'evidence',
      evidence: ['machine-inventory', 'certificate-inventory', 'cbom'],
      tests: ['named-commissioner'],
      gaps: [],
    },
    {
      id: 'controls',
      title:
        'Controls protect information assets in proportion to their criticality',
      coverage: 'evidence',
      evidence: [
        'people-roles',
        'access-changes',
        'privileged-accounts',
        'access-review',
        'blocks-in-force',
        'platform-configuration',
        'certificate-inventory',
      ],
      tests: [
        'everyone-has-an-authenticator',
        'fewest-admins',
        'no-self-change',
        'changes-by-admins',
        'authorities-sign-with-ml-dsa',
        'certificates-on-quantum-safe-keys',
      ],
      gaps: [],
    },
    {
      id: 'incidents',
      title: 'Incidents are detected and responded to',
      coverage: 'partial',
      evidence: ['sign-ins', 'credential-renewals', 'monitoring-coverage'],
      tests: ['no-refused-renewals'],
      gaps: [5],
      note: "Guardian retains the records detection requires; the response plan and its testing are the entity's responsibility.",
    },
    {
      id: 'testing',
      title: 'Control effectiveness is tested and weaknesses are reported',
      coverage: 'evidence',
      evidence: ['tls-probes', 'known-gaps'],
      tests: [
        'no-weak-transport',
        'endpoints-hold-pqc',
        'no-expired-machine-credential',
        'no-refused-renewals',
        'named-commissioner',
        'revoked-refused',
        'blocks-have-reasons',
        'everyone-has-an-authenticator',
        'certificates-on-quantum-safe-keys',
        'fewest-admins',
        'no-self-change',
        'changes-settled',
        'changes-by-admins',
        'revocation-lists-current',
        'no-expired-certificate',
        'authorities-sign-with-ml-dsa',
      ],
      gaps: [],
    },
    {
      id: 'internal-audit',
      title: 'Internal audit reviews the controls',
      coverage: 'partial',
      evidence: ['known-gaps'],
      tests: [],
      gaps: [],
      note: "Guardian provides internal audit with its evidence and known gaps; the review is the entity's responsibility.",
    },
  ],
  outside: ['roles', 'capability', 'policy', 'third-parties', 'notification'],
};
