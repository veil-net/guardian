import type { Framework } from '../types';

/**
 * APRA CPS 230 Operational Risk Management (effective 1 July 2025), by its
 * sections.
 */
export const CPS230: Framework = {
  id: 'cps230',
  name: 'APRA CPS 230',
  edition: 'CPS 230 Operational Risk Management (effective 1 July 2025)',
  controls: [
    {
      id: 'operational-risk',
      title: 'Operational risk is managed, with controls monitored',
      coverage: 'partial',
      evidence: [
        'monitoring-coverage',
        'credential-renewals',
        'network-control-changes',
        'known-gaps',
      ],
      tests: ['no-refused-renewals', 'no-expired-machine-credential'],
      gaps: [],
      note: "Guardian evidences the operation of its own controls; the risk profile and risk appetite are the entity's responsibility.",
    },
    {
      id: 'continuity',
      title: 'Critical operations continue through disruption',
      coverage: 'partial',
      evidence: [
        'machine-inventory',
        'monitoring-coverage',
        'credential-renewals',
      ],
      tests: ['no-expired-machine-credential'],
      gaps: [10],
      note: "Which nodes support a critical operation and whether they are reporting; tolerance levels and the continuity plan are the entity's responsibility.",
    },
  ],
  outside: ['governance', 'incidents-escalation', 'service-providers'],
};
