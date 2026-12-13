import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { gunzip } from 'node:zlib';

import { bearerMatches } from './otlp.guard';

/** Where the collector's `otlp_http/inventory` exporter posts. */
export const OTLP_LOGS_PATH = '/otlp/v1/logs';

/**
 * The largest batch read, compressed or not: about three times what a full batch
 * of the worst records anchor can write comes to past the collector's cuts,
 * about 8.0 MiB (otlp.budget.spec.ts). A batch the API refuses is every node's
 * records for five seconds lost, so the limit follows the batch, not the
 * other way round.
 */
export const OTLP_BODY_LIMIT = 24 * 1024 * 1024;

/**
 * The ingestion route's own JSON body parser, with its own limit.
 *
 * **Mounted in `main.ts` ahead of Nest's parsers, for this path alone**, so
 * the 100 KB every other route takes stays as it is: a collector batch of 256
 * observed flows is about a megabyte of OTLP JSON, and up to 8.0 MiB of the
 * worst records (otlp.budget.spec.ts). Nest's JSON parser then finds the body
 * read and leaves it. Named, rather than `express.json()` itself, because Nest
 * skips registering its own parser when it finds one named `jsonParser`
 * already mounted — which would leave every other route with none.
 *
 * `application/json` only (OTLP's protobuf encoding is 415, as the exporter is
 * configured for JSON), identity or gzip — the OTLP/HTTP exporter's default, in
 * case the configuration's `compression: none` is ever dropped. A gzip body is
 * bounded twice: as sent, and inflated, so a small bomb is 413 too.
 *
 * **The bearer first**, with `OtlpTokenGuard`'s own comparison: the guard runs
 * only once a body is parsed, so without this any container on the stack's
 * networks could have the API buffer and parse 24 MiB a request without the
 * token. A request without it is 401 before a byte is read.
 */
export function otlpJsonBody(token: string, limit = OTLP_BODY_LIMIT) {
  const logger = new Logger('OtlpTokenGuard');

  return function otlpBody(req: Request, res: Response, next: NextFunction) {
    // Its own path, and nothing beneath it. Express mounts by prefix on the
    // path as it was written, so a path that only starts with this one --
    // dot segments leading somewhere else, which caddy matches once cleaned
    // and forwards as written -- would otherwise be answered here, ahead of
    // the throttle, with a bearer check and a line in the log.
    if (req.method !== 'POST' || req.path !== '/') {
      next();
      return;
    }

    const refuse = (status: number, message: string) => {
      res.setHeader('Connection', 'close');
      res.status(status).json({ statusCode: status, message });
      // Whatever is still arriving is read and dropped, never parsed.
      req.resume();
    };

    if (!bearerMatches(req.headers.authorization, token)) {
      // AU-2, as the guard records it: where from, and nothing presented.
      logger.warn(
        `Inventory ingestion refused: no valid bearer, from ${req.ip ?? 'unknown'}`,
      );
      refuse(401, 'Unauthorized');
      return;
    }

    const type = (req.headers['content-type'] ?? '').split(';')[0].trim();
    if (type.toLowerCase() !== 'application/json') {
      refuse(415, 'OTLP here is JSON: Content-Type: application/json');
      return;
    }
    const encoding = (req.headers['content-encoding'] ?? 'identity')
      .trim()
      .toLowerCase();
    if (encoding !== 'identity' && encoding !== 'gzip') {
      refuse(415, `Content-Encoding ${encoding} is not read here`);
      return;
    }
    if (Number(req.headers['content-length'] ?? 0) > limit) {
      refuse(413, `A batch is at most ${limit} bytes`);
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;

    req.on('data', (chunk: Buffer) => {
      if (refused) return;
      size += chunk.length;
      if (size > limit) {
        refused = true;
        refuse(413, `A batch is at most ${limit} bytes`);
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', (error) => {
      if (refused) return;
      refused = true;
      next(error);
    });

    req.on('end', () => {
      if (refused) return;
      const raw = Buffer.concat(chunks);

      const parse = (text: Buffer) => {
        try {
          req.body = JSON.parse(text.toString('utf8')) as unknown;
        } catch {
          res.status(400).json({
            statusCode: 400,
            message: 'The body is not JSON',
          });
          return;
        }
        next();
      };

      if (encoding === 'identity') {
        parse(raw);
        return;
      }
      gunzip(raw, { maxOutputLength: limit }, (error, inflated) => {
        if (!error) {
          parse(inflated);
          return;
        }
        const tooLarge =
          (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
        res.status(tooLarge ? 413 : 400).json({
          statusCode: tooLarge ? 413 : 400,
          message: tooLarge
            ? `A batch is at most ${limit} bytes, inflated`
            : 'The body is not gzip',
        });
      });
    });
  };
}
