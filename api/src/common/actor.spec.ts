import { Controller, Post, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { CurrentActor, actorOf, type Actor } from './actor';

const seen: Actor[] = [];

@Controller('acts')
class ActsController {
  @Post()
  act(@CurrentActor() actor: Actor): void {
    seen.push(actor);
  }
}

/** Who asked and from where, as every record of a change names them. */
describe('the actor', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ActsController],
    }).compile();
    app = module.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      Object.assign(req, {
        user: {
          subject: 'sub-1',
          username: req.headers['x-username'] as string | undefined,
          roles: [],
        },
      });
      next();
    });
    await app.init();
  });

  afterAll(() => app.close());
  beforeEach(() => (seen.length = 0));

  it('is the principal’s subject and username, and the address the API saw', async () => {
    await supertest(app.getHttpServer())
      .post('/acts')
      .set('x-username', 'rhea')
      .expect(201);

    expect(seen).toEqual([
      {
        subject: 'sub-1',
        username: 'rhea',
        sourceAddr: expect.stringMatching(/127\.0\.0\.1|::1/) as string,
      },
    ]);
  });

  it('says no username, rather than an empty one, when the token carries none', async () => {
    await supertest(app.getHttpServer()).post('/acts').expect(201);

    expect(seen[0].username).toBeNull();
  });

  it('falls back to the socket’s address when Express names none', () => {
    const request = {
      ip: undefined,
      socket: { remoteAddress: '192.0.2.10' },
    } as unknown as Request;

    expect(actorOf({ subject: 'sub-2', roles: [] }, request)).toEqual({
      subject: 'sub-2',
      username: null,
      sourceAddr: '192.0.2.10',
    });
  });
});
