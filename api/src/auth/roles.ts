import type { ServiceAccountRealmScope } from '../database/schema';
import {
  SERVICE_ACCOUNT_PERMISSIONS,
  type ServiceAccountPermission,
} from './permissions';

/**
 * The four human roles, as **Keycloak realm roles**.
 *
 * Not to be confused with an overlay realm, which is a root key and the
 * credentials it signs — what separates one set of *machines* from another.
 * These separate one set of *people* from another and are declared in
 * `keycloak/realms/*.json`.
 *
 * **Two-branch hierarchy held by Keycloak:**
 *
 * ```
 *                  guardian-admin
 *                  /            \
 *       guardian-manager    guardian-auditor
 *              |
 *        guardian-user
 * ```
 *
 * - `guardian-admin`: full platform control (contains `manager` and `auditor`,
 *   and transitively `user`). Only admins reach Stack & compliance's changes
 *   and Settings.
 * - `guardian-manager`: realm operations (contains `user`, NOT `auditor`),
 *   scoped either to all realms (default) or to specific sub-realms allocated
 *   in `account_realm_scopes` + `realm_members`: the users owning nodes there,
 *   service accounts within those realms, the authorities, certificates and
 *   endpoints they made, Activity in that scope, and the Audit product read.
 * - `guardian-auditor`: internal auditing and compliance read-only access
 *   across Audit, Discover, and audit records (no fleet operations).
 * - `guardian-user`: node member, scoped strictly to nodes allocated to them
 *   (`nodes.owner_subject`): their status, telemetry, blocks, manifests, flow
 *   records and findings, and an AI agent bounded to them.
 */
export enum GuardianRole {
  /** Shapes the deployment: all realms, all nodes, stack & settings, accounts, PKI and audits. */
  Admin = 'guardian-admin',

  /** Runs fleet operations for all realms or specific allocated sub-realms. */
  Manager = 'guardian-manager',

  /** Internal auditor: read-only access to Audit, Discover, and audit records. */
  Auditor = 'guardian-auditor',

  /** Node member: their own nodes' status, telemetry, blocks, manifests, flow records and findings, and their agent. */
  User = 'guardian-user',
}

/**
 * An auditor from outside the organisation: a Keycloak realm role **outside
 * the hierarchy**, no composite containing it and it containing none. On its
 * own it reaches nothing but `/auth/me` and the audits its holder is a member
 * of (`/audit/audits`), for those audits' period; a route admits it only by
 * naming it. Granted in Keycloak, or by the agency IdP, never by guardian.
 */
export const EXTERNAL_AUDITOR = 'guardian-external-auditor' as const;

/**
 * A machine service account (Keycloak confidential `client_credentials` client):
 * **outside the hierarchy**. Its permissions are enforced strictly from its
 * active `service_accounts` policy row (capability scopes + realm scope + expiry).
 */
export const SERVICE_ACCOUNT_ROLE = 'guardian-service-account' as const;

/** All resource permissions a service account may hold (from the RBAC catalogue). */
export const SERVICE_ACCOUNT_SCOPES = SERVICE_ACCOUNT_PERMISSIONS;

export type ServiceAccountScope = ServiceAccountPermission;

/** Roles `AccountsService` may assign directly to human accounts in standalone mode. */
export type AssignableRole = GuardianRole;

export const ASSIGNABLE_ROLES: readonly AssignableRole[] = [
  GuardianRole.User,
  GuardianRole.Auditor,
  GuardianRole.Manager,
  GuardianRole.Admin,
];

/** Any role a principal can carry. */
export type PrincipalRole =
  GuardianRole | typeof EXTERNAL_AUDITOR | typeof SERVICE_ACCOUNT_ROLE;

/** The four human roles, ordered for display / precedence. */
export const LADDER: readonly GuardianRole[] = [
  GuardianRole.User,
  GuardianRole.Auditor,
  GuardianRole.Manager,
  GuardianRole.Admin,
];

const LADDER_SET = new Set<string>(LADDER);

/** Whether the principal holds any of the four human roles. */
export const onTheLadder = (roles: readonly PrincipalRole[]): boolean =>
  roles.some((r) => LADDER_SET.has(r));

/** The highest human role among `names`, or null for none. */
export function highest(names: readonly string[]): GuardianRole | null {
  for (let i = LADDER.length - 1; i >= 0; i--) {
    if (names.includes(LADDER[i])) return LADDER[i];
  }
  return null;
}

export const isAdminRole = (roles: readonly PrincipalRole[]): boolean =>
  roles.includes(GuardianRole.Admin);

export const isManagerRole = (roles: readonly PrincipalRole[]): boolean =>
  roles.includes(GuardianRole.Manager);

export const isAuditorOnlyRole = (roles: readonly PrincipalRole[]): boolean =>
  roles.includes(GuardianRole.Auditor) &&
  !roles.includes(GuardianRole.Manager) &&
  !roles.includes(GuardianRole.Admin);

export const isUserOnlyRole = (roles: readonly PrincipalRole[]): boolean =>
  roles.includes(GuardianRole.User) &&
  !roles.includes(GuardianRole.Manager) &&
  !roles.includes(GuardianRole.Auditor) &&
  !roles.includes(GuardianRole.Admin);

/**
 * Who has an AI agent of their own: an admin, a manager, or a user alone. An
 * auditor reads and decides nothing an agent reports; one who is a user and
 * an auditor both has none either, since an agent bounded to their nodes
 * would still read as an auditor's.
 */
export const mayHaveAgentRole = (roles: readonly PrincipalRole[]): boolean =>
  isAdminRole(roles) || isManagerRole(roles) || isUserOnlyRole(roles);

/** The authenticated principal attached to a request after JWT validation. */
export interface GuardianPrincipal {
  /** Keycloak `sub` -- stable across username changes, so this is the identity. */
  subject: string;
  username?: string;
  email?: string;
  roles: PrincipalRole[];
  /** Human operator (default) or confidential Keycloak service account. */
  kind?: 'human' | 'service';
  /** Keycloak clientId (`azp`) for service accounts. */
  clientId?: string;
  /** `service_accounts.id` UUID for service accounts. */
  serviceAccountId?: string;
  /** Active capability scopes loaded from `service_accounts` for service accounts. */
  scopes?: ServiceAccountScope[];
  /** Active realm boundary loaded from `service_accounts` for service accounts. */
  realmScope?: ServiceAccountRealmScope;
  /**
   * For a person's agent bounded to its owner's nodes (`realmScope ===
   * 'owned-nodes'`): that owner's subject, whose nodes alone it reads.
   */
  nodeOwner?: string;
  /** Session id, for correlating audit records with a Keycloak session. */
  sessionId?: string;
  issuedAt?: Date;
  expiresAt?: Date;
}
