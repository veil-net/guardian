import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import type { ReviewDecision } from '../../database/schema';

export class StartReviewDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  /** The period whose access changes and certificates each row counts. */
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

export class DecideDto {
  @IsIn(['keep', 'change', 'remove'])
  decision!: ReviewDecision;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CloseReviewDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
