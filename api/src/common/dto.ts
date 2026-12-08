import { ValidationPipe } from '@nestjs/common';
import { Transform } from 'class-transformer';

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
 * A name an operator gives a realm or a node: letters, digits, spaces, hyphens
 * and underscores.
 */
export const NAME = /^[A-Za-z0-9 _-]+$/;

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
