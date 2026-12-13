import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { getTableColumns } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import type { ServiceAccountsService } from '../service-accounts/service-accounts.service';
import type { Agent, AgentAccountService } from './agent-account.service';
import {
  AgentLinksService,
  clientOf,
  registered,
  type LinkPreview,
  type LinkRefusal,
} from './agent-links.service';

const ISSUER = 'https://guardian.example.gov';
const MCP = `${ISSUER}/mcp`;
const SA = '9c1b2a5e-0000-4000-8000-0000000000aa';
const LINK = '7e1b2a5e-0000-4000-8000-000000000001';
const CLIENT_ID = 'guardian-sa-0123456789ab';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const ROOT: GuardianPrincipal = {
  subject: 'root-sub',
  username: 'root',
  roles: [GuardianRole.Admin],
};
const ALICE: GuardianPrincipal = {
  subject: 'alice-sub',
  username: 'alice',
  roles: [GuardianRole.Manager],
};
const AGENT: GuardianPrincipal = {
  subject: 'service-account-guardian-sa-0123456789ab',
  username: CLIENT_ID,
  roles: [],
  kind: 'service',
  clientId: CLIENT_ID,
  serviceAccountId: SA,
  scopes: ['findings:write'],
  realmScope: 'all',
};
const ACTOR: Actor = {
  subject: 'root-sub',
  username: 'root',
  sourceAddr: null,
};
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

const AUTHORIZE = {
  response_type: 'code',
  client_id: CLIENT_ID,
  redirect_uri: CLAUDE,
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  resource: MCP,
  state: 'opaque-state',
};

function account(over: Partial<ServiceAccountView> = {}): ServiceAccountView {
  return {
    id: SA,
    name: 'agent-root',
    description: '',
    clientId: CLIENT_ID,
    subject: AGENT.subject,
    scopes: ['findings:write', 'flow-records:read'],
    realmScope: 'all',
    realmIds: [],
    enabled: true,
    expired: false,
    revoked: false,
    expiresAt: '2027-12-13T00:00:00.000Z',
    lastUsedAt: null,
    createdBy: 'root',
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    revokedBy: null,
    revokedAt: null,
    ...over,
  };
}

const rootsAgent = (over: Partial<ServiceAccountView> = {}): Agent => ({
  ownerSubject: 'root-sub',
  ownerName: 'root',
  account: account(over),
  blockNodes: false,
  redirectUris: [
    ...schema.DEFAULT_AGENT_REDIRECTS,
    'http://localhost/callback',
  ],
  tasks: {
    hunt: { enabled: true, cadenceMinutes: 60 },
    'quantum-safety': { enabled: false, cadenceMinutes: 10080 },
  },
});

/** A row as `pg` hands it in array mode, in the table's column order. */
function arrayRow(
  table: Parameters<typeof getTableColumns>[0],
  row: Record<string, unknown>,
): unknown[] {
  return Object.keys(getTableColumns(table)).map((k) => row[k]);
}

const codeRow = (over: Record<string, unknown> = {}) =>
  arrayRow(schema.agentOauthCodes, {
    codeHash: 'h',
    ownerSubject: 'root-sub',
    serviceAccountId: SA,
    redirectUri: CLAUDE,
    codeChallenge: CHALLENGE,
    resource: MCP,
    expiresAt: new Date(Date.now() + 30_000),
    usedAt: new Date(),
    linkId: null,
    ...over,
  });

const linkRow = (over: Record<string, unknown> = {}) =>
  arrayRow(schema.agentLinks, {
    id: LINK,
    ownerSubject: 'root-sub',
    serviceAccountId: SA,
    redirectUri: CLAUDE,
    client: 'Claude',
    refreshHash: 'r',
    createdAt: new Date(),
    usedAt: new Date(),
    revokedAt: null,
    revokedBy: null,
    ...over,
  });

