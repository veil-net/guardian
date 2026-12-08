import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';
import {
  McpAuthService,
  type AuthenticatedCaller,
} from '../auth/mcp-auth.service';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';
import { McpController } from './mcp.controller';
import { McpServerFactory } from './mcp.factory';

const REALM_ID = '11111111-1111-4111-8111-111111111111';

interface RpcResult<T> {
  result: T;
}

function parseSseOrJson<T>(text: string): RpcResult<T> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as RpcResult<T>;
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      return JSON.parse(line.slice(5).trim()) as RpcResult<T>;
    }
  }
  throw new Error(`Unexpected MCP response body: ${text}`);
}

describe('McpController (Streamable HTTP)', () => {
  let app: INestApplication<App>;
  const auth = {
    authenticate: jest.fn<
      Promise<AuthenticatedCaller>,
      [string | undefined, string | undefined]
    >(),
  };
  const api = {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    checkReady: jest.fn().mockResolvedValue(true),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [McpController],
      providers: [
        McpServerFactory,
        { provide: McpAuthService, useValue: auth },
        { provide: GuardianApiClient, useValue: api },
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const rpc = (body: object, authHeader?: string) => {
    const req = supertest(app.getHttpServer())
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json');
    if (authHeader) req.set('Authorization', authHeader);
    return req.send(body);
  };

  it('returns 401 with WWW-Authenticate when authentication fails', async () => {
    auth.authenticate.mockRejectedValueOnce(
      new UnauthorizedException('Missing Authorization header'),
    );

    const res = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('Bearer');
    expect(res.headers['www-authenticate']).toContain('Basic');
  });

  it('exposes only SOC/flow/control tools for a cybersecurity agent with realmScope=all', async () => {
    auth.authenticate.mockResolvedValue({
      accessToken: 'tok-soc',
      subject: 'sub-soc',
      username: 'service-account-guardian-sa-soc',
      clientId: 'guardian-sa-soc',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: new Set([
        'realms:read',
        'telemetry:read',
        'inventory:read',
        'nodes:control',
      ]),
      realmScope: 'all',
    });

    const listRes = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      'Bearer tok-soc',
    ).expect(200);
    const payload = parseSseOrJson<{ tools: Array<{ name: string }> }>(
      listRes.text,
    );
    const names = payload.result.tools.map((t) => t.name);

    expect(names).toContain('get_realm_flows');
    expect(names).toContain('get_realm_inventory');
    expect(names).toContain('get_all_realms_cbom');
    expect(names).toContain('block_node');
    expect(names).not.toContain('create_sub_realm');
    expect(names).not.toContain('provision_scoped_account');
    expect(names).not.toContain('issue_pki_certificate');

    // Verify prompt filtering as well
    const promptRes = await rpc(
      { jsonrpc: '2.0', id: 2, method: 'prompts/list' },
      'Bearer tok-soc',
    ).expect(200);
    const promptNames = parseSseOrJson<{ prompts: Array<{ name: string }> }>(
      promptRes.text,
    ).result.prompts.map((p) => p.name);
    expect(promptNames).toContain('investigate_realm_flows');
    expect(promptNames).not.toContain('provision_scoped_realm');
  });

  it('exposes only provisioning tools for an own-created realm provisioning agent', async () => {
    auth.authenticate.mockResolvedValue({
      accessToken: 'tok-prov',
      subject: 'sub-prov',
      username: 'service-account-guardian-sa-prov',
      clientId: 'guardian-sa-prov',
      serviceAccountId: '00000000-0000-4000-8000-000000000002',
      scopes: new Set([
        'realms:manage',
        'accounts:provision-scoped',
        'nodes:manage',
      ]),
      realmScope: 'own-created',
    });

    const listRes = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      'Bearer tok-prov',
    ).expect(200);
    const names = parseSseOrJson<{ tools: Array<{ name: string }> }>(
      listRes.text,
    ).result.tools.map((t) => t.name);

    expect(names).toContain('create_sub_realm');
    expect(names).toContain('provision_scoped_account');
    expect(names).toContain('commission_node');
    expect(names).toContain('get_node_manifest');
    expect(names).not.toContain('get_all_realms_cbom');
    expect(names).not.toContain('get_sign_ins');
    expect(names).not.toContain('issue_pki_certificate');
    expect(names).not.toContain('block_node');
  });

  it('executes tools against GuardianApiClient and returns API errors cleanly as isError', async () => {
    auth.authenticate.mockResolvedValue({
      accessToken: 'tok-prov',
      subject: 'sub-prov',
      username: 'service-account-guardian-sa-prov',
      clientId: 'guardian-sa-prov',
      serviceAccountId: '00000000-0000-4000-8000-000000000002',
      scopes: new Set(['realms:manage', 'accounts:provision-scoped']),
      realmScope: 'own-created',
      sourceAddr: '198.51.100.9',
    });

    api.post.mockResolvedValueOnce({
      member: { username: 'learner-01', access: 'operator' },
      temporaryPassword: 'TempPassword!234',
    });

    const okCall = await rpc(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'provision_scoped_account',
          arguments: {
            realmId: REALM_ID,
            username: 'learner-01',
            firstName: 'Ada',
            lastName: 'Lovelace',
            access: 'operator',
          },
        },
      },
      'Bearer tok-prov',
    ).expect(200);

    expect(api.post).toHaveBeenCalledWith(
      `/realms/${REALM_ID}/members/provision`,
      { accessToken: 'tok-prov', sourceAddr: '198.51.100.9' },
      {
        username: 'learner-01',
        firstName: 'Ada',
        lastName: 'Lovelace',
        access: 'operator',
      },
    );
    const okPayload = parseSseOrJson<{
      isError?: boolean;
      content: Array<{ text: string }>;
    }>(okCall.text);
    expect(okPayload.result.isError).toBeUndefined();
    expect(okPayload.result.content[0].text).toContain('learner-01');

    // Upstream 404 returns structured MCP tool error
    api.get.mockRejectedValueOnce(new GuardianApiError(404, 'Realm not found'));
    const errCall = await rpc(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'get_realm',
          arguments: { realmId: REALM_ID },
        },
      },
      'Bearer tok-prov',
    ).expect(200);
    const errPayload = parseSseOrJson<{
      isError?: boolean;
      content: Array<{ text: string }>;
    }>(errCall.text);
    expect(errPayload.result.isError).toBe(true);
    expect(errPayload.result.content[0].text).toContain('Realm not found');
  });

  it('returns 405 with Allow: POST for authenticated GET and DELETE on /mcp', async () => {
    auth.authenticate.mockResolvedValue({
      accessToken: 'tok',
      subject: 'sub',
      username: 'sa',
      clientId: 'guardian-sa-1',
      serviceAccountId: '00000000-0000-4000-8000-000000000001',
      scopes: new Set(['realms:read']),
      realmScope: 'all',
    });

    const getRes = await supertest(app.getHttpServer())
      .get('/mcp')
      .set('Authorization', 'Bearer tok')
      .expect(405);
    expect(getRes.headers.allow).toBe('POST');

    const delRes = await supertest(app.getHttpServer())
      .delete('/mcp')
      .set('Authorization', 'Bearer tok')
      .expect(405);
    expect(delRes.headers.allow).toBe('POST');
  });
});
