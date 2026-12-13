import { expect, test } from "@playwright/test"

import { authorizeRequest, repeatedParams } from "@/lib/guardian/agent-link"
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
  expect(returnPath("/oauth/authorize")).toBe("/oauth/authorize")
})

test("anywhere else is the dashboard", () => {
  for (const next of [
    null,
    "",
    "/overview",
    "//evil.example/oauth/authorize?a=b",
    "/oauth/authorizex?client_id=x",
    "/oauth/authorize/../overview",
    "/oauth/authorize\\@evil.example",
    "https://evil.example/oauth/authorize?client_id=x",
  ])
    expect(returnPath(next)).toBeUndefined()
})

test("only the parameters the API takes are kept, each within its limit", () => {
  expect(returnPath(`${request}&note=${"x".repeat(3000)}`)).toBe(request)
  expect(returnPath(`/oauth/authorize?client_id=${"x".repeat(256)}`)).toBeUndefined()
  expect(returnPath(`${request}&state=${"y".repeat(2000)}`)).toBeUndefined()
})

test("a repeated parameter is refused, not chosen", () => {
  const params = { client_id: "c", redirect_uri: "https://claude.ai/api/mcp/auth_callback", state: ["a", "b"] }
  expect(repeatedParams(params)).toEqual(["state"])
  expect(repeatedParams({ client_id: "c", other: ["a", "b"] })).toEqual([])
  expect(authorizeRequest({ client_id: "c" })).toBeNull()
})
