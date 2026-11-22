import { call } from "./support/bff"
import { evidence, expect, test } from "./support/fixtures"

/**
 * Guardian's tests of its own records, run on the stack the suite built: every
 * one gives a status, the catalogue's requirements take theirs from them, and
 * an admin gives one an owner and a deadline.
 */

test.describe.configure({ mode: "serial" })

interface Test {
  id: string
  status: string | null
  since: string | null
  nextRunAt: string | null
  everySeconds: number
  total: number
  owner: string | null
  deadlineDays: number | null
}

test("every test runs and says how it stands; the catalogue's requirements follow", async ({ as }) => {
  const admin = await as("sysadmin")
  const ran = await call(admin, "POST", "/audit/tests/run")
  expect(ran.status).toBe(200)
  const tests = ran.body as Test[]
  expect(tests).toHaveLength(16)
  expect(tests.every((t) => ["passing", "attention", "failing"].includes(t.status ?? ""))).toBe(true)
  // Each says when the API runs it next, hourly: one time for all, still to come.
  expect(tests.every((t) => t.everySeconds === 3600)).toBe(true)
  expect(new Set(tests.map((t) => t.nextRunAt)).size).toBe(1)
  expect(Date.parse(tests[0].nextRunAt ?? "")).toBeGreaterThan(Date.now())

  // Every change the suite made to an account was made by an admin, to someone else, and settled.
  for (const id of ["no-self-change", "changes-settled"]) {
    expect(tests.find((t) => t.id === id)?.status, id).toBe("passing")
  }
  const detail = (await call(admin, "GET", "/audit/tests/no-self-change")).body as Test & { history: { status: string }[] }
  expect(detail.history[0].status).toBe("passing")
  expect(detail.total).toBeGreaterThan(0)

  const catalogue = (await call(admin, "GET", "/audit/catalogue")).body as { frameworks: { controls: { status: string }[] }[] }
  const statuses = new Set(catalogue.frameworks.flatMap((f) => f.controls.map((c) => c.status)))
  expect([...statuses].every((s) => ["passing", "attention", "failing", "untested"].includes(s))).toBe(true)

  // The console lists every one, each with its status as the run left it.
  await admin.goto("/audit/tests")
  await expect(admin.getByRole("tab", { name: `All ${tests.length}` })).toHaveAttribute("aria-selected", "true")
  await expect(admin.getByRole("row", { name: "No one changes their own access", exact: true })).toContainText("Passing")
  await evidence(admin, "99-tests")

  // And what the run makes of each framework: Audit's overview, then its requirements.
  await admin.goto("/audit")
  await expect(admin.getByRole("heading", { level: 1, name: "Audit", exact: true })).toBeVisible()
  await expect(admin.getByRole("region", { name: "Frameworks" })).toContainText("SOC 2")
  await evidence(admin, "99-audit-overview")
  await admin.goto("/audit/controls")
  await expect(admin.getByRole("tablist", { name: "Framework" }).getByRole("tab", { name: "SOC 2" })).toHaveAttribute("aria-selected", "true")
  await expect(admin.getByText(/^Mapping \d{4}\./)).toBeVisible()
  await evidence(admin, "99-controls")
})

test("an admin names who answers for a test and how long it may stay wrong; an auditor runs none", async ({ as }) => {
  const admin = await as("sysadmin")
  const me = (await call(admin, "GET", "/auth/me")).body as { subject: string }
  const set = await call(admin, "PATCH", "/audit/tests/no-refused-renewals", { owner: me.subject, deadlineDays: 7 })
  expect(set.status).toBe(200)
  expect(set.body).toMatchObject({ owner: "sysadmin", deadlineDays: 7 })

  const auditor = await as("mgr")
  expect((await call(auditor, "POST", "/audit/tests/run")).status).toBe(403)
  expect(((await call(auditor, "GET", "/audit/tests")).body as Test[]).find((t) => t.id === "no-refused-renewals")?.owner).toBe("sysadmin")

  // Its console shows the owner and the deadline, and neither a run nor a pencil.
  await auditor.goto("/audit/tests")
  const row = auditor.getByRole("row", { name: "No renewal refused in the last 24 hours", exact: true })
  await expect(row).toContainText("sysadmin")
  await expect(row).toContainText("7 days")
  await expect(auditor.getByRole("button", { name: /^(Run tests|Edit )/ })).toHaveCount(0)
  await evidence(auditor, "99-tests-owner")
})
