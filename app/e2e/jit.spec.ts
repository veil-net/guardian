import { asRole, dialog, expect, test, toast } from "./fixtures"

test("admin uses Request temporary access, sees self-approval blocked, and can approve, deny, extend, and revoke peer grants @desktop", async ({
  page,
}) => {
  await page.goto("/protect/jit")
  await expect(page.getByRole("heading", { level: 1, name: "Temporary access" })).toBeVisible()

  // Direct grant path is removed; even admin submits a request requiring peer approval
  await expect(page.getByRole("button", { name: "Grant temporary access" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Request temporary access" })).toBeVisible()

  // Seeded r.okafor pending request must have self-approval blocked
  const ownRow = page.getByRole("row", { name: /r\.okafor/ })
  await expect(ownRow).toContainText("Self-approval blocked")
  await expect(ownRow.getByRole("button", { name: "Approve" })).toBeDisabled()

  // Peer request by m.hale can be approved and leaves Pending tab
  const peerRow = page.getByRole("row", { name: /m\.hale/ })
  await peerRow.getByRole("button", { name: "Approve" }).click()
  await expect(toast(page, "Temporary access approved")).toBeVisible()
  await expect(page.getByRole("row", { name: /m\.hale/ })).toHaveCount(0)

  // Own pending request can be denied and leaves Pending tab
  await ownRow.getByRole("button", { name: "Deny" }).click()
  await expect(toast(page, "Request denied")).toBeVisible()
  await expect(page.getByRole("row", { name: /r\.okafor/ })).toHaveCount(0)

  // Switch to Active tab, confirm approved row arrived, extend (+30m moves expiry forward), and revoke peer grant
  await page.getByRole("tab", { name: /Active/ }).click()
  await expect(page.getByRole("row", { name: /Incident triage SSH window/ })).toBeVisible()
  const activeRow = page.getByRole("row", { name: /Live packet capture inspection/ })
  await expect(activeRow).toContainText("· 60m")
  await activeRow.getByRole("button", { name: "Extend +30m" }).click()
  await expect(toast(page, "Extended by 30 minutes")).toBeVisible()
  await expect(activeRow).toContainText("· 90m")

  await activeRow.getByRole("button", { name: "Revoke now" }).click()
  const confirm = dialog(page, "Revoke temporary access")
  await confirm.getByLabel("Reason (optional)").fill("Completed early")
  await confirm.getByRole("button", { name: "Revoke now" }).click()
  await expect(toast(page, /Access revoked \(\d+ active flow\(s\) terminated\)/)).toBeVisible()
  await expect(page.getByRole("row", { name: /Live packet capture inspection/ })).toHaveCount(0)

  // History tab records both Denied and Revoked early badges
  await page.getByRole("tab", { name: /History/ }).click()
  await expect(page.getByRole("row", { name: /Emergency DB patch verification/ })).toContainText("Denied")
  await expect(page.getByRole("row", { name: /Emergency DB patch verification/ })).toContainText("Denied by r.okafor")
  await expect(page.getByRole("row", { name: /Live packet capture inspection/ })).toContainText("Revoked early")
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

test("requester cannot extend their own active temporary access grant @desktop", async ({ page }) => {
  await asRole(page, "scoped-manager")
  await page.goto("/protect/jit?realm=lab")
  await page.getByRole("button", { name: "Request temporary access" }).click()
  const req = dialog(page, "Request temporary access")
  await req.getByLabel("Reason").fill("Self-extend check")
  await req.getByRole("button", { name: "Submit request" }).click()
  await expect(toast(page, "Temporary access requested")).toBeVisible()

  await asRole(page, "admin")
  await page.goto("/protect/jit?realm=lab")
  const pendingRow = page.getByRole("row", { name: /Self-extend check/ })
  await pendingRow.getByRole("button", { name: "Approve" }).click()
  await expect(toast(page, "Temporary access approved")).toBeVisible()

  // Peer admin can extend t.chen's active grant
  await page.getByRole("tab", { name: /Active/ }).click()
  const peerActive = page.getByRole("row", { name: /Self-extend check/ })
  await expect(peerActive.getByRole("button", { name: "Extend +30m" })).toBeEnabled()

  await asRole(page, "scoped-manager")
  await page.goto("/protect/jit?realm=lab")
  await page.getByRole("tab", { name: /Active/ }).click()
  const ownActive = page.getByRole("row", { name: /Self-extend check/ })
  await expect(ownActive).toBeVisible()
  await expect(ownActive.getByRole("button", { name: "Extend +30m" })).toBeDisabled()
})
