import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';
import {
  McpAuthService,
  type AuthenticatedCaller,
} from '../auth/mcp-auth.service';
import { GuardianApiClient } from '../guardian/guardian-api.client';
import { mcpConfig } from '../config/mcp.config';
import { McpController } from './mcp.controller';
import { McpServerFactory } from './mcp.factory';

const REALM = '11111111-1111-4111-8111-111111111111';
const CTX = { accessToken: 'tok', sourceAddr: undefined };

interface Rpc<T> {
  result: T;
}

function parse<T>(text: string): Rpc<T> {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as Rpc<T>;
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      return JSON.parse(line.slice(5).trim()) as Rpc<T>;
    }
  }
  throw new Error(`Unexpected MCP response body: ${text}`);
}

function caller(scopes: string[]): AuthenticatedCaller {
  return {
    accessToken: 'tok',
    subject: 'sub-agent',
    username: 'service-account-guardian-sa-ai-agent',
    clientId: 'guardian-sa-ai-agent',
    serviceAccountId: '00000000-0000-4000-8000-0000000000a1',
    scopes: new Set(scopes),
    realmScope: 'all',
  };
}

const PLANNER = ['realms:read', 'inventory:read', 'inventory:write'];
const BASED_ON = '2026-12-08T06:00:00Z';

/**
 * Publishing an agent's plan and report sections over Streamable HTTP, in
 * front of a stand-in API: which account is offered them, and what each sends.
 */
describe('MCP: keeping the plan and report current', () => {
  let app: INestApplication<App>;
  const auth = { authenticate: jest.fn() };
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
        {
          provide: mcpConfig.KEY,
          useValue: { publicUrl: 'https://guardian.example.gov' },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.resetAllMocks());

  const rpc = async <T>(method: string, params?: object): Promise<T> => {
    const res = await supertest(app.getHttpServer())
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json')
      .set('Authorization', 'Bearer tok')
      .send({ jsonrpc: '2.0', id: 1, method, params })
      .expect(200);
    return parse<T>(res.text).result;
  };
  const as = (scopes: string[]) =>
    auth.authenticate.mockResolvedValue(caller(scopes));
  const tools = async () =>
    (await rpc<{ tools: { name: string }[] }>('tools/list')).tools.map(
      (t) => t.name,
    );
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

  const STEP = {
    key: 'server|files.office.local:443',
    order: 1,
    reason: 'Exposed now, and the vendor has a fix.',
    guidance: 'Release 4.2 adds X25519MLKEM768; set tls.groups.',
    sources: ['https://vendor.example/releases/4.2'],
  };

  it('offers publishing only to an account holding inventory:write', async () => {
    as(PLANNER);
    expect(await tools()).toEqual(
      expect.arrayContaining([
        'publish_migration_plan',
        'publish_report_narrative',
      ]),
    );
    as(['realms:read', 'inventory:read']);
    const reader = await tools();
    expect(reader).toContain('get_realm_migration_plan');
    expect(reader).not.toContain('publish_migration_plan');
    expect(reader).not.toContain('publish_report_narrative');
  });

  it('publishes the plan to the realm, as the API takes it', async () => {
    as(PLANNER);
    api.put.mockResolvedValue({ plan: { id: 'p-1' } });
    const out = await call('publish_migration_plan', {
      realmId: REALM,
      basedOn: BASED_ON,
      summary: 'Fix the file share first.',
      steps: [STEP],
    });
    expect(out.isError).toBeFalsy();
    expect(api.put).toHaveBeenCalledWith(
      `/realms/${REALM}/inventory/plan/agent`,
      CTX,
      {
        basedOn: BASED_ON,
        summary: 'Fix the file share first.',
        steps: [STEP],
      },
    );
  });

  it('reads the plan Discover shows when the agent asks for every network’s', async () => {
    as(PLANNER);
    api.get.mockResolvedValue({ steps: [] });
    const { isError } = await call('get_realm_migration_plan', {
      realmId: REALM,
      source: 'all',
    });
    expect(isError).toBeFalsy();
    expect(api.get).toHaveBeenCalledWith(
      `/realms/${REALM}/inventory/plan`,
      CTX,
      { window: undefined, source: 'all' },
    );
  });

  it('refuses a source that is not https before the API is asked', async () => {
    as(PLANNER);
    const out = await rpc<{ isError?: boolean }>('tools/call', {
      name: 'publish_migration_plan',
      arguments: {
        realmId: REALM,
        basedOn: BASED_ON,
        summary: 's',
        steps: [{ ...STEP, sources: ['http://vendor.example'] }],
      },
    });
    expect(out.isError).toBe(true);
    expect(api.put).not.toHaveBeenCalled();
  });

  it('publishes a report’s sections to one realm, or to every realm’s report', async () => {
    as(PLANNER);
    api.put.mockResolvedValue({ narrative: { id: 'n-1' } });
    const sections = {
      basedOn: BASED_ON,
      summary: 'Readiness rose from 49% to 55%.',
      changes: 'Hybrid groups on the office gateways.',
      risks: 'The file share.',
      recommendations: 'Upgrade it to 4.2.',
    };
    await call('publish_report_narrative', { realmId: REALM, ...sections });
    await call('publish_report_narrative', sections);
    expect(api.put.mock.calls).toEqual([
      [`/realms/${REALM}/inventory/report/narrative`, CTX, sections],
      ['/inventory/report/narrative', CTX, sections],
    ]);
  });

  it('offers update_pqc_plan to an account that can publish, naming each step', async () => {
    as(['realms:read', 'inventory:read']);
    expect(
      (await rpc<{ prompts: { name: string }[] }>('prompts/list')).prompts.map(
        (p) => p.name,
      ),
    ).not.toContain('update_pqc_plan');

    as(PLANNER);
    const prompt = await rpc<{
      messages: { content: { text: string } }[];
    }>('prompts/get', {
      name: 'update_pqc_plan',
      arguments: { realmId: REALM },
    });
    const text = prompt.messages[0].content.text;
    for (const step of [
      'get_realm_inventory',
      'get_realm_migration_plan',
      'get_realm_inventory_service',
      'publish_migration_plan',
      'get_realm_readiness_report',
      'publish_report_narrative',
      'check_in',
    ]) {
      expect(text).toContain(`\`${step}\``);
    }
    expect(text).toContain(REALM);
  });
});
