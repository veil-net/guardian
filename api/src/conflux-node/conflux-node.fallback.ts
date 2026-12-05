import type {
  FallbackCarriers,
  FallbackTls,
  NodeFallback,
} from '../database/schema';

export const FALLBACK_CARRIERS: readonly FallbackCarriers[] = [
  'none',
  'tls',
  'https',
  'both',
];

export const FALLBACK_TLS: readonly FallbackTls[] = ['self-signed', 'acme'];

/**
 * Default stream-fallback listener settings for a newly commissioned genesis
 * node: both TLS and HTTPS on TCP 443 with a self-signed certificate at
 * `/anchor`.
 */
export const DEFAULT_GENESIS_FALLBACK: NodeFallback = {
  carriers: 'both',
  listenPort: 443,
  tls: 'self-signed',
  path: '/anchor',
};

/**
 * Backfill value for pre-existing genesis rows migrated from before stream
 * fallback existed: disabled until an operator turns it on and restarts the
 * genesis node.
 */
export const DISABLED_GENESIS_FALLBACK: NodeFallback = {
  carriers: 'none',
  listenPort: 443,
  tls: 'self-signed',
  path: '/anchor',
};

/** Same AnchorID pattern as `conflux-node.manifest.ts`, case-insensitive in peer URIs. */
const PEER_ANCHOR_ID = /^anchor[a-z2-7]{51}[aq]$/i;

/**
 * Extracts the host portion from a validated genesis `publicAddr` (`host:port`).
 * `dialPort` forbids IPv6 literals and colons in the host, so the last `:` is
 * always the port separator.
 */
export function dialHost(publicAddr: string): string | null {
  const match = /^([^\s:,@]+):(\d{1,5})$/.exec(publicAddr);
  if (!match) return null;
  const port = Number(match[2]);
  return port >= 1 && port <= 65_535 ? match[1] : null;
}

/**
 * Validates an ACME domain name, matching conflux's `ValidateFallbackDomain`
 * and anchor's `fallback.ValidateDomain`.
 */
export function isValidFallbackDomain(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  if (/[ \t\r\n/:*@?]/.test(domain)) return false;
  // Reject IPv4 and IPv6 literals (ACME requires a DNS name).
  if (/^\d+(?:\.\d+)*$/.test(domain) || domain.includes(':')) return false;

  const labels = domain.split('.');
  if (labels.length < 2) return false;

  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith('-') ||
      label.endsWith('-') ||
      !/^[A-Za-z0-9-]+$/.test(label)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates an HTTPS stream-fallback path, matching conflux's
 * `ValidateFallbackPath`: starts with `/`, never bare `/`, no control chars,
 * whitespace, `?`, `#`, `,`, or `%`.
 */
export function isValidFallbackPath(path: string): boolean {
  if (!path || path === '/' || !path.startsWith('/') || path.length > 255) {
    return false;
  }
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (
      code <= 0x20 ||
      code >= 0x7f ||
      path[i] === '?' ||
      path[i] === '#' ||
      path[i] === ',' ||
      path[i] === '%'
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Whether conflux accepts a stream-fallback peer entry, matching
 * `conflux/internal/config/spec.go` `ValidateFallbackPeer`:
 * `<AnchorID>@tls://host:port` or `<AnchorID>@https://host[:port][/path]`.
 *
 * One invalid entry causes conflux to reject the renewed list as a whole, so
 * any upstream entry failing this is dropped rather than passed on.
 */
export function isFallbackPeer(entry: string): boolean {
  if (!entry || entry.includes(',')) {
    return false;
  }
  for (let i = 0; i < entry.length; i++) {
    const code = entry.charCodeAt(i);
    if (code <= 0x20 || code >= 0x7f) return false;
  }

  const at = entry.indexOf('@');
  if (at <= 0 || !PEER_ANCHOR_ID.test(entry.slice(0, at))) {
    return false;
  }

  const rest = entry.slice(at + 1);
  if (rest.includes('?') || rest.includes('#') || rest.includes('@')) {
    return false;
  }

  const schemeMatch = /^(tls|https):\/\//i.exec(rest);
  if (!schemeMatch) return false;
  const scheme = schemeMatch[1].toLowerCase();

  const afterScheme = rest.slice(schemeMatch[0].length);
  const slash = afterScheme.indexOf('/');
  const authority = slash >= 0 ? afterScheme.slice(0, slash) : afterScheme;
  const path = slash >= 0 ? afterScheme.slice(slash) : '';

  if (!authority) return false;

  let host: string;
  let portStr: string | undefined;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close <= 1) return false;
    host = authority.slice(1, close);
    if (!host.includes(':') || !/^[0-9a-fA-F:.]+$/.test(host)) return false;
    const tail = authority.slice(close + 1);
    if (tail === '') {
      portStr = undefined;
    } else if (tail.startsWith(':')) {
      portStr = tail.slice(1);
    } else {
      return false;
    }
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) {
      // Unbracketed IPv6 or double colon is invalid.
      if (authority.indexOf(':', colon + 1) >= 0) return false;
      host = authority.slice(0, colon);
      portStr = authority.slice(colon + 1);
    } else {
      host = authority;
      portStr = undefined;
    }
    if (!host || /[%[\]\\]/.test(host)) return false;
  }

  if (portStr !== undefined) {
    // Anchor's validatePort rejects leading zeros (strconv.Itoa(n) == port).
    if (!/^[1-9]\d{0,4}$/.test(portStr)) return false;
    const port = Number(portStr);
    if (port < 1 || port > 65_535) return false;
  }

  if (scheme === 'tls') {
    return path === '' && portStr !== undefined;
  }

  // https://
  if (path !== '' && path !== '/' && !isValidFallbackPath(path)) {
    return false;
  }
  return true;
}

