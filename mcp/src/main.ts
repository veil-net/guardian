import { ConsoleLogger, Logger } from '@nestjs/common';
import { getFips } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { mcpScopedJsonParser } from './json-body';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({ json: true }),
  });

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Allow up to 512 KiB JSON-RPC payloads strictly on POST /mcp so 256 KiB
  // UTF-8 text uploads to put_data_s3_object_text reach the tool's explicit
  // cap check while /oauth/token and other routes stay at the 100 KB default.
  app.use(mcpScopedJsonParser());

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.enableShutdownHooks();

  const port = Number.parseInt(process.env.PORT ?? '3002', 10);
  try {
    await app.listen(port, '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }

  logger.log(`Guardian MCP listening on ${port}`);
  logger.log(`FIPS mode: ${getFips() ? 'enabled' : 'disabled'}`);
}

void bootstrap();
