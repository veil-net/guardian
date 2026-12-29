import {
  Body,
  Controller,
  Get,
  HttpCode,
  INestApplication,
  Post,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type http from 'node:http';
import request from 'supertest';

import { mcpScopedJsonParser } from './json-body';

@Controller()
class EchoController {
  @Post('mcp')
  @HttpCode(200)
  mcp(@Body() body: { data: string }) {
    return { bytes: body.data.length };
  }

  @Get('mcp')
  @HttpCode(200)
  mcpGet() {
    return { ok: true };
  }

  @Post('mcp/extra')
  @HttpCode(200)
  mcpExtra(@Body() body: { data: string }) {
    return { bytes: body.data.length };
  }

  @Post('oauth/token')
  @HttpCode(200)
  token(@Body() body: { data: string }) {
    return { bytes: body.data.length };
  }
}

describe('mcpScopedJsonParser', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [EchoController],
    }).compile();
    const expressApp = mod.createNestApplication<NestExpressApplication>();
    expressApp.use(mcpScopedJsonParser());
    await expressApp.init();
    app = expressApp;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('accepts >100 KiB JSON within 512 KiB on POST /mcp', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    const res = await request(srv)
      .post('/mcp')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(200);
    expect(res.body).toEqual({ bytes: 200 * 1024 });
  });

  it('rejects 200 KiB JSON on POST /oauth/token with 413', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    await request(srv)
      .post('/oauth/token')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(413);
  });

  it('accepts >100 KiB JSON within 512 KiB on POST /mcp/ (trailing slash)', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    const res = await request(srv)
      .post('/mcp/')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(200);
    expect(res.body).toEqual({ bytes: 200 * 1024 });
  });

  it('accepts >100 KiB JSON within 512 KiB on POST /MCP (case-insensitive)', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    const res = await request(srv)
      .post('/MCP')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(200);
    expect(res.body).toEqual({ bytes: 200 * 1024 });
  });

  it('keeps POST /mcp/extra at the 100 KiB default JSON limit (413)', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    await request(srv)
      .post('/mcp/extra')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(413);
  });

  it('keeps GET /mcp at the 100 KiB default JSON limit (413 for >100 KiB body, 200 without body)', async () => {
    const srv = app.getHttpServer() as http.Server;
    const okRes = await request(srv).get('/mcp').expect(200);
    expect(okRes.body).toEqual({ ok: true });
    const payload = JSON.stringify({ data: 'a'.repeat(200 * 1024) });
    await request(srv)
      .get('/mcp')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(413);
  });

  it('rejects >512 KiB JSON on POST /mcp with 413', async () => {
    const srv = app.getHttpServer() as http.Server;
    const payload = JSON.stringify({ data: 'a'.repeat(600 * 1024) });
    await request(srv)
      .post('/mcp')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(413);
  });
});
