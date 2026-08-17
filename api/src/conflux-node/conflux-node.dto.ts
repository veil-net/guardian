import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

/** Request shapes for the conflux node routes. */

export class EnrolConfluxNodeDto {
  /**
   * Names the machine. Unique among the conflux's active nodes, because it is
   * how an operator tells one of them from another in a connection listing —
   * and `transmat` puts it on the connection, so the server reports it back
   * verified rather than self-asserted.
   */
  @IsString()
  @Length(1, 64)
  @Matches(/^[A-Za-z0-9 _-]+$/, {
    message: 'name may contain letters, digits, spaces, underscores or hyphens',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;
}

export class ListConfluxNodesDto {
  /**
   * Revoked nodes are listed by default: a revoked row is what keeps that
   * machine out, so hiding it would misrepresent the conflux.
   */
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';
}
