import type { Page } from "@playwright/test"

import { agentNeeds, agentScopesAfter } from "@/lib/guardian/agent-link"
import type { AgentTask } from "@/lib/guardian/api-types"

import { asRole, expect, expectRefusal, productsOff, test } from "./fixtures"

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

/** Every request the page makes of the API's OAuth routes from now on. */
function askedOf(page: Page): string[] {
  const asked: string[] = []
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/guardian/agent/oauth/")) asked.push(r.url())
  })
  return asked
}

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

  test("never sends anyone to an unknown client or an unregistered address, nor repeats what the link chose", async ({
    page,
  }) => {
    expectRefusal(page, 400)
    await page.goto(ask({ client_id: "guardian-sa-nope-call-0800-000-000" }))
    await expect(page.getByRole("heading", { level: 1, name: "This client can’t be linked" })).toBeVisible()
    await expect(alertOf(page)).toContainText("Its client id or return address isn’t your agent’s")
    // The link's own words are never shown: whoever wrote it chose them.
    await expect(page.getByText("0800-000-000")).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)

    await page.goto(ask({ redirect_uri: "https://evil.example/cb" }))
    await expect(page.getByRole("heading", { level: 1, name: "This client can’t be linked" })).toBeVisible()
    await expect(page.getByText("evil.example")).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Return to the client" })).toHaveCount(0)
  })

  test("follows the return addresses Setup lists", async ({ page, baseURL }) => {
    const changed = await page.request.put("/api/guardian/agent/account/redirects", {
      headers: { origin: new URL(baseURL!).origin },
      data: {
        redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect", "https://client.example/callback"],
      },
    })
    expect(changed.ok()).toBe(true)
    await page.goto(ask({ redirect_uri: "https://client.example/callback" }))
    await expect(page.getByRole("heading", { level: 1, name: /^Link .+ to your agent\?$/ })).toBeVisible()
    await expect(page.getByText("https://client.example/callback")).toBeVisible()
  })

  test("refuses a request that names a parameter twice", async ({ page }) => {
    await page.goto(`${ask()}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}`)
    await expect(page.getByRole("heading", { level: 1, name: "This link request isn’t valid" })).toBeVisible()
    await expect(alertOf(page)).toContainText("redirect_uri")
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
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

    // An auditor has no agent of their own: the page says so, and asks the API nothing.
    const asked = askedOf(page)
    await asRole(page, "auditor")
    await page.goto(ask())
    await expect(page.getByRole("heading", { level: 1, name: "Your role can’t link an AI agent" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
    expect(asked).toEqual([])
  })

  test("with Protect off, a user links no agent: a user's agent lives in Protect (R2G-2)", async ({ page }) => {
    const asked = askedOf(page)
    await asRole(page, "user")
    await productsOff(page, "protect")
    await page.goto(ask())
    await expect(page.getByRole("heading", { level: 1, name: "Your role can’t link an AI agent" })).toBeVisible()
    await expect(alertOf(page)).toContainText("Your role has no AI agent of its own on this stack, so there is nothing to link.")
    await expect(alertOf(page)).not.toContainText("auditor")
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
    expect(asked).toEqual([])
  })

  test("a user links their own agent, bounded to their nodes (U2)", async ({ page, baseURL }) => {
    await asRole(page, "user")
    const on = await page.request.post("/api/guardian/agent/tasks/hunt/on", {
      headers: { origin: new URL(baseURL!).origin },
      data: {},
    })
    expect(on.ok()).toBe(true)
    const clientId: string = (await on.json()).account.clientId
    await page.goto(ask({ client_id: clientId }))
    await expect(page.getByRole("heading", { level: 1, name: "Link ChatGPT to your agent?" })).toBeVisible()
    await page.getByRole("button", { name: "Approve link" }).click()
    await page.waitForURL(back)
    expect(new URL(page.url()).searchParams.get("code")).toBeTruthy()
  })

  test("a manager of some realms links their own agent", async ({ page, baseURL }) => {
    await asRole(page, "scoped-manager")
    const on = await page.request.post("/api/guardian/agent/tasks/hunt/on", {
      headers: { origin: new URL(baseURL!).origin },
      data: {},
    })
    expect(on.ok()).toBe(true)
    const clientId: string = (await on.json()).account.clientId
    await page.goto(ask({ client_id: clientId }))
    await expect(page.getByRole("heading", { level: 1, name: "Link ChatGPT to your agent?" })).toBeVisible()
    await expect(page.getByText("agent-t.chen")).toBeVisible()
    await page.getByRole("button", { name: "Approve link" }).click()
    await page.waitForURL(back)
    expect(new URL(page.url()).searchParams.get("code")).toBeTruthy()
  })

  test("says a request with no client or return address is incomplete", async ({ page }) => {
    await page.goto("/oauth/authorize?response_type=code")
    await expect(page.getByRole("heading", { level: 1, name: "This link request is incomplete" })).toBeVisible()
  })

  test("says a request longer than the API takes is too long, not that its client is wrong", async ({ page }) => {
    const asked = askedOf(page)
    await page.goto(ask({ state: "x".repeat(2001) }))
    await expect(page.getByRole("heading", { level: 1, name: "This link request is too long" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
    expect(asked).toEqual([])
  })

  test("refuses non-agent client IDs and malformed return addresses before asking the API", async ({ page }) => {
    const asked = askedOf(page)
    const cases: Record<string, string>[] = [
      { client_id: "guardian-app" },
      { redirect_uri: "//evil.example/cb" },
      { redirect_uri: "http://evil.example/cb" },
      { redirect_uri: "https://claude.ai/api/mcp/auth_callback#frag" },
      { redirect_uri: "https://user:pass@claude.ai/api/mcp/auth_callback" },
    ]
    for (const over of cases) {
      await page.goto(ask(over))
      await expect(page.getByRole("heading", { level: 1, name: "This client can’t be linked" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Approve link" })).toHaveCount(0)
      await expect(page.getByText("evil.example")).toHaveCount(0)
    }
    expect(asked).toEqual([])
  })
})

test.describe("an agent's scopes as its tasks change", () => {
  // Words, not a screen: one project reads them.
  test.skip(({ isMobile }) => isMobile, "the same on every screen")

  test("a read an admin gave by hand stays beside a task's write, as the API keeps it", () => {
    const hunt = { tasks: ["hunt"] as AgentTask[], block: false }
    const both = { tasks: ["hunt", "quantum-safety"] as AgentTask[], block: false }
    const held = [...agentNeeds(hunt.tasks, false), "findings:read"]
    expect(agentScopesAfter(held, hunt, both)).toContain("findings:read")
    // Turning hunt off takes its write away; the admin's read stays.
    const after = agentScopesAfter(agentScopesAfter(held, hunt, both), both, {
      tasks: ["quantum-safety"],
      block: false,
    })
    expect(after).toContain("findings:read")
    expect(after).not.toContain("findings:write")
    // A read no admin gave is not kept beside the write that stands for it.
    expect(agentScopesAfter(agentNeeds(hunt.tasks, false), hunt, both)).not.toContain("inventory:read")
  })
})
