/**
 * The jurisdiction profiles a deployment runs under (`GUARDIAN_PROFILE`), and
 * what the API itself holds of each. Everything a profile sets in Keycloak is
 * in `profiles/<name>.env`, which setup.sh renders; the handling marking a
 * readiness report carries and the dates it is measured against
 * (`deadlines.ts`) are the API's own, since nothing outside it reads them.
 */

export const PROFILES = ['us-dod', 'au-ism', 'uk-mod'] as const;
export type Profile = (typeof PROFILES)[number];

/** What a report calls each profile. */
export const PROFILE_NAME: Record<Profile, string> = {
  'us-dod': 'US DoD',
  'au-ism': 'Australian ISM',
  'uk-mod': 'UK MOD',
};

/**
 * The handling marking a readiness report carries unless
 * `GUARDIAN_REPORT_MARKING` names another: Controlled Unclassified
 * Information (32 CFR 2002) for the US; the PSPF's OFFICIAL: Sensitive, which
 * the ISM's marking guidance applies, for Australia; the Government Security
 * Classifications' OFFICIAL-SENSITIVE for the UK. A report says where its
 * traffic goes and how weakly it is protected, which each of those covers.
 */
export const MARKING: Record<Profile, string> = {
  'us-dod': 'CUI',
  'au-ism': 'OFFICIAL: Sensitive',
  'uk-mod': 'OFFICIAL-SENSITIVE',
};
