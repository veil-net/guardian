import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { GuardianRole } from '../auth/roles';
import { RolesGuard } from '../auth/roles.guard';
import { requestPipe } from '../common/dto';
import { AgentLinksService } from './agent-links.service';
import { AgentOAuthController } from './agent-oauth.controller';
import { principalFromHeaders } from '../testing/principal-header';

const LINK = '7e1b2a5e-0000-4000-8000-000000000001';

/**
 * The OAuth routes over HTTP, with the real `RolesGuard` and validation, in
 * front of a stand-in service: a person approves, the agent redeems.
 */
describe('AgentOAuthController', () => {
  let app: INestApplication<App>;
  const links = {
    preview: jest.fn().mockResolvedValue({ client: 'Claude' }),
    approve: jest.fn().mockResolvedValue({ redirectTo: 'https://claude.ai' }),
    redeem: jest.fn().mockResolvedValue({ refreshToken: 'r', linkId: LINK }),
    refresh: jest.fn().mockResolvedValue({ linkId: LINK }),
    links: jest.fn().mockResolvedValue([]),
    unlink: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AgentOAuthController],
      providers: [
        { provide: AgentLinksService, useValue: links },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    // As main.ts: the one hop in front (caddy) names the caller's address.
    (
      app.getHttpAdapter().getInstance() as { set(k: string, v: number): void }
    ).set('trust proxy', 1);
    app.use(principalFromHeaders);
    app.useGlobalPipes(requestPipe());
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => supertest(app.getHttpServer());
  const AUTHORIZE = {
    response_type: 'code',
    client_id: 'guardian-sa-0123456789ab',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 's',
  };

  it('asks a person who may link an agent to approve, never a service account', async () => {
    for (const role of [GuardianRole.Admin, GuardianRole.Manager]) {
      await http()
        .post('/agent/oauth/preview')
        .set('x-roles', role)
        .send(AUTHORIZE)
        .expect(200);
      await http()
        .post('/agent/oauth/approve')
        .set('x-roles', role)
        .set('x-forwarded-for', '198.51.100.4')
        .send({ ...AUTHORIZE, approve: true })
        .expect(200);
    }
    for (const role of [GuardianRole.Auditor, GuardianRole.User]) {
      await http()
        .post('/agent/oauth/approve')
        .set('x-roles', role)
        .send({ ...AUTHORIZE, approve: true })
        .expect(403);
    }
    await http()
      .post('/agent/oauth/approve')
      .set('x-scopes', 'findings:write')
      .send({ ...AUTHORIZE, approve: true })
      .expect(403);
    await http()
      .post('/agent/oauth/approve')
      .set('x-roles', GuardianRole.Admin)
      .send({ ...AUTHORIZE, approve: true, prompt: 'consent' })
      .expect(400);
    expect(links.approve).toHaveBeenCalledTimes(2);
    // The approval is recorded under the person, from their own address.
    expect(links.approve).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'someone' }),
      expect.objectContaining({ approve: true }),
      expect.objectContaining({
        subject: 'someone',
        sourceAddr: '198.51.100.4',
      }),
    );
  });

  it('lets any account reach redeem and refresh, which the service keeps to the agent', async () => {
    await http()
      .post('/agent/oauth/redeem')
      .set('x-scopes', '')
      .set('x-forwarded-for', '203.0.113.7')
      .send({
        code: 'c',
        code_verifier: 'v',
        redirect_uri: AUTHORIZE.redirect_uri,
      })
      .expect(200);
    // The link it makes is recorded under the account that redeemed it, from
    // the address the API saw.
    const agent = 'service-account-guardian-sa-ai-agent';
    expect(links.redeem).toHaveBeenCalledWith(
      expect.objectContaining({ subject: agent }),
      expect.objectContaining({ code: 'c' }),
      expect.objectContaining({ subject: agent, sourceAddr: '203.0.113.7' }),
    );
    await http()
      .post('/agent/oauth/refresh')
      .set('x-scopes', 'findings:write')
      .send({ refresh_token: 'r' })
      .expect(200);
    await http()
      .post('/agent/oauth/refresh')
      .set('x-scopes', 'findings:write')
      .send({})
      .expect(400);
  });

  it('lists and ends a person’s own links', async () => {
    await http()
      .get('/agent/account/links')
      .set('x-roles', GuardianRole.Manager)
      .expect(200);
    await http()
      .delete(`/agent/account/links/${LINK}`)
      .set('x-roles', GuardianRole.Manager)
      .expect(204);
    expect(links.unlink).toHaveBeenCalledWith(
      LINK,
      expect.objectContaining({ subject: 'someone' }),
      expect.objectContaining({ subject: 'someone' }),
    );
    await http()
      .delete('/agent/account/links/not-a-uuid')
      .set('x-roles', GuardianRole.Manager)
      .expect(400);
    await http()
      .delete(`/agent/account/links/${LINK}`)
      .set('x-scopes', 'findings:write')
      .expect(403);
  });
});
