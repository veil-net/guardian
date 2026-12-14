import { ValidationPipe } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';

/**
 * What every request body and query is held to, before its handler runs: the
 * fields its DTO names, each as the DTO says, and nothing else. A field no DTO
 * names is a 400, never dropped, so a caller that misspells one is told.
 *
 * One function, for `main.ts` and for the specs that answer over HTTP: a spec
 * with a pipe of its own would prove its own copy.
 */
export const requestPipe = () =>
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

/**
 * Optional, but never null: absent is left alone, and anything else, null
 * included, is held to the decorators below it. `@IsOptional` would let a
 * null through, which a filter compared with `=` matches nothing at, and a
 * default parameter does not replace.
 */
export const AbsentOrSet = () =>
  ValidateIf((_: object, value: unknown) => value !== undefined);

/**
 * A name an operator gives a realm or a node: letters, digits, spaces, hyphens
 * and underscores.
 */
export const NAME = /^[A-Za-z0-9 _-]+$/;

/**
 * Lowercase slug identifier shared by human usernames (`CreateAccountDto`,
 * `ProvisionScopedAccountDto`) and service account names (`CreateServiceAccountDto`).
 */
export const SLUG_ID = /^[a-z0-9][a-z0-9._-]{1,62}$/;

/**
 * A string field without its surrounding whitespace, trimmed before it is
 * validated; anything else is passed on for the validator to refuse.
 */
export const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Trims surrounding whitespace and lowercases a string field before validation. */
export const trimLower = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

/**
 * Shared identity fields for provisioning a human Keycloak account
 * (`CreateAccountDto` and `ProvisionScopedAccountDto`).
 */
export class AccountIdentityDto {
  @IsString()
  @trimLower()
  @Matches(SLUG_ID, {
    message:
      'username must be 2 to 63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit',
  })
  @Matches(/^(?!service-account-)/, {
    message:
      'username must not start with "service-account-", which Keycloak reserves for client service accounts',
  })
  username!: string;

  @IsString()
  @trim()
  @Length(1, 64)
  firstName!: string;

  @IsString()
  @trim()
  @Length(1, 64)
  lastName!: string;

  @IsOptional()
  @trim()
  @IsEmail()
  @Length(3, 254)
  email?: string;
}
