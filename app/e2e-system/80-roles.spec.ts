import { call } from "./support/bff"
import { expect, test } from "./support/fixtures"
import { load } from "./support/state"

/**
 * Every operator route, as every role reaches it through the BFF under the
 * two-branch Keycloak role hierarchy:
 *   guardian-admin   -> admin, manager, auditor, user (4 roles)
 *   guardian-manager -> manager, user (2 roles)
 *   guardian-auditor -> auditor (1 role)
 *   guardian-user    -> user (1 role; scoped strictly to owned nodes)
 *   norole           -> none (0 roles)
 */

test.describe.configure({ mode: "serial" })
const WHO = ["usr", "aud", "mgr", "sysadmin", "norole"] as const
type Who = (typeof WHO)[number]
const ROLE_COUNT: Record<Who, number> = { norole: 0, usr: 1, aud: 1, mgr: 2, sysadmin: 4 }
const NOBODY = "00000000-0000-4000-8000-000000000000"

const ANY_SIGNED_IN: Who[] = ["norole", "usr", "aud", "mgr", "sysadmin"]
const ADMIN_ONLY: Who[] = ["sysadmin"]
const MANAGER_BRANCH: Who[] = ["mgr", "sysadmin"]
const AUDIT_OR_MGR: Who[] = ["aud", "mgr", "sysadmin"]
const USER_OR_AUDIT: Who[] = ["usr", "aud", "mgr", "sysadmin"]
const USER_BRANCH: Who[] = ["usr", "mgr", "sysadmin"]

