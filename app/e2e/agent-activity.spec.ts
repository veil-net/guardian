import type { Page } from "@playwright/test"

import { expect, test } from "./fixtures"

/**
 * Manage's record of an agent's links, worded by what each row is: the owner's
 * answer at the approval page (approved or refused), the link a redemption
 * made under the agent's own account, and a redemption refused, with why.
 */

const lines = (page: Page) => page.locator("main tbody tr, main ol[aria-label=Activity] > li").filter({ visible: true })
const line = (page: Page, text: string | RegExp) => lines(page).filter({ hasText: text })

const row = (n: number, change: Record<string, unknown>) => ({
  id: `5e0c1a2b-0000-4000-8000-${String(n).padStart(12, "0")}`,
  at: `2026-09-23T05:0${n}:00Z`,
  actor: "r.okafor",
  serviceAccountId: "5a6e7c1d-0000-4000-8000-00000000a9e1",
  clientId: "guardian-sa-agt03e4f",
  name: "agent-r.okafor",
  action: "linked",
  outcome: "done",
  detail: null,
  error: null,
  sourceAddr: "10.20.0.5",
  ...change,
})

test("an agent's links are recorded as what each was: approved, refused, made, or a redemption refused", async ({
  page,
}) => {
  await page.route("**/api/guardian/service-accounts/events*", (route) =>
    route.fulfill({
      json: {
        items: [
          row(4, {
            actor: "service-account-guardian-sa-agt03e4f",
            outcome: "failed",
            detail: { client: "Claude", redirectUri: "https://claude.ai/api/mcp/auth_callback" },
            error: "The code was already used.",
            sourceAddr: "203.0.113.9",
          }),
          row(3, {
            actor: "service-account-guardian-sa-agt03e4f",
            detail: { client: "Claude", redirectUri: "https://claude.ai/api/mcp/auth_callback", linkId: "a1" },
            sourceAddr: "203.0.113.9",
          }),
          row(2, {
            outcome: "failed",
            detail: {
              client: "ChatGPT",
              redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
              approved: false,
            },
            error: "r.okafor refused to link ChatGPT.",
          }),
          row(1, {
            detail: { client: "Claude", redirectUri: "https://claude.ai/api/mcp/auth_callback", approved: true },
          }),
        ],
        next: null,
      },
    })
  )
  await page.goto("/manage/activity?record=service-accounts")
  await expect(line(page, "Approved linking an AI client to agent-r.okafor")).toContainText(": Claude")
  await expect(line(page, "Refused linking an AI client to agent-r.okafor")).toContainText(": ChatGPT")
  // The link made and the redemption refused, both under the agent's own account: worded as a link, the refusal with why.
  await expect(line(page, "Linked an AI client to agent-r.okafor")).toHaveCount(2)
  await expect(line(page, "The code was already used.")).toContainText("Linked an AI client to agent-r.okafor")
})
