import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsUUID,
} from 'class-validator';

import { toPeriod } from '../../common/paging';
import type { Framework } from '../catalogue';
import type { EvidenceQuery } from './evidence.service';

export const FRAMEWORKS: Framework['id'][] = [
  'soc2',
  'iso27001',
  'cps234',
  'cps230',
  'ism',
  'nist-800-53',
];

const list = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : value;

/** `?from&to&realms`: a period, and the realms an item covers (all, when none). */
export class EvidenceQueryDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  /** Comma-separated realm ids. */
  @IsOptional()
  @Transform(list)
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  realms?: string[];
}

/** A pack's query: the period, the realms, and the frameworks it is for. */
export class PackQueryDto extends EvidenceQueryDto {
  /** Comma-separated framework ids; every framework when none. */
  @IsOptional()
  @Transform(list)
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(FRAMEWORKS, { each: true })
  frameworks?: Framework['id'][];
}

export function toEvidenceQuery(q: EvidenceQueryDto): EvidenceQuery {
  return { ...toPeriod(q.from, q.to), realmIds: q.realms ?? [] };
}
