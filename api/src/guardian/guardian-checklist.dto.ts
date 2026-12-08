import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { trim } from '../common/dto';
import type { StackChecklistKey } from '../database/schema';

export const STACK_CHECKLIST_KEYS: readonly StackChecklistKey[] = [
  'bootstrap-admin',
  'idp-outage',
];

export class ReplaceBootstrapAdminDto {
  @IsOptional()
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  bootstrapUsername?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  bootstrapPassword!: string;

  @trim()
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  @Matches(/^[a-zA-Z0-9._-]+$/, {
    message:
      'Break-glass username may contain letters, digits, dots, underscores, and hyphens only.',
  })
  username!: string;

  @IsString()
  @MinLength(15, {
    message: 'Break-glass password must be at least 15 characters.',
  })
  @MaxLength(500)
  password!: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(120)
  firstName?: string;

  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(120)
  lastName?: string;

  @IsOptional()
  @trim()
  @IsEmail()
  @MaxLength(254)
  email?: string;
}

export class AttestChecklistDto {
  @IsOptional()
  @trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export interface StackChecklistRecordView {
  key: StackChecklistKey;
  note: string;
  completedByUsername: string | null;
  completedAt: string;
}

export interface ReplaceBootstrapAdminResult extends StackChecklistRecordView {
  breakGlassUsername: string;
  bootstrapDisabled: boolean;
}
