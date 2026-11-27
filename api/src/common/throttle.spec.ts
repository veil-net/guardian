import { Controller, Get, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { NestExpressApplication } from '@nestjs/platform-express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { ConfluxNodeMachineController } from '../conflux-node/conflux-node.machine.controller';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { PkiPublicController } from '../pki/pki.public.controller';
import { PkiService } from '../pki/pki.service';
import { operatorTracker, throttlers } from './throttle';

@Controller('ping')
class PingController {
  @Get()
  ping(): string {
    return 'pong';
  }
}

/** A JWT's shape: three base64url parts. Never checked here: the throttle runs first. */
const jwt = (n: number) =>
  `Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiI${n}In0.c2ln${n}`;

describe('the throttle', () => {
  let app: INestApplication<App>;

  /** The API's limits, scaled down: three a route per operator, five per address. */
  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlers({ route: 3, address: 5 }))],
      controllers: [PingController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    // As main.ts has it: the one hop in front, whose X-Forwarded-For is the address.
    nest.set('trust proxy', 1);
    await nest.init();
    app = nest;
  });

  afterEach(() => app.close());

  const from = (address: string, authorization?: string) => {
    const req = supertest(app.getHttpServer())
      .get('/ping')
      .set('X-Forwarded-For', address);
    return authorization ? req.set('Authorization', authorization) : req;
  };

  it('gives each operator behind one address a count of their own', async () => {
    for (let i = 0; i < 3; i++) await from('203.0.113.7', jwt(1)).expect(200);
    await from('203.0.113.7', jwt(1)).expect(429);
    // Another operator, the same office NAT: untouched by the first's minute.
    await from('203.0.113.7', jwt(2)).expect(200);
  });

  it('counts a request with no token by its address', async () => {
    for (let i = 0; i < 3; i++) await from('203.0.113.8').expect(200);
    await from('203.0.113.8').expect(429);
    await from('203.0.113.9').expect(200);
  });

  it('counts a machine bearer by its address too: it is not an operator token', async () => {
    const node = 'Bearer 0b9e4d6c-1f2a-4b3c-9d8e-7f6a5b4c3d2e.c2VjcmV0';
    for (let i = 0; i < 3; i++) await from('203.0.113.10', node).expect(200);
    await from('203.0.113.10', node).expect(429);
  });

  it('holds one address to its ceiling however many tokens it writes', async () => {
    for (let i = 0; i < 5; i++)
      await from('203.0.113.11', jwt(100 + i)).expect(200);
    await from('203.0.113.11', jwt(200)).expect(429);
  });

  it('keys on the whole token, never on a claim anybody can write', () => {
    const req = (authorization: string) => ({
      headers: { authorization },
      ip: '203.0.113.12',
      socket: {},
    });
    const one = operatorTracker(req(jwt(1)));
    expect(one).toMatch(/^token:[A-Za-z0-9_-]{43}$/);
    expect(one).not.toContain('eyJ');
    // The same claims under another signature are another count.
    expect(operatorTracker(req(jwt(1).replace(/c2ln1$/, 'b3RoZXI')))).not.toBe(
      one,
    );
    expect(operatorTracker(req('Basic Zm9vOmJhcg=='))).toBe(
      'address:203.0.113.12',
    );
  });
});

/**
 * The two routes reachable without a session, at the API's own limits: a
 * bearer shaped like an operator's token buys no count of its own there, so
 * however a caller writes one, the address is what is counted.
 */
describe('the routes reachable without a session', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlers())],
      controllers: [ConfluxNodeMachineController, PkiPublicController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: ConfluxNodeService, useValue: { renew: () => ({}) } },
        {
          provide: PkiService,
          useValue: {
            publicFile: () => ({ body: 'crl', type: 'text/plain', name: 'x' }),
          },
        },
      ],
    }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    nest.set('trust proxy', 1);
    await nest.init();
    app = nest;
  });

  afterEach(() => app.close());

  const ID = '0b9e4d6c-1f2a-4b3c-9d8e-7f6a5b4c3d2e';

  it('holds the node renewal route to ten a minute per address', async () => {
    const renew = (n: number) =>
      supertest(app.getHttpServer())
        .post(`/nodes/${ID}/credential`)
        .set('X-Forwarded-For', '203.0.113.20')
        .set('Authorization', `Bearer ${ID}.a.${n}`)
        .send({});
    for (let n = 0; n < 10; n++) {
      expect((await renew(n)).status).not.toBe(429);
    }
    await renew(10).expect(429);
  });

  it('holds the CA distribution point to sixty a minute per address', async () => {
    const fetch = (n: number) =>
      supertest(app.getHttpServer())
        .get('/ca/office/ca.crl')
        .set('X-Forwarded-For', '203.0.113.21')
        .set('Authorization', jwt(n));
    for (let n = 0; n < 60; n++) await fetch(n).expect(200);
    await fetch(60).expect(429);
  });
});
