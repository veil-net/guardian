import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';

import {
  BASIC_CHALLENGE,
  decodeBasic,
  McpAuthService,
  PROTECTED_RESOURCE_METADATA,
  splitAuthorization,
} from '../auth/mcp-auth.service';
import { OAUTH_TOKEN_THROTTLE } from '../common/throttle';
import { mcpConfig } from '../config/mcp.config';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';

/**
 * Where an AI client reads how to sign in (RFC 9728 3): the path-aware address
 * the 401 names, and the bare one, which a client probes when a 401 names
 * none. The bare one names `/mcp` as its resource too, not the origin RFC 9728
 * 3.3 would have it name: guardian protects nothing else, and Claude and
 * ChatGPT read the path-aware one first.
 */
export const PROTECTED_RESOURCE_PATHS = [
  '/.well-known/oauth-protected-resource',
  PROTECTED_RESOURCE_METADATA,
];

/** What the API answers: a redemption's refresh token; a refresh's none, as it is kept. */
interface Issued {
  refreshToken?: string;
}

type OAuthError =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'invalid_target'
  | 'temporarily_unavailable';

/**
 * OAuth sign-in for a person's agent, the half an AI client calls directly:
 * the metadata it discovers guardian's sign-in by (RFC 9728, RFC 8414) and the
 * token endpoint (RFC 6749 3.2).
 *
 * Claude and ChatGPT link with the agent's own client id and secret, pasted
 * into the client by its owner, after the owner approves the link on
 * guardian's approval page (`/oauth/authorize`, the console). The access token
 * handed back is the agent's own Keycloak token for those credentials, so
 * `/mcp` checks it like any bearer; the refresh token is guardian's, kept as a
 * hash by the API and ended when the owner unlinks. It is not rotated (the
 * client is confidential), so a refresh answers no new one.
 */
@Controller()
export class OAuthController {
  private readonly logger = new Logger(OAuthController.name);

  constructor(
    @Inject(mcpConfig.KEY)
    private readonly config: ConfigType<typeof mcpConfig>,
    private readonly auth: McpAuthService,
    private readonly api: GuardianApiClient,
  ) {}

  @Get(PROTECTED_RESOURCE_PATHS)
  protectedResource(): Record<string, unknown> {
    return {
      resource: `${this.config.publicUrl}/mcp`,
      authorization_servers: [this.config.publicUrl],
      bearer_methods_supported: ['header'],
      resource_name: 'Guardian',
      resource_documentation: `${this.config.publicUrl}/defence/agent`,
    };
  }

