import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIPv4, isIPv6 } from 'node:net';

import { parseIpv6Groups } from '../realm-control/realm-control.dto';

/** Default outbound HTTP timeout for optional IdP and SIEM calls (10s). */
export const IDP_HTTP_TIMEOUT_MS = 10_000;

/** Default maximum response body size (2 MiB) for outbound IdP/JWKS/SIEM calls. */
export const IDP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Allowlisted Microsoft Graph API hostnames (global and sovereign clouds). */
export const MICROSOFT_GRAPH_HOSTS: ReadonlyMap<string, string> = new Map([
  ['graph.microsoft.com', 'https://login.microsoftonline.com'],
  ['graph.microsoft.us', 'https://login.microsoftonline.us'],
  ['dod-graph.microsoft.us', 'https://login.microsoftonline.us'],
  ['microsoftgraph.chinacloudapi.cn', 'https://login.chinacloudapi.cn'],
]);

/** Validates and normalizes an allowlisted Microsoft Graph base URL (origin only). */
export function normalizeGraphBaseUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.hash || parsed.search) {
    return null;
  }
  if (parsed.port && parsed.port !== '443') return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!MICROSOFT_GRAPH_HOSTS.has(host)) return null;
  return `https://${host}`;
}

/** Returns the exact Microsoft login token endpoint for an allowlisted Graph base URL, or null. */
export function tokenHostForGraph(graphBase: string): string | null {
  const normalized = normalizeGraphBaseUrl(graphBase);
  if (!normalized) return null;
  const host = new URL(normalized).hostname.toLowerCase().replace(/\.+$/, '');
  return MICROSOFT_GRAPH_HOSTS.get(host) ?? null;
}

/**
 * Checks whether an IPv4 address belongs to a loopback, RFC1918 private,
 * link-local (including cloud metadata 169.254.169.254), CGNAT, multicast,
 * benchmarking, or unspecified block.
 */
function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n)))
    return true;
  const [a, b, c, d] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function embeddedIpv4Private(hi: number, lo: number): boolean {
  const ip = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  return isPrivateOrReservedIpv4(ip);
}

/**
 * Checks whether an IPv6 literal is loopback, unspecified, link-local, unique
 * local (`fc00::/7`), multicast, NAT64, IPv4-compatible, 6to4-private, or an
 * IPv4-mapped private address.
 */
function isPrivateOrReservedIpv6(raw: string): boolean {
  const groups = parseIpv6Groups(raw.replace(/^\[|\]$/g, ''));
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  // Unspecified :: or loopback ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    // IPv4-compatible ::/96
    return embeddedIpv4Private(g6, g7);
  }
  // IPv4-mapped ::ffff:0:0/96
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0xffff
  ) {
    return embeddedIpv4Private(g6, g7);
  }
  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765)
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0xffff &&
    g5 === 0
  ) {
    return embeddedIpv4Private(g6, g7);
  }
  // Teredo 2001::/32
  if (g0 === 0x2001 && g1 === 0) return true;
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 1) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return embeddedIpv4Private(g6, g7);
    }
  }
  // 6to4 2002::/16 embedding an IPv4 address in g1:g2
  if (g0 === 0x2002 && embeddedIpv4Private(g1, g2)) return true;
  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // Unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;
  return false;
}

/** Returns true if the resolved IP literal is private, loopback, link-local, or reserved. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '');
  if (isIPv4(bare)) return isPrivateOrReservedIpv4(bare);
  if (isIPv6(bare)) return isPrivateOrReservedIpv6(bare);
  return true;
}

/**
 * Validates an outbound HTTPS URL for optional IdP, JWKS, Graph, or SIEM
 * endpoints. Refuses plaintext HTTP, embedded credentials, fragments, control
 * characters, localhost (including trailing-dot `localhost.`), and
 * private/link-local/metadata/NAT64/6to4/mapped IP literals.
 */
export function validateHttpsEndpointUrl(
  raw: string,
  label: string,
  maxLen = 512,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return `${label} must not be empty.`;
  if (trimmed.length > maxLen) {
    return `${label} must be at most ${maxLen} characters.`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return `${label} must not contain control characters.`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return `${label} must be a valid HTTPS URL.`;
  }
  if (parsed.protocol !== 'https:') {
    return `${label} must use https://.`;
  }
  if (parsed.username || parsed.password) {
    return `${label} must not contain embedded credentials.`;
  }
  if (parsed.hash) {
    return `${label} must not contain a URL fragment.`;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    return `${label} must not point to localhost.`;
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIPv4(bare) && isPrivateOrReservedIpv4(bare)) {
    return `${label} must not point to a private, loopback, or link-local IPv4 address.`;
  }
  if (isIPv6(bare) && isPrivateOrReservedIpv6(bare)) {
    return `${label} must not point to a private, loopback, or link-local IPv6 address.`;
  }
  return null;
}

