import type { Page } from "@playwright/test"

import { asRole, brokered, capabilitiesAs, expect, expectRefusal, freshAccount, isMobile, rail, tabBar, test } from "./fixtures"

/** The console's shell: the rail on a wide screen, the tab bar on a phone. */
const shell = (page: Page) => (isMobile(page) ? tabBar(page) : rail(page))

const welcome = (page: Page) => page.getByRole("heading", { level: 1, name: /connect your AI/i })

async function expectSentToWelcome(page: Page, from: string) {
  await page.goto(from)
  await expect(page).toHaveURL(/\/welcome$/)
  await expect(welcome(page)).toBeVisible()
  // The guardian's name is in: the fixture backend this browser answers from is made, so an answer lands in it.
  await expect(page.getByRole("banner")).toHaveText("Northern Command")
}

async function expectNotAsked(page: Page, from: string) {
  await page.goto(from)
  await expect(page.locator("main").first()).toBeVisible()
  await expect(page).not.toHaveURL(/\/welcome/)
  await expect(welcome(page)).toHaveCount(0)
}

test("a new admin is asked to connect their AI once, full screen, and Finish never asks again", async ({
  page,
  expectAccessible,
}) => {
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
  // A step of its own: none of the console around it.
  await expect(shell(page)).toHaveCount(0)
  const steps = page.getByRole("list", { name: "Account setup" })
  await expect(steps.getByRole("listitem")).toHaveText(["Password", "Two-factor", "Connect your AI"])
  // Nothing is made until an AI is chosen.
  await expect(page.getByRole("region", { name: /^Set up / })).toHaveCount(0)
  await expectAccessible()

  await page.getByRole("button", { name: /^Claude Code/ }).click()
  await expect(page.getByRole("button", { name: /^Claude Code/ })).toHaveAttribute("aria-pressed", "true")
  const setup = page.getByRole("region", { name: "Set up Claude Code" })
  await expect(setup).toBeVisible()
  // The agent's account is made with its secret, shown this once, and the client's setup names it.
  await expect(setup.getByRole("button", { name: "Copy the secret" })).toBeVisible()
  await expect(setup.getByText(/^gsec_\w+$/)).toBeVisible()
  await expect(setup.getByText(/claude mcp add/)).toBeVisible()
  // Another AI: the same account, its own setup.
  await page.getByRole("button", { name: /^ChatGPT/ }).click()
  await expect(page.getByRole("region", { name: "Set up ChatGPT" })).toBeVisible()
  await expectAccessible()

  await page.getByRole("button", { name: "Finish" }).click()
  await expect(page).toHaveURL(/\/overview$/)
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expectNotAsked(page, "/overview")
  // Asked for by its address, it is done: the console instead.
  await page.goto("/welcome")
  await expect(page).toHaveURL(/\/overview$/)
})

test("skipping is kept: the step never comes back, and Agent still has its steps", async ({ page, context }) => {
  await asRole(page, "manager")
  await freshAccount(page)
  await expectSentToWelcome(page, "/discover")
  const kept = page.waitForResponse((r) => r.url().endsWith("/api/guardian/auth/me/onboarding") && r.request().method() === "PUT")
  await page.getByRole("button", { name: "Skip for now" }).click()
  expect((await kept).ok()).toBe(true)
  await expect(page).toHaveURL(/\/overview$/)
  // Another tab of the same browser: the answer is the account's, not the page's.
  const other = await context.newPage()
  await expectNotAsked(other, "/network")
  await other.close()
  // Skipped made nothing: Intrusion Agent offers to turn the agent on, as it did before.
  await page.goto("/defence/agent")
  await expect(page.getByRole("button", { name: "Turn on the agent" }).first()).toBeVisible()
})

test("a user connects an agent bounded to their own nodes from the same step", async ({ page }) => {
  await asRole(page, "user")
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
  await page.getByRole("button", { name: /^Other MCP client/ }).click()
  await expect(page.getByRole("region", { name: "Set up Other MCP client" })).toBeVisible()
  await page.getByRole("button", { name: "Finish" }).click()
  await expect(page).toHaveURL(/\/overview$/)
  // The agent is theirs: Agent shows it made, and the step stays answered.
  await expectNotAsked(page, "/overview")
})

test("an auditor is never asked", async ({ page }) => {
  await asRole(page, "auditor")
  await freshAccount(page)
  await expectNotAsked(page, "/overview")
  await page.goto("/welcome")
  await expect(page).not.toHaveURL(/\/welcome/)
})

test("an outside auditor is never asked", async ({ page }) => {
  await asRole(page, "external-auditor")
  await freshAccount(page)
  await page.goto("/welcome")
  await expect(page).not.toHaveURL(/\/welcome/)
  await expect(welcome(page)).toHaveCount(0)
})

test("with network disabled on credential, a user can still be prompted for onboarding", async ({ page }) => {
  await asRole(page, "user")
  await capabilitiesAs(page, { protect: false })
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
})

test("an account that already answered is never asked (control)", async ({ page }) => {
  await expectNotAsked(page, "/overview")
  await page.goto("/welcome")
  await expect(page).not.toHaveURL(/\/welcome/)
})

test("once an AI is chosen the agent is made and the answer kept: no Skip, and closing the tab asks nothing again (U12)", async ({
  page,
  context,
}) => {
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
  // The answer is kept by its own request after the agent is made: the other tab looks once it has landed.
  const kept = page.waitForResponse((r) => r.url().endsWith("/api/guardian/auth/me/onboarding") && r.request().method() === "PUT")
  await page.getByRole("button", { name: /^Claude Code/ }).click()
  await expect(page.getByRole("region", { name: "Set up Claude Code" }).getByRole("button", { name: "Copy the secret" })).toBeVisible()
  expect((await kept).ok()).toBe(true)
  // Skipping now would say no agent was made, when one was.
  await expect(page.getByRole("button", { name: "Skip for now" })).toHaveCount(0)
  const other = await context.newPage()
  await expectNotAsked(other, "/overview")
  await other.close()
})

test("Skip for now never traps: if the answer can't be kept, the console opens all the same (U12)", async ({ page }) => {
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
  expectRefusal(page, 503)
  await page.route("**/api/guardian/auth/me/onboarding", (route) =>
    route.fulfill({ status: 503, json: { message: "The API is not reachable." } })
  )
  await page.getByRole("button", { name: "Skip for now" }).click()
  await expect(page).toHaveURL(/\/overview$/)
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible()
  await expectNotAsked(page, "/discover")
})

test("one account's answer that couldn't be kept hides the step from no one else on the browser (R2G-1)", async ({
  page,
  baseURL,
}) => {
  await freshAccount(page)
  // Left by someone else who signed in here before, and out again.
  await page.context().addCookies([{ name: "guardian_onboarding_later", value: "someone-else", url: baseURL! }])
  await expectSentToWelcome(page, "/overview")
})

test("on a brokered stack the person signed in at their own provider: the steps say so (U12)", async ({ page }) => {
  await brokered(page)
  await freshAccount(page)
  await expectSentToWelcome(page, "/overview")
  await expect(page.getByRole("list", { name: "Account setup" }).getByRole("listitem")).toHaveText(["Signed in", "Connect your AI"])
})
