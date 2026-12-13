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
import type { Request, Response } from 'express';

import { McpAuthService } from '../auth/mcp-auth.service';
import { mcpConfig } from '../config/mcp.config';
import {
  GuardianApiClient,
  GuardianApiError,
} from '../guardian/guardian-api.client';

/** Where an AI client reads how to sign in (RFC 9728 3), for `/mcp` and bare. */
export const PROTECTED_RESOURCE_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
];

interface Issued {
  refreshToken: string;
  linkId: string;
}

type OAuthError =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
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
 * hash by the API, rotated at each use and ended when the owner unlinks.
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
      resource_documentation: `${this.config.publicUrl}/protect/agent`,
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
      service_documentation: `${base}/protect/agent`,
    };
  }

  @Post('/oauth/token')
  async token(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const form = formOf(req);
    if (!form) {
      return refuse(
        res,
        'invalid_request',
        'Send the request as application/x-www-form-urlencoded.',
      );
    }
    const client = clientOf(req.headers.authorization, form);
    if ('error' in client) return refuse(res, 'invalid_client', client.error);

    const grant = form.grant_type;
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
    ).find((k) => !form[k]);
    if (missing) {
      return refuse(res, 'invalid_request', `${missing} is required.`);
    }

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

    let issued: Issued;
    try {
      issued =
        grant === 'authorization_code'
          ? await this.api.post<Issued>(
              '/agent/oauth/redeem',
              { accessToken: token.accessToken, sourceAddr: req.ip },
              {
                code: form.code,
                code_verifier: form.code_verifier,
                redirect_uri: form.redirect_uri,
                ...(form.resource ? { resource: form.resource } : {}),
              },
            )
          : await this.api.post<Issued>(
              '/agent/oauth/refresh',
              { accessToken: token.accessToken, sourceAddr: req.ip },
              {
                refresh_token: form.refresh_token,
                ...(form.resource ? { resource: form.resource } : {}),
              },
            );
    } catch (error) {
      if (error instanceof GuardianApiError && error.status < 500) {
        const said = errorOf(error.details);
        if (error.status === 401) {
          return refuse(res, 'invalid_client', error.message, client.basic);
        }
        return refuse(
          res,
          said === 'invalid_target' ? 'invalid_target' : 'invalid_grant',
          error.message,
        );
      }
      return this.unavailable(res, error);
    }

    res.status(HttpStatus.OK).json({
      access_token: token.accessToken,
      token_type: 'Bearer',
      expires_in: token.expiresIn,
      refresh_token: issued.refreshToken,
    });
  }

  private unavailable(res: Response, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.logger.warn(`OAuth token request failed upstream: ${detail}`);
    const status =
      error instanceof ServiceUnavailableException ||
      error instanceof GuardianApiError
        ? HttpStatus.SERVICE_UNAVAILABLE
        : HttpStatus.INTERNAL_SERVER_ERROR;
    res.status(status).json({
      error: 'temporarily_unavailable',
      error_description: 'Sign-in is unavailable for a moment: try again.',
    });
  }
}

/** The form's fields, each once: a repeated field is refused (RFC 6749 3.2). */
function formOf(req: Request): Record<string, string> | null {
  if (!req.is('application/x-www-form-urlencoded')) return null;
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object') return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) {
    if (typeof v !== 'string') return null;
    out[k] = v;
  }
  return out;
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
  const basic = header?.trim().match(/^basic\s+(\S+)$/i);
  if (header && !basic) {
    return { error: 'Authenticate the client with Basic or in the form.' };
  }
  if (basic) {
    if (form.client_secret) {
      return { error: 'Authenticate the client one way, not two.' };
    }
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep <= 0) return { error: 'Basic must carry client_id:client_secret.' };
    let id: string;
    let secret: string;
    try {
      id = decodeURIComponent(decoded.slice(0, sep).replace(/\+/g, ' '));
      secret = decodeURIComponent(decoded.slice(sep + 1).replace(/\+/g, ' '));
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

function refuse(
  res: Response,
  error: OAuthError,
  description: string,
  basic = false,
): void {
  if (error === 'invalid_client' && basic) {
    res.setHeader('WWW-Authenticate', 'Basic realm="guardian"');
  }
  res
    .status(
      error === 'invalid_client'
        ? HttpStatus.UNAUTHORIZED
        : HttpStatus.BAD_REQUEST,
    )
    .json({ error, error_description: description });
}
