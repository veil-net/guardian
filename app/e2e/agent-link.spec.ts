import type { Page } from "@playwright/test"

import { asRole, expect, expectRefusal, test } from "./fixtures"

/** An AI client's authorization request for the fixture agent, as ChatGPT would send it. */
const ask = (over: Record<string, string> = {}) =>
  `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: "guardian-sa-agt03e4f",
    redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: "https://guardian.example.gov/mcp",
    state: "opaque-state",
    ...over,
  })}`

/** The page's own alert, not Next's route announcer. */
const alertOf = (page: Page) => page.getByRole("alert").filter({ hasText: /./ })

const back = (url: URL) => url.href.startsWith("https://chatgpt.com/")

test.describe("linking an AI client to a person's agent", () => {
  test.beforeEach(async ({ page }) => {
    // The client's return address is not this console's: answer it here.
    await page.route("https://chatgpt.com/**", (r) => r.fulfill({ status: 200, body: "ChatGPT" }))
  })

  test("asks the agent's owner, beside the globe, and sends the code back with the state and the issuer", async ({
    page,
    expectAccessible,
  }) => {
    await page.goto(ask())
    await expect(page.getByRole("heading", { level: 1, name: "Link ChatGPT to your agent?" })).toBeVisible()
    await expect(page.getByText("signed in as")).toContainText("r.okafor")
    await expect(page.getByText("agent-r.okafor")).toBeVisible()
    await expect(page.getByText("https://chatgpt.com/connector_platform_oauth_redirect")).toBeVisible()
    await expect(page.getByText(/^Block or unblock nodes/)).toBeVisible()
    await expectAccessible()

    await page.getByRole("button", { name: "Approve link" }).click()
    await page.waitForURL(back)
    const url = new URL(page.url())
    expect(url.searchParams.get("code")).toBeTruthy()
    expect(url.searchParams.get("state")).toBe("opaque-state")
    expect(url.searchParams.get("iss")).toBe("https://guardian.example.gov")
  })

  test("sends access_denied back when the owner says no", async ({ page }) => {
    await page.goto(ask())
    await page.getByRole("button", { name: "Deny" }).click()
    await page.waitForURL(back)
    const url = new URL(page.url())
    expect(url.searchParams.get("error")).toBe("access_denied")
    expect(url.searchParams.has("code")).toBe(false)
  })

  test("never sends anyone to an unknown client or an unregistered address", async ({ page }) => {
    expectRefusal(page, 400)
    await page.goto(ask({ client_id: "guardian-sa-nope" }))
    await expect(page.getByRole("heading", { level: 1, name: "This client can’t be linked" })).toBeVisible()
    await expect(alertOf(page)).toContainText("not a linked agent's client id")
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)

    await page.goto(ask({ redirect_uri: "https://evil.example/cb" }))
    await expect(alertOf(page)).toContainText("not a return address of this agent")
    await expect(page.getByRole("link", { name: "Return to the client" })).toHaveCount(0)
  })

  test("says what is wrong with a malformed request, then lets the client hear it", async ({ page }) => {
    await page.goto(ask({ code_challenge_method: "plain" }))
    await expect(alertOf(page)).toContainText("PKCE is required")
    await page.getByRole("link", { name: "Return to the client" }).click()
    await page.waitForURL(back)
    expect(new URL(page.url()).searchParams.get("error")).toBe("invalid_request")
  })

  test("refuses anyone but the agent's owner, and a role that may not link an agent", async ({ page }) => {
    expectRefusal(page, 403)
    await asRole(page, "scoped-manager")
    await page.goto(ask())
    await expect(page.getByRole("heading", { level: 1, name: "Only the agent’s owner can link it" })).toBeVisible()
    await expect(alertOf(page)).toContainText("r.okafor's")

    await asRole(page, "auditor")
    await page.goto(ask())
    await expect(page.getByRole("heading", { level: 1, name: "Only the agent’s owner can link it" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
  })

  test("says a request with no client or return address is incomplete", async ({ page }) => {
    await page.goto("/oauth/authorize?response_type=code")
    await expect(page.getByRole("heading", { level: 1, name: "This link request is incomplete" })).toBeVisible()
  })
})
