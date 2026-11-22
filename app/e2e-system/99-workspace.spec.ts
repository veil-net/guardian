import { call } from "./support/bff"
import { docker } from "./support/docker"
import { secret, service } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"
import { person, save } from "./support/state"

/**
 * An auditor from outside: an account holding guardian-external-auditor and
 * nothing else reaches no route but its own audit's, and that only while it
 * is a member -- what it reads there is for the audit's period.
 */

test.describe.configure({ mode: "serial" })

const NAME = "extaud"

test("an outside auditor's account reaches nothing until admitted to an audit", async ({ as }) => {
  const admin = await as("sysadmin")
  // No role of the ladder, said outright: the API takes a missing role as a mistake, not as none.
  const made = await call(admin, "POST", "/accounts", { username: NAME, firstName: "Ext", lastName: "Auditor", role: null })
  expect(made.status).toBe(201)
  save((s) => {
    s.people[NAME] = { username: NAME, password: made.body.temporaryPassword as string, role: null, id: made.body.account.id as string }
  })

  // Granted in Keycloak, as the role is meant to be: guardian never grants it.
  const r = docker(
    [
      "exec", "-i", service("keycloak"), "bash", "-c",
      [
        "read -r KC_PW; read -r KC_TS",
        "kc() { /opt/keycloak/bin/kcadm.sh \"$@\" --config /tmp/system-kcadm-ext.config; }",
        "kc config truststore --trustpass \"$KC_TS\" /opt/keycloak/tls/truststore.p12 >/dev/null",
        "kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin --password \"$KC_PW\" >/dev/null 2>&1",
        `kc add-roles -r guardian --uusername ${NAME} --rolename guardian-external-auditor`,
        "rm -f /tmp/system-kcadm-ext.config",
      ].join("\n"),
    ],
    { input: `${secret("keycloak_bootstrap_password")}\n${secret("keycloak_truststore_password")}\n` }
  )
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)

  const accounts = (await call(admin, "GET", "/accounts")).body.accounts as { username: string; externalAuditor: boolean; protected: string | null }[]
  expect(accounts.find((a) => a.username === NAME)).toMatchObject({ externalAuditor: true, protected: null })

  const outsider = await as(NAME)
  const me = (await call(outsider, "GET", "/auth/me")).body as { roles: string[] }
  expect(me.roles).toEqual(["guardian-external-auditor"])
  for (const path of ["/accounts", "/realms", "/audit/sign-ins", "/audit/evidence", "/pki/certificates"]) {
    expect((await call(outsider, "GET", path)).status, path).toBe(403)
  }
  expect((await call(outsider, "GET", "/audit/audits")).body).toEqual([])

  // Its console is its audits alone: none yet, and nothing of the fleet.
  await outsider.goto("/overview")
  await expect(outsider).toHaveURL(/\/audit\/audits$/)
  await expect(outsider.getByText("You are not a member of any audit. An admin can admit your account.")).toBeVisible()
  await expect(outsider.locator("[data-slot=sidebar-container]")).toHaveCount(0)
  await evidence(outsider, "99-workspace-empty")
})