export interface SafeHttpResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/**
 * Resolves the hostname once, verifies every returned address is public (never
 * private/loopback/link-local/metadata), and returns a pinned address/family
 * pair so DNS rebinding cannot redirect the subsequent TLS connection.
 */
async function resolvePinnedPublicAddress(
  hostname: string,
): Promise<{ address: string; family: 4 | 6 }> {
  const bare = hostname
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^\[|\]$/g, '');
  if (isIPv4(bare)) {
    if (isPrivateOrReservedIpv4(bare)) {
      throw new Error('Outbound IPv4 address is private or reserved.');
    }
    return { address: bare, family: 4 };
  }
  if (isIPv6(bare)) {
    if (isPrivateOrReservedIpv6(bare)) {
      throw new Error('Outbound IPv6 address is private or reserved.');
    }
    return { address: bare, family: 6 };
  }
  const results = await lookup(bare, { all: true, verbatim: true });
  if (results.length === 0) {
    throw new Error('Outbound hostname did not resolve.');
  }
  for (const r of results) {
    if (isPrivateOrReservedIp(r.address)) {
      throw new Error(
        'Outbound hostname resolved to a private or reserved address.',
      );
    }
  }
  const chosen = results[0];
  return {
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

/**
 * Performs an outbound HTTPS request pinned to a verified public IP with
 * strict timeout, response-size cap, and redirects refused (preventing
 * DNS-rebinding and redirect-based SSRF).
 */
export async function safeHttpsFetch(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxUrlLen?: number;
    maxResponseBytes?: number;
  } = {},
): Promise<SafeHttpResponse> {
  const maxUrlLen = init.maxUrlLen ?? 512;
  const err = validateHttpsEndpointUrl(url, 'Outbound URL', maxUrlLen);
  if (err) throw new Error(err);

  const parsed = new URL(url.trim());
  const timeoutMs = init.timeoutMs ?? IDP_HTTP_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  let dnsTimer: NodeJS.Timeout | undefined;
  let pinned: { address: string; family: 4 | 6 };
  try {
    pinned = await Promise.race([
      resolvePinnedPublicAddress(parsed.hostname),
      new Promise<never>((_, reject) => {
        dnsTimer = setTimeout(() => {
          reject(
            new Error(`Outbound HTTPS request timed out after ${timeoutMs}ms.`),
          );
        }, timeoutMs);
        dnsTimer.unref();
      }),
    ]);
  } finally {
    if (dnsTimer) clearTimeout(dnsTimer);
  }

  const remaining = Math.max(1, deadline - Date.now());
  const maxBytes = init.maxResponseBytes ?? IDP_MAX_RESPONSE_BYTES;
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined && !headers['content-length']) {
    headers['content-length'] = String(Buffer.byteLength(init.body, 'utf8'));
  }

  const rawServername = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const isIpHost = isIPv4(rawServername) || isIPv6(rawServername);

  return new Promise<SafeHttpResponse>((resolve, reject) => {
    const signal = AbortSignal.timeout(remaining);
    let settled = false;
    let req: ReturnType<typeof httpsRequest> | undefined = undefined;
    const finishResolve = (value: SafeHttpResponse) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const onAbort = () => {
      const timeoutErr = new Error(
        `Outbound HTTPS request timed out after ${timeoutMs}ms.`,
      );
      req?.destroy(timeoutErr);
      finishReject(timeoutErr);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    req = httpsRequest(
      {
        protocol: 'https:',
        hostname: rawServername,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        agent: false,
        signal,
        ...(isIpHost ? {} : { servername: rawServername }),
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          finishReject(
            new Error(`Outbound HTTPS redirect refused (HTTP ${status}).`),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > maxBytes) {
            res.destroy();
            finishReject(
              new Error(`Outbound response exceeded ${maxBytes} byte limit.`),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const textBody = Buffer.concat(chunks).toString('utf8');
          finishResolve({
            ok: status >= 200 && status < 300,
            status,
            text: () => Promise.resolve(textBody),
            json: () => Promise.resolve(JSON.parse(textBody) as unknown),
          });
        });
        res.on('error', finishReject);
      },
    );

    req.on('error', finishReject);
    if (init.body !== undefined) {
      req.write(init.body);
    }
    req.end();
  });
}

/** Truncates and strips CR/LF from external error text before DB/log storage. */
export function scrubExternalError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, 300)
  );
}
