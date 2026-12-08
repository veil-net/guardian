import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { mcpConfig } from '../config/mcp.config';

export interface RequestContext {
  accessToken: string;
  sourceAddr?: string;
}

export class GuardianApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'GuardianApiError';
  }
}

export type QueryParams = Record<
  string,
  string | number | boolean | undefined | null
>;

/**
 * Typed HTTP client from the MCP server to the internal Guardian API
 * (`http://api:3001`). Every call forwards the caller's service-account Bearer
 * JWT and client IP (`X-Forwarded-For`), so the API's RolesGuard,
 * RealmAccessService, and audit records enforce and attribute every action.
 */
@Injectable()
export class GuardianApiClient {
  constructor(
    @Inject(mcpConfig.KEY)
    private readonly config: ConfigType<typeof mcpConfig>,
  ) {}

  async checkReady(): Promise<boolean> {
    try {
      const response = await fetch(
        `${this.config.apiInternalUrl}/health/ready`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(3_000),
        },
      );
      return response.ok;
    } catch {
      return false;
    }
  }

  get<T = unknown>(
    path: string,
    ctx: RequestContext,
    query?: QueryParams,
  ): Promise<T> {
    return this.request<T>('GET', path, ctx, { query });
  }

  post<T = unknown>(
    path: string,
    ctx: RequestContext,
    body?: unknown,
    query?: QueryParams,
  ): Promise<T> {
    return this.request<T>('POST', path, ctx, { body, query });
  }

  patch<T = unknown>(
    path: string,
    ctx: RequestContext,
    body?: unknown,
  ): Promise<T> {
    return this.request<T>('PATCH', path, ctx, { body });
  }

  put<T = unknown>(
    path: string,
    ctx: RequestContext,
    body?: unknown,
  ): Promise<T> {
    return this.request<T>('PUT', path, ctx, { body });
  }

  delete<T = unknown>(
    path: string,
    ctx: RequestContext,
    body?: unknown,
  ): Promise<T> {
    return this.request<T>('DELETE', path, ctx, { body });
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    ctx: RequestContext,
    options: { body?: unknown; query?: QueryParams } = {},
  ): Promise<T> {
    const url = new URL(
      path.startsWith('/') ? path : `/${path}`,
      `${this.config.apiInternalUrl}/`,
    );
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: 'application/json',
    };
    if (ctx.sourceAddr) {
      headers['X-Forwarded-For'] = ctx.sourceAddr;
    }

    let payload: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new GuardianApiError(503, `Guardian API unreachable: ${detail}`);
    }

    if (response.status === 204) {
      return { ok: true } as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();
    let parsed: unknown = text;
    if (contentType.includes('application/json') && text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const message = extractErrorMessage(parsed, response.status);
      throw new GuardianApiError(response.status, message, parsed);
    }

    return parsed as T;
  }
}

function extractErrorMessage(body: unknown, status: number): string {
  if (typeof body === 'object' && body !== null && 'message' in body) {
    const msg = (body as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.length > 0) return msg;
    if (Array.isArray(msg) && msg.length > 0) {
      return msg.map(String).join('; ');
    }
  }
  if (typeof body === 'string' && body.trim().length > 0) {
    return body.trim().slice(0, 300);
  }
  return `Guardian API returned HTTP ${status}`;
}