test("admitted, it reads its audit for the audit's period, asks, and is answered; removed, it reads nothing", async ({ as }) => {
  const admin = await as("sysadmin")
  const window = { from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z" }
  const audit = (await call(admin, "POST", "/audit/audits", { name: "SOC 2 Type II", frameworks: ["soc2"], ...window })).body as { id: string }
  const other = (await call(admin, "POST", "/audit/audits", { name: "Not theirs", frameworks: ["iso27001"], ...window })).body as { id: string }
  // Admitted from the console, as an admin would; the API's answers below check it took.
  await admin.goto(`/audit/audits/${audit.id}`)
  await admin.getByLabel("Admit external auditor").selectOption({ label: NAME })
  await admin.getByRole("button", { name: "Admit", exact: true }).click()
  await expect(admin.getByRole("list", { name: "Members" })).toContainText(NAME)
  await evidence(admin, "99-workspace-admitted")
  const detailAfterAdmit = (await call(admin, "GET", `/audit/audits/${audit.id}`)).body as { members: { subject: string; removedAt: string | null }[] }
  expect(detailAfterAdmit.members).toEqual([expect.objectContaining({ subject: person(NAME).id, removedAt: null })])

  const outsider = await as(NAME)
  // Its audit alone, with who is admitted and nothing raised yet: the counts the list carries.
  const none = { open: 0, answered: 0, accepted: 0, rejected: 0 }
  expect((await call(outsider, "GET", "/audit/audits")).body).toEqual([
    expect.objectContaining({ id: audit.id, admitted: [NAME], removed: 0, requestCounts: none }),
  ])
  expect((await call(outsider, "GET", `/audit/audits/${other.id}`)).status).toBe(404)

  const asked = await call(outsider, "POST", `/audit/audits/${audit.id}/requests`, { title: "Access changes", body: "Every access change in the period, please." })
  expect(asked.status).toBe(201)
  const answered = await call(admin, "POST", `/audit/audits/${audit.id}/requests/${asked.body.id}/answer`, { answer: "Attached.", evidence: ["access-changes"] })
  expect(answered.body).toMatchObject({ status: "answered", evidence: ["access-changes"] })
  const accepted = await call(outsider, "POST", `/audit/audits/${audit.id}/requests/${asked.body.id}/decision`, { decision: "accepted" })
  expect(accepted.body).toMatchObject({ status: "accepted", decidedBy: NAME })
  // The list counts it where it settled.
  expect((await call(outsider, "GET", "/audit/audits")).body).toEqual([
    expect.objectContaining({ id: audit.id, requestCounts: { ...none, accepted: 1 } }),
  ])
  // Accepted is settled: no second answer replaces it.
  expect((await call(admin, "POST", `/audit/audits/${audit.id}/requests/${asked.body.id}/answer`, { answer: "Again.", evidence: [] })).status).toBe(409)
  // The pack's key, checked under its own account, as VERIFY.txt asks.
  const keys = await call(outsider, "GET", `/audit/audits/${audit.id}/signing-keys`)
  expect(keys.status).toBe(200)
  expect((keys.body as { algorithm: string; retiredAt: string | null }[]).some((k) => k.algorithm === "ES384" && !k.retiredAt)).toBe(true)

  // Its console says the same: its audit, the request accepted; the other not found.
  await outsider.goto(`/audit/audits/${audit.id}`)
  await expect(outsider.getByRole("heading", { level: 1, name: "SOC 2 Type II" })).toBeVisible()
  await expect(outsider.getByRole("list", { name: "Requests" })).toContainText(`Accepted by ${NAME}`)
  await evidence(outsider, "99-workspace-audit")
  await outsider.goto(`/audit/audits/${other.id}`)
  await expect(outsider.getByRole("heading", { level: 1, name: "Audit not found" })).toBeVisible()

  const file = await outsider.request.get(`/api/guardian/audit/audits/${audit.id}/evidence/access-changes`)
  expect(file.status()).toBe(200)
  expect((await file.text()).split("\r\n")[0]).toBe("at,actor,action,target,outcome,details,source_addr")

  // Only what the audit's frameworks call on: a CPS 230 audit's auditor reads
  // nothing of who signed in.
  const narrow = (await call(admin, "POST", "/audit/audits", { name: "CPS 230", frameworks: ["cps230"], ...window })).body as { id: string }
  expect((await call(admin, "POST", `/audit/audits/${narrow.id}/members`, { account: person(NAME).id })).status).toBe(201)
  // Its list names the items it may read, and those alone.
  const items = (await call(outsider, "GET", `/audit/audits/${narrow.id}/evidence`)).body as { id: string; name: string }[]
  expect(items.map((e) => e.id)).toContain("machine-inventory")
  expect(items.map((e) => e.id)).not.toContain("sign-ins")
  expect(items.find((e) => e.id === "machine-inventory")).toEqual(expect.objectContaining({ name: "Node inventory" }))
  expect((await outsider.request.get(`/api/guardian/audit/audits/${narrow.id}/evidence/sign-ins`)).status()).toBe(404)
  expect((await outsider.request.get(`/api/guardian/audit/audits/${narrow.id}/evidence/machine-inventory`)).status()).toBe(200)
  expect((await call(admin, "DELETE", `/audit/audits/${narrow.id}/members/${person(NAME).id}`)).status).toBe(200)

  expect((await call(admin, "DELETE", `/audit/audits/${audit.id}/members/${person(NAME).id}`)).status).toBe(200)
  expect((await call(outsider, "GET", `/audit/audits/${audit.id}`)).status).toBe(404)
  await outsider.goto(`/audit/audits/${audit.id}`)
  await expect(outsider.getByRole("heading", { level: 1, name: "Audit not found" })).toBeVisible()
  // The record keeps who was admitted, and who removed them.
  const detail = (await call(admin, "GET", `/audit/audits/${audit.id}`)).body as { members: { username: string; removedBy: string | null }[] }
  expect(detail.members).toEqual([expect.objectContaining({ username: NAME, removedBy: "sysadmin" })])
})
