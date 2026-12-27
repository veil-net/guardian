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
    readonly retryAfter?: string,
  ) {
    super(message);
    this.name = 'GuardianApiError';
  }
}

/** Upper bound on any single Guardian API response read into MCP memory (10 MiB). */
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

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
          redirect: 'error',
          signal: AbortSignal.timeout(3_000),
        },
      );
      await response.body?.cancel();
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
    const baseUrl = new URL(`${this.config.apiInternalUrl}/`);
    const normalized = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(normalized, baseUrl);
    if (url.origin !== baseUrl.origin) {
      throw new GuardianApiError(
        400,
        'Refusing Guardian API request outside the configured internal origin',
      );
    }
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
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new GuardianApiError(503, `Guardian API unreachable: ${detail}`);
    }

    if (response.status === 204) {
      await response.body?.cancel();
      return { ok: true } as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    let text: string;
    try {
      text = await readBoundedText(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      if (error instanceof GuardianApiError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new GuardianApiError(
        503,
        `Guardian API response interrupted: ${detail}`,
      );
    }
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
      const retryAfter = response.headers.get('retry-after') ?? undefined;
      throw new GuardianApiError(response.status, message, parsed, retryAfter);
    }

    return parsed as T;
  }
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new GuardianApiError(
      502,
      `Upstream response exceeded ${maxBytes} bytes`,
    );
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new GuardianApiError(
        502,
        `Upstream response exceeded ${maxBytes} bytes`,
      );
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new GuardianApiError(
            502,
            `Upstream response exceeded ${maxBytes} bytes`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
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
