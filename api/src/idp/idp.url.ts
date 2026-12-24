import { isIPv4, isIPv6 } from 'node:net';

/** Default outbound HTTP timeout for optional IdP and SIEM calls (10s). */
export const IDP_HTTP_TIMEOUT_MS = 10_000;

/**
 * Checks whether an IPv4 address belongs to a loopback, RFC1918 private,
 * link-local (including cloud metadata 169.254.169.254), CGNAT, multicast, or
 * unspecified block.
 */
function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n)))
    return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

/**
 * Checks whether an IPv6 literal is loopback, unspecified, link-local, unique
 * local (`fc00::/7`), multicast, or an IPv4-mapped private address.
 */
function isPrivateOrReservedIpv6(raw: string): boolean {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip === '::' || ip === '::1') return true;
  if (
    ip.startsWith('fe8') ||
    ip.startsWith('fe9') ||
    ip.startsWith('fea') ||
    ip.startsWith('feb')
  ) {
    return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) {
    return true;
  }
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (isIPv4(tail)) return isPrivateOrReservedIpv4(tail);
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const mapped = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(mapped);
      }
    }
    return true;
  }
  return false;
}

/**
 * Validates an outbound HTTPS URL for optional IdP, JWKS, Graph, or SIEM
 * endpoints. Refuses plaintext HTTP, embedded credentials, fragments, control
 * characters, localhost, and private/link-local/metadata IP literals to reduce
 * SSRF exposure.
 */
export function validateHttpsEndpointUrl(
  raw: string,
  label: string,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return `${label} must not be empty.`;
  if (trimmed.length > 512) return `${label} must be at most 512 characters.`;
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
  const host = parsed.hostname.toLowerCase();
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

/**
 * Performs an outbound HTTPS request with a strict timeout and redirects
 * disabled (preventing redirect-based SSRF).
 */
export async function safeHttpsFetch(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const err = validateHttpsEndpointUrl(url, 'Outbound URL');
  if (err) throw new Error(err);
  const { timeoutMs = IDP_HTTP_TIMEOUT_MS, ...rest } = init;
  return fetch(url, {
    ...rest,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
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
