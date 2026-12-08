import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';

import {
  ASSIGNABLE_ROLES,
  type AssignableRole,
  GuardianRole,
} from '../auth/roles';
import { trim } from '../common/dto';
import type { AccountEventRow, AccountRealmScope } from '../database/schema';

/**
 * Usernames as guardian makes them: lowercase, because Keycloak lowercases
 * every username it stores and an admin should see the name they typed; and
 * never `service-account-…`, which is Keycloak's prefix for a client's own
 * user. `setup.sh --first-admin` applies the same rule.
 */
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

const ROLES = [...ASSIGNABLE_ROLES];

const trimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

export class CreateAccountDto {
  @IsString()
  @trimLower()
  @Matches(USERNAME, {
    message:
      'username must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit',
  })
  @Matches(/^(?!service-account-)/, {
    message:
      'username must not start with "service-account-", which Keycloak reserves for client service accounts',
  })
  username!: string;

  @IsString()
  @trim()
  @Length(1, 64)
  firstName!: string;

  @IsString()
  @trim()
  @Length(1, 64)
  lastName!: string;

  @IsOptional()
  @trim()
  @IsEmail()
  @Length(3, 254)
  email?: string;

  /** One of the four human roles, or null. */
  @ValidateIf((_, value) => value !== null)
  @IsIn(ROLES, { message: `role must be one of ${ROLES.join(', ')}, or null` })
  role!: AssignableRole | null;
}

/** A change to an account: its role, enabled state, or manager realm scope. At least one. */
export class UpdateAccountDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(ROLES, { message: `role must be one of ${ROLES.join(', ')}, or null` })
  role?: AssignableRole | null;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** For `guardian-manager` accounts: `'all'` realms or `'specific'` allocated sub-realms. */
  @IsOptional()
  @IsIn(['all', 'specific'])
  realmScope?: AccountRealmScope;
}

/** Minimal user directory entry for node-ownership assignment (`GET /accounts/owners`). */
export interface OwnerDirectoryEntry {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  enabled: boolean;
}

/**
 * One person, as the Accounts page shows them.
 *
 * `role` is the highest guardian role they hold, through composites and
 * groups; `protected` is why guardian will not change this account, when it
 * will not -- it holds something guardian did not grant and cannot see the
 * whole of.
 */
export interface AccountView {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  email: string | null;
  enabled: boolean;
  role: GuardianRole | null;
  createdAt: string | null;
  /** What Keycloak still asks of them at sign-in: `CONFIGURE_TOTP`, `UPDATE_PASSWORD`. */
  pending: string[];
  /** Signed in through the agency IdP: the account is its, not this stack's. */
  federated: boolean;
  protected: string | null;
  /** Holds guardian-external-auditor: reaches the audits they are a member of, and nothing else. */
  externalAuditor: boolean;
  /** For `guardian-manager` accounts: `'all'` realms (default) or `'specific'` allocated sub-realms; null for other roles. */
  realmScope: AccountRealmScope | null;
  /** The caller's own account, which no admin may change for themselves. */
  self: boolean;
  /**
   * Their last sign-in, from Keycloak's records as guardian keeps them
   * (`keycloak_events`); null when there is none there, or the records have
   * not been read (`lockedOut` is then null too).
   */
  lastSignInAt: string | null;
  /**
   * Locked out by Keycloak's brute-force detection; null when that cannot be
   * told, because Keycloak's records have not been read.
   */
  lockedOut: boolean | null;
  /**
   * When the account was disabled and by whom (their username, or their
   * subject when their token carried none), from guardian's own record of
   * the disable: set only while the account is disabled and the latest enable
   * or disable done here is that disable. Null for an enabled account, and for
   * one disabled around guardian, in Keycloak's own console, which only
   * Keycloak's admin events record.
   */
  disabledAt: string | null;
  disabledBy: string | null;
}

export interface AccountsView {
  mode: 'standalone' | 'brokered';
  accounts: AccountView[];
}

export interface CreatedAccountView {
  account: AccountView;
  /** Shown once, to be handed over. Never stored, never logged. */
  temporaryPassword: string;
}

export interface AccountEventView {
  id: string;
  /** When it took effect; for one that failed or never settled, when it was asked. */
  at: string;
  actor: string;
  action: AccountEventRow['action'];
  target: string;
  /**
   * How Keycloak answered: `done`; `failed`, with the error given to the admin
   * who asked; or `pending`, asked and never settled because the API stopped
   * while Keycloak was answering (`AccountsService.change`).
   */
  outcome: AccountEventOutcome;
  /** The role before and after, or the one it had: nothing else. */
  details: Record<string, unknown>;
  sourceAddr: string | null;
}

export type AccountEventOutcome = 'done' | 'failed' | 'pending';

export function toAccountEventView(row: AccountEventRow): AccountEventView {
  const { outcome, ...details } = row.details;

  return {
    id: row.id,
    at: row.at.toISOString(),
    actor: row.actorUsername ?? row.actorSubject,
    action: row.action,
    target: row.targetUsername,
    // A creation is recorded once it is done, and carries no outcome.
    outcome: outcome === 'failed' || outcome === 'pending' ? outcome : 'done',
    details,
    sourceAddr: row.sourceAddr,
  };
}
