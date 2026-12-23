import { readFileSync } from "node:fs"

/**
 * The BFF's configuration, from the environment compose passes the app.
 *
 * With no `API_INTERNAL_URL` the console runs on fixture data instead — the
 * offline UI suite and `pnpm dev` on a laptop with no stack behind it.
 */
export interface LiveConfig {
  /** `GUARDIAN_APP_URL`: where a browser reaches this console. Keycloak's redirect URIs are built from it. */
  appUrl: string
  /** `GUARDIAN_API_URL`: where a node reaches the API, as every manifest's renewalUrl says. Shown, never called. */
  apiUrl: string
  /** `API_INTERNAL_URL`: the API inside the stack, where this server sends every request. */
  apiInternalUrl: string
  /** The Keycloak realm as the browser sees it: the authorize and logout endpoints. */
  issuer: string
  /** The same Keycloak realm as this server reaches it, for the token endpoint. */
  internalIssuer: string
  clientId: string
  clientSecret: string
  keycloakPublicUrl: string
  profile: string
  identityMode: "standalone" | "brokered"
  /**
   * `GUARDIAN_LOGIN_BANNER`: on when Keycloak's sign-in pages show the
   * profile's system-use notice (AC-8) and ask consent to it first. setup.sh
   * derives it from the setting the realm's notice is rendered from, so the
   * two cannot disagree; anything but `on` is off.
   */
  loginBanner: boolean
  otlpEndpoint: string
  bindAddr: string
  tls: "internal" | "own" | "acme"
  nodeBase: string
  ingress: "direct" | "cloudflare"
  /** `GUARDIAN_PROTECT`, `GUARDIAN_AUDIT` and `GUARDIAN_DATA`: each on unless `off`. They hide screens; the API never reads them. */
  products: { protect: boolean; audit: boolean; data: boolean }
}

function secret(name: string): string | undefined {
  const file = process.env[`${name}_FILE`]
  if (file) return readFileSync(file, "utf8").trim()
  return process.env[name]?.trim() || undefined
}

const trimSlash = (s: string) => s.replace(/\/+$/, "")

/**
 * Decided by the environment the server runs with, so a Server Component must
 * `await connection()` before asking -- otherwise `next build`, which runs with
 * no API_INTERNAL_URL, prerenders the fixture answer into the page for good.
 */
export function dataMode(): "live" | "fixtures" {
  return process.env.API_INTERNAL_URL ? "live" : "fixtures"
}

let cached: LiveConfig | undefined

export function liveConfig(): LiveConfig {
  if (cached) return cached
  const required = (name: string) => {
    const v = process.env[name]?.trim()
    if (!v) throw new Error(`${name} is required when API_INTERNAL_URL is set.`)
    return trimSlash(v)
  }
  const issuer = required("OIDC_ISSUER_URL")
  const clientSecret = secret("OIDC_CLIENT_SECRET")
  if (!clientSecret) throw new Error("OIDC_CLIENT_SECRET or OIDC_CLIENT_SECRET_FILE is required.")
  const mode = process.env.GUARDIAN_MODE === "brokered" ? "brokered" : "standalone"
  const tls = process.env.GUARDIAN_TLS?.trim()
  cached = {
    appUrl: required("GUARDIAN_APP_URL"),
    apiUrl: trimSlash(process.env.GUARDIAN_API_URL?.trim() ?? ""),
    apiInternalUrl: required("API_INTERNAL_URL"),
    issuer,
    internalIssuer: trimSlash(process.env.OIDC_INTERNAL_ISSUER_URL?.trim() || issuer),
    clientId: process.env.OIDC_CLIENT_ID?.trim() || "guardian-app",
    clientSecret,
    keycloakPublicUrl: trimSlash(process.env.KEYCLOAK_PUBLIC_URL?.trim() || issuer.replace(/\/realms\/.*$/, "")),
    profile: process.env.GUARDIAN_PROFILE?.trim() || "us-dod",
    identityMode: mode,
    loginBanner: process.env.GUARDIAN_LOGIN_BANNER?.trim() === "on",
    otlpEndpoint: process.env.GUARDIAN_OTLP_ENDPOINT?.trim() ?? "",
    bindAddr: process.env.GUARDIAN_BIND_ADDR?.trim() || "0.0.0.0",
    tls: tls === "own" || tls === "acme" ? tls : "internal",
    nodeBase: process.env.NODE_BASE?.trim() || "node:26-trixie-slim",
    ingress: process.env.GUARDIAN_INGRESS?.trim() === "cloudflare" ? "cloudflare" : "direct",
    products: {
      protect: process.env.GUARDIAN_PROTECT?.trim() !== "off",
      audit: process.env.GUARDIAN_AUDIT?.trim() !== "off",
      data: process.env.GUARDIAN_DATA?.trim() !== "off",
    },
  }
  return cached
}
