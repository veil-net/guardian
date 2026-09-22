import { Logger, ValidationPipe } from '@nestjs/common';
import { getFips } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // JSON logs so the deployer's SIEM can ingest them without a parser.
    bufferLogs: false,
  });

  // Removes the framework's advertisement of itself. Free, and one less thing
  // telling an unauthenticated scanner what to look up.
  app.disable('x-powered-by');

  // The BFF is the only legitimate caller and it is server-side, so it presents
  // no Origin. Leaving CORS disabled means a browser cannot call this API
  // directly even if a token leaked into one.
  app.enableCors({ origin: false });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableShutdownHooks();

  const port = Number.parseInt(process.env.PORT ?? '3001', 10);
  await app.listen(port, '0.0.0.0');

  logger.log(`Guardian API listening on ${port}`);
  logger.log(`FIPS mode: ${getFips() ? 'enabled' : 'disabled'}`);
}

void bootstrap();
