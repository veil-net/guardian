import {
  Body,
  Controller,
  HttpCode,
  type INestApplication,
  Post,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { Public } from '../auth/decorators';
import { DataAuditService } from '../data-nodes/data-audit.service';
import { FlowRecordsService } from '../flow-records/flow-records.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { exportLogs, observedFlow } from '../testing/otlp';
import { INVENTORY_CONFIG } from './inventory.config';
import { InventoryService } from './inventory.service';
import { OTLP_BODY_LIMIT, OTLP_LOGS_PATH, otlpJsonBody } from './otlp.body';
import { OtlpController } from './otlp.controller';
import { OtlpTokenGuard } from './otlp.guard';
import { observedFlows } from './otlp.logs';

/** Any other route, which must keep Nest's own 100 KB JSON limit. */
@Controller('echo')
class EchoController {
  @Post()
  @Public()
  @HttpCode(200)
  echo(@Body() body: unknown) {
    return { received: JSON.stringify(body).length };
  }
}

/**
 * The ingestion route over HTTP, as `main.ts` and `AppModule` put it together:
 * its own body parser mounted ahead of Nest's, and the global guards in front
 * — the throttle at one request a minute, so a route it did not skip would be
 * refused the second time, and `JwtAuthGuard` with no strategy behind it, so a
 * route that was not `@Public()` would fail.
 */
describe('OtlpController', () => {
  const TOKEN = 'k'.repeat(43);
  const ingest = jest.fn().mockResolvedValue({ accepted: 0, dropped: 0 });
  const store = jest.fn().mockResolvedValue({ stored: 0, dropped: 0 });
  const dataAudit = jest.fn().mockResolvedValue({ stored: 0, dropped: 0 });
  const REALMS = new Map([
    [
      '6f1c2a5e-0000-4000-8000-000000000001',
      '6f1c2a5e-0000-4000-8000-0000000000aa',
    ],
  ]);
  const activeRealms = jest.fn().mockResolvedValue(REALMS);
  let app: INestApplication<App>;

  const build = async (token: string) => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }])],
      controllers: [OtlpController, EchoController],
      providers: [
        { provide: InventoryService, useValue: { ingest } },
        {
          provide: FlowRecordsService,
          useValue: { ingest: store, activeRealms },
        },
        { provide: DataAuditService, useValue: { ingest: dataAudit } },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) => {
              if (key !== INVENTORY_CONFIG) throw new Error(key);
              return { token };
            },
          },
        },
        OtlpTokenGuard,
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    const built = module.createNestApplication<INestApplication<App>>();
    // As main.ts mounts it: ahead of Nest's parsers, which init adds.
    built.use(OTLP_LOGS_PATH, otlpJsonBody(token));
    await built.listen(0, '127.0.0.1');
    return built;
  };

  beforeAll(async () => {
    app = await build(TOKEN);
  });

  afterAll(() => app.close());
  beforeEach(() => {
    ingest.mockClear();
    store.mockClear();
    dataAudit.mockClear();
    activeRealms.mockClear();
  });

  const post = () =>
    supertest(app.getHttpServer())
      .post(OTLP_LOGS_PATH)
      .set('Authorization', `Bearer ${TOKEN}`);
  const BATCH = exportLogs({ id: '6f1c2a5e-0000-4000-8000-000000000001' }, [
    observedFlow(),
  ]);

  it('takes a batch from the collector and answers OTLP’s empty response', async () => {
    const res = await post().send(BATCH);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
    // Read once, its active nodes looked up once, and handed to both stores:
    // the flow store first.
    expect(activeRealms).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith(observedFlows(BATCH), REALMS);
    expect(dataAudit).toHaveBeenCalledWith(observedFlows(BATCH), REALMS);
    expect(ingest).toHaveBeenCalledWith(
      observedFlows(BATCH),
      new Set(REALMS.keys()),
    );
    expect(store.mock.invocationCallOrder[0]).toBeLessThan(
      ingest.mock.invocationCallOrder[0],
    );
  });

  it('is 503 when the batch could not be written, which the collector sends again', async () => {
    // OTLP/HTTP's exporter retries a 429, 502, 503 or 504, and drops a batch
    // answered anything else.
    ingest.mockRejectedValueOnce(new Error('connection terminated'));

    expect((await post().send(BATCH)).status).toBe(503);
  });

  it('is 503 when the data audit store could not take it, so the collector retries', async () => {
    dataAudit.mockRejectedValueOnce(new Error('connection terminated'));

    expect((await post().send(BATCH)).status).toBe(503);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('is 503 when the flow store could not take it, and leaves the inventory for the batch sent again', async () => {
    store.mockRejectedValueOnce(new Error('connection terminated'));

    expect((await post().send(BATCH)).status).toBe(503);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('is 400 for a body that is not an OTLP batch, which it would not take again', async () => {
    expect((await post().send({ resourceLogs: {} })).status).toBe(400);
    expect(store).not.toHaveBeenCalled();
    expect(dataAudit).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });

  it('is never throttled, and needs no session', async () => {
    for (let i = 0; i < 3; i += 1) {
      expect((await post().send(BATCH)).status).toBe(200);
    }
  });

  it('is 401 without the bearer, or with another', async () => {
    const none = await supertest(app.getHttpServer())
      .post(OTLP_LOGS_PATH)
      .send(BATCH);
    expect(none.status).toBe(401);

    const wrong = await supertest(app.getHttpServer())
      .post(OTLP_LOGS_PATH)
      .set('Authorization', `Bearer ${'j'.repeat(43)}`)
      .send(BATCH);
    expect(wrong.status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('answers its own path alone: one that only starts with it is no route of this API', async () => {
    // As written, dot segments and all, which supertest would fold away. An
    // edge that matches a cleaned path forwards the one it was sent.
    const server = app.getHttpServer() as unknown as Server;
    const { port } = server.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: `${OTLP_LOGS_PATH}/../../../nodes/6f1c2a5e-0000-4000-8000-000000000001/credential`,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });

    // Not this parser's 401, which is answered ahead of every guard.
    expect(status).toBe(404);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('refuses a caller without the bearer before reading its body, however large', async () => {
    // Past the limit: read, this would be 413. Unread, it is the 401.
    const res = await supertest(app.getHttpServer())
      .post(OTLP_LOGS_PATH)
      .type('json')
      .send(JSON.stringify({ padding: 'x'.repeat(OTLP_BODY_LIMIT + 1_024) }));
    expect(res.status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  describe('its own body limit', () => {
    /** A request body of about `bytes` of JSON. */
    const sized = (bytes: number) => ({
      resourceLogs: [],
      padding: 'x'.repeat(bytes),
    });

    it('takes a batch far past the 100 KB every other route takes', async () => {
      const res = await post().send(sized(OTLP_BODY_LIMIT - 1_024));
      expect(res.status).toBe(200);
      expect(ingest).toHaveBeenCalledTimes(1);
    });

    /**
     * Bytes as they are, which supertest would JSON-encode, and chunked, with
     * no Content-Length to go by. Resolves at the answer: a server that has
     * answered may cut the rest of the upload off, and a reject after the
     * resolve changes nothing.
     */
    const raw = (chunks: Buffer[], headers: Record<string, string> = {}) => {
      const server = app.getHttpServer() as unknown as Server;
      const { port } = server.address() as AddressInfo;
      return new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: OTLP_LOGS_PATH,
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${TOKEN}`,
              ...headers,
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        let next = 0;
        const pump = () => {
          while (next < chunks.length) {
            if (!req.write(chunks[(next += 1) - 1])) {
              req.once('drain', pump);
              return;
            }
          }
          req.end();
        };
        pump();
      });
    };

    it('refuses one past its limit with a 413, by its length or as it streams', async () => {
      const big = JSON.stringify(sized(OTLP_BODY_LIMIT));
      expect((await post().type('json').send(big)).status).toBe(413);

      const mebibyte = Buffer.alloc(1024 * 1024, 'x');
      const past = OTLP_BODY_LIMIT / mebibyte.length + 1;
      expect(await raw(Array.from({ length: past }, () => mebibyte))).toBe(413);
      expect(ingest).not.toHaveBeenCalled();
    });

    it('leaves every other route at 100 KB, with its parser in place', async () => {
      const small = await supertest(app.getHttpServer())
        .post('/echo')
        .send({ a: 'b' });
      expect(small.status).toBe(200);
      expect(small.body).toEqual({ received: 9 });

      const large = await supertest(app.getHttpServer())
        .post('/echo')
        .send(sized(200_000));
      expect(large.status).toBe(413);
    });

    it('reads gzip, the exporter’s default, bounded once inflated too', async () => {
      const gzip = { 'content-encoding': 'gzip' };
      expect(await raw([gzipSync(JSON.stringify(BATCH))], gzip)).toBe(200);
      expect(ingest).toHaveBeenCalledWith(
        observedFlows(BATCH),
        expect.any(Set),
      );

      // Small on the wire, past the limit inflated.
      const bomb = gzipSync(JSON.stringify(sized(OTLP_BODY_LIMIT + 1_024)));
      expect(bomb.length).toBeLessThan(100_000);
      expect(await raw([bomb], gzip)).toBe(413);

      expect(await raw([Buffer.from('not gzip')], gzip)).toBe(400);
      expect(ingest).toHaveBeenCalledTimes(1);
    });

    it('is JSON only: protobuf and other encodings are 415, a broken body 400', async () => {
      const protobuf = await raw([Buffer.from([0x0a, 0x00])], {
        'content-type': 'application/x-protobuf',
      });
      expect(protobuf).toBe(415);

      const brotli = await post()
        .type('json')
        .set('Content-Encoding', 'br')
        .send('{}');
      expect(brotli.status).toBe(415);

      const broken = await post().type('json').send('{"resourceLogs": [');
      expect(broken.status).toBe(400);
      expect(ingest).not.toHaveBeenCalled();
    });
  });
});
