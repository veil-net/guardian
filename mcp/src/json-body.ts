import type { NextFunction, Request, Response } from 'express';
import { createRequire } from 'node:module';

const platformExpressRequire = createRequire(
  require.resolve('@nestjs/platform-express'),
);
const express = platformExpressRequire('express') as typeof import('express');

/**
 * Drop-in replacement for NestJS's default `jsonParser` (named `jsonParser` so
 * `ExpressAdapter.isMiddlewareApplied('jsonParser')` skips registering a second
 * one). Allows up to `512kb` JSON strictly on `POST /mcp`; all other routes
 * (including `/oauth/token`) remain at the default `100kb` JSON limit.
 */
export function mcpScopedJsonParser() {
  const mcpParser = express.json({ limit: '512kb' });
  const defaultParser = express.json();
  return function jsonParser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (req.method === 'POST' && /^\/mcp\/?$/i.test(req.path)) {
      mcpParser(req, res, next);
      return;
    }
    defaultParser(req, res, next);
  };
}
