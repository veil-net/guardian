import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

/**
 * Request shapes for the conflux routes.
 *
 * Deliberately just a name and a description. The address is allocated from the
 * realm rather than chosen — letting a caller ask for one would mean either
 * honouring a request that collides, or refusing one that looked reasonable,
 * and neither is better than the realm deciding.
 */

export class IssueConfluxDto {
  /**
   * Names the client this conflux is for. Unique among the realm's active
   * confluxes: it is what identifies the client in a connection listing, and
   * two called `field-laptop` make that listing useless at exactly the moment
   * it matters.
   */
  @IsString()
  @Length(1, 64)
  @Matches(/^[A-Za-z0-9 _-]+$/, {
    message: 'name may contain letters, digits, spaces, underscores or hyphens',
  })
  // Trimmed before validation, so a trailing space cannot create a second
  // conflux the operator reads as a duplicate of the first.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;
}

export class ListConfluxesDto {
  /**
   * Revoked confluxes are listed by default: a revoked row is what keeps that
   * client out and records which address it held, so hiding it would
   * misrepresent the realm.
   */
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';
}
