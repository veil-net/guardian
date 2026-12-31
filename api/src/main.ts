import { ConsoleLogger, Logger } from '@nestjs/common';
import { getFips } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { requestPipe } from './common/dto';
import {
  INVENTORY_CONFIG,
  type InventoryConfig,
} from './inventory/inventory.config';
import { OTLP_LOGS_PATH, otlpJsonBody } from './inventory/otlp.body';
import {
  s3AwareJsonParser,
  s3AwareUrlencodedParser,
  s3ObjectStreamBody,
} from './data-nodes/data-s3.body';

export { s3AwareJsonParser, s3AwareUrlencodedParser, s3ObjectStreamBody };

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // One JSON object a line, so the deployer's SIEM takes them without a
    // parser -- and with no colour codes, which the default logger writes
    // whether or not anything is a terminal.
    logger: new ConsoleLogger({ json: true }),
    // Preserve raw request bytes for HMAC-SHA256 verification on inbound IdP webhooks.
    rawBody: true,
  });

  // Removes the framework's advertisement of itself. Free, and one less thing
  // telling an unauthenticated scanner what to look up.
  app.disable('x-powered-by');

  // Exactly one proxy in front of every request, and never a published port:
  // caddy for a node renewing itself, the BFF for an operator. Trusting that one
  // hop's X-Forwarded-For is what lets the renewal record keep the node's own
  // address rather than caddy's. caddy discards whatever a client sent in that
  // header, so the value it passes on is the address it saw.
  app.set('trust proxy', 1);

  // No CORS, so no Access-Control-Allow-Origin: the BFF is the only legitimate
  // caller and it is server-side, and a browser cannot call this API directly
  // even if a token leaked into one. Nest sends none unless it is enabled.

  // Nothing this API answers may be kept by a browser or anything between: a
  // manifest carries a machine's identity seed and an operator's control
  // credential its own, and the rest is operational detail. One header on every
  // response rather than a list of routes to keep up.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // The collector's observed flows, a few megabytes a batch: read by a parser
  // of their own, 24 MiB (`OTLP_BODY_LIMIT`), ahead of Nest's, which then leaves the body alone.
  // It checks the collector's bearer before it reads a byte.
  // Every other route keeps Nest's default 100 KB, which the console's
  // backend-for-frontend matches, except streaming S3 `PUT` object/part uploads
  // (which bypass both JSON and urlencoded parsers) and
  // `POST .../uploads/:uploadId/complete` (which uses a 2 MiB JSON parser
  // without `req.rawBody` and still passes through the 100 KB urlencoded
  // parser). Both verify Bearer presence before reading bytes.
  // Named `jsonParser`/`urlencodedParser` wrappers replace Nest's defaults
  // (preserving `rawBody: true` on all JSON/urlencoded routes except `PUT`
  // object/part uploads and JSON `POST .../complete`) because body-parser 2.x
  // (Express 5) ignores `req._body`.
  app.use(s3ObjectStreamBody());

  app.use(
    OTLP_LOGS_PATH,
    otlpJsonBody(
      app.get(ConfigService).getOrThrow<InventoryConfig>(INVENTORY_CONFIG)
        .token,
    ),
  );

  app.use(s3AwareJsonParser());
  app.use(s3AwareUrlencodedParser());

  app.useGlobalPipes(requestPipe());

  app.enableShutdownHooks();

  const port = Number.parseInt(process.env.PORT ?? '3001', 10);
  // `listen` is what initialises the modules, so a refusal at boot — the
  // database, a migration, the signer — surfaces here, after the signing
  // `anchord` may already have been spawned. Closing on the way out runs the
  // shutdown hooks, which stop it rather than leave it to outlive the process.
  try {
    await app.listen(port, '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }

  logger.log(`Guardian API listening on ${port}`);
  logger.log(`FIPS mode: ${getFips() ? 'enabled' : 'disabled'}`);
}

void bootstrap();
