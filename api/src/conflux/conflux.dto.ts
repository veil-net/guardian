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

export class CreateConfluxDto {
  /**
   * Names the address. Unique among the realm's active confluxes, because it is
   * what an operator reads in a listing — the machines holding it are named
   * separately, one per node.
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
   * Revoked confluxes are listed by default: a revoked row records which
   * address was held and by what, so hiding it would misrepresent the realm.
   */
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';
}
