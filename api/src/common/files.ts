import { HttpStatus, Logger, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { Readable } from 'node:stream';

/** A file the API hands back whole: what it holds, its type, what to save it as. */
export interface Attachment {
  body: Buffer | string;
  type: string;
  name: string;
}

/**
 * One CSV field, escaped by RFC 4180 and kept out of spreadsheet formulas: a
 * value starting with `=`, `+`, `-`, `@`, a tab or a carriage return is
 * prefixed with an apostrophe, so a spreadsheet shows it rather than runs it.
 */
export function field(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One CSV line, every field escaped -- the header too -- ending CRLF. */
export function csvLine(
  values: (string | number | null | undefined)[],
): string {
  return `${values.map(field).join(',')}\r\n`;
}

/** A file to save, whole, with its length. */
export function attachment({ body, type, name }: Attachment): StreamableFile {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  return new StreamableFile(bytes, {
    type,
    disposition: `attachment; filename="${name}"`,
    length: bytes.length,
  });
}

const logger = new Logger('StreamedAttachment');

/**
 * A file to save that is written as it is read, so it has no length.
 *
 * A failure is never answered as if it were the file. Before the first byte
 * -- the database not answering the first read, say -- nothing has been sent,
 * so the answer is a 503 with none of the file's headers, which Nest would
 * otherwise send as a 400 under them. After it, the response is destroyed, so
 * the download fails visibly rather than ending as if it were whole.
 */
export function streamedAttachment(
  stream: Readable,
  type: string,
  name: string,
): StreamableFile {
  return new StreamableFile(stream, {
    type,
    disposition: `attachment; filename="${name}"`,
  }).setErrorHandler((error, res) => {
    if (res.destroyed) return;
    logger.error(`${name} could not be written: ${error.message}`);
    if (res.headersSent) {
      res.destroy?.();
      return;
    }
    const response = res as unknown as Response;
    for (const header of [
      'Content-Type',
      'Content-Disposition',
      'Content-Length',
    ]) {
      response.removeHeader(header);
    }
    response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      error: 'Service Unavailable',
      message: 'The file could not be read just now. Try again shortly.',
    });
  });
}

/** A name as a filename part: lower case, dashes, at most 48 characters. */
export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'realm'
  );
}

/** `<what>-<from>-to-<to>` in characters no header or file system minds. */
export function rangeFilename(
  what: string,
  from: Date | undefined,
  to: Date | undefined,
  extension: string,
): string {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const start = from ? day(from) : 'start';
  const end = to ? day(to) : day(new Date());
  return `${what}-${start}-to-${end}.${extension}`;
}