test("each role reaches exactly what its branch and resource scope allow", async ({ as }) => {
  const { realms, nodes } = load()
  const office = realms.office
  // `client` was assigned to `usr` in 60-telemetry; `web` is NOT owned by `usr`.
  const owned = `/realms/${office}/nodes/${nodes.client.id}`
  const unowned = `/realms/${office}/nodes/${nodes.web.id}`

  /** [method, path, body, admitted roles, expected status when admitted, optional override for usr] */
  const ROUTES: [string, string, unknown, Who[], number, number?][] = [
    ["GET", "/auth/me", undefined, ANY_SIGNED_IN, 200],
    ["GET", "/auth/admin-check", undefined, ADMIN_ONLY, 200],
    ["GET", "/guardian", undefined, USER_OR_AUDIT, 200],
    ["GET", "/guardian/checklist", undefined, ADMIN_ONLY, 200],
    ["GET", "/realms", undefined, USER_OR_AUDIT, 200],
    ["GET", `/realms/${office}`, undefined, USER_OR_AUDIT, 200],
    ["POST", "/realms", {}, ADMIN_ONLY, 400],
    ["PATCH", `/realms/${office}`, { name: "!!" }, ADMIN_ONLY, 400],
    ["DELETE", `/realms/${NOBODY}`, undefined, ADMIN_ONLY, 404],
    ["GET", `/realms/${office}/nodes`, undefined, USER_OR_AUDIT, 200],
    ["GET", `/realms/${office}/nodes?owner=${NOBODY}`, undefined, USER_OR_AUDIT, 200],
    ["GET", owned, undefined, USER_OR_AUDIT, 200],
    // `usr` gets 404 on an unowned node in a realm where they own another node.
    ["GET", unowned, undefined, USER_OR_AUDIT, 200, 404],
    ["POST", `/realms/${office}/nodes`, {}, MANAGER_BRANCH, 400],
    ["GET", `${owned}/manifest`, undefined, USER_BRANCH, 200],
    ["GET", `/realms/${office}/nodes/${NOBODY}/manifest`, undefined, USER_BRANCH, 404],
    ["DELETE", `/realms/${office}/nodes/${NOBODY}`, undefined, MANAGER_BRANCH, 404],
    ["PATCH", `/realms/${office}/nodes/${NOBODY}`, {}, MANAGER_BRANCH, 400],
    ["GET", `/realms/${office}/renewals/history?node=${nodes.web.id}`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/renewals`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/control-events`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/control-events.csv`, undefined, AUDIT_OR_MGR, 200],
    ["GET", "/control-events", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/control-events.csv", undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/renewals/history`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/renewals/history.csv`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/blocks`, undefined, USER_OR_AUDIT, 200],
    ["POST", `/realms/${office}/nodes/${NOBODY}/block`, {}, ADMIN_ONLY, 400],
    ["DELETE", `/realms/${office}/nodes/${NOBODY}/block`, undefined, ADMIN_ONLY, 404],
    ["GET", `/realms/${office}/nodes/${NOBODY}/taints`, undefined, ADMIN_ONLY, 404],
    ["PUT", `/realms/${office}/nodes/${NOBODY}/taints`, {}, ADMIN_ONLY, 400],
    ["GET", `/realms/${office}/compartments`, undefined, ADMIN_ONLY, 200],
    ["GET", `/realms/${office}/nodes/${NOBODY}/subnets`, undefined, MANAGER_BRANCH, 404],
    ["PUT", `/realms/${office}/nodes/${NOBODY}/subnets`, {}, MANAGER_BRANCH, 400],
    ["POST", `/realms/${office}/control-credentials`, {}, MANAGER_BRANCH, 400],
    ["GET", `${unowned}/flows`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/flows?top=10`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `${owned}/in-band`, undefined, USER_OR_AUDIT, 200],
    ["GET", `${owned}/metrics?range=1h`, undefined, USER_OR_AUDIT, 200],
    ["GET", `${owned}/telemetry`, undefined, USER_OR_AUDIT, 200],
    ["GET", `${unowned}/telemetry`, undefined, USER_OR_AUDIT, 200, 404],
    ["GET", `/realms/${office}/telemetry`, undefined, USER_OR_AUDIT, 200],
    ["GET", `/realms/${office}/telemetry/hour`, undefined, USER_OR_AUDIT, 200],
    ["GET", `/realms/${office}/telemetry/series?range=24h`, undefined, USER_OR_AUDIT, 200],
    ["GET", `/realms/${office}/inventory`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/inventory/machines`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/inventory/plan`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/inventory/services/${"0".repeat(32)}`, undefined, AUDIT_OR_MGR, 404],
    ["GET", `/realms/${office}/inventory/cbom`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/inventory/csv`, undefined, AUDIT_OR_MGR, 200],
    ["GET", `/realms/${office}/inventory/report`, undefined, AUDIT_OR_MGR, 200],
    ["GET", "/inventory/cbom", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/inventory/report", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/conflux", undefined, USER_OR_AUDIT, 200],
    // The run's conflux is one handed over (setup.sh --conflux), which no check replaces.
    ["POST", "/conflux/check", undefined, ADMIN_ONLY, 409],
    // A manager reads what an auditor reads, scoped to their realms (Activity),
    // and Audit whole; they run the users who own a node in their realms, so a
    // write to an account is theirs to make (an account that isn't one of
    // theirs answers 404, as one that isn't there does), never Audit's.
    ["GET", "/accounts/owners", undefined, MANAGER_BRANCH, 200],
    ["GET", "/accounts", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/accounts/events", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/accounts/events.csv", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/pki/events", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/pki/events.csv", undefined, AUDIT_OR_MGR, 200],
    ["POST", "/accounts", {}, MANAGER_BRANCH, 400],
    ["PATCH", `/accounts/${NOBODY}`, {}, MANAGER_BRANCH, 400],
    ["DELETE", `/accounts/${NOBODY}`, undefined, MANAGER_BRANCH, 404],
    ["POST", `/accounts/${NOBODY}/unlock`, undefined, MANAGER_BRANCH, 404],
    ["GET", "/audit/keycloak", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/sign-ins", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/sign-ins.csv", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/keycloak-changes", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/keycloak-changes.csv", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/catalogue", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/evidence", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/evidence/known-gaps", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/packs", undefined, AUDIT_OR_MGR, 200],
    ["GET", `/audit/packs/${NOBODY}`, undefined, AUDIT_OR_MGR, 404],
    ["GET", "/audit/signing-keys", undefined, AUDIT_OR_MGR, 200],
    ["POST", "/audit/signing-keys/rotate", undefined, ADMIN_ONLY, 200],
    ["GET", "/audit/reviews", undefined, AUDIT_OR_MGR, 200],
    ["GET", `/audit/reviews/${NOBODY}`, undefined, AUDIT_OR_MGR, 404],
    ["POST", "/audit/reviews", { title: 7 }, ADMIN_ONLY, 400],
    ["PATCH", `/audit/reviews/${NOBODY}/items/${NOBODY}`, { decision: "keep" }, ADMIN_ONLY, 404],
    ["POST", `/audit/reviews/${NOBODY}/close`, {}, ADMIN_ONLY, 404],
    ["GET", "/audit/tests", undefined, AUDIT_OR_MGR, 200],
    ["GET", "/audit/tests/no-self-change", undefined, AUDIT_OR_MGR, 200],
    ["POST", "/audit/tests/run", undefined, ADMIN_ONLY, 200],
    ["PATCH", "/audit/tests/no-such-test", {}, ADMIN_ONLY, 404],
    ["GET", "/audit/audits", undefined, AUDIT_OR_MGR, 200],
    ["GET", `/audit/audits/${NOBODY}`, undefined, AUDIT_OR_MGR, 404],
    ["GET", `/audit/audits/${NOBODY}/evidence`, undefined, AUDIT_OR_MGR, 404],
    ["POST", "/audit/audits", {}, ADMIN_ONLY, 400],
    ["POST", `/audit/audits/${NOBODY}/members`, {}, ADMIN_ONLY, 400],
    ["POST", `/audit/audits/${NOBODY}/requests/${NOBODY}/answer`, {}, ADMIN_ONLY, 400],
  ]

  const wrong: string[] = []
  for (const who of WHO) {
    const page = await as(who)
    for (const [method, path, body, admitted, status, usrOverride] of ROUTES) {
      const want = admitted.includes(who) ? (who === "usr" && usrOverride !== undefined ? usrOverride : status) : 403
      const got = (await call(page, method, path, body)).status
      if (got !== want) wrong.push(`${who} ${method} ${path}: ${got}, wanted ${want}`)
    }
    const me = (await call(page, "GET", "/auth/me")).body as { roles: string[] }
    const guardianRoles = me.roles.filter((r) => r.startsWith("guardian-")).sort()
    expect(guardianRoles.length, `${who}'s effective roles`).toBe(ROLE_COUNT[who])
  }
  expect(wrong).toEqual([])
})
