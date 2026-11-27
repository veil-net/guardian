/**
 * The four tiers a person can hold, as **Keycloak realm roles**.
 *
 * Not to be confused with an overlay realm, which is a root key and the
 * credentials it signs — what separates one set of *machines* from another.
 * These separate one set of *people* from another and are declared in
 * `keycloak/realms/*.json`. The two words are written out in full everywhere in
 * this codebase for that reason.
 *
 * **They are a ladder, and Keycloak holds it, not this file:**
 *
 * ```
 *   guardian-admin  ⊃  guardian-manager  ⊃  guardian-auditor  ⊃  guardian-user
 * ```
 *
 * Each is a Keycloak *composite* containing the one below, so the access token
 * carries the effective set and a route declares only the lowest tier that may
 * reach it. `@Roles(GuardianRole.User)` admits all four; `@Roles(Manager)`
 * admits managers and admins. Nothing in this API expands the hierarchy — if it
 * did there would be two descriptions of it, and the one in the identity
 * provider is the one that decides who actually gets a token.
 *
 * Authorisation is still Guardian's decision. In brokered mode the agency IdP
 * asserts identity and group membership, and identity-provider mappers
 * translate those groups into exactly these four roles; nothing downstream
 * reads an agency group name. Because the roles are composites, an agency
 * grants **one** group per person.
 */
export enum GuardianRole {
  /** Shapes the deployment: the overlay realm tree, and anything irreversible. */
  Admin = 'guardian-admin',

  /**
   * Runs the fleet: commissions, re-issues and revokes node credentials.
   *
   * **No overlay realm changes at all** — not creating, not renaming, not
   * archiving. Minting an overlay sub-realm signs a delegation this guardian
   * cannot take back — archiving only stops renewing it, and anchor honours it
   * until it lapses — so creating one is closer to irreversible than deleting
   * one.
   */
  Manager = 'guardian-manager',

  /** Reads everything, including the renewal record. Acts on nothing. */
  Auditor = 'guardian-auditor',

  /**
   * Deploys machines with credentials handed to them, and reads enough to see
   * whether it worked.
   *
   * Handed a manifest by a manager rather than fetching one: the file carries
   * an identity seed and a renewal bearer, so whoever holds it *is* that
   * anchor. The machine then renews itself over the `@Public()` machine route,
   * which needs no Keycloak token and no role at all — which is why "a user can
   * renew their credentials" needs nothing here.
   */
  User = 'guardian-user',
}

/**
 * An auditor from outside the organisation: a Keycloak realm role **outside
 * the ladder**, no composite containing it and it containing none. On its own
 * it reaches nothing but `/auth/me` and the audits its holder is a member of
 * (`/audit/audits`), for those audits' period; a route admits it only by
 * naming it. Granted in Keycloak, or by the agency IdP, never by guardian.
 */
export const EXTERNAL_AUDITOR = 'guardian-external-auditor' as const;

/** Any role a principal can carry: a tier of the ladder, or the external auditor's. */
export type PrincipalRole = GuardianRole | typeof EXTERNAL_AUDITOR;

/** Whether the principal holds any tier of the ladder. */
export const onTheLadder = (roles: readonly PrincipalRole[]): boolean =>
  roles.some((r) => r !== EXTERNAL_AUDITOR);

/** The ladder's tiers, lowest first. */
export const LADDER: readonly GuardianRole[] = [
  GuardianRole.User,
  GuardianRole.Auditor,
  GuardianRole.Manager,
  GuardianRole.Admin,
];

/** The highest tier of the ladder among `names`, or null for none. */
export function highest(names: readonly string[]): GuardianRole | null {
  for (let i = LADDER.length - 1; i >= 0; i--) {
    if (names.includes(LADDER[i])) return LADDER[i];
  }
  return null;
}

/** The authenticated principal attached to a request after JWT validation. */
export interface GuardianPrincipal {
  /** Keycloak `sub` -- stable across username changes, so this is the identity. */
  subject: string;
  username?: string;
  email?: string;
  roles: PrincipalRole[];
  /** Session id, for correlating audit records with a Keycloak session. */
  sessionId?: string;
  issuedAt?: Date;
  expiresAt?: Date;
}
