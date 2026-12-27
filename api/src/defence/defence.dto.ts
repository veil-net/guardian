import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import type { DefenceMechanism } from './defence.service';

export const DEFENCE_MECHANISMS: readonly DefenceMechanism[] = [
  'canary',
  'tarpit',
  'mirage',
  'host-defense',
  'redirect',
  'freeze-egress',
];

export const DEFENCE_SOURCES = ['all', 'guardian', 'cli'] as const;
export type DefenceSourceFilter = (typeof DEFENCE_SOURCES)[number];

export const DEFENCE_LAYERS = ['all', 'active', 'host'] as const;
export type DefenceLayerFilter = (typeof DEFENCE_LAYERS)[number];

export const DEFENCE_PROTECTION_SORTS = [
  'catches_desc',
  'catches_asc',
  'title_asc',
  'title_desc',
] as const;
export type DefenceProtectionSort = (typeof DEFENCE_PROTECTION_SORTS)[number];

export class ListDefenceProtectionsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  q?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== 'all')
  @IsUUID('4')
  realm?: string;

  @IsOptional()
  @IsIn(DEFENCE_MECHANISMS)
  kind?: DefenceMechanism;

  @IsOptional()
  @IsIn(DEFENCE_LAYERS)
  layer?: DefenceLayerFilter;

  @IsOptional()
  @IsIn(DEFENCE_SOURCES)
  source?: DefenceSourceFilter;

  @IsOptional()
  @IsUUID('4')
  node?: string;

  @IsOptional()
  @IsIn(DEFENCE_PROTECTION_SORTS)
  sort?: DefenceProtectionSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class ListDefenceCatchesQueryDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== 'all')
  @IsUUID('4')
  realm?: string;

  @IsOptional()
  @IsUUID('4')
  node?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
