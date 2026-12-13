import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { McpAuthService } from '../auth/mcp-auth.service';
import { mcpConfig } from '../config/mcp.config';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';
import { OAuthController } from './oauth.controller';

const BASE = 'https://guardian.example.gov';
const CLIENT_ID = 'guardian-sa-0123456789ab';
const SECRET = 'the-agents-secret';
/** The OAuth error a response carries. */
const errorOf = (res: { body: unknown }) =>
  (res.body as { error?: string }).error;
const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;

/**
 * What Claude and ChatGPT read and call to link an agent, against their
 * documented flows: discovery from the MCP address, then authorization code
 * with PKCE and refresh, a confidential client authenticating by Basic or the
 * form.
 */
describe('OAuthController', () => {
  let app: INestApplication<App>;
  const auth = {
    clientToken: jest.fn().mockResolvedValue({
      accessToken: 'kc-token',
      expiresIn: 270,
    }),
  };
  const api = {
    post: jest.fn().mockResolvedValue({
      refreshToken: 'guardian-refresh',
      linkId: 'l1',
    }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OAuthController],
      providers: [
        { provide: McpAuthService, useValue: auth },
        { provide: GuardianApiClient, useValue: api },
        { provide: mcpConfig.KEY, useValue: { publicUrl: BASE } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  const http = () => supertest(app.getHttpServer());
  const token = (form: Record<string, string>, header?: string) => {
    const req = http().post('/oauth/token').type('form');
    if (header) req.set('Authorization', header);
    return req.send(form);
  };
  const CODE = {
    grant_type: 'authorization_code',
    code: 'the-code',
    code_verifier: 'v'.repeat(43),
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    resource: `${BASE}/mcp`,
  };

  it('describes the MCP address as a resource signed in to at guardian', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
    ]) {
      const res = await http().get(path).expect(200);
      expect(res.body).toMatchObject({
        resource: `${BASE}/mcp`,
        authorization_servers: [BASE],
      });
    }
  });

  it('describes guardian as the authorization server both clients expect', async () => {
    const res = await http()
      .get('/.well-known/oauth-authorization-server')
      .expect(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        // RFC 9207: the same string the protected resource names, and every
        // authorization response's `iss`, so ChatGPT uses its stable callback.
        issuer: BASE,
        authorization_endpoint: `${BASE}/oauth/authorize`,
        token_endpoint: `${BASE}/oauth/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: [
          'client_secret_basic',
          'client_secret_post',
        ],
        authorization_response_iss_parameter_supported: true,
      }),
    );
    // No dynamic registration and no metadata documents: the agent's own
    // client id is the only client.
    expect(res.body).not.toHaveProperty('registration_endpoint');
    expect(res.body).not.toHaveProperty(
      'client_id_metadata_document_supported',
    );
  });

  it('redeems a code for the agent’s own access token and a refresh token, with Basic or the form', async () => {
    for (const [form, header] of [
      [CODE, basic(CLIENT_ID, SECRET)],
      [{ ...CODE, client_id: CLIENT_ID, client_secret: SECRET }, undefined],
    ] as const) {
      const res = await token(form, header).expect(200);
      expect(res.body).toEqual({
        access_token: 'kc-token',
        token_type: 'Bearer',
        expires_in: 270,
        refresh_token: 'guardian-refresh',
      });
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(auth.clientToken).toHaveBeenCalledWith(
      CLIENT_ID,
      SECRET,
      expect.anything(),
    );
    expect(api.post).toHaveBeenCalledWith(
      '/agent/oauth/redeem',
      expect.objectContaining({ accessToken: 'kc-token' }),
      {
        code: 'the-code',
        code_verifier: CODE.code_verifier,
        redirect_uri: CODE.redirect_uri,
        resource: `${BASE}/mcp`,
      },
    );
  });

  it('refreshes through the API as the agent', async () => {
    await token(
      { grant_type: 'refresh_token', refresh_token: 'old' },
      basic(CLIENT_ID, SECRET),
    ).expect(200);
    expect(api.post).toHaveBeenCalledWith(
      '/agent/oauth/refresh',
      expect.objectContaining({ accessToken: 'kc-token' }),
      { refresh_token: 'old' },
    );
  });

  it('answers invalid_client for wrong credentials, one missing, or both methods at once', async () => {
    auth.clientToken.mockRejectedValueOnce(new UnauthorizedException('no'));
    const wrong = await token(CODE, basic(CLIENT_ID, 'wrong')).expect(401);
    expect(errorOf(wrong)).toBe('invalid_client');
    expect(wrong.headers['www-authenticate']).toBe('Basic realm="guardian"');
    const none = await token({ ...CODE, client_id: CLIENT_ID }).expect(401);
    expect(errorOf(none)).toBe('invalid_client');
    await token(
      { ...CODE, client_secret: SECRET },
      basic(CLIENT_ID, SECRET),
    ).expect(401);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('answers invalid_grant for a code or refresh token the API refuses, and the other errors by name', async () => {
    api.post.mockRejectedValueOnce(
      new GuardianApiError(400, 'The code is unknown or was already used.', {
        error: 'invalid_grant',
      }),
    );
    const refused = await token(CODE, basic(CLIENT_ID, SECRET)).expect(400);
    expect(refused.body).toEqual({
      error: 'invalid_grant',
      error_description: 'The code is unknown or was already used.',
    });
    api.post.mockRejectedValueOnce(
      new GuardianApiError(400, 'resource must be …', {
        error: 'invalid_target',
      }),
    );
    expect(
      errorOf(await token(CODE, basic(CLIENT_ID, SECRET)).expect(400)),
    ).toBe('invalid_target');
    expect(
      errorOf(
        await token(
          { ...CODE, grant_type: 'client_credentials' },
          basic(CLIENT_ID, SECRET),
        ).expect(400),
      ),
    ).toBe('unsupported_grant_type');
    expect(
      errorOf(
        await token(
          { grant_type: 'authorization_code', code: 'c' },
          basic(CLIENT_ID, SECRET),
        ).expect(400),
      ),
    ).toBe('invalid_request');
    const json = await http()
      .post('/oauth/token')
      .set('Authorization', basic(CLIENT_ID, SECRET))
      .send(CODE)
      .expect(400);
    expect(errorOf(json)).toBe('invalid_request');
  });

  it('says sign-in is unavailable, never invalid, when the API or Keycloak is down', async () => {
    api.post.mockRejectedValueOnce(new GuardianApiError(503, 'down'));
    const res = await token(CODE, basic(CLIENT_ID, SECRET)).expect(503);
    expect(errorOf(res)).toBe('temporarily_unavailable');
  });
});
