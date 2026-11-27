import { EVIDENCE } from './evidence';
import { CPS230 } from './frameworks/cps230';
import { CPS234 } from './frameworks/cps234';
import { ISM } from './frameworks/ism';
import { ISO27001 } from './frameworks/iso27001';
import { NIST_800_53 } from './frameworks/nist80053';
import { SOC2 } from './frameworks/soc2';
import { GAPS } from './gaps';
import { AUDIT_TESTS } from './tests';
import type { Catalogue } from './types';

/**
 * What guardian can evidence, framework by framework: guardian's mapping,
 * which each deployment's compliance owner or auditor reviews for its own
 * audit (docs/audit.md). It certifies nothing. The version moves with every
 * change, so a pack says which mapping it used.
 */
export const CATALOGUE: Catalogue = {
  version: '2026.11.4',
  frameworks: [SOC2, ISO27001, CPS234, CPS230, ISM, NIST_800_53],
  evidence: EVIDENCE,
  tests: AUDIT_TESTS,
  gaps: GAPS,
};

export type * from './types';
