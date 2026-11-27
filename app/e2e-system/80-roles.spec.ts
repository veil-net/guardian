import { call } from "./support/bff"
import { expect, test } from "./support/fixtures"
import { load } from "./support/state"

/**
 * Every operator route, as every role reaches it through the BFF.
 *
 * Writes are sent with a body that fails validation, or for a node that does
 * not exist: the role check runs before either, so a role that may write gets
 * 400 or 404 and one that may not gets 403 -- and nothing is changed for the
 * specs after this one.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const WHO = ["usr", "aud", "mgr", "sysadmin", "norole"] as const
type Who = (typeof WHO)[number]
const RANK: Record<Who, number> = { norole: -1, usr: 0, aud: 1, mgr: 2, sysadmin: 3 }
const NOBODY = "00000000-0000-4000-8000-000000000000"

test("each role reaches exactly what its tier allows", async ({ as }) => {
  const { realms, nodes } = load()
  const office = realms.office
  const web = `/realms/${office}/nodes/${nodes.web.id}`

  /** [method, path, body, lowest tier admitted (-1: any signed-in account), status when admitted] */
  const ROUTES: [string, string, unknown, number, number][] = [
    ["GET", "/auth/me", undefined, -1, 200],
    ["GET", "/auth/admin-check", undefined, 3, 200],
    ["GET", "/guardian", undefined, 0, 200],
    ["GET", "/realms", undefined, 0, 200],
    ["GET", `/realms/${office}`, undefined, 0, 200],
    ["POST", "/realms", {}, 3, 400],
    ["PATCH", `/realms/${office}`, { name: "!!" }, 3, 400],
    ["DELETE", `/realms/${NOBODY}`, undefined, 3, 404],
    ["GET", `/realms/${office}/nodes`, undefined, 0, 200],
    ["GET", `/realms/${office}/nodes?owner=${NOBODY}`, undefined, 0, 200],
    ["GET", web, undefined, 0, 200],
    ["POST", `/realms/${office}/nodes`, {}, 2, 400],
    ["GET", `/realms/${office}/nodes/${NOBODY}/manifest`, undefined, 2, 404],
    ["DELETE", `/realms/${office}/nodes/${NOBODY}`, undefined, 2, 404],
    ["PATCH", `/realms/${office}/nodes/${NOBODY}`, {}, 2, 400],
    ["GET", `/realms/${office}/renewals/history?node=${nodes.web.id}`, undefined, 1, 200],
    ["GET", `/realms/${office}/renewals`, undefined, 1, 200],
    ["GET", `/realms/${office}/control-events`, undefined, 1, 200],
    ["GET", `/realms/${office}/control-events.csv`, undefined, 1, 200],
    ["GET", "/control-events", undefined, 1, 200],
    ["GET", "/control-events.csv", undefined, 1, 200],
    ["GET", `/realms/${office}/renewals/history`, undefined, 1, 200],
    ["GET", `/realms/${office}/renewals/history.csv`, undefined, 1, 200],
    ["GET", `/realms/${office}/blocks`, undefined, 0, 200],
    ["POST", `/realms/${office}/nodes/${NOBODY}/block`, {}, 3, 400],
    ["DELETE", `/realms/${office}/nodes/${NOBODY}/block`, undefined, 3, 404],
    ["GET", `/realms/${office}/nodes/${NOBODY}/taints`, undefined, 3, 404],
    ["PUT", `/realms/${office}/nodes/${NOBODY}/taints`, {}, 3, 400],
    ["GET", `/realms/${office}/compartments`, undefined, 3, 200],
    ["GET", `/realms/${office}/nodes/${NOBODY}/subnets`, undefined, 2, 404],
    ["PUT", `/realms/${office}/nodes/${NOBODY}/subnets`, {}, 2, 400],
    ["POST", `/realms/${office}/control-credentials`, {}, 2, 400],
    ["GET", `${web}/flows`, undefined, 1, 200],
    ["GET", `/realms/${office}/flows?top=10`, undefined, 1, 200],
    ["GET", `${web}/in-band`, undefined, 0, 200],
    ["GET", `${web}/metrics?range=1h`, undefined, 0, 200],
    ["GET", `${web}/telemetry`, undefined, 0, 200],
    ["GET", `/realms/${office}/telemetry`, undefined, 0, 200],
    ["GET", `/realms/${office}/telemetry/hour`, undefined, 0, 200],
    ["GET", `/realms/${office}/telemetry/series?range=24h`, undefined, 0, 200],
    ["GET", `/realms/${office}/inventory`, undefined, 1, 200],
    ["GET", `/realms/${office}/inventory/machines`, undefined, 1, 200],
    ["GET", `/realms/${office}/inventory/plan`, undefined, 1, 200],
    ["GET", `/realms/${office}/inventory/services/${"0".repeat(32)}`, undefined, 1, 404],
    ["GET", `/realms/${office}/inventory/cbom`, undefined, 1, 200],
    ["GET", `/realms/${office}/inventory/csv`, undefined, 1, 200],
    ["GET", `/realms/${office}/inventory/report`, undefined, 1, 200],
    ["GET", "/inventory/cbom", undefined, 1, 200],
    ["GET", "/inventory/report", undefined, 1, 200],
    ["GET", "/conflux", undefined, 0, 200],
    // The run's conflux is one handed over (setup.sh --conflux), which no check replaces.
    ["POST", "/conflux/check", undefined, 3, 409],
    ["GET", "/accounts", undefined, 1, 200],
    ["GET", "/accounts/events", undefined, 1, 200],
    ["GET", "/accounts/events.csv", undefined, 1, 200],
    ["GET", "/pki/events", undefined, 1, 200],
    ["GET", "/pki/events.csv", undefined, 1, 200],
    ["POST", "/accounts", {}, 3, 400],
    ["PATCH", `/accounts/${NOBODY}`, {}, 3, 400],
    ["DELETE", `/accounts/${NOBODY}`, undefined, 3, 404],
    ["POST", `/accounts/${NOBODY}/unlock`, undefined, 3, 404],
    ["GET", "/audit/keycloak", undefined, 1, 200],
    ["GET", "/audit/sign-ins", undefined, 1, 200],
    ["GET", "/audit/sign-ins.csv", undefined, 1, 200],
    ["GET", "/audit/keycloak-changes", undefined, 1, 200],
    ["GET", "/audit/keycloak-changes.csv", undefined, 1, 200],
    ["GET", "/audit/catalogue", undefined, 1, 200],
    ["GET", "/audit/evidence", undefined, 1, 200],
    ["GET", "/audit/evidence/known-gaps", undefined, 1, 200],
    ["GET", "/audit/packs", undefined, 1, 200],
    ["GET", `/audit/packs/${NOBODY}`, undefined, 1, 404],
    ["GET", "/audit/signing-keys", undefined, 1, 200],
    ["POST", "/audit/signing-keys/rotate", undefined, 3, 200],
    ["GET", "/audit/reviews", undefined, 1, 200],
    ["GET", `/audit/reviews/${NOBODY}`, undefined, 1, 404],
    ["POST", "/audit/reviews", { title: 7 }, 3, 400],
    ["PATCH", `/audit/reviews/${NOBODY}/items/${NOBODY}`, { decision: "keep" }, 3, 404],
    ["POST", `/audit/reviews/${NOBODY}/close`, {}, 3, 404],
    ["GET", "/audit/tests", undefined, 1, 200],
    ["GET", "/audit/tests/no-self-change", undefined, 1, 200],
    ["POST", "/audit/tests/run", undefined, 2, 200],
    ["PATCH", "/audit/tests/no-such-test", {}, 3, 404],
    ["GET", "/audit/audits", undefined, 1, 200],
    ["GET", `/audit/audits/${NOBODY}`, undefined, 1, 404],
    ["GET", `/audit/audits/${NOBODY}/evidence`, undefined, 1, 404],
    ["POST", "/audit/audits", {}, 3, 400],
    ["POST", `/audit/audits/${NOBODY}/members`, {}, 3, 400],
    ["POST", `/audit/audits/${NOBODY}/requests/${NOBODY}/answer`, {}, 2, 400],
  ]

  const wrong: string[] = []
  for (const who of WHO) {
    const page = await as(who)
    for (const [method, path, body, lowest, admitted] of ROUTES) {
      const want = RANK[who] >= lowest ? admitted : 403
      const got = (await call(page, method, path, body)).status
      if (got !== want) wrong.push(`${who} ${method} ${path}: ${got}, wanted ${want}`)
    }
    const me = (await call(page, "GET", "/auth/me")).body as { roles: string[] }
    const guardianRoles = me.roles.filter((r) => r.startsWith("guardian-")).sort()
    expect(guardianRoles.length, `${who}'s roles: the composites below its own`).toBe(RANK[who] + 1)
  }
  expect(wrong).toEqual([])
})