describe('a client’s return address', () => {
  const allowed = [CLAUDE, 'http://localhost/callback'];

  it('is one registered, exactly, or a loopback one on any port', () => {
    expect(registered(allowed, CLAUDE)).toBe(CLAUDE);
    expect(registered(allowed, 'http://localhost:33418/callback')).toBe(
      'http://localhost:33418/callback',
    );
    for (const no of [
      `${CLAUDE}/`,
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai:8443/api/mcp/auth_callback',
      'http://localhost:33418/other',
      'http://127.0.0.1:33418/callback',
      'https://evil.example/cb',
      'not a url',
    ]) {
      expect(registered(allowed, no)).toBeNull();
    }
  });

  it('names the client', () => {
    expect(clientOf(CLAUDE)).toBe('Claude');
    expect(
      clientOf('https://chatgpt.com/connector_platform_oauth_redirect'),
    ).toBe('ChatGPT');
    expect(clientOf('http://127.0.0.1:9/cb')).toBe('A desktop client');
    expect(clientOf('https://tools.example.org/cb')).toBe('tools.example.org');
  });
});

/**
 * The approval, the code and the refresh token against Drizzle's own SQL,
 * through a stand-in for `pg`, the agents and the service accounts.
 */
describe('AgentLinksService', () => {
  let statements: { text: string; values: unknown[] }[];
  let answers: [RegExp, unknown[][]][];
  let agent: Agent | null;
  const client = {
    query: jest.fn(
      (config: { text: string } | string, values: unknown[] = []) => {
        const text = typeof config === 'string' ? config : config.text;
        statements.push({ text, values });
        const at = answers.findIndex(([re]) => re.test(text));
        const rows = at >= 0 ? answers.splice(at, 1)[0][1] : [];
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    ),
  };
  const agents = { find: jest.fn(() => Promise.resolve(agent)) };
  const accounts = { note: jest.fn(() => Promise.resolve()) };
  const config = {
    get: (key: string) =>
      key === 'guardian.apiUrl' ? `${ISSUER}/` : undefined,
  };
  const service = () =>
    new AgentLinksService(
      drizzle({ client, schema } as never) as unknown as Database,
      agents as unknown as AgentAccountService,
      accounts as unknown as ServiceAccountsService,
      config as unknown as ConfigService,
    );
  const found = () =>
    answers.push([
      /from "service_accounts" inner join "agent_accounts"/,
      [[SA, 'root-sub']],
    ]);
  const statement = (re: RegExp) => statements.find((s) => re.test(s.text))!;

  beforeEach(() => {
    statements = [];
    answers = [];
    agent = rootsAgent();
    agents.find.mockClear();
    accounts.note.mockClear();
  });

  it('names itself by the address people sign in at, and the MCP address as its resource', () => {
    expect(service().issuer).toBe(ISSUER);
    expect(service().resource).toBe(MCP);
  });

  describe('the approval page', () => {
    it('shows the agent’s owner what the client will hold', async () => {
      found();
      const preview = (await service().preview(ROOT, AUTHORIZE)) as LinkPreview;
      expect(preview).toEqual({
        agent: expect.objectContaining({
          name: 'agent-root',
          clientId: CLIENT_ID,
          ownerName: 'root',
          scopes: ['findings:write', 'flow-records:read'],
          realmScope: 'all',
        }) as unknown,
        client: 'Claude',
        redirectUri: CLAUDE,
      });
    });

    it('refuses anyone but the agent’s owner', async () => {
      found();
      await expect(service().preview(ALICE, AUTHORIZE)).rejects.toThrow(
        new ForbiddenException("This agent is root's: only they can link it."),
      );
      found();
      await expect(
        service().approve(ALICE, { ...AUTHORIZE, approve: true }),
      ).rejects.toThrow(ForbiddenException);
      expect(statements.some((s) => /insert into/.test(s.text))).toBe(false);
    });

    it('never sends anyone to an unknown client or an unregistered address', async () => {
      await expect(service().preview(ROOT, AUTHORIZE)).rejects.toThrow(
        /not a linked agent's client id/,
      );
      found();
      await expect(
        service().preview(ROOT, {
          ...AUTHORIZE,
          redirect_uri: 'https://evil.example/cb',
        }),
      ).rejects.toThrow(/not a return address of this agent/);
      found();
      agent = rootsAgent({ enabled: false });
      await expect(service().preview(ROOT, AUTHORIZE)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('sends a malformed request back with the error, the state and the issuer', async () => {
      for (const [over, error] of [
        [{ code_challenge_method: 'plain' }, 'invalid_request'],
        [{ code_challenge: undefined }, 'invalid_request'],
        [{ response_type: 'token' }, 'unsupported_response_type'],
        [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
      ] as const) {
        found();
        const refused = (await service().preview(ROOT, {
          ...AUTHORIZE,
          ...over,
        })) as LinkRefusal;
        expect(refused.error).toBe(error);
        const back = new URL(refused.redirectTo);
        expect(`${back.origin}${back.pathname}`).toBe(CLAUDE);
        expect(back.searchParams.get('error')).toBe(error);
        expect(back.searchParams.get('state')).toBe('opaque-state');
        expect(back.searchParams.get('iss')).toBe(ISSUER);
      }
    });

    it('on approval sends back a code kept only as its hash, for a minute', async () => {
      found();
      const { redirectTo } = await service().approve(ROOT, {
        ...AUTHORIZE,
        approve: true,
      });
      const back = new URL(redirectTo);
      const code = back.searchParams.get('code')!;
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(back.searchParams.get('state')).toBe('opaque-state');
      expect(back.searchParams.get('iss')).toBe(ISSUER);
      const insert = statement(/^insert into "agent_oauth_codes"/);
      expect(insert.values).toEqual(
        expect.arrayContaining([
          sha256(code),
          'root-sub',
          SA,
          CLAUDE,
          CHALLENGE,
          MCP,
        ]),
      );
      expect(insert.values).not.toContain(code);
    });

    it('on refusal sends back access_denied and makes no code', async () => {
      found();
      const { redirectTo } = await service().approve(ROOT, {
        ...AUTHORIZE,
        approve: false,
      });
      const back = new URL(redirectTo);
      expect(back.searchParams.get('error')).toBe('access_denied');
      expect(back.searchParams.get('iss')).toBe(ISSUER);
      expect(back.searchParams.has('code')).toBe(false);
      expect(statements.some((s) => /^insert/.test(s.text))).toBe(false);
    });

    it('takes a desktop client’s loopback address on the port it chose', async () => {
      found();
      const redirect = 'http://localhost:33418/callback';
      const { redirectTo } = await service().approve(ROOT, {
        ...AUTHORIZE,
        redirect_uri: redirect,
        approve: true,
      });
      expect(redirectTo.startsWith(`${redirect}?code=`)).toBe(true);
    });
  });

  describe('redeeming a code', () => {
    const REDEEM = {
      code: 'the-code',
      code_verifier: VERIFIER,
      redirect_uri: CLAUDE,
      resource: MCP,
    };

    it('is the agent’s own account’s, never a person’s', async () => {
      await expect(service().redeem(ROOT, REDEEM, null)).rejects.toThrow(
        ForbiddenException,
      );
      expect(statements).toEqual([]);
    });

    it('links the client once, keeping only the refresh token’s hash, and records it', async () => {
      answers.push(
        [/^update "agent_oauth_codes"/, [codeRow()]],
        [/^insert into "agent_links"/, [linkRow()]],
      );
      const issued = await service().redeem(AGENT, REDEEM, '203.0.113.7');
      expect(issued.linkId).toBe(LINK);
      const used = statement(/^update "agent_oauth_codes"/);
      expect(used.text).toMatch(/"used_at" is null/);
      expect(used.values).toContain(sha256('the-code'));
      const insert = statement(/^insert into "agent_links"/);
      expect(insert.values).toContain(sha256(issued.refreshToken));
      expect(insert.values).not.toContain(issued.refreshToken);
      expect(accounts.note).toHaveBeenCalledWith(
        SA,
        'linked',
        { subject: 'root-sub', username: 'root', sourceAddr: '203.0.113.7' },
        expect.objectContaining({ client: 'Claude', linkId: LINK }),
      );
    });

    it('ends the link a code made when the code comes back a second time', async () => {
      answers.push([/^select .* from "agent_oauth_codes"/, [[LINK]]]);
      await expect(service().redeem(AGENT, REDEEM, null)).rejects.toThrow(
        /already used/,
      );
      const end = statement(/^update "agent_links"/);
      expect(end.values).toContain(LINK);
      expect(end.text).toMatch(/"revoked_at" = \$1/);
    });

    it('refuses an expired code, another account’s, another address or a wrong verifier', async () => {
      for (const [row, dto, why] of [
        [{ expiresAt: new Date(Date.now() - 1) }, {}, /expired/],
        [
          { serviceAccountId: '9c1b2a5e-0000-4000-8000-0000000000bb' },
          {},
          /not made for this client/,
        ],
        [{}, { redirect_uri: 'http://localhost:1/callback' }, /redirect_uri/],
        [{}, { code_verifier: 'short' }, /43 to 128/],
        [{}, { code_verifier: VERIFIER.replace('d', 'e') }, /does not match/],
      ] as const) {
        answers.push([/^update "agent_oauth_codes"/, [codeRow(row)]]);
        await expect(
          service().redeem(AGENT, { ...REDEEM, ...dto }, null),
        ).rejects.toThrow(why);
      }
      await expect(
        service().redeem(
          AGENT,
          { ...REDEEM, resource: 'https://x.example/mcp' },
          null,
        ),
      ).rejects.toThrow(/resource must be/);
      expect(
        statements.some((s) => /insert into "agent_links"/.test(s.text)),
      ).toBe(false);
    });

    it('refuses a code once its agent links another account', async () => {
      agent = rootsAgent({ id: '9c1b2a5e-0000-4000-8000-0000000000cc' });
      answers.push([/^update "agent_oauth_codes"/, [codeRow()]]);
      await expect(service().redeem(AGENT, REDEEM, null)).rejects.toThrow(
        /no longer links/,
      );
    });
  });

  describe('a refresh', () => {
    it('rotates the token of a live link of this account', async () => {
      answers.push([/^update "agent_links"/, [linkRow()]]);
      const issued = await service().refresh(AGENT, {
        refresh_token: 'old-token',
        resource: MCP,
      });
      const rotate = statement(/^update "agent_links"/);
      expect(rotate.values).toEqual(
        expect.arrayContaining([
          sha256(issued.refreshToken),
          sha256('old-token'),
          SA,
        ]),
      );
      expect(rotate.text).toMatch(/"revoked_at" is null/);
      expect(rotate.text).toMatch(/"used_at" > \$\d+/);
    });

    it('answers invalid_grant for one unknown, used, unlinked or idle', async () => {
      await expect(
        service().refresh(AGENT, { refresh_token: 'nope' }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          error: 'invalid_grant',
        }) as unknown,
      });
      await expect(
        service().refresh(ROOT, { refresh_token: 'nope' }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  it('lets the owner unlink a client of their own agent, and records it', async () => {
    await expect(service().unlink(LINK, ALICE, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    answers.push([/^update "agent_links"/, [linkRow()]]);
    await service().unlink(LINK, ROOT, ACTOR);
    const update = statements.filter((s) =>
      /^update "agent_links"/.test(s.text),
    )[1];
    expect(update.values).toEqual(expect.arrayContaining([LINK, 'root-sub']));
    expect(accounts.note).toHaveBeenCalledWith(SA, 'unlinked', ACTOR, {
      client: 'Claude',
      linkId: LINK,
    });
  });
});
