import type { Page } from "@playwright/test"

import { call } from "./support/bff"
import { evidence, expect, openPage, test } from "./support/fixtures"

/**
 * Keycloak's own records, read into guardian by the guardian-audit client: the
 * sign-ins every spec before this one made, the ones Keycloak refused, and the
 * changes guardian-accounts made in Keycloak for 95-account-changes. Reading
 * brings the record up to date when it is more than half a minute old, so each
 * check waits for at most two of those.
 */

test.describe.configure({ mode: "serial" })

interface SignIn {
  type: string
  username: string | null
  userId: string | null
  error: string | null
  ipAddress: string | null
}
interface Change {
  operation: string
  resourceType: string | null
  actor: string | null
}

async function eventually<T>(read: () => Promise<T[]>, match: (item: T) => boolean): Promise<T[]> {
  let items: T[] = []
  await expect
    .poll(
      async () => {
        items = await read()
        return items.some(match)
      },
      { timeout: 75_000, intervals: [2_000, 5_000, 10_000] }
    )
    .toBe(true)
  return items
}

const page = async (admin: Page, path: string) => {
  const res = await call(admin, "GET", path)
  expect(res.status, `${path} answers`).toBe(200)
  return res.body.items as unknown[]
}

test("every sign-in, and every refused one, is in guardian's record by person", async ({ as }) => {
  const auditor = await as("mgr")
  const signIns = (await eventually(
    () => page(auditor, "/audit/sign-ins?type=LOGIN&limit=200") as Promise<SignIn[]>,
    (e) => e.username === "sysadmin"
  )) as SignIn[]
  expect(signIns.every((e) => e.type === "LOGIN")).toBe(true)
  // Where from, as Keycloak saw it.
  expect(signIns.find((e) => e.username === "sysadmin")?.ipAddress).toBeTruthy()

  // 95-account-changes tried a deleted account's password: Keycloak knew no such person.
  const refused = (await eventually(
    () => page(auditor, "/audit/sign-ins?type=LOGIN_ERROR&limit=200") as Promise<SignIn[]>,
    (e) => e.username === "norole"
  )) as SignIn[]
  expect(refused.find((e) => e.username === "norole")?.error).toBe("user_not_found")

  // A service account taking a token is no person's sign-in, and is left out.
  const all = (await page(auditor, "/audit/sign-ins?limit=500")) as SignIn[]
  expect(all.some((e) => e.type === "CLIENT_LOGIN")).toBe(false)

  // One person's record alone, by the Keycloak id the accounts list gives: aud's, who signed in for 10-accounts on.
  const accounts = (await call(auditor, "GET", "/accounts")).body.accounts as { id: string; username: string }[]
  const aud = accounts.find((a) => a.username === "aud")!
  const theirs = (await eventually(
    () => page(auditor, `/audit/sign-ins?user=${aud.id}&limit=500`) as Promise<SignIn[]>,
    (e) => e.type === "LOGIN"
  )) as SignIn[]
  expect(theirs.every((e) => e.userId === aud.id)).toBe(true)
  expect(all.some((e) => e.userId !== aud.id), "everyone's record holds others' too").toBe(true)
  expect((await call(auditor, "GET", "/audit/sign-ins?user=aud")).status, "a person is asked for by id").toBe(400)
})

test("a change made in Keycloak is on the record, by the account that made it", async ({ as }) => {
  const auditor = await as("mgr")
  const changes = (await eventually(
    () => page(auditor, "/audit/keycloak-changes?limit=500") as Promise<Change[]>,
    (e) => e.operation === "DELETE" && e.resourceType === "USER"
  )) as Change[]
  // Deleting norole: guardian-accounts did it in Keycloak, sysadmin asked
  // (95-account-changes reads that half in guardian's own record).
  expect(changes.find((e) => e.operation === "DELETE" && e.resourceType === "USER")?.actor).toBe(
    "service-account-guardian-accounts"
  )

  const file = await auditor.request.get("/api/guardian/audit/keycloak-changes.csv")
  expect(file.status()).toBe(200)
  expect((await file.text()).split("\r\n")[0]).toBe(
    "at,operation,resource_type,resource_path,actor,actor_id,ip_address,error"
  )
  const records = (await call(auditor, "GET", "/audit/keycloak")).body as {
    configured: boolean
    error: string | null
    signIns: { newest: string | null }
  }
  expect(records).toMatchObject({ configured: true, error: null })
  expect(records.signIns.newest).toBeTruthy()

  // The console hands both records over as evidence: links the browser saves, whole.
  await openPage(auditor, "Audit", "Evidence")
  await expect(auditor.getByRole("link", { name: "Download Sign-ins" })).toHaveAttribute("href", "/api/guardian/audit/evidence/sign-ins?")
  await expect(auditor.getByRole("link", { name: "Download Identity provider changes" })).toHaveAttribute(
    "href",
    "/api/guardian/audit/evidence/keycloak-changes?"
  )
  await evidence(auditor, "97-evidence-library")
})

test("accounts show each person's last sign-in, and an admin can let a locked-out one in", async ({ as }) => {
  const admin = await as("sysadmin")
  const accounts = (await call(admin, "GET", "/accounts")).body.accounts as {
    id: string
    username: string
    lastSignInAt: string | null
    lockedOut: boolean | null
  }[]
  const sysadmin = accounts.find((a) => a.username === "sysadmin")!
  expect(sysadmin.lockedOut).toBe(false)
  expect(Date.parse(sysadmin.lastSignInAt ?? "")).toBeGreaterThan(Date.now() - 6 * 60 * 60 * 1000)

  const aud = accounts.find((a) => a.username === "aud")!
  const unlocked = await call(admin, "POST", `/accounts/${aud.id}/unlock`)
  expect(unlocked.status).toBe(200)
  expect(unlocked.body).toMatchObject({ username: "aud", lockedOut: false })

  const events = (await call(admin, "GET", "/accounts/events?limit=5")).body.items as {
    action: string
    target: string
    outcome: string
  }[]
  expect(events[0]).toMatchObject({ action: "unlocked", target: "aud", outcome: "done" })

  // The console says the same: the last sign-in in People and on the person's page, the unlock on the record.
  await admin.goto("/manage/people")
  await expect(admin.getByRole("row", { name: "sysadmin", exact: true }).getByRole("cell").nth(3)).toHaveText(/^\d{1,2} \w{3} \d{4}/)
  await evidence(admin, "97-people-last-sign-in")
  await admin.getByRole("row", { name: "sysadmin", exact: true }).getByRole("link").first().click()
  await expect(admin.getByRole("region", { name: "Sign-in", exact: true })).toContainText(/Last sign-in\s*\d{1,2} \w{3} \d{2}:\d{2} UTC/)
  await evidence(admin, "97-person")
  await admin.goto("/manage/activity?record=accounts")
  await expect(admin.getByRole("main").getByRole("row").filter({ hasText: "Unlocked Avery Auditor" }).first()).toContainText("Done")
  await evidence(admin, "97-activity-unlocked")
})
