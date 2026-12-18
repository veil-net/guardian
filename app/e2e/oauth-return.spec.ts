import { expect, test } from "@playwright/test"

import {
  authorizeQuery,
  authorizeRequest,
  isPlausibleAuthorizeRequest,
  isValidRedirectUri,
  repeatedParams,
  signInHref,
} from "@/lib/guardian/agent-link"
import { returnPath } from "@/lib/server/session"

// Words, not a screen: one project reads them.
test.skip(({ isMobile }) => isMobile, "the same on every screen")

/**
 * Where a sign-in may land besides the dashboard: only the approval page an
 * AI client sent the person to, never another host or page, and holding no
 * more of the request than the API takes (`returnPath`).
 */
const request =
  "/oauth/authorize?response_type=code&client_id=guardian-sa-agt03e4f" +
  "&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fconnector_platform_oauth_redirect" +
  "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=s1"

test("an AI client's request comes back to the approval page as it was", () => {
  expect(returnPath(request)).toBe(request)
})

test("anywhere else, or an implausible /oauth/authorize request, is the dashboard", () => {
  for (const next of [
    null,
    "",
    "/overview",
    "/oauth/authorize",
    "/oauth/authorize?client_id=guardian-app&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb",
    "/oauth/authorize?client_id=guardian-sa-&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb",
    "/oauth/authorize?client_id=guardian-sa-agt03e4f&redirect_uri=http%3A%2F%2Fevil.example%2Fcb",
    `${request}&state=dup`,
    "//evil.example/oauth/authorize?a=b",
    "/oauth/authorizex?client_id=x",
    "/oauth/authorize/../overview",
    "/oauth/authorize\\@evil.example",
    "https://evil.example/oauth/authorize?client_id=x",
  ])
    expect(returnPath(next), String(next)).toBeUndefined()
})

test("only the parameters the API takes are kept, each within its limit", () => {
  expect(returnPath(`${request}&note=${"x".repeat(3000)}`)).toBe(request)
  expect(returnPath(`/oauth/authorize?client_id=${"x".repeat(256)}`)).toBeUndefined()
  expect(returnPath(`${request}&state=${"y".repeat(2000)}`)).toBeUndefined()
})

test("one parameter over the API's limit is too long, though the whole would fit", () => {
  const short = new URLSearchParams({ client_id: "c", redirect_uri: "https://claude.ai/api/mcp/auth_callback" })
  expect(authorizeQuery(short)).toBe(short.toString())
  for (const [k, limit] of [
    ["state", 2000],
    ["client_id", 255],
    ["code_challenge", 256],
  ] as const) {
    expect(authorizeQuery(new URLSearchParams({ [k]: "x".repeat(limit) }))).not.toBeNull()
    expect(authorizeQuery(new URLSearchParams({ [k]: "x".repeat(limit + 1) }))).toBeNull()
  }
})

test("a failed sign-in's link goes back to the approval page, and nowhere else", () => {
  expect(signInHref(request)).toBe(`/api/auth/login?next=${encodeURIComponent(request)}`)
  for (const next of [
    null,
    "/overview",
    "/oauth/authorize",
    "/oauth/authorizex?client_id=x",
    "/oauth/authorize?client_id=guardian-app&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb",
    `/oauth/authorize?state=${"x".repeat(2001)}`,
  ])
    expect(signInHref(next), String(next)).toBe("/api/auth/login")
})

test("a repeated parameter is refused, not chosen", () => {
  const params = { client_id: "c", redirect_uri: "https://claude.ai/api/mcp/auth_callback", state: ["a", "b"] }
  expect(repeatedParams(params)).toEqual(["state"])
  expect(repeatedParams({ client_id: "c", other: ["a", "b"] })).toEqual([])
  expect(authorizeRequest({ client_id: "c" })).toBeNull()
})

test("pre-auth syntax checks accept Guardian agents with https or loopback redirects and reject malformed URIs", () => {
  expect(isValidRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true)
  expect(isValidRedirectUri("http://localhost:8765/callback")).toBe(true)
  expect(isValidRedirectUri("http://127.0.0.1:4321/cb")).toBe(true)
  expect(isValidRedirectUri("http://[::1]:4321/cb")).toBe(true)
  for (const bad of [
    "//evil.example/cb",
    "http://evil.example/cb",
    "javascript:alert(1)",
    "https://claude.ai/cb#frag",
    "https://user:pass@claude.ai/cb",
    "not-a-url",
  ]) {
    expect(isValidRedirectUri(bad), bad).toBe(false)
  }
  expect(
    isPlausibleAuthorizeRequest({
      response_type: "code",
      client_id: "guardian-sa-agt03e4f",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    })
  ).toBe(true)
  expect(
    isPlausibleAuthorizeRequest({
      response_type: "code",
      client_id: "guardian-app",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    })
  ).toBe(false)
  expect(
    isPlausibleAuthorizeRequest({
      response_type: "code",
      client_id: "guardian-sa-",
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    })
  ).toBe(false)
})