  @Get('/.well-known/oauth-authorization-server')
  authorizationServer(): Record<string, unknown> {
    const base = this.config.publicUrl;
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: [
        'client_secret_basic',
        'client_secret_post',
      ],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${base}/defence/agent`,
    };
  }

  @Post('/oauth/token')
  @Throttle(OAUTH_TOKEN_THROTTLE)
  async token(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const form = formOf(req);
    if ('error' in form) return refuse(res, 'invalid_request', form.error);
    const header = req.headers.authorization;
    const client = clientOf(header, form.fields);
    if ('error' in client) {
      // RFC 6749 5.2: a client that tried the header is told its scheme.
      return refuse(res, 'invalid_client', client.error, Boolean(header));
    }
    const fields = form.fields;

    // Authenticate the confidential client before checking grant_type or grant
    // fields so unauthenticated callers receive a uniform 401 invalid_client
    // rather than an error-driven oracle over the token validation chain.
    // Non-`guardian-sa-*` ids are rejected in memory without touching Keycloak.
    // Each upstream call is given `MCP_REQUEST_TIMEOUT_MS`; a slow one is not
    // cut shorter to fit Claude's wait, since the API would finish a
    // redemption it had started either way.
    let token: { accessToken: string; expiresIn: number };
    try {
      token = await this.auth.clientToken(client.id, client.secret, req.ip);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        return refuse(
          res,
          'invalid_client',
          'The client id and secret are not a linked agent’s.',
          client.basic,
        );
      }
      return this.unavailable(res, error);
    }

    const grant = fields.grant_type;
    if (grant !== 'authorization_code' && grant !== 'refresh_token') {
      return refuse(
        res,
        'unsupported_grant_type',
        'grant_type must be authorization_code or refresh_token.',
      );
    }
    const missing = (
      grant === 'authorization_code'
        ? ['code', 'code_verifier', 'redirect_uri']
        : ['refresh_token']
    ).find((k) => !fields[k]);
    if (missing) {
      return refuse(res, 'invalid_request', `${missing} is required.`);
    }

    let issued: Issued;
    try {
      issued =
        grant === 'authorization_code'
          ? await this.api.post<Issued>(
              '/agent/oauth/redeem',
              { accessToken: token.accessToken, sourceAddr: req.ip },
              {
                code: fields.code,
                code_verifier: fields.code_verifier,
                redirect_uri: fields.redirect_uri,
                ...(fields.resource !== undefined
                  ? { resource: fields.resource }
                  : {}),
              },
            )
          : await this.api.post<Issued>(
              '/agent/oauth/refresh',
              { accessToken: token.accessToken, sourceAddr: req.ip },
              {
                refresh_token: fields.refresh_token,
                ...(fields.resource !== undefined
                  ? { resource: fields.resource }
                  : {}),
              },
            );
    } catch (error) {
      if (error instanceof GuardianApiError && error.status < 500) {
        return this.refused(res, error, client.basic);
      }
      return this.unavailable(res, error);
    }

    res.status(HttpStatus.OK).json({
      access_token: token.accessToken,
      token_type: 'Bearer',
      expires_in: token.expiresIn,
      ...(issued.refreshToken ? { refresh_token: issued.refreshToken } : {}),
    });
  }

  /**
   * The API's refusal, by its OAuth name. `invalid_grant` makes a client drop
   * its grant and send its owner to link again, so it is said only when the
   * API said it; a throttled request is a moment's wait, not a dead link.
   */
  private refused(
    res: Response,
    error: GuardianApiError,
    basic: boolean,
  ): void {
    const said = errorOf(error.details);
    if (error.status === 401) {
      return refuse(res, 'invalid_client', error.message, basic);
    }
    if (error.status === 429) return this.unavailable(res, error);
    if (error.status === 403) {
      return refuse(res, 'unauthorized_client', error.message);
    }
    if (said === 'invalid_grant' || said === 'invalid_target') {
      return refuse(res, said, error.message);
    }
    return refuse(res, 'invalid_request', error.message);
  }

  private unavailable(res: Response, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.logger.warn(`OAuth token request failed upstream: ${detail}`);
    const status =
      error instanceof ServiceUnavailableException ||
      error instanceof GuardianApiError
        ? HttpStatus.SERVICE_UNAVAILABLE
        : HttpStatus.INTERNAL_SERVER_ERROR;
    if (
      status === HttpStatus.SERVICE_UNAVAILABLE &&
      error instanceof GuardianApiError &&
      error.retryAfter
    ) {
      const retryAfter = sanitizeRetryAfter(error.retryAfter);
      if (retryAfter !== null) {
        res.setHeader('Retry-After', retryAfter);
      }
    }
    res.status(status).json({
      error: 'temporarily_unavailable',
      error_description: 'Sign-in is unavailable for a moment: try again.',
    });
  }
}

/** The form's fields, each once: a repeated field is refused (RFC 6749 3.2). */
function formOf(
  req: Request,
): { fields: Record<string, string> } | { error: string } {
  const body = req.body as Record<string, unknown> | undefined;
  if (
    !req.is('application/x-www-form-urlencoded') ||
    !body ||
    typeof body !== 'object'
  ) {
    return { error: 'Send the request as application/x-www-form-urlencoded.' };
  }
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) {
    // Express's parser makes a repeated field an array, `a[b]` an object.
    if (typeof v !== 'string') return { error: 'Send each parameter once.' };
    fields[k] = v;
  }
  return { fields };
}

/**
 * The client's id and secret, by exactly one method: HTTP Basic
 * (`client_secret_basic`, form-urlencoded per RFC 6749 2.3.1) or the form
 * (`client_secret_post`).
 */
function clientOf(
  header: string | undefined,
  form: Record<string, string>,
): { id: string; secret: string; basic: boolean } | { error: string } {
  const split = splitAuthorization(header);
  const basic =
    split?.scheme === 'basic' && split.credential.length > 0
      ? split.credential
      : null;
  if (header && !basic) {
    return { error: 'Authenticate the client with Basic or in the form.' };
  }
  if (basic) {
    if (form.client_secret) {
      return { error: 'Authenticate the client one way, not two.' };
    }
    let id: string;
    let secret: string;
    try {
      ({ clientId: id, clientSecret: secret } = decodeBasic(basic, {
        formEncoded: true,
      }));
    } catch {
      return { error: 'Basic must carry client_id:client_secret.' };
    }
    if (form.client_id && form.client_id !== id) {
      return { error: 'client_id does not match the Basic credentials.' };
    }
    return { id, secret, basic: true };
  }
  if (!form.client_id || !form.client_secret) {
    return {
      error:
        'This client is confidential: send its client id and secret (Basic, or client_id and client_secret).',
    };
  }
  return { id: form.client_id, secret: form.client_secret, basic: false };
}

function errorOf(details: unknown): string | null {
  if (details && typeof details === 'object' && 'error' in details) {
    const e = (details as { error?: unknown }).error;
    return typeof e === 'string' ? e : null;
  }
  return null;
}

const RETRY_AFTER_SECONDS = /^\d{1,10}$/;
// RFC 9110 §5.6.7 HTTP-date (IMF-fixdate / obs-date): printable date tokens only, no CRLF/control chars.
const RETRY_AFTER_HTTP_DATE = /^[A-Za-z]{3,9},? +[0-9A-Za-z :-]{15,35}$/;

function sanitizeRetryAfter(value: string): string | null {
  const trimmed = value.trim();
  if (RETRY_AFTER_SECONDS.test(trimmed)) return trimmed;
  if (
    RETRY_AFTER_HTTP_DATE.test(trimmed) &&
    !Number.isNaN(Date.parse(trimmed))
  ) {
    return trimmed;
  }
  return null;
}

function refuse(
  res: Response,
  error: OAuthError,
  description: string,
  basic = false,
): void {
  if (error === 'invalid_client' && basic) {
    res.setHeader('WWW-Authenticate', BASIC_CHALLENGE);
  }
  res
    .status(
      error === 'invalid_client'
        ? HttpStatus.UNAUTHORIZED
        : HttpStatus.BAD_REQUEST,
    )
    .json({ error, error_description: description });
}
