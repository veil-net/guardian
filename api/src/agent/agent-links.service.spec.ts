import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';

import { GuardianRole, type GuardianPrincipal } from '../auth/roles';
import type { Actor } from '../common/actor';
import type { Database } from '../database/database.module';
import * as schema from '../database/schema';
import type { ServiceAccountView } from '../service-accounts/service-accounts.dto';
import type { Agent, AgentAccountService } from './agent-account.service';
import {
  AgentLinksService,
  clientOf,
  LINK_IDLE_DAYS,
  type LinkPreview,
  type LinkRefusal,
} from './agent-links.service';
import { arrayRow, pgStandIn } from '../testing/pg-stand-in';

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
/** The owner, at their own browser's address (the console passes it on). */
const ACTOR: Actor = {
  subject: 'root-sub',
  username: 'root',
  sourceAddr: '198.51.100.4',
};
/** The agent's own account redeeming a code, from the address the API saw. */
const AGENT_ACTOR: Actor = {
  subject: AGENT.subject,
  username: CLIENT_ID,
  sourceAddr: '203.0.113.7',
};
const DAY_MS = 86_400_000;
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
  admin: { withheld: [], granted: [] },
  redirectUris: [
    ...schema.DEFAULT_AGENT_REDIRECTS,
    'http://localhost/callback',
  ],
  tasks: {
    hunt: { enabled: true, cadenceMinutes: 60 },
    'quantum-safety': { enabled: false, cadenceMinutes: 10080 },
  },
});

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
 * through a stand-in for `pg` and the agents.
 */