/**
 * Normalises and validates a genesis node's stream-fallback settings, or
 * returns an error string when invalid.
 */
export function normalizeNodeFallback(input: {
  carriers: FallbackCarriers;
  listenPort?: number;
  tls?: FallbackTls;
  domain?: string;
  path?: string;
}): { value: NodeFallback } | { error: string } {
  const carriers = input.carriers;
  if (!FALLBACK_CARRIERS.includes(carriers)) {
    return {
      error: `fallback.carriers must be one of ${FALLBACK_CARRIERS.join(', ')}`,
    };
  }

  const listenPort = input.listenPort ?? DEFAULT_GENESIS_FALLBACK.listenPort;
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65_535) {
    return { error: 'fallback.listenPort must be an integer from 1 to 65535' };
  }

  const tls = input.tls ?? DEFAULT_GENESIS_FALLBACK.tls;
  if (!FALLBACK_TLS.includes(tls)) {
    return { error: `fallback.tls must be one of ${FALLBACK_TLS.join(', ')}` };
  }

  const rawDomain = input.domain?.trim() || undefined;
  const path = (input.path ?? DEFAULT_GENESIS_FALLBACK.path).trim();
  if (!isValidFallbackPath(path)) {
    return {
      error:
        'fallback.path must start with "/", not be "/", and contain no whitespace, "?", "#", "," or "%"',
    };
  }

  if (tls === 'self-signed' && rawDomain) {
    return {
      error: 'fallback.domain is only valid when fallback.tls is "acme"',
    };
  }

  if (rawDomain && !isValidFallbackDomain(rawDomain)) {
    return {
      error: `fallback.domain "${rawDomain}" must be a fully qualified DNS name`,
    };
  }

  if (carriers !== 'none' && tls === 'acme') {
    if (!rawDomain) {
      return {
        error: 'fallback.domain is required when fallback.tls is "acme"',
      };
    }
    if (listenPort !== 443) {
      return {
        error:
          'fallback.listenPort must be 443 when fallback.tls is "acme" (TLS-ALPN-01)',
      };
    }
  }

  const value: NodeFallback = {
    carriers,
    listenPort,
    tls,
    ...(rawDomain ? { domain: rawDomain } : {}),
    path,
  };
  return { value };
}

/**
 * Derives the advertised `fallbackPeers` entries for an active genesis node.
 * Returns empty when fallback is disabled or the node has no valid public host.
 */
export function deriveFallbackPeers(node: {
  anchorId: string;
  publicAddr: string | null;
  fallback: NodeFallback | null;
}): string[] {
  const fb = node.fallback;
  if (!fb || fb.carriers === 'none' || !node.publicAddr) return [];

  const host =
    fb.tls === 'acme' && fb.domain ? fb.domain : dialHost(node.publicAddr);
  if (!host) return [];

  const peers: string[] = [];
  if (fb.carriers === 'tls' || fb.carriers === 'both') {
    peers.push(`${node.anchorId}@tls://${host}:${fb.listenPort}`);
  }
  if (fb.carriers === 'https' || fb.carriers === 'both') {
    const portSuffix = fb.listenPort === 443 ? '' : `:${fb.listenPort}`;
    peers.push(`${node.anchorId}@https://${host}${portSuffix}${fb.path}`);
  }

  return peers.filter(isFallbackPeer);
}

/** Deep equality for two `NodeFallback` objects (so no-op PATCHes record nothing). */
export function sameNodeFallback(
  a: NodeFallback | null | undefined,
  b: NodeFallback | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.carriers === b.carriers &&
    a.listenPort === b.listenPort &&
    a.tls === b.tls &&
    (a.domain ?? undefined) === (b.domain ?? undefined) &&
    a.path === b.path
  );
}
