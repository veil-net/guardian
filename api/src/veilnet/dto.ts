import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

/**
 * Request shapes for the VeilNet routes.
 *
 * Validation is enforced by the global pipe with `forbidNonWhitelisted`, so a
 * field not declared here is a 400 rather than something silently ignored.
 */

export class IssueConfluxCredentialDto {
  /**
   * Names the client this credential is for. Unique among active credentials:
   * it is what identifies the client in a connection listing, and two clients
   * called `field-laptop` make that listing useless at exactly the moment it
   * matters.
   */
  @IsString()
  @Length(1, 64)
  @Matches(/^[A-Za-z0-9 _-]+$/, {
    message: 'name may contain letters, digits, spaces, underscores or hyphens',
  })
  // Trimmed before validation, so a trailing space cannot create a second
  // credential the operator reads as a duplicate of the first.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  /** Free text, for the operator's own reference. */
  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;
}

export class ListConfluxCredentialsDto {
  /**
   * Revoked credentials are listed by default: a revoked row is what keeps that
   * client out, so hiding it would misrepresent the deployment.
   */
  @IsOptional()
  @IsIn(['active', 'revoked'])
  status?: 'active' | 'revoked';
}
