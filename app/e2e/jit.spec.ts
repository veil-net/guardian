import { asRole, dialog, expect, test, toast } from "./fixtures"

test("admin sees self-approval blocked on own request and can approve, extend, and revoke peer grants @desktop", async ({
  page,
}) => {
  await page.goto("/protect/jit")
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()

  // Seeded r.okafor pending request must have self-approval blocked
  const ownRow = page.getByRole("row", { name: /r\.okafor/ })
  await expect(ownRow).toContainText("Self-approval blocked")
  await expect(ownRow.getByRole("button", { name: "Approve" })).toBeDisabled()

  // Peer request by m.hale can be approved
  const peerRow = page.getByRole("row", { name: /m\.hale/ })
  await peerRow.getByRole("button", { name: "Approve" }).click()
  await expect(toast(page, "Temporary access approved")).toBeVisible()

  // Switch to Active tab, extend and revoke
  await page.getByRole("tab", { name: /Active/ }).click()
  const activeRow = page.getByRole("row", { name: /Deploy TLS cert update/ })
  await activeRow.getByRole("button", { name: "Extend +30m" }).click()
  await expect(toast(page, "Extended by 30 minutes")).toBeVisible()

  await activeRow.getByRole("button", { name: "Revoke now" }).click()
  const confirm = dialog(page, "Revoke temporary access")
  await confirm.getByLabel("Reason (optional)").fill("Completed early")
  await confirm.getByRole("button", { name: "Revoke now" }).click()
  await expect(toast(page, /Access revoked \(\d+ active flow\(s\) terminated\)/)).toBeVisible()
})

test("user sees self-service request button and auditor is read-only @desktop", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/protect/jit")
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Request temporary access" })).toBeVisible()

  await asRole(page, "auditor")
  await page.goto("/protect/jit")
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()
  await expect(page.getByRole("button", { name: /^(Grant|Request) temporary access$/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Approve|Deny|Revoke now|Extend \+30m)$/ })).toHaveCount(0)
})
