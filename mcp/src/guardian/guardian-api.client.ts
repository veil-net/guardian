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

/** Default upper bound for bounded text object transfers over MCP (256 KiB). */
export const MAX_TEXT_BYTES = 262_144;

const STREAMING_HINT =
  'Use the Guardian streaming HTTP endpoint (PUT/GET .../data/s3/sessions/:sessionId/buckets/:bucket/object) or the Console for larger or binary objects.';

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

  /**
   * Streams a raw text response enforcing a strict byte ceiling (`maxBytes`)
   * and valid UTF-8 without NUL bytes. Refuses larger or binary objects with a
   * clear error pointing to the streaming HTTP/Console endpoint.
   */
  async getText(
    path: string,
    ctx: RequestContext,
    options: { query?: QueryParams; maxBytes?: number } = {},
  ): Promise<{ text: string; contentType: string; bytes: number }> {
    const maxBytes = options.maxBytes ?? MAX_TEXT_BYTES;
    const url = this.buildUrl(path, options.query);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: '*/*',
    };
    if (ctx.sourceAddr) {
      headers['X-Forwarded-For'] = ctx.sourceAddr;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new GuardianApiError(503, `Guardian API unreachable: ${detail}`);
    }

    const contentType =
      response.headers.get('content-type') ?? 'application/octet-stream';
    if (!response.ok) {
      const errText = await readBoundedText(response, 64 * 1024).catch(
        () => '',
      );
      let parsed: unknown = errText;
      if (contentType.includes('application/json') && errText.length > 0) {
        try {
          parsed = JSON.parse(errText);
        } catch {
          parsed = errText;
        }
      }
      throw new GuardianApiError(
        response.status,
        extractErrorMessage(parsed, response.status),
        parsed,
        response.headers.get('retry-after') ?? undefined,
      );
    }

    const buf = await readBoundedBuffer(response, maxBytes, STREAMING_HINT);
    if (buf.includes(0)) {
      throw new GuardianApiError(
        415,
        `Object appears to be binary (contains NUL bytes). ${STREAMING_HINT}`,
      );
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw new GuardianApiError(
        415,
        `Object is not valid UTF-8 text. ${STREAMING_HINT}`,
      );
    }
    return { text, contentType, bytes: buf.byteLength };
  }

  /**
   * Sends a raw UTF-8 text `PUT` body enforcing a strict byte ceiling
   * (`maxBytes`) and parsing the JSON response.
   */
  async putText<T = unknown>(
    path: string,
    ctx: RequestContext,
    body: string,
    options: {
      query?: QueryParams;
      contentType?: string;
      maxBytes?: number;
    } = {},
  ): Promise<T> {
    const maxBytes = options.maxBytes ?? MAX_TEXT_BYTES;
    const payload = Buffer.from(body, 'utf8');
    if (payload.byteLength > maxBytes) {
      throw new GuardianApiError(
        413,
        `Payload is ${payload.byteLength} bytes, exceeding the ${maxBytes}-byte (256 KiB) MCP limit. ${STREAMING_HINT}`,
      );
    }
    const url = this.buildUrl(path, options.query);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${ctx.accessToken}`,
      Accept: 'application/json',
      'Content-Type': options.contentType ?? 'text/plain; charset=utf-8',
      'Content-Length': String(payload.byteLength),
    };
    if (ctx.sourceAddr) {
      headers['X-Forwarded-For'] = ctx.sourceAddr;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'PUT',
        headers,
        body: payload,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new GuardianApiError(503, `Guardian API unreachable: ${detail}`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const text = await readBoundedText(response, MAX_RESPONSE_BYTES);
    let parsed: unknown = text;
    if (contentType.includes('application/json') && text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      throw new GuardianApiError(
        response.status,
        extractErrorMessage(parsed, response.status),
        parsed,
        response.headers.get('retry-after') ?? undefined,
      );
    }
    return parsed as T;
  }

  private buildUrl(path: string, query?: QueryParams): URL {
    const baseUrl = new URL(`${this.config.apiInternalUrl}/`);
    const normalized = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(normalized, baseUrl);
    if (url.origin !== baseUrl.origin) {
      throw new GuardianApiError(
        400,
        'Refusing Guardian API request outside the configured internal origin',
      );
    }
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    ctx: RequestContext,
    options: { body?: unknown; query?: QueryParams } = {},
  ): Promise<T> {
    const url = this.buildUrl(path, options.query);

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
  const buf = await readBoundedBuffer(response, maxBytes);
  return buf.toString('utf8');
}

export async function readBoundedBuffer(
  response: Response,
  maxBytes: number,
  overflowHint?: string,
): Promise<Buffer> {
  const hint = overflowHint ? ` ${overflowHint}` : '';
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new GuardianApiError(
      overflowHint ? 413 : 502,
      `Upstream response exceeded ${maxBytes} bytes.${hint}`,
    );
  }
  if (!response.body) {
    const text = await response.text();
    const buf = Buffer.from(text, 'utf8');
    if (buf.byteLength > maxBytes) {
      throw new GuardianApiError(
        overflowHint ? 413 : 502,
        `Upstream response exceeded ${maxBytes} bytes.${hint}`,
      );
    }
    return buf;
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
            overflowHint ? 413 : 502,
            `Upstream response exceeded ${maxBytes} bytes.${hint}`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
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
