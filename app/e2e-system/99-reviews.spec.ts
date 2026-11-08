import { call } from "./support/bff"
import { expect, test } from "./support/fixtures"

/**
 * An access review on the people every spec before this one made: started by
 * the one admin there is, every row decided but its own, closed by that admin
 * alone -- and saying so -- and then in the evidence an auditor downloads.
 */

test.describe.configure({ mode: "serial" })

interface Row {
  accountId: string
  username: string
  role: string | null
  decision: string | null
}

test("an admin reviews everyone's access but their own, and the review says who closed it", async ({ as }) => {
  const admin = await as("sysadmin")
  const started = await call(admin, "POST", "/audit/reviews", { title: "System suite review" })
  expect(started.status).toBe(201)
  const review = started.body as { id: string; status: string; rows: Row[] }
  expect(review.status).toBe("open")
  const own = review.rows.find((r) => r.username === "sysadmin")!
  expect(review.rows.map((r) => r.username)).toEqual(expect.arrayContaining(["sysadmin", "aud", "usr"]))

  // Not your own row; and closing waits for every other.
  expect((await call(admin, "PATCH", `/audit/reviews/${review.id}/items/${own.accountId}`, { decision: "keep" })).status).toBe(409)
  expect((await call(admin, "POST", `/audit/reviews/${review.id}/close`, {})).status).toBe(409)

  for (const r of review.rows.filter((x) => x.accountId !== own.accountId)) {
    const decided = await call(admin, "PATCH", `/audit/reviews/${review.id}/items/${r.accountId}`, { decision: "keep", note: "still needed" })
    expect(decided.status, r.username).toBe(200)
  }
  // The one admin there is closes it, their own row undecided, and the review
  // says there was no independent reviewer.
  const closed = await call(admin, "POST", `/audit/reviews/${review.id}/close`, { note: "Annual review" })
  expect(closed.status).toBe(200)
  expect(closed.body).toMatchObject({ status: "closed", closedBy: "sysadmin", noIndependentReviewer: true })
  expect((closed.body.rows as Row[]).find((r) => r.accountId === own.accountId)?.decision).toBeNull()

  // The console says the same: closed by its starter alone, saying so, their own row undecided.
  await admin.goto(`/audit/reviews?review=${review.id}`)
  const card = admin.locator("[data-slot=card]").filter({ has: admin.getByRole("heading", { name: /^System suite review/ }) })
  await expect(card).toContainText("closed by sysadmin")
  await expect(card.getByText("No independent reviewer")).toBeVisible()
  await expect(card.getByRole("row", { name: "sysadmin", exact: true })).toContainText("Undecided")
  await expect(card.getByRole("row", { name: "aud", exact: true })).toContainText(/Keep.*still needed/)
  await expect(card.getByRole("button", { name: /^(Close review|Edit decision)/ })).toHaveCount(0)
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
  await expect(auditor.getByRole("link", { name: "Review CSV" })).toHaveAttribute("href", `/api/guardian/audit/reviews/${review.id}/review.csv`)
  await expect(auditor.getByRole("button", { name: /^(Start review|Close review|Edit decision)/ })).toHaveCount(0)
})
