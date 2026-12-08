import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';

import { trim } from '../common/dto';
import type { RealmMemberAccess, RealmMemberRow } from '../database/schema';

const ACCESS_LEVELS: readonly RealmMemberAccess[] = ['viewer', 'operator'];
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

const trimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

export class AddRealmMemberDto {
  @IsUUID()
  subject!: string;

  @IsOptional()
  @IsIn(ACCESS_LEVELS, {
    message: `access must be one of ${ACCESS_LEVELS.join(', ')}`,
  })
  access?: RealmMemberAccess;
}

export class UpdateRealmMemberDto {
  @IsIn(ACCESS_LEVELS, {
    message: `access must be one of ${ACCESS_LEVELS.join(', ')}`,
  })
  access!: RealmMemberAccess;
}

/**
 * Provisions a new standalone `guardian-realm-member` account and immediately
 * assigns it to one sub-realm (`POST /realms/:realmId/members/provision`).
 *
 * Always requires `CONFIGURE_TOTP` and `UPDATE_PASSWORD` on first sign-in so
 * scoped accounts follow the same onboarding and MFA posture as every operator.
 */
export class ProvisionScopedAccountDto {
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

  @IsOptional()
  @IsIn(ACCESS_LEVELS, {
    message: `access must be one of ${ACCESS_LEVELS.join(', ')}`,
  })
  access?: RealmMemberAccess;
}

export class SetScopedAccountEnabledDto {
  @IsBoolean()
  enabled!: boolean;
}

export interface RealmMemberView {
  id: string;
  realmId: string;
  subject: string;
  username: string;
  access: RealmMemberAccess;
  addedBy: string;
  addedAt: string;
}

export interface ProvisionedScopedAccountView {
  member: RealmMemberView;
  temporaryPassword: string;
}

export function toRealmMemberView(row: RealmMemberRow): RealmMemberView {
  return {
    id: row.id,
    realmId: row.realmId,
    subject: row.subject,
    username: row.username,
    access: row.access,
    addedBy: row.addedByUsername ?? row.addedBySubject,
    addedAt: row.addedAt.toISOString(),
  };
}
