import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

/**
 * Request shapes for the realm routes.
 *
 * Validation is enforced by the global pipe with `forbidNonWhitelisted`, so a
 * field not declared here is a 400 rather than something silently ignored.
 *
 * The range is checked for *shape* here and for *meaning* by Postgres — this
 * rejects "not an address at all", the `cidr` column rejects a network with
 * host bits set, and the exclusion constraint rejects one that overlaps a realm
 * already in use. Three checks because they catch three different mistakes, and
 * only the first can be made without a round trip.
 */

const CIDR_SHAPE = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F:]+)\/\d{1,3}$/;

export class CreateRealmDto {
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

  /**
   * The realm's address range, as a network in CIDR notation.
   *
   * Give the network address rather than a host inside it — `10.42.0.0/16`,
   * not `10.42.0.1/16`. Postgres refuses the second outright, which is the
   * right answer: a range that silently normalised would mean the realm covered
   * something other than what was asked for.
   */
  @IsString()
  @Matches(CIDR_SHAPE, {
    message:
      'cidr must be a network in CIDR notation, e.g. 10.42.0.0/16 or fd00:veil::/64',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  cidr!: string;
}

/**
 * A partial update. Omitted fields are left alone rather than nulled.
 *
 * **`cidr` is deliberately absent.** Every address already allocated came out
 * of the range, so narrowing one would strand confluxes outside their own
 * realm, and widening one is indistinguishable from making a second realm —
 * which is the supported way to do it.
 */
export class UpdateRealmDto {
  @IsOptional()
  @IsString()
  @Length(1, 64)
  @Matches(/^[A-Za-z0-9 _-]+$/)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @IsOptional()
  @IsString()
  @Length(0, 256)
  description?: string;
}

export class ListRealmsDto {
  /**
   * Archived realms are listed by default: they are the record of ranges that
   * were in use, and hiding them would misrepresent what a deployment has done.
   */
  @IsOptional()
  @IsIn(['active', 'archived'])
  status?: 'active' | 'archived';
}
