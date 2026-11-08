import { call } from "./support/bff"
import { evidence, expect, test } from "./support/fixtures"

/**
 * An access review on the people every spec before this one made, two admins
 * among them: sysadmin starts it and decides every row it may, admin2 decides
 * sysadmin's and closes it, and admin2's own row -- which only the starter is
 * left to decide, and may not -- stays open, the review saying it had no
 * independent reviewer. Then in the evidence an auditor downloads.
 */

test.describe.configure({ mode: "serial" })

interface Row {
  accountId: string
  username: string
  role: string | null
  decision: string | null
}

test("two admins review everyone's access, neither their own, and the review says what nobody could decide", async ({ as }) => {
  const admin = await as("sysadmin")
  const started = await call(admin, "POST", "/audit/reviews", { title: "System suite review" })
  expect(started.status).toBe(201)
  const review = started.body as { id: string; status: string; rows: Row[] }
  expect(review.status).toBe("open")
  const own = review.rows.find((r) => r.username === "sysadmin")!
  const second = review.rows.find((r) => r.username === "admin2")!
  expect(review.rows.map((r) => r.username)).toEqual(expect.arrayContaining(["sysadmin", "admin2", "aud", "usr"]))

  // Not your own row, nor -- as the starter -- another admin's; and the
  // starter does not close it while another admin is there to.
  const at = (r: Row) => `/audit/reviews/${review.id}/items/${r.accountId}`
  expect((await call(admin, "PATCH", at(own), { decision: "keep" })).status).toBe(409)
  expect((await call(admin, "PATCH", at(second), { decision: "keep" })).status).toBe(409)
  expect((await call(admin, "POST", `/audit/reviews/${review.id}/close`, {})).status).toBe(409)

  for (const r of review.rows.filter((x) => x !== own && x !== second)) {
    const decided = await call(admin, "PATCH", at(r), { decision: "keep", note: "still needed" })
    expect(decided.status, r.username).toBe(200)
  }

  // admin2 decides the starter's row, not its own, and closes it.
  const other = await as("admin2")
  expect((await call(other, "PATCH", at(second), { decision: "keep" })).status).toBe(409)
  expect((await call(other, "PATCH", at(own), { decision: "keep", note: "the first admin" })).status).toBe(200)
  const closed = await call(other, "POST", `/audit/reviews/${review.id}/close`, { note: "Annual review" })
  expect(closed.status).toBe(200)
  expect(closed.body).toMatchObject({ status: "closed", closedBy: "admin2", noIndependentReviewer: true })
  const rows = closed.body.rows as Row[]
  expect(rows.find((r) => r.accountId === second.accountId)?.decision).toBeNull()
  expect(rows.find((r) => r.accountId === own.accountId)?.decision).toBe("keep")
  // Closed is closed: nobody decides a row of it after.
  expect((await call(admin, "PATCH", at(own), { decision: "remove" })).status).toBe(409)

  // The console says the same: closed by admin2, saying so, admin2's row undecided.
  await other.goto(`/audit/reviews?review=${review.id}`)
  const card = other.locator("[data-slot=card]").filter({ has: other.getByRole("heading", { name: /^System suite review/ }) })
  await expect(card).toContainText("closed by admin2")
  await expect(card.getByText("No independent reviewer")).toBeVisible()
  await expect(card.getByRole("row", { name: "admin2", exact: true })).toContainText("Undecided")
  await expect(card.getByRole("row", { name: "aud", exact: true })).toContainText(/Keep.*still needed/)
  await expect(card.getByRole("button", { name: /^(Close review|Edit decision)/ })).toHaveCount(0)
  await evidence(other, "99-review-closed")
})

test("an auditor reads reviews and their file, and changes none", async ({ as }) => {
  const auditor = await as("mgr")
  const reviews = (await call(auditor, "GET", "/audit/reviews")).body as { id: string; title: string; items: number; decided: number }[]
  const review = reviews.find((r) => r.title === "System suite review")!
  expect(review.decided).toBe(review.items - 1)

  // The closed review is the access-review evidence.
  const evidence = await auditor.request.get("/api/guardian/audit/evidence/access-review")
  expect(evidence.status()).toBe(200)
  expect((await evidence.text()).split("\r\n")[0]).toMatch(/^username,role,/)

  const file = await auditor.request.get(`/api/guardian/audit/reviews/${review.id}/review.csv`)
  expect(file.status()).toBe(200)
  expect((await file.text()).split("\r\n")[0]).toMatch(/^username,role,enabled,pending,/)

  expect((await call(auditor, "POST", `/audit/reviews/${review.id}/close`, {})).status).toBe(403)

  // Its console reads it, with its CSV, and offers no change.
  await auditor.goto(`/audit/reviews?review=${review.id}`)
  await expect(auditor.getByRole("link", { name: "Export CSV" })).toHaveAttribute("href", `/api/guardian/audit/reviews/${review.id}/review.csv`)
  await expect(auditor.getByRole("button", { name: /^(Start access review|Close review|Edit decision)/ })).toHaveCount(0)
})
