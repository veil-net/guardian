import { Controller, Get, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { NestExpressApplication } from '@nestjs/platform-express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { ManifestLinks } from '../conflux-node/conflux-node.links';
import { ConfluxNodeMachineController } from '../conflux-node/conflux-node.machine.controller';
import { ConfluxNodeService } from '../conflux-node/conflux-node.service';
import { PkiPublicController } from '../pki/pki.public.controller';
import { PkiService } from '../pki/pki.service';
import {
  addressTracker,
  NODE_REQUESTS,
  NODE_REQUESTS_PER_ADDRESS,
  nodeTracker,
  operatorTracker,
  throttlers,
} from './throttle';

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

  it('counts an IPv6 address by its /64, and an IPv4 one whole', () => {
    const from = (ip: string) =>
      addressTracker({ headers: {}, ip, socket: {} });

    // One subscriber's network: a phone on mobile data takes a new address
    // inside it every so often, and is still one caller.
    expect(from('2001:db8:20:1:aaaa:bbbb:cccc:dddd')).toBe(
      'address:2001:db8:20:1::/64',
    );
    expect(from('2001:db8:20:1::7')).toBe(from('2001:db8:20:1:ffff::1'));
    expect(from('2001:db8:20:2::7')).not.toBe(from('2001:db8:20:1::7'));
    expect(from('203.0.113.12')).toBe('address:203.0.113.12');
    // An IPv4 address as a dual-stack socket reports it.
    expect(from('::ffff:203.0.113.12')).toBe('address:203.0.113.12');
  });

  it('refuses at the ceiling before it counts by token, so one address makes no more counts than its ceiling', async () => {
    // Five from one address, each under a token of its own: five counts.
    for (let i = 0; i < 5; i++)
      await from('203.0.113.13', jwt(300 + i)).expect(200);
    // The sixth is refused by the address, whose wait is the one it is told...
    const refused = await from('203.0.113.13', jwt(400)).expect(429);
    expect(refused.headers['retry-after-address']).toBeDefined();
    expect(refused.headers['retry-after']).toBeUndefined();
    // ...and a request the token's own limit refuses has counted against its
    // address all the same: three of one token, a fourth refused, and one more
    // token spends the address's fifth.
    for (let i = 0; i < 3; i++) await from('203.0.113.14', jwt(1)).expect(200);
    const fourth = await from('203.0.113.14', jwt(1)).expect(429);
    expect(fourth.headers['retry-after']).toBeDefined();
    await from('203.0.113.14', jwt(2)).expect(200);
    await from('203.0.113.14', jwt(3)).expect(429);
  });
});

/**
 * The routes reachable without a session, at the API's own limits: a bearer
 * shaped like an operator's token buys no count of its own there. A node's
 * route counts by the node its path names and the address it came from, under
 * a ceiling for the address; the CA's by the address alone.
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
        { provide: ManifestLinks, useValue: { redeem: () => 'manifest' } },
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

  const OTHER = '9c1d7b2a-3e4f-4a5b-8c6d-0e1f2a3b4c5d';
  const renew = (id: string, address: string, bearer = `${id}.secret`) =>
    supertest(app.getHttpServer())
      .post(`/nodes/${id}/credential`)
      .set('X-Forwarded-For', address)
      .set('Authorization', `Bearer ${bearer}`)
      .send({});
  /** A node id nobody has used: the `n`th. */
  const fresh = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('gives each node behind one address ten a minute of its own', async () => {
    // Two phones behind one office NAT.
    for (let n = 0; n < NODE_REQUESTS; n++) {
      expect((await renew(ID, '203.0.113.20')).status).not.toBe(429);
    }
    const eleventh = await renew(ID, '203.0.113.20').expect(429);
    // The node's own limit: the wait is in the header every client knows.
    expect(Number(eleventh.headers['retry-after'])).toBeGreaterThan(0);

    // The other is untouched by the first one's minute...
    for (let n = 0; n < NODE_REQUESTS; n++) {
      expect((await renew(OTHER, '203.0.113.20')).status).not.toBe(429);
    }
    // ...and the first, from another address, is another count: a phone that
    // left the office for mobile data is not held by what it asked there.
    expect((await renew(ID, '198.51.100.9')).status).not.toBe(429);
  });

  it('counts one node once, however its id or its bearer is written', async () => {
    for (let n = 0; n < NODE_REQUESTS; n++) {
      // A bearer shaped like an operator's token buys no count of its own.
      const spelt = n % 2 ? ID.toUpperCase() : ID;
      expect(
        (await renew(spelt, '203.0.113.21', `${ID}.a.${n}`)).status,
      ).not.toBe(429);
    }
    await renew(ID.toUpperCase(), '203.0.113.21').expect(429);
  });

  it('counts what is no node id by its address alone', async () => {
    for (let n = 0; n < NODE_REQUESTS; n++) {
      expect((await renew(`not-a-node-${n}`, '203.0.113.22')).status).not.toBe(
        429,
      );
    }
    await renew('not-a-node-again', '203.0.113.22').expect(429);
  });

  it('holds one address to a hundred a minute however many nodes it names', async () => {
    for (let n = 0; n < NODE_REQUESTS_PER_ADDRESS; n++) {
      expect((await renew(fresh(n), '203.0.113.23')).status).not.toBe(429);
    }
    const refused = await renew(fresh(1_000), '203.0.113.23').expect(429);
    // The address's limit, whose wait is in a header of its own.
    expect(Number(refused.headers['retry-after-address'])).toBeGreaterThan(0);
    expect(refused.headers['retry-after']).toBeUndefined();
    // Another address is another hundred.
    expect((await renew(fresh(1_001), '203.0.113.24')).status).not.toBe(429);
  });

  it('counts a request the node’s limit refused against its address too, the ceiling being checked first', async () => {
    // One node asks fifty times: ten answered, forty refused, fifty counted.
    for (let n = 0; n < 50; n++) await renew(ID, '203.0.113.25');
    // So fifty more from that address are let by, and no more.
    for (let n = 0; n < 50; n++) {
      expect((await renew(fresh(n), '203.0.113.25')).status).not.toBe(429);
    }
    await renew(fresh(999), '203.0.113.25').expect(429);
  });

  it('holds a phone’s manifest link to the same limits, counted apart from its renewals', async () => {
    const collect = () =>
      supertest(app.getHttpServer())
        .post(`/nodes/${ID}/manifest`)
        .set('X-Forwarded-For', '203.0.113.27')
        .set('Authorization', `Bearer ${ID}.token`);

    for (let n = 0; n < NODE_REQUESTS; n++) await collect().expect(200);
    await collect().expect(429);
    // Its renewals from the same address are another count.
    expect((await renew(ID, '203.0.113.27')).status).not.toBe(429);
  });

  it('keys a node by its address and its id, lower-cased, and anything else by its address', () => {
    const req = (id: unknown) => ({
      headers: {},
      ip: '203.0.113.26',
      socket: {},
      params: { id },
    });

    expect(nodeTracker(req(ID))).toBe(`address:203.0.113.26|node:${ID}`);
    expect(nodeTracker(req(ID.toUpperCase()))).toBe(nodeTracker(req(ID)));
    expect(nodeTracker(req('anything else'))).toBe('address:203.0.113.26');
    expect(nodeTracker({ headers: {}, ip: '203.0.113.26', socket: {} })).toBe(
      'address:203.0.113.26',
    );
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
