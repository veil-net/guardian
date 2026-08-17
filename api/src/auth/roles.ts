/**
 * Guardian realm roles.
 *
 * These mirror the roles declared in `keycloak/realms/*.json`. Authorisation is
 * a Guardian decision: in brokered mode the agency IdP asserts identity and
 * group membership, and identity-provider mappers translate those groups into
 * exactly these three roles. Nothing downstream reads agency group names.
 */
export enum GuardianRole {
  /** Shapes the deployment: realms, enrolment policy, and anything destructive. */
  Admin = 'guardian-admin',
  /** Works inside it: brings clients up, reads what is there. */
  User = 'guardian-user',
  /** Reads, and nothing else. */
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
