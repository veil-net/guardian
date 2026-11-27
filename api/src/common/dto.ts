import { Transform } from 'class-transformer';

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