describe('AgentLinksService', () => {
  let agent: Agent | null;
  let apiUrl: string;
  const pg = pgStandIn();
  const { client, statements, answers, reset } = pg;
  const agents = {
    find: jest.fn(() => Promise.resolve(agent)),
    /** The agent a service account is: marked among the statements, to see when it is asked. */
    findByServiceAccount: jest.fn((id: string) => {
      statements.push({ text: 'agent lookup', values: [id] });
      return Promise.resolve(agent?.account?.id === id ? agent : null);
    }),
  };
  const config = {
    getOrThrow: (key: string) => {
      if (key !== 'guardian.apiUrl') throw new Error(`no ${key}`);
      return apiUrl;
    },
  };
  const service = () =>
    new AgentLinksService(
      drizzle({ client, schema } as never) as unknown as Database,
      agents as unknown as AgentAccountService,
      config as unknown as ConfigService,
    );
  const found = (id = SA) =>
    answers.push([
      /from "service_accounts" inner join "agent_accounts"/,
      [[id, 'root-sub']],
    ]);
  /** The live joined agent_accounts + service_accounts row returned by liveHolder(). */
  const liveHolder = (id = SA, owner = 'root-sub') =>
    answers.push([
      /from "agent_accounts" inner join "service_accounts"/,
      [[owner, id, CLIENT_ID, 'agent-root']],
    ]);
  /** The agent's service account, as a record of a link reads its name. */
  const named = () =>
    answers.push([
      /^select .* from "service_accounts" where/,
      [[SA, CLIENT_ID, 'agent-root']],
    ]);
  const statement = (re: RegExp) => statements.find((s) => re.test(s.text))!;
  const texts = () => statements.map((s) => s.text);
  const events = () =>
    statements.filter((s) =>
      /^insert into "service_account_events"/.test(s.text),
    );
  /** A date within a second of `ms` ago. */
  const ago = (ms: number) => (v: unknown) =>
    v instanceof Date
      ? Math.abs(v.getTime() - (Date.now() - ms)) < 1_000
      : typeof v === 'string' &&
        Math.abs(Date.parse(v) - (Date.now() - ms)) < 1_000;

  beforeEach(() => {
    reset();
    apiUrl = ISSUER;
    agent = rootsAgent();
    agents.find.mockClear();
    agents.findByServiceAccount.mockClear();
  });

  it('names itself by the address people sign in at, and the MCP address as its resource', () => {
    expect(service().issuer).toBe(ISSUER);
    expect(service().resource).toBe(MCP);
  });

  it('names itself in the form a client normalises the address to, so its resource is not refused', async () => {
    // A host with capitals (setup.sh accepts them) and a default port (a
    // GUARDIAN_API_URL set by hand, as the API's config accepts it): a client
    // builds `resource` through `new URL`, which lowers the one and drops the
    // other.
    apiUrl = 'https://Guardian.Example.gov:443';
    expect(service().issuer).toBe(ISSUER);
    expect(service().resource).toBe(MCP);
    for (const resource of [MCP, 'https://GUARDIAN.example.gov:443/mcp']) {
      found();
      const preview = await service().preview(ROOT, { ...AUTHORIZE, resource });
      expect(preview).not.toHaveProperty('error');
    }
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

    it('refuses anyone but the agent’s owner, and records nothing for them', async () => {
      found();
      await expect(service().preview(ALICE, AUTHORIZE)).rejects.toThrow(
        new ForbiddenException("This agent is root's: only they can link it."),
      );
      found();
      await expect(
        service().approve(ALICE, { ...AUTHORIZE, approve: true }, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      // An admin too: another person's agent is not theirs to link.
      agent = {
        ...rootsAgent(),
        ownerSubject: 'alice-sub',
        ownerName: 'alice',
      };
      found();
      await expect(
        service().approve(ROOT, { ...AUTHORIZE, approve: true }, ACTOR),
      ).rejects.toThrow(
        new ForbiddenException("This agent is alice's: only they can link it."),
      );
      expect(statements.some((s) => /insert into/.test(s.text))).toBe(false);
    });

    it('refuses a non-owner before checking disabled status or redirect URIs', async () => {
      // Another user must not probe whether an agent is disabled/expired or
      // which redirect URIs are registered for it.
      agent = rootsAgent({ enabled: false });
      found();
      await expect(
        service().preview(ALICE, {
          ...AUTHORIZE,
          redirect_uri: 'https://probe.example/cb',
        }),
      ).rejects.toThrow(ForbiddenException);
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
    });

    it('refuses an agent account that is disabled or expired', async () => {
      for (const over of [{ enabled: false }, { expired: true }]) {
        found();
        agent = rootsAgent(over);
        await expect(service().preview(ROOT, AUTHORIZE)).rejects.toThrow(
          /disabled or expired/,
        );
      }
    });

    it('refuses the client id of an account its agent no longer links', async () => {
      // The admin revoked the old account and the owner made a new one: the
      // old client id is no longer the agent's.
      found('9c1b2a5e-0000-4000-8000-0000000000bb');
      await expect(service().preview(ROOT, AUTHORIZE)).rejects.toThrow(
        /not a linked agent's client id/,
      );
      agent = null;
      found();
      await expect(service().preview(ROOT, AUTHORIZE)).rejects.toThrow(
        /not a linked agent's client id/,
      );
    });

    it('sends a malformed request back with the error, the state and the issuer', async () => {
      for (const [over, error] of [
        [{ code_challenge_method: 'plain' }, 'invalid_request'],
        [{ code_challenge: undefined }, 'invalid_request'],
        [{ response_type: 'token' }, 'unsupported_response_type'],
        [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
        [{ resource: 'not a url' }, 'invalid_target'],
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
      const { redirectTo } = await service().approve(
        ROOT,
        { ...AUTHORIZE, approve: true },
        ACTOR,
      );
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

    it('records the approval as an approval, as it is made, under the owner and from the owner’s own address', async () => {
      found();
      await service().approve(ROOT, { ...AUTHORIZE, approve: true }, ACTOR);
      expect(events()).toHaveLength(1);
      expect(events()[0].values).toEqual(
        expect.arrayContaining([
          'root-sub',
          'root',
          '198.51.100.4',
          SA,
          CLIENT_ID,
          'agent-root',
          'linked',
          'done',
          // Approved, not linked: the link is recorded when the code is redeemed.
          JSON.stringify({
            client: 'Claude',
            redirectUri: CLAUDE,
            approved: true,
          }),
        ]),
      );
      // The record and the code are written together, or neither is.
      expect(texts().filter((t) => !/^select/.test(t))).toEqual([
        'begin',
        expect.stringMatching(/^insert into "service_account_events"/),
        expect.stringMatching(/^insert into "agent_oauth_codes"/),
        'commit',
      ]);
    });

    it('on refusal sends back access_denied, makes no code, and records the refusal', async () => {
      found();
      const { redirectTo } = await service().approve(
        ROOT,
        { ...AUTHORIZE, approve: false },
        ACTOR,
      );
      const back = new URL(redirectTo);
      expect(back.searchParams.get('error')).toBe('access_denied');
      expect(back.searchParams.get('iss')).toBe(ISSUER);
      expect(back.searchParams.has('code')).toBe(false);
      expect(
        statements.some((s) => /^insert into "agent_oauth_codes"/.test(s.text)),
      ).toBe(false);
      expect(events()).toHaveLength(1);
      expect(events()[0].values).toEqual(
        expect.arrayContaining([
          'root-sub',
          '198.51.100.4',
          'linked',
          'failed',
          JSON.stringify({
            client: 'Claude',
            redirectUri: CLAUDE,
            approved: false,
          }),
          'root refused to link Claude.',
        ]),
      );
    });

    it('takes a desktop client’s loopback address on the port it chose', async () => {
      found();
      const redirect = 'http://localhost:33418/callback';
      const { redirectTo } = await service().approve(
        ROOT,
        { ...AUTHORIZE, redirect_uri: redirect, approve: true },
        ACTOR,
      );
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
      await expect(service().redeem(ROOT, REDEEM, ACTOR)).rejects.toThrow(
        ForbiddenException,
      );
      expect(statements).toEqual([]);
    });

    it('links the client once, keeping only the refresh token’s hash, and records the link under the agent’s own account', async () => {
      liveHolder();
      answers.push(
        [/^update "agent_oauth_codes"/, [codeRow()]],
        [/^insert into "agent_links"/, [linkRow()]],
      );
      const issued = await service().redeem(AGENT, REDEEM, AGENT_ACTOR);
      expect(issued.linkId).toBe(LINK);
      const used = statement(/^update "agent_oauth_codes"/);
      expect(used.text).toMatch(/"used_at" is null/);
      expect(used.values).toContain(sha256('the-code'));
      const insert = statement(/^insert into "agent_links"/);
      expect(insert.values).toContain(sha256(issued.refreshToken));
      expect(insert.values).not.toContain(issued.refreshToken);
      // The link made, with its id, under the agent that redeemed the code:
      // the AI client's own address is never written under the owner's name.
      expect(events()).toHaveLength(1);
      expect(events()[0].values).toEqual(
        expect.arrayContaining([
          AGENT.subject,
          CLIENT_ID,
          '203.0.113.7',
          SA,
          'agent-root',
          'linked',
          'done',
          JSON.stringify({
            client: 'Claude',
            redirectUri: CLAUDE,
            linkId: LINK,
          }),
        ]),
      );
      expect(events()[0].values).not.toContain('root-sub');
    });

    it('asks which agent the account is in 1 joined SELECT before it holds the code, never querying tasks or realms', async () => {
      liveHolder();
      answers.push(
        [/^update "agent_oauth_codes"/, [codeRow()]],
        [/^insert into "agent_links"/, [linkRow()]],
      );
      await service().redeem(AGENT, REDEEM, AGENT_ACTOR);
      const selects = statements.filter((s) => /^select /i.test(s.text));
      expect(selects).toHaveLength(1);
      expect(selects[0].text).toMatch(
        /from "agent_accounts" inner join "service_accounts"/,
      );
      expect(selects[0].text).toMatch(
        /"service_accounts"\."revoked_at" is null/,
      );
      expect(
        statements.filter((s) =>
          /agent_tasks|service_account_realms/.test(s.text),
        ),
      ).toHaveLength(0);
      expect(texts().indexOf(selects[0].text)).toBeLessThan(
        texts().indexOf('begin'),
      );
      expect(agents.find).not.toHaveBeenCalled();
      expect(agents.findByServiceAccount).not.toHaveBeenCalled();
    });

    it('holds the code from the moment it is used until its link is written on it, so a replay racing it finds the link', async () => {
      liveHolder();
      answers.push(
        [/^update "agent_oauth_codes"/, [codeRow()]],
        [/^insert into "agent_links"/, [linkRow()]],
      );
      await service().redeem(AGENT, REDEEM, AGENT_ACTOR);
      const order = texts().filter(
        (t) => !/^select/.test(t) && t !== 'agent lookup',
      );
      expect(order).toEqual([
        'begin',
        expect.stringMatching(/^update "agent_oauth_codes" set "used_at"/),
        expect.stringMatching(/^insert into "agent_links"/),
        expect.stringMatching(/^update "agent_oauth_codes" set "link_id"/),
        expect.stringMatching(/^insert into "service_account_events"/),
        'commit',
      ]);
    });

    it('ends the link a code made when the code comes back a second time, and records that guardian ended it', async () => {
      answers.push(
        [/^select .* from "agent_oauth_codes"/, [[LINK]]],
        [/^update "agent_links"/, [linkRow()]],
      );
      named();
      await expect(
        service().redeem(AGENT, REDEEM, {
          ...AGENT_ACTOR,
          sourceAddr: '203.0.113.9',
        }),
      ).rejects.toThrow(/already used/);
      const end = statement(/^update "agent_links"/);
      expect(end.values).toContain(LINK);
      expect(end.text).toMatch(/"revoked_at" = \$1/);
      expect(events()).toHaveLength(1);
      // Guardian, by the one name it has everywhere it records itself.
      expect(events()[0].values.filter((v) => v === 'guardian')).toHaveLength(
        2,
      );
      expect(events()[0].values).toEqual(
        expect.arrayContaining([
          'guardian',
          '203.0.113.9',
          SA,
          'unlinked',
          'done',
          JSON.stringify({
            client: 'Claude',
            linkId: LINK,
            reason: 'its code was redeemed twice',
          }),
        ]),
      );
    });

    it('refuses an expired code, another account’s, another address or a wrong verifier, keeps it used, links nothing and records the refusal', async () => {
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
        [{ resource: MCP }, { resource: undefined }, /resource/],
        [{ resource: null }, { resource: MCP }, /resource/],
      ] as const) {
        statements.length = 0;
        liveHolder();
        answers.push([/^update "agent_oauth_codes"/, [codeRow(row)]]);
        named();
        await expect(
          service().redeem(AGENT, { ...REDEEM, ...dto }, AGENT_ACTOR),
        ).rejects.toThrow(why);
        // The refusal does not undo the use: the code is spent either way.
        expect(texts()).toContain('commit');
        expect(texts()).not.toContain('rollback');
        // No link, before the refusal or after it, and the refusal recorded.
        expect(
          statements.some((s) => /insert into "agent_links"/.test(s.text)),
        ).toBe(false);
        expect(events()).toHaveLength(1);
        expect(events()[0].values).toEqual(
          expect.arrayContaining([
            AGENT.subject,
            'linked',
            'failed',
            expect.stringMatching(why),
          ]),
        );
      }
      statements.length = 0;
      await expect(
        service().redeem(
          AGENT,
          { ...REDEEM, resource: 'https://x.example/mcp' },
          AGENT_ACTOR,
        ),
      ).rejects.toThrow(/resource must be/);
      expect(statements).toEqual([]);
    });

    it('accepts redeeming a code without resource when it was approved without one', async () => {
      liveHolder();
      answers.push(
        [/^update "agent_oauth_codes"/, [codeRow({ resource: null })]],
        [/^insert into "agent_links"/, [linkRow()]],
      );
      const issued = await service().redeem(
        AGENT,
        { ...REDEEM, resource: undefined },
        AGENT_ACTOR,
      );
      expect(issued.linkId).toBe(LINK);
    });

    it('refuses a code a refusal already spent, and ends nothing', async () => {
      // The code's first redemption was refused (a wrong verifier): it made no link.
      answers.push([/^select .* from "agent_oauth_codes"/, [[null]]]);
      await expect(
        service().redeem(AGENT, REDEEM, AGENT_ACTOR),
      ).rejects.toThrow(/already used/);
      expect(statements.some((s) => /^update "agent_links"/.test(s.text))).toBe(
        false,
      );
      expect(events()).toEqual([]);
    });

    it('refuses a code once its agent links another account', async () => {
      liveHolder('9c1b2a5e-0000-4000-8000-0000000000cc');
      answers.push([/^update "agent_oauth_codes"/, [codeRow()]]);
      named();
      await expect(
        service().redeem(AGENT, REDEEM, AGENT_ACTOR),
      ).rejects.toThrow(/no longer links/);
      expect(
        statements.some((s) => /insert into "agent_links"/.test(s.text)),
      ).toBe(false);
    });
  });

  describe('a refresh', () => {
    it('keeps the link’s refresh token, so two refreshes at once both succeed', async () => {
      answers.push(
        [/^update "agent_links"/, [linkRow()]],
        [/^update "agent_links"/, [linkRow()]],
      );
      liveHolder();
      liveHolder();
      const [one, two] = await Promise.all([
        service().refresh(AGENT, { refresh_token: 'old-token', resource: MCP }),
        service().refresh(AGENT, { refresh_token: 'old-token', resource: MCP }),
      ]);
      expect(one).toEqual({ linkId: LINK });
      expect(two).toEqual({ linkId: LINK });
      const touch = statement(/^update "agent_links"/);
      expect(touch.text).not.toMatch(/"refresh_hash" = \$1/);
      expect(touch.text).toMatch(
        /^update "agent_links" set "used_at" = \$1 where/,
      );
      expect(touch.values).toEqual(
        expect.arrayContaining([sha256('old-token'), SA]),
      );
      expect(touch.text).toMatch(/"revoked_at" is null/);
    });

    it('verifies the live linked account in 1 joined SELECT on refresh(), never querying tasks or realms', async () => {
      answers.push([/^update "agent_links"/, [linkRow()]]);
      liveHolder();
      await expect(
        service().refresh(AGENT, { refresh_token: 'old-token', resource: MCP }),
      ).resolves.toEqual({ linkId: LINK });
      const selects = statements.filter((s) => /^select /i.test(s.text));
      expect(selects).toHaveLength(1);
      expect(selects[0].text).toMatch(
        /from "agent_accounts" inner join "service_accounts"/,
      );
      expect(selects[0].text).toMatch(
        /"service_accounts"\."revoked_at" is null/,
      );
      expect(
        statements.filter((s) =>
          /agent_tasks|service_account_realms/.test(s.text),
        ),
      ).toHaveLength(0);
      expect(agents.find).not.toHaveBeenCalled();
      expect(agents.findByServiceAccount).not.toHaveBeenCalled();
    });

    it('refuses a link idle for 90 days', async () => {
      await expect(
        service().refresh(AGENT, { refresh_token: 'old-token' }),
      ).rejects.toThrow(BadRequestException);
      const touch = statement(/^update "agent_links"/);
      expect(touch.text).toMatch(/"used_at" > \$\d+/);
      expect(touch.values.some(ago(LINK_IDLE_DAYS * DAY_MS))).toBe(true);
    });

    it('answers invalid_grant for one unknown, unlinked or idle', async () => {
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

    it('ends the link, and records it, once its agent links another account', async () => {
      liveHolder('9c1b2a5e-0000-4000-8000-0000000000cc');
      answers.push(
        [/^update "agent_links"/, [linkRow()]],
        [/^update "agent_links"/, [linkRow()]],
      );
      named();
      await expect(
        service().refresh(AGENT, { refresh_token: 'old-token' }),
      ).rejects.toThrow(/no longer links/);
      const end = statements.filter((s) =>
        /^update "agent_links"/.test(s.text),
      )[1];
      expect(end.text).toMatch(/"revoked_at" = \$1, "revoked_by" = \$2/);
      expect(end.values).toContain(LINK);
      expect(events()[0].values).toEqual(
        expect.arrayContaining(['guardian', 'unlinked']),
      );
      expect(events()[0].values.filter((v) => v === 'guardian')).toHaveLength(
        2,
      );
    });
  });

  it('lists only the live links of the account the person’s agent holds now', async () => {
    answers.push([/^select .* from "agent_links"/, [linkRow()]]);
    const views = await service().links(ROOT);
    expect(views).toEqual([
      expect.objectContaining({ id: LINK, client: 'Claude' }),
    ]);
    const list = statement(/^select .* from "agent_links"/);
    // Joined on the agent's current account: a revoked and replaced
    // account's links are not shown as linked.
    expect(list.text).toMatch(
      /inner join "agent_accounts" on \("agent_accounts"\."owner_subject" = "agent_links"\."owner_subject" and "agent_accounts"\."service_account_id" = "agent_links"\."service_account_id"\)/,
    );
    expect(list.text).toMatch(/"agent_links"\."revoked_at" is null/);
    expect(list.text).toMatch(/"agent_links"\."used_at" > \$\d+/);
    expect(list.values).toContain('root-sub');
    expect(list.values.some(ago(LINK_IDLE_DAYS * DAY_MS))).toBe(true);
  });

  it('prunes codes a day past their minute, and links ended or idle past the limit', async () => {
    answers.push(
      [/^delete from "agent_oauth_codes"/, [[1], [2]]],
      [/^delete from "agent_links"/, [[1]]],
    );
    expect(await service().prune()).toBe(3);
    const codes = statement(/^delete from "agent_oauth_codes"/);
    expect(codes.text).toMatch(/"expires_at" < \$1/);
    expect(codes.values.some(ago(DAY_MS))).toBe(true);
    const links = statement(/^delete from "agent_links"/);
    expect(links.text).toMatch(
      /"revoked_at" is not null or "agent_links"\."used_at" < \$1/,
    );
    expect(links.values.some(ago(LINK_IDLE_DAYS * DAY_MS))).toBe(true);
    pg.failing = /^delete/;
    expect(await service().prune()).toBe(0);
  });

  it('lets the owner unlink a client of their own agent, and records it under them', async () => {
    await expect(service().unlink(LINK, ALICE, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    expect(events()).toEqual([]);
    statements.length = 0;
    answers.push([/^update "agent_links"/, [linkRow()]]);
    named();
    await service().unlink(LINK, ROOT, ACTOR);
    const update = statement(/^update "agent_links"/);
    expect(update.values).toEqual(expect.arrayContaining([LINK, 'root-sub']));
    expect(events()[0].values).toEqual(
      expect.arrayContaining([
        'root-sub',
        '198.51.100.4',
        SA,
        'unlinked',
        'done',
        JSON.stringify({ client: 'Claude', linkId: LINK }),
      ]),
    );
    expect(texts()[0]).toBe('begin');
    expect(texts().at(-1)).toBe('commit');
  });
});
