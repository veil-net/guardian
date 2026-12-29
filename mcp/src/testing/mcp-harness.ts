/**
 * The MCP endpoint over Streamable HTTP in front of a stand-in API and a
 * stand-in sign-in check, for the specs that drive tools, resources and
 * prompts the way a client does.
 *
 * For the specs only: `src/testing/` is outside the build (tsconfig.build.json).
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import {
  McpAuthService,
  type AuthenticatedCaller,
} from '../auth/mcp-auth.service';
import { GuardianApiClient } from '../guardian/guardian-api.client';
import { mcpConfig } from '../config/mcp.config';
import { McpController } from '../mcp/mcp.controller';
import { McpServerFactory } from '../mcp/mcp.factory';

export interface Rpc<T> {
  result: T;
  error?: { message: string };
}

/** A JSON-RPC answer, sent as JSON or as one server-sent event. */
export function parseRpc<T>(text: string): Rpc<T> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as Rpc<T>;
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      return JSON.parse(line.slice(5).trim()) as Rpc<T>;
    }
  }
  throw new Error(`Unexpected MCP response body: ${text}`);
}

/** The agent's service account, holding `scopes` over `realmScope`. */
export function caller(
  scopes: string[],
  realmScope: AuthenticatedCaller['realmScope'] = 'all',
): AuthenticatedCaller {
  return {
    accessToken: 'tok',
    subject: 'sub-agent',
    username: 'service-account-guardian-sa-ai-agent',
    clientId: 'guardian-sa-ai-agent',
    serviceAccountId: '00000000-0000-4000-8000-0000000000a1',
    scopes: new Set(scopes),
    realmScope,
  };
}

/**
 * Starts the endpoint for the enclosing `describe` and resets every stand-in
 * before each case. Call it in the `describe`'s body. `http()` is a request
 * to the endpoint with no header set, for a case about the HTTP exchange
 * itself (a missing or refused credential, a method other than POST).
 */
export function mcpHarness() {
  let app: NestExpressApplication;
  const auth = {
    authenticate: jest.fn<
      Promise<AuthenticatedCaller>,
      [string | undefined, string | undefined]
    >(),
  };
  const api = {
    get: jest.fn(),
    getText: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    put: jest.fn(),
    putText: jest.fn(),
    delete: jest.fn(),
    checkReady: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [McpController],
      providers: [
        McpServerFactory,
        { provide: McpAuthService, useValue: auth },
        { provide: GuardianApiClient, useValue: api },
        {
          provide: mcpConfig.KEY,
          useValue: { publicUrl: 'https://guardian.example.gov' },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.useBodyParser('json', { limit: '512kb' });
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.resetAllMocks());

  const http = () => supertest(app.getHttpServer());
  const answer = async <T>(method: string, params?: object) => {
    const res = await http()
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer tok')
      .send({ jsonrpc: '2.0', id: 1, method, params })
      .expect(200);
    return parseRpc<T>(res.text);
  };
  const rpc = async <T>(method: string, params?: object): Promise<T> =>
    (await answer<T>(method, params)).result;
  const as = (
    scopes: string[],
    realmScope?: AuthenticatedCaller['realmScope'],
  ) => auth.authenticate.mockResolvedValue(caller(scopes, realmScope));
  const tools = async () =>
    (await rpc<{ tools: { name: string }[] }>('tools/list')).tools.map(
      (t) => t.name,
    );
  const resources = async () =>
    (
      await rpc<{ resources: { uri: string }[] }>('resources/list')
    ).resources.map((r) => r.uri);
  const call = async (name: string, args: object) => {
    const result = await rpc<{
      isError?: boolean;
      content: { text: string }[];
    }>('tools/call', { name, arguments: args });
    return {
      isError: result.isError,
      body: JSON.parse(result.content[0].text) as Record<string, unknown>,
    };
  };

  return { auth, api, http, answer, rpc, as, tools, resources, call };
}
