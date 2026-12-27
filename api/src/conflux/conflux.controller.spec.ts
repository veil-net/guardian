import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { REQUIRED_PERMISSIONS_KEY } from '../auth/decorators';
import { ConfluxController } from './conflux.controller';
import { ConfluxService } from './conflux.service';
import { ConfluxUpdater } from './conflux.updater';

/**
 * The download over HTTP, because what is under test is what Express and Nest do
 * with the headers: the ETag is the digest, so a client that already holds the
 * bytes is answered without them. No guards here: `roles` below reads what they
 * enforce. traveller's release.controller.spec.ts covers the same download.
 */
describe('ConfluxController', () => {
  let app: INestApplication<App>;
  let dir: string;
  const sha256 = 'ab'.repeat(32);
  const update = jest.fn().mockResolvedValue({ changed: false });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'conflux-http-'));
    writeFileSync(join(dir, 'conflux-linux-amd64'), 'conflux');

    const module = await Test.createTestingModule({
      controllers: [ConfluxController],
      providers: [
        {
          provide: ConfluxService,
          useValue: {
            find: () => ({
              name: 'conflux-linux-amd64',
              bytes: 7,
              sha256,
              path: join(dir, 'conflux-linux-amd64'),
            }),
          },
        },
        { provide: ConfluxUpdater, useValue: { update } },
      ],
    }).compile();

    app = module.createNestApplication();
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves the bytes as an attachment, with the digest as the ETag and global no-store Cache-Control', async () => {
    const res = await supertest(app.getHttpServer())
      .get('/conflux/conflux-linux-amd64')
      .buffer(true)
      .parse((r, done) => {
        let body = '';
        r.on('data', (chunk: Buffer) => (body += chunk.toString()));
        r.on('end', () => done(null, body));
      });

    expect(res.status).toBe(200);
    expect(res.headers.etag).toBe(`"${sha256}"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-length']).toBe('7');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="conflux-linux-amd64"',
    );
    expect(res.body).toBe('conflux');
  });

  it('answers a client holding those bytes with a 304 and keeps Cache-Control: no-store', async () => {
    const res = await supertest(app.getHttpServer())
      .get('/conflux/conflux-linux-amd64')
      .set('If-None-Match', `"${sha256}"`);

    expect(res.status).toBe(304);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-length']).toBeUndefined();
  });

  it('checks now with a 200, not a 201', async () => {
    const res = await supertest(app.getHttpServer()).post('/conflux/check');

    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('ConfluxController permissions', () => {
  const perms = (method: keyof ConfluxController) =>
    Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      Object.getOwnPropertyDescriptor(ConfluxController.prototype, method)!
        .value as object,
    ) as string[];

  it('lets users and auditors read and download, and only admins trigger checks', () => {
    expect(perms('view')).toEqual(['realms:read', 'nodes:read']);
    expect(perms('download')).toEqual(['realms:read', 'nodes:read']);
    expect(perms('check')).toEqual(['stack:write']);
  });
});
