import {
  Controller,
  Delete,
  ForbiddenException,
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
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ConfigType } from '@nestjs/config';
import type { Request, Response } from 'express';
import { mcpConfig } from '../config/mcp.config';
import {
  BASIC_CHALLENGE,
  McpAuthService,
  PROTECTED_RESOURCE_METADATA,
  splitAuthorization,
} from '../auth/mcp-auth.service';
import { GuardianApiError } from '../guardian/guardian-api.client';
import { McpServerFactory } from './mcp.factory';

/**
 * The challenges a 401 carries: Bearer pointing at the protected resource's
 * metadata, which is how Claude and ChatGPT find guardian's sign-in (RFC 9728
 * 5.1), and Basic for a client sending its id and secret directly. A bearer
 * token that was sent and refused is named `invalid_token` (RFC 6750 3.1).
 */
export function wwwAuthenticate(
  publicUrl: string,
  refusedBearer = false,
): string[] {
  const error = refusedBearer ? ' error="invalid_token",' : '';
  return [
    `Bearer realm="guardian",${error} resource_metadata="${publicUrl}${PROTECTED_RESOURCE_METADATA}"`,
    BASIC_CHALLENGE,
  ];
}

/** A bearer credential was sent, as the sign-in check reads the header, so a refusal is the token's. */
function sentBearer(header: string | undefined): boolean {
  const split = splitAuthorization(header);
  return split?.scheme === 'bearer' && split.credential !== '';
}

/**
 * Stateless MCP Streamable HTTP endpoint at `/mcp`.
 *
 * Every request is authenticated against Keycloak / Guardian API (`/auth/me`)
 * before a scoped per-request `McpServer` is wired to the transport. No MCP
 * session state is kept in memory across requests, so disabling a service
 * account or narrowing its scopes takes effect immediately on the next call.
 */
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly auth: McpAuthService,
    private readonly factory: McpServerFactory,
    @Inject(mcpConfig.KEY)
    private readonly config: ConfigType<typeof mcpConfig>,
  ) {}

  @Post()
  async handlePost(@Req() req: Request, @Res() res: Response): Promise<void> {
    const caller = await this.authenticateOrRespond(req, res);
    if (!caller) return;

    const { server } = this.factory.createForCaller(caller);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    let closed = false;
    const closeOnce = () => {
      if (closed) return;
      closed = true;
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    };

    res.once('close', closeOnce);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      closeOnce();
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`MCP request failed for ${caller.clientId}: ${detail}`);
      if (!res.headersSent) {
        res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  }

  @Get()
  async handleGet(@Req() req: Request, @Res() res: Response): Promise<void> {
    const caller = await this.authenticateOrRespond(req, res);
    if (!caller) return;

    res.setHeader('Allow', 'POST');
    res.status(HttpStatus.METHOD_NOT_ALLOWED).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message:
          'Stateless MCP server does not support GET SSE streams; use POST /mcp',
      },
      id: null,
    });
  }

  @Delete()
  async handleDelete(@Req() req: Request, @Res() res: Response): Promise<void> {
    const caller = await this.authenticateOrRespond(req, res);
    if (!caller) return;

    res.setHeader('Allow', 'POST');
    res.status(HttpStatus.METHOD_NOT_ALLOWED).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Stateless MCP server maintains no sessions to terminate',
      },
      id: null,
    });
  }

  private async authenticateOrRespond(req: Request, res: Response) {
    try {
      return await this.auth.authenticate(req.headers.authorization, req.ip);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        res.setHeader(
          'WWW-Authenticate',
          wwwAuthenticate(
            this.config.publicUrl,
            sentBearer(req.headers.authorization),
          ),
        );
        res.status(HttpStatus.UNAUTHORIZED).json({
          error: 'unauthorized',
          message: error.message,
        });
        return null;
      }
      if (error instanceof ForbiddenException) {
        res.status(HttpStatus.FORBIDDEN).json({
          error: 'forbidden',
          message: error.message,
        });
        return null;
      }
      if (
        error instanceof ServiceUnavailableException ||
        (error instanceof GuardianApiError && error.status >= 500)
      ) {
        const status = error instanceof GuardianApiError ? error.status : 503;
        this.logger.warn(
          `Upstream service unavailable during MCP auth (${status}): ${error.message}`,
        );
        res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
          error: 'service_unavailable',
          message: 'Authentication service unavailable',
        });
        return null;
      }
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error(`Unexpected MCP authentication error: ${detail}`);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: 'internal_error',
        message: 'Authentication error',
      });
      return null;
    }
  }
}
