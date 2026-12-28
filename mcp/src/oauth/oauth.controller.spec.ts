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

  it('forwards an empty resource= parameter on both authorization_code and refresh_token so the API rejects it as invalid_target', async () => {
    api.post.mockRejectedValueOnce(
      new GuardianApiError(400, 'Wrong resource', { error: 'invalid_target' }),
    );
    const codeRes = await token(
      { ...CODE, resource: '' },
      basic(CLIENT_ID, SECRET),
    ).expect(400);
    expect(errorOf(codeRes)).toBe('invalid_target');
    expect(api.post).toHaveBeenCalledWith(
      '/agent/oauth/redeem',
      expect.objectContaining({ accessToken: 'kc-token' }),
      {
        code: CODE.code,
        code_verifier: CODE.code_verifier,
        redirect_uri: CODE.redirect_uri,
        resource: '',
      },
    );

    api.post.mockRejectedValueOnce(
      new GuardianApiError(400, 'Wrong resource', { error: 'invalid_target' }),
    );
    const refreshRes = await token(
      { grant_type: 'refresh_token', refresh_token: 'old', resource: '' },
      basic(CLIENT_ID, SECRET),
    ).expect(400);
    expect(errorOf(refreshRes)).toBe('invalid_target');
    expect(api.post).toHaveBeenCalledWith(
      '/agent/oauth/refresh',
      expect.objectContaining({ accessToken: 'kc-token' }),
      { refresh_token: 'old', resource: '' },
    );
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
      const basicRes = await token(form, basic('guardian-app', 'x')).expect(
        401,
      );
      expect(errorOf(basicRes)).toBe('invalid_client');
      expect(basicRes.headers['www-authenticate']).toBe(
        'Basic realm="guardian"',
      );

      auth.clientToken.mockRejectedValueOnce(new UnauthorizedException('no'));
      const postRes = await token({
        ...form,
        client_id: 'guardian-app',
        client_secret: 'x',
      }).expect(401);
      expect(errorOf(postRes)).toBe('invalid_client');
      expect(postRes.headers['www-authenticate']).toBeUndefined();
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

  it('forwards valid Retry-After from upstream API 429 on 503 temporarily_unavailable and drops invalid values', async () => {
    const REFRESH = { grant_type: 'refresh_token', refresh_token: 'old' };

    api.post.mockRejectedValueOnce(
      new GuardianApiError(429, 'Too many requests', undefined, '45'),
    );
    const secRes = await token(REFRESH, basic(CLIENT_ID, SECRET)).expect(503);
    expect(errorOf(secRes)).toBe('temporarily_unavailable');
    expect(secRes.headers['retry-after']).toBe('45');

    const httpDate = 'Wed, 21 Oct 2026 07:28:00 GMT';
    api.post.mockRejectedValueOnce(
      new GuardianApiError(429, 'Too many requests', undefined, httpDate),
    );
    const dateRes = await token(REFRESH, basic(CLIENT_ID, SECRET)).expect(503);
    expect(errorOf(dateRes)).toBe('temporarily_unavailable');
    expect(dateRes.headers['retry-after']).toBe(httpDate);

    api.post.mockRejectedValueOnce(
      new GuardianApiError(
        429,
        'Too many requests',
        undefined,
        '45\r\nX-Injected: 1',
      ),
    );
    const badRes = await token(REFRESH, basic(CLIENT_ID, SECRET)).expect(503);
    expect(errorOf(badRes)).toBe('temporarily_unavailable');
    expect(badRes.headers['retry-after']).toBeUndefined();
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
    // Mirror main.ts: trust one proxy hop (Caddy) so X-Forwarded-For sets req.ip.
    (
      app.getHttpAdapter().getInstance() as {
        set: (k: string, v: unknown) => void;
      }
    ).set('trust proxy', 1);
    await app.init();
  });
  afterAll(() => app.close());

  it('limits Basic POST /oauth/token to 10/min per normalised credential and 20/min per address with Retry-After', async () => {
    const http = () => supertest(app.getHttpServer());
    const ip = '198.51.100.10';
    const b64 = Buffer.from('guardian-sa-cred1:bad').toString('base64');
    // 10 attempts with one credential succeed (401 invalid_client), alternating
    // scheme casing/whitespace so bucket-splitting is ruled out.
    for (let i = 0; i < 10; i++) {
      const hdr = i % 2 === 0 ? `Basic ${b64}` : `BASIC   ${b64}`;
      await http()
        .post('/oauth/token')
        .set('X-Forwarded-For', ip)
        .set('Authorization', hdr)
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: 'x' })
        .expect(401);
    }
    const credBlocked = await http()
      .post('/oauth/token')
      .set('X-Forwarded-For', ip)
      .set('Authorization', `basic ${b64}`)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: 'x' })
      .expect(429);
    expect(credBlocked.headers['retry-after']).toBeDefined();

    // Varying the credential hits the 20/min per-address ceiling on the 21st total request.
    // 11 requests were already counted against the address above.
    for (let i = 0; i < 9; i++) {
      await http()
        .post('/oauth/token')
        .set('X-Forwarded-For', ip)
        .set('Authorization', basic(`guardian-sa-other-${i}`, 'bad'))
        .type('form')
        .send({ grant_type: 'refresh_token', refresh_token: 'x' })
        .expect(401);
    }
    const ipBlocked = await http()
      .post('/oauth/token')
      .set('X-Forwarded-For', ip)
      .set('Authorization', basic('guardian-sa-other-final', 'bad'))
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: 'x' })
      .expect(429);
    expect(ipBlocked.headers['retry-after-address']).toBeDefined();
  });

  it('tracks client_secret_post per credential behind shared NAT and collapses IPv6 /64 for the address ceiling', async () => {
    const http = () => supertest(app.getHttpServer());
    // Two distinct client_secret_post callers behind the same IPv6 /64 each get
    // their own 10/min credential bucket, then hit the shared 20/min /64 ceiling.
    for (let i = 0; i < 10; i++) {
      await http()
        .post('/oauth/token')
        .set('X-Forwarded-For', '2001:db8:abcd:1234::1')
        .type('form')
        .send({
          client_id: 'guardian-sa-post-a',
          client_secret: 'secret-a',
          grant_type: 'refresh_token',
          refresh_token: 'x',
        })
        .expect(401);
    }
    for (let i = 0; i < 10; i++) {
      await http()
        .post('/oauth/token')
        .set('X-Forwarded-For', '2001:db8:abcd:1234::2')
        .type('form')
        .send({
          client_id: 'guardian-sa-post-b',
          client_secret: 'secret-b',
          grant_type: 'refresh_token',
          refresh_token: 'x',
        })
        .expect(401);
    }
    // 21st request from a third host in the same /64 with a fresh credential hits 429.
    const v6Blocked = await http()
      .post('/oauth/token')
      .set('X-Forwarded-For', '2001:db8:abcd:1234::3')
      .type('form')
      .send({
        client_id: 'guardian-sa-post-c',
        client_secret: 'secret-c',
        grant_type: 'refresh_token',
        refresh_token: 'x',
      })
      .expect(429);
    expect(v6Blocked.headers['retry-after-address']).toBeDefined();
  });

  it('shares one 10/min credential bucket across Basic, percent-encoded Basic, and client_secret_post', async () => {
    const http = () => supertest(app.getHttpServer());
    const id = 'guardian-sa-shared';
    const sec = 'shared-secret';
    // Alternate Basic, percent-encoded Basic (%67uardian-sa-shared), and
    // client_secret_post from distinct IPs so only the per-credential bucket
    // can fire on the 11th request.
    const pctBasic = `Basic ${Buffer.from(`%67uardian-sa-shared:${sec}`).toString('base64')}`;
    for (let i = 0; i < 10; i++) {
      const ip = `203.0.113.${10 + i}`;
      if (i % 3 === 0) {
        await http()
          .post('/oauth/token')
          .set('X-Forwarded-For', ip)
          .set('Authorization', basic(id, sec))
          .type('form')
          .send({ grant_type: 'refresh_token', refresh_token: 'x' })
          .expect(401);
      } else if (i % 3 === 1) {
        await http()
          .post('/oauth/token')
          .set('X-Forwarded-For', ip)
          .set('Authorization', pctBasic)
          .type('form')
          .send({ grant_type: 'refresh_token', refresh_token: 'x' })
          .expect(401);
      } else {
        await http()
          .post('/oauth/token')
          .set('X-Forwarded-For', ip)
          .type('form')
          .send({
            client_id: id,
            client_secret: sec,
            grant_type: 'refresh_token',
            refresh_token: 'x',
          })
          .expect(401);
      }
    }
    const blocked = await http()
      .post('/oauth/token')
      .set('X-Forwarded-For', '203.0.113.99')
      .type('form')
      .send({
        client_id: id,
        client_secret: sec,
        grant_type: 'refresh_token',
        refresh_token: 'x',
      })
      .expect(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});
