import { createHash } from "node:crypto"

import { liveConfig } from "./config"
import type { Tokens } from "./session"

/**
 * The authorization-code + PKCE flow against the Keycloak realm, as a
 * confidential client. Endpoints are Keycloak's fixed paths rather than
 * discovered: discovery answers with the public hostname, which inside the
 * stack is not where the token endpoint is reachable.
 */
const endpoint = (base: string, name: "auth" | "token" | "logout") => `${base}/protocol/openid-connect/${name}`

export const redirectUri = () => `${liveConfig().appUrl}/api/auth/callback/keycloak`

export const challengeFor = (verifier: string) => createHash("sha256").update(verifier).digest("base64url")

export function authorizeUrl(state: string, verifier: string, nonce: string) {
  const c = liveConfig()
  const url = new URL(endpoint(c.issuer, "auth"))
  url.search = new URLSearchParams({
    client_id: c.clientId,
    response_type: "code",
    scope: "openid",
    redirect_uri: redirectUri(),
    state,
    nonce,
    code_challenge: challengeFor(verifier),
    code_challenge_method: "S256",
  }).toString()
  return url.toString()
}

export function endSessionUrl(idToken: string | undefined) {
  const c = liveConfig()
  const url = new URL(endpoint(c.issuer, "logout"))
  url.search = new URLSearchParams({
    client_id: c.clientId,
    post_logout_redirect_uri: `${c.appUrl}/login`,
    ...(idToken ? { id_token_hint: idToken } : {}),
  }).toString()
  return url.toString()
}

/**
 * Keycloak answered the token request and said no: a code already used, a
 * refresh token revoked, an account disabled or reset. Only this ends a
 * session. Anything else -- Keycloak restarting, unreachable, answering 5xx --
 * is an outage, and the session waits it out.
 */
export class TokenRefused extends Error {}

interface TokenResponse {
  access_token: string
  expires_in: number
  refresh_token: string
  refresh_expires_in: number
  id_token?: string
}

async function tokenRequest(params: Record<string, string>): Promise<Tokens> {
  const c = liveConfig()
  const res = await fetch(endpoint(c.internalIssuer, "token"), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString("base64")}`,
    },
    body: new URLSearchParams(params),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string }
    const reason = `Keycloak refused the token request: ${body.error_description ?? body.error ?? res.status}`
    throw res.status === 400 || res.status === 401 ? new TokenRefused(reason) : new Error(reason)
  }
  const t = (await res.json()) as TokenResponse
  const now = Date.now()
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    idToken: t.id_token ?? "",
    accessExpiresAt: now + t.expires_in * 1000,
    // Keycloak reports 0 for an offline token; treat that as the access token's life.
    refreshExpiresAt: now + (t.refresh_expires_in || t.expires_in) * 1000,
  }
}

export const exchangeCode = (code: string, verifier: string) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), code_verifier: verifier })

export async function refreshTokens(previous: Tokens): Promise<Tokens> {
  const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: previous.refreshToken })
  // Keycloak omits the ID token on refresh; keep the one logout will need.
  return { ...next, idToken: next.idToken || previous.idToken }
}

interface IdClaims {
  iss?: string
  aud?: string | string[]
  azp?: string
  exp?: number
  nonce?: string
}

/**
 * Checks the ID token that came back with the code, and throws with the reason
 * when it does not belong to this sign-in.
 *
 * It arrived straight from Keycloak's token endpoint over TLS, to this
 * confidential client, so OpenID Connect Core 3.1.3.7 lets that stand in for
 * checking its signature. The claims are still checked -- and the nonce is what
 * ties the token to the sign-in this browser started, rather than one replayed
 * into it.
 */
export function verifyIdToken(idToken: string, nonce: string) {
  const c = liveConfig()
  const payload = idToken.split(".")[1]
  if (!payload) throw new Error("Keycloak sent no ID token.")
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as IdClaims
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== c.issuer) throw new Error("The ID token names another issuer.")
  if (!audience.includes(c.clientId)) throw new Error("The ID token was issued to another client.")
  if (audience.length > 1 && claims.azp !== c.clientId) throw new Error("The ID token was issued to another client.")
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || claims.exp * 1000 < Date.now()) {
    throw new Error("The ID token has expired.")
  }
  if (!claims.nonce || claims.nonce !== nonce) {
    throw new Error("The sign-in that came back is not the one this browser started. Try again.")
  }
}
