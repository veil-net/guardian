/**
 * Guardian realm roles.
 *
 * These mirror the roles declared in `keycloak/realms/*.json`. Authorisation is
 * a Guardian decision: in brokered mode the agency IdP asserts identity and
 * group membership, and identity-provider mappers translate those groups into
 * exactly these three roles. Nothing downstream reads agency group names.
 */
export enum GuardianRole {
  Admin = 'guardian-admin',
  Operator = 'guardian-operator',
  Auditor = 'guardian-auditor',
}

/** The authenticated principal attached to a request after JWT validation. */
export interface GuardianPrincipal {
  /** Keycloak `sub` -- stable across username changes, so this is the identity. */
  subject: string;
  username?: string;
  email?: string;
  roles: GuardianRole[];
  /** Session id, for correlating audit records with a Keycloak session. */
  sessionId?: string;
  issuedAt?: Date;
  expiresAt?: Date;
}
