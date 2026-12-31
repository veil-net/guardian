import type { NextFunction, Request, Response } from 'express';
import { createRequire } from 'node:module';

const platformExpressRequire = createRequire(
  require.resolve('@nestjs/platform-express'),
);
const express = platformExpressRequire('express') as typeof import('express');

/**
 * Matches streaming object uploads:
 * `PUT /realms/:realmId/data/s3/sessions/:sessionId/buckets/:bucket/object`
 */
export const S3_OBJECT_PUT_PATH_RE =
  /^\/realms\/[0-9a-f-]{36}\/data\/s3\/sessions\/[^/]+\/buckets\/[^/]+\/object\/?$/i;

/**
 * Matches streaming multipart part uploads:
 * `PUT /realms/:realmId/data/s3/sessions/:sessionId/buckets/:bucket/uploads/:uploadId/parts/:partNumber`
 */
export const S3_MULTIPART_PART_PUT_PATH_RE =
  /^\/realms\/[0-9a-f-]{36}\/data\/s3\/sessions\/[^/]+\/buckets\/[^/]+\/uploads\/[^/]+\/parts\/\d+\/?$/i;

export function isS3ObjectPutRequest(req: Request): boolean {
  return (
    req.method === 'PUT' &&
    (S3_OBJECT_PUT_PATH_RE.test(req.path) ||
      S3_MULTIPART_PART_PUT_PATH_RE.test(req.path))
  );
}

/**
 * Matches NestJS `ExpressAdapter`'s `rawBody: true` verify callback so webhook
 * routes continue to receive `req.rawBody`.
 */
function captureRawBody(
  req: Request & { rawBody?: Buffer },
  _res: Response,
  buffer: Buffer,
): boolean {
  if (Buffer.isBuffer(buffer)) {
    req.rawBody = buffer;
  }
  return true;
}

/**
 * Mounted ahead of Nest's default body parsers (100 KB JSON/urlencoded limit)
 * so streaming `PUT` object uploads reject missing `Bearer ` tokens with `401`
 * before any body bytes are read. In Express 5 / `body-parser` 2.x (which
 * ignores `req._body`), pair with `s3AwareJsonParser()` and
 * `s3AwareUrlencodedParser()`.
 */
export function s3ObjectStreamBody() {
  return function s3StreamBody(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!isS3ObjectPutRequest(req)) {
      next();
      return;
    }

    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !/^Bearer\s+\S+/i.test(auth.trim())) {
      res.setHeader('Connection', 'close');
      res.status(401).json({ statusCode: 401, message: 'Unauthorized' });
      req.resume();
      return;
    }

    next();
  };
}

/**
 * Drop-in replacement for NestJS's default `jsonParser` (named `jsonParser` so
 * `ExpressAdapter.isMiddlewareApplied('jsonParser')` skips registering a second
 * one). Leaves streaming S3 `PUT .../object` bodies untouched even when their
 * `Content-Type` is `application/json` and size exceeds 100 KB.
 */
export function s3AwareJsonParser() {
  const inner = express.json({ verify: captureRawBody });
  return function jsonParser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (isS3ObjectPutRequest(req)) {
      next();
      return;
    }
    inner(req, res, next);
  };
}

/**
 * Drop-in replacement for NestJS's default `urlencodedParser` (named
 * `urlencodedParser` so `ExpressAdapter` skips registering a second one).
 */
export function s3AwareUrlencodedParser() {
  const inner = express.urlencoded({ extended: true, verify: captureRawBody });
  return function urlencodedParser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (isS3ObjectPutRequest(req)) {
      next();
      return;
    }
    inner(req, res, next);
  };
}
