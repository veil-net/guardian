import {
  ServiceUnavailableException,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import supertest from 'supertest';
import type { App } from 'supertest/types';

import { McpAuthService } from '../auth/mcp-auth.service';
import { mcpThrottlers } from '../common/throttle';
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
      expiresIn: 300,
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
        expires_in: 300,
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

  it('refreshes through the API as the agent, and leaves the client the refresh token it holds', async () => {
    api.post.mockResolvedValueOnce({ linkId: 'l1' });
    const res = await token(
      { grant_type: 'refresh_token', refresh_token: 'old' },
      basic(CLIENT_ID, SECRET),
    ).expect(200);
    expect(api.post).toHaveBeenCalledWith(
      '/agent/oauth/refresh',
      expect.objectContaining({ accessToken: 'kc-token' }),
      { refresh_token: 'old' },
    );
    // Not rotated: no refresh_token in the answer, so the client keeps its
    // own (RFC 6749 6), and two refreshes at once both work.
    expect(res.body).toEqual({
      access_token: 'kc-token',
      token_type: 'Bearer',
      expires_in: 300,
    });
  });

  it('authenticates the client before validating grant_type or grant fields (no unauthenticated validation oracle)', async () => {
    const forms: Record<string, string>[] = [
      { grant_type: 'client_credentials' },
      { grant_type: 'authorization_code' },
      { grant_type: 'authorization_code', code: 'only-code' },
      { grant_type: 'refresh_token' },
    ];
    for (const form of forms) {
      auth.clientToken.mockRejectedValueOnce(new UnauthorizedException('no'));
      const res = await token(form, basic('guardian-app', 'x')).expect(401);
      expect(errorOf(res)).toBe('invalid_client');
      expect(res.headers['www-authenticate']).toBe('Basic realm="guardian"');
    }
    expect(api.post).not.toHaveBeenCalled();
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
    const other = await token(
      { ...CODE, client_id: 'guardian-sa-someone-else' },
      basic(CLIENT_ID, SECRET),
    ).expect(401);
    expect(errorOf(other)).toBe('invalid_client');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('answers a client that tried the Authorization header with a Basic challenge (RFC 6749 5.2)', async () => {
    for (const header of [
      'Bearer something',
      'Basic !!!',
      basic(CLIENT_ID, SECRET),
    ]) {
      const form =
        header === basic(CLIENT_ID, SECRET)
          ? { ...CODE, client_secret: SECRET }
          : CODE;
      const res = await token(form, header).expect(401);
      expect(errorOf(res)).toBe('invalid_client');
      expect(res.headers['www-authenticate']).toBe('Basic realm="guardian"');
    }
  });

  it('answers invalid_client with a Basic challenge when the API refuses the agent’s token', async () => {
    api.post.mockRejectedValueOnce(new GuardianApiError(401, 'revoked'));
    const res = await token(CODE, basic(CLIENT_ID, SECRET)).expect(401);
    expect(errorOf(res)).toBe('invalid_client');
    expect(res.headers['www-authenticate']).toBe('Basic realm="guardian"');
  });

  it('refuses a parameter sent twice, and says so', async () => {
    const res = await http()
      .post('/oauth/token')
      .set('Authorization', basic(CLIENT_ID, SECRET))
      .type('form')
      .send(
        'grant_type=authorization_code&code=a&code=b&code_verifier=v&redirect_uri=x',
      )
      .expect(400);
    expect(res.body).toEqual({
      error: 'invalid_request',
      error_description: 'Send each parameter once.',
    });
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
    auth.clientToken.mockRejectedValueOnce(
      new ServiceUnavailableException('Unable to reach identity provider'),
    );
    const kc = await token(CODE, basic(CLIENT_ID, SECRET)).expect(503);
    expect(errorOf(kc)).toBe('temporarily_unavailable');
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('answers invalid_grant only when the API said so, so a throttled or malformed refresh does not end the link', async () => {
    const REFRESH = { grant_type: 'refresh_token', refresh_token: 'old' };
    for (const [refusal, status, error] of [
      // The API's own throttle: nothing was wrong with the refresh token.
      [
        new GuardianApiError(429, 'Too many requests'),
        503,
        'temporarily_unavailable',
      ],
      // A ValidationPipe refusal carries no OAuth error.
      [
        new GuardianApiError(400, 'refresh_token must be shorter', {
          message: ['refresh_token must be shorter'],
          error: 'Bad Request',
        }),
        400,
        'invalid_request',
      ],
      [new GuardianApiError(404, 'Not Found'), 400, 'invalid_request'],
      [
        new GuardianApiError(403, "redeemed by the agent's own account"),
        400,
        'unauthorized_client',
      ],
      [
        new GuardianApiError(400, 'unknown', { error: 'invalid_grant' }),
        400,
        'invalid_grant',
      ],
    ] as const) {
      api.post.mockRejectedValueOnce(refusal);
      const res = await token(REFRESH, basic(CLIENT_ID, SECRET)).expect(status);
      expect(errorOf(res)).toBe(error);
    }
  });
});

describe('OAuthController throttling', () => {
  let app: INestApplication<App>;
  const auth = {
    clientToken: jest.fn().mockRejectedValue(new UnauthorizedException('no')),
  };
  const api = { post: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(mcpThrottlers())],
      controllers: [OAuthController],
      providers: [
        { provide: McpAuthService, useValue: auth },
        { provide: GuardianApiClient, useValue: api },
        { provide: mcpConfig.KEY, useValue: { publicUrl: BASE } },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  it('limits POST /oauth/token to 10/min per credential and 20/min per address', async () => {
    const http = () => supertest(app.getHttpServer());
    // 10 attempts with one credential succeed (401 invalid_client), 11th is 429.
    for (let i = 0; i < 10; i++) {
      await http()
        .post('/oauth/token')
        .set('Authorization', basic('guardian-sa-cred1', 'bad'))
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: 'x' })
        .expect(401);
    }
    await http()
      .post('/oauth/token')
      .set('Authorization', basic('guardian-sa-cred1', 'bad'))
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: 'x' })
      .expect(429);

    // Varying the credential hits the 20/min per-address ceiling on the 21st total request.
    // 11 requests were already counted against the address above (10 + the 11th which hit default after address passed).
    for (let i = 0; i < 9; i++) {
      await http()
        .post('/oauth/token')
        .set('Authorization', basic(`guardian-sa-other-${i}`, 'bad'))
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: 'x' })
        .expect(401);
    }
    await http()
      .post('/oauth/token')
      .set('Authorization', basic('guardian-sa-other-final', 'bad'))
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: 'x' })
      .expect(429);
  });
});
