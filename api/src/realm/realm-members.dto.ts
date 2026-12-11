import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';

import { AccountIdentityDto } from '../common/dto';
import type { RealmMemberAccess, RealmMemberRow } from '../database/schema';

const ACCESS_LEVELS: readonly RealmMemberAccess[] = ['viewer', 'operator'];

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
 * Provisions a new scoped `guardian-manager` account and immediately assigns
 * it to one sub-realm (`POST /realms/:realmId/members/provision`).
 *
 * Always requires `CONFIGURE_TOTP` and `UPDATE_PASSWORD` on first sign-in so
 * scoped managers follow the same onboarding and MFA posture as every operator.
 */
export class ProvisionScopedAccountDto extends AccountIdentityDto {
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
