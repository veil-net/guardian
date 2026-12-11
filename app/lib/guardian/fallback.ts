import type { FallbackCarriers, FallbackTls, NodeFallback } from "./types"

export const DEFAULT_GENESIS_FALLBACK: NodeFallback = {
  carriers: "both",
  listenPort: 443,
  tls: "self-signed",
  path: "/anchor",
}

export const CARRIER_LABEL: Record<FallbackCarriers, string> = {
  both: "Both TLS & HTTPS",
  tls: "TLS only",
  https: "HTTPS only",
  none: "Disabled",
}

export const TLS_LABEL: Record<FallbackTls, string> = {
  "self-signed": "Self-signed",
  acme: "ACME (Let's Encrypt)",
}

export function isValidFallbackDomain(domain: string): boolean {
  if (!domain || domain.length > 253) return false
  if (/[ \t\r\n/:*@?]/.test(domain)) return false
  if (/^\d+(?:\.\d+)*$/.test(domain) || domain.includes(":")) return false
  const labels = domain.split(".")
  if (labels.length < 2) return false
  return labels.every(
    (l) => l.length > 0 && l.length <= 63 && !l.startsWith("-") && !l.endsWith("-") && /^[A-Za-z0-9-]+$/.test(l)
  )
}

export function isValidFallbackPath(path: string): boolean {
  if (!path || path === "/" || !path.startsWith("/") || path.length > 255) return false
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f || path[i] === "?" || path[i] === "#" || path[i] === "," || path[i] === "%") {
      return false
    }
  }
  return true
}

export function fallbackProblem(fb: {
  carriers: FallbackCarriers
  listenPort: string | number
  tls: FallbackTls
  domain: string
  path: string
}): { field: string; message: string } | null {
  if (fb.carriers === "none") return null
  const port = typeof fb.listenPort === "number" ? fb.listenPort : Number(fb.listenPort)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return { field: "c-fb-port", message: "Enter a TCP port from 1 to 65535." }
  }
  const domain = fb.domain.trim()
  if (fb.tls === "acme") {
    if (!domain) return { field: "c-fb-domain", message: "Enter the DNS name Let's Encrypt should certify." }
    if (!isValidFallbackDomain(domain)) return { field: "c-fb-domain", message: "Enter a fully qualified DNS name (not an IP address)." }
    if (port !== 443) return { field: "c-fb-port", message: "ACME TLS-ALPN-01 requires TCP port 443." }
  }
  if ((fb.carriers === "https" || fb.carriers === "both") && !isValidFallbackPath(fb.path.trim())) {
    return { field: "c-fb-path", message: 'Enter a subpath starting with "/" (not bare "/", ASCII only, no spaces, ?, #, , or %).' }
  }
  return null
}

/**
 * Full API-equivalent validation (used by the fixture backend so it matches
 * `normalizeNodeFallback` on every field unconditionally).
 */
export function strictFallbackProblem(fb: NodeFallback): string | null {
  if (!Number.isInteger(fb.listenPort) || fb.listenPort < 1 || fb.listenPort > 65_535) {
    return "fallback.listenPort must be an integer from 1 to 65535"
  }
  if (!isValidFallbackPath(fb.path.trim())) {
    return 'fallback.path must start with "/", not be "/", and use printable ASCII without "?", "#", "," or "%"'
  }
  const domain = fb.domain?.trim() || ""
  if (fb.tls === "self-signed" && domain) {
    return 'fallback.domain is only valid when fallback.tls is "acme"'
  }
  if (domain && !isValidFallbackDomain(domain)) {
    return `fallback.domain "${domain}" must be a fully qualified DNS name`
  }
  if (fb.carriers !== "none" && fb.tls === "acme") {
    if (!domain) return 'fallback.domain is required when fallback.tls is "acme"'
    if (fb.listenPort !== 443) return 'fallback.listenPort must be 443 when fallback.tls is "acme" (TLS-ALPN-01)'
  }
  return null
}

/**
 * Converts form state into a clean API `NodeFallback` payload so hidden fields
 * (when `carriers === "none"` or `"tls"`, or `tls === "self-signed"`) never
 * leak stale or invalid values to the server.
 */
export function toFallbackPayload(fb: {
  carriers: FallbackCarriers
  listenPort: string | number
  tls: FallbackTls
  domain: string
  path: string
}): NodeFallback {
  if (fb.carriers === "none") {
    return { ...DEFAULT_GENESIS_FALLBACK, carriers: "none" }
  }
  const rawPath = fb.path.trim()
  const path =
    fb.carriers === "tls"
      ? isValidFallbackPath(rawPath)
        ? rawPath
        : DEFAULT_GENESIS_FALLBACK.path
      : rawPath || DEFAULT_GENESIS_FALLBACK.path
  const domain = fb.tls === "acme" ? fb.domain.trim() : ""
  return {
    carriers: fb.carriers,
    listenPort: Number(fb.listenPort) || DEFAULT_GENESIS_FALLBACK.listenPort,
    tls: fb.tls,
    ...(domain ? { domain } : {}),
    path,
  }
}

/** One-line summary of a genesis node's stream-fallback settings. */
export function describeFallback(fb: NodeFallback | null | undefined): string {
  if (!fb || fb.carriers === "none") return "Disabled"
  const carriers = fb.carriers === "both" ? "TLS + HTTPS" : fb.carriers.toUpperCase()
  const tls = fb.tls === "acme" && fb.domain ? `ACME (${fb.domain})` : "self-signed"
  const path = fb.carriers === "https" || fb.carriers === "both" ? ` · ${fb.path}` : ""
  return `${carriers} on :${fb.listenPort} · ${tls}${path}`
}

/** Preview of the fallback peer URLs advertised for a genesis node. */
export function previewFallbackEndpoints(
  publicAddr: string | null,
  fb: NodeFallback | null | undefined
): string[] {
  if (!fb || fb.carriers === "none") return []
  const pubHost = publicAddr ? publicAddr.trim().replace(/:\d+$/, "") : ""
  const host = fb.tls === "acme" && fb.domain?.trim() ? fb.domain.trim() : pubHost || "<host>"
  const port = fb.listenPort || 443
  const path = fb.path?.trim() || "/anchor"
  const out: string[] = []
  if (fb.carriers === "tls" || fb.carriers === "both") {
    out.push(`tls://${host}:${port}`)
  }
  if (fb.carriers === "https" || fb.carriers === "both") {
    out.push(`https://${host}${port === 443 ? "" : `:${port}`}${path}`)
  }
  return out
}
