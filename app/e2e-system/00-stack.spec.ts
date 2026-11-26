import { lookup } from "node:dns/promises"

import { expect, test } from "@playwright/test"

import { docker } from "./support/docker"
import { BASE, secret, service } from "./support/env"
import { Machine } from "./support/machine"

/**
 * The stack before anybody uses it: sealed, routed as a deployment is,
 * holding Keycloak's account-management client to its four roles and the
 * admin API scope, and Keycloak's own administrators to a one-time code.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

test("nothing in the run can reach anything outside this host", async () => {
  // The runner itself: no route out, and no name resolves outside the stack.
  await expect(lookup("github.com")).rejects.toThrow()
  await expect(fetch("https://1.1.1.1", { signal: AbortSignal.timeout(5_000) })).rejects.toThrow()

  // Every container of the stack, by whatever it has to dial with.
  const node = "fetch('https://1.1.1.1',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(3))"
  expect(docker(["exec", service("api"), "node", "-e", node]).code, "api").toBe(3)
  expect(docker(["exec", service("app"), "node", "-e", node]).code, "app").toBe(3)
  expect(docker(["exec", service("keycloak"), "bash", "-c", "timeout 5 bash -c '</dev/tcp/1.1.1.1/443'"]).code, "keycloak").not.toBe(0)
  expect(docker(["exec", service("caddy"), "wget", "-q", "-T", "5", "-O", "/dev/null", "https://1.1.1.1"]).code, "caddy").not.toBe(0)
})

test("a machine reaches the stack as guardian.test, and trusts it only through the stack's CA", async () => {
  const probe = await new Machine("probe").start({ trustCa: false })
  try {
    // Nothing outside resolves or answers here, the production bootstrap host included.
    expect(probe.run(["getent", "hosts", "genesis.veilnet.com.au"]).code).not.toBe(0)
    expect(probe.run(["curl", "-sS", "--max-time", "5", "https://1.1.1.1"]).code).not.toBe(0)

    const discovery = ["curl", "-fsS", "--max-time", "10", `${BASE}/auth/realms/guardian/.well-known/openid-configuration`]
    expect(probe.run(discovery).code, "without the CA").not.toBe(0)
    probe.trustCa()
    const answer = probe.run(discovery)
    expect(answer.code, answer.out).toBe(0)
    expect(JSON.parse(answer.out).issuer).toBe(`${BASE}/auth/realms/guardian`)
  } finally {
    probe.remove()
  }
})

test("caddy routes only what it should", async ({ request }) => {
  const node = "00000000-0000-4000-8000-000000000000"
  // The renewal route reaches the API, which refuses a bearer it never issued.
  const renew = await request.post(`/nodes/${node}/credential`, {
    headers: { Authorization: `Bearer ${node}.not-a-secret` },
    data: { anchorId: "anchor1none" },
  })
  expect(renew.status()).not.toBe(404)
  expect((await renew.json()).statusCode).toBe(renew.status())
  // Nothing else of the API is on the network.
  for (const path of [`/nodes/${node}/credential`, "/guardian", "/health/ready"]) {
    const res = await request.get(path)
    expect(res.status(), path).toBe(404)
    expect(res.headers()["content-type"], path).toContain("text/html")
  }
})

test("the BFF refuses what it should", async ({ request }) => {
  expect((await request.get("/api/guardian/realms")).status()).toBe(401)
  expect((await request.get("/api/guardian/accounts")).status()).toBe(401)
  expect((await request.get("/api/guardian/nodes/x/credential")).status()).toBe(404)
  // A write from another origin is refused before a session is even looked at.
  const res = await request.post("/api/guardian/accounts", {
    headers: { Origin: "https://evil.example" },
    data: { username: "never", firstName: "N", lastName: "E", role: "guardian-admin" },
  })
  expect(res.status()).toBe(403)
})

test("Keycloak's account-management client holds its four roles, the admin API scope, and nothing more", async () => {
  // As the bootstrap admin, through kcadm in Keycloak's own container; the
  // password goes in on stdin and never on a command line.
  const r = docker(
    [
      "exec", "-i", service("keycloak"), "bash", "-c",
      [
        "read -r KC_PW; read -r KC_TS",
        "kc() { /opt/keycloak/bin/kcadm.sh \"$@\" --config /tmp/system-kcadm.config; }",
        "kc config truststore --trustpass \"$KC_TS\" /opt/keycloak/tls/truststore.p12 >/dev/null",
        "kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin --password \"$KC_PW\" >/dev/null 2>&1",
        "kc get-roles -r guardian --uusername service-account-guardian-accounts --cclientid realm-management --fields name --format csv --noquotes",
        "kc get-roles -r guardian --uusername service-account-guardian-accounts --fields name --format csv --noquotes | grep -c '^guardian-' || true",
        // Its client's default scopes, on one line: Keycloak's admin API takes
        // only a token carrying kc-admin-api (26.8.2 on).
        "id=$(kc get clients -r guardian -q clientId=guardian-accounts --fields id --format csv --noquotes)",
        "echo \"scopes=$(kc get clients/$id/default-client-scopes -r guardian --fields name --format csv --noquotes | sort | paste -sd, -)\"",
        "rm -f /tmp/system-kcadm.config",
      ].join("\n"),
    ],
    { input: `${secret("keycloak_bootstrap_password")}\n${secret("keycloak_truststore_password")}\n` }
  )
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)
  const lines = r.out.trim().split("\n")
  expect(lines.pop()).toBe("scopes=kc-admin-api")
  const guardianRoles = Number(lines.pop())
  expect(lines.sort()).toEqual(["manage-users", "query-users", "view-clients", "view-users"])
  // It holds no guardian role of its own: it acts on people, and is not one.
  expect(guardianRoles).toBe(0)
})

test("Keycloak's audit client holds view-events, the admin API scope, and nothing more", async () => {
  // setup.sh made it, or the template did: the stack is set up from scratch.
  const r = docker(
    [
      "exec", "-i", service("keycloak"), "bash", "-c",
      [
        "read -r KC_PW; read -r KC_TS",
        "kc() { /opt/keycloak/bin/kcadm.sh \"$@\" --config /tmp/system-kcadm-audit.config; }",
        "kc config truststore --trustpass \"$KC_TS\" /opt/keycloak/tls/truststore.p12 >/dev/null",
        "kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin --password \"$KC_PW\" >/dev/null 2>&1",
        "echo \"management=$(kc get-roles -r guardian --uusername service-account-guardian-audit --cclientid realm-management --fields name --format csv --noquotes | sort | paste -sd, -)\"",
        "echo \"realm=$(kc get-roles -r guardian --uusername service-account-guardian-audit --fields name --format csv --noquotes | grep -c '^guardian-' || true)\"",
        "id=$(kc get clients -r guardian -q clientId=guardian-audit --fields id --format csv --noquotes)",
        "echo \"scopes=$(kc get clients/$id/default-client-scopes -r guardian --fields name --format csv --noquotes | sort | paste -sd, -)\"",
        "echo \"flows=$(kc get clients/$id -r guardian --fields standardFlowEnabled,directAccessGrantsEnabled,implicitFlowEnabled,serviceAccountsEnabled --format csv --noquotes)\"",
        // The outside auditor's role: outside the ladder, inside no composite.
        "echo \"external=$(kc get roles/guardian-external-auditor -r guardian --fields composite --format csv --noquotes)\"",
        "echo \"inladder=$(for r in guardian-admin guardian-manager guardian-auditor guardian-user; do kc get roles/$r/composites -r guardian --fields name --format csv --noquotes; done | grep -c '^guardian-external-auditor$' || true)\"",
        "rm -f /tmp/system-kcadm-audit.config",
      ].join("\n"),
    ],
    { input: `${secret("keycloak_bootstrap_password")}\n${secret("keycloak_truststore_password")}\n` }
  )
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)
  const out = Object.fromEntries(
    r.out
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  )
  expect(out).toEqual({
    management: "view-events",
    realm: "0",
    scopes: "kc-admin-api",
    flows: "false,false,false,true",
    external: "false",
    inladder: "0",
  })
})

test("Keycloak's master realm has every administrator made in it set up a one-time code", async () => {
  // setup.sh makes CONFIGURE_TOTP a default action there, and holds the realm
  // to guardian's TOTP policy: Keycloak's own defaults ask for neither.
  const r = docker(
    [
      "exec", "-i", service("keycloak"), "bash", "-c",
      [
        "read -r KC_PW; read -r KC_TS",
        "kc() { /opt/keycloak/bin/kcadm.sh \"$@\" --config /tmp/system-kcadm-master.config; }",
        "kc config truststore --trustpass \"$KC_TS\" /opt/keycloak/tls/truststore.p12 >/dev/null",
        "kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin --password \"$KC_PW\" >/dev/null 2>&1",
        "echo \"totp=$(kc get authentication/required-actions/CONFIGURE_TOTP -r master --fields enabled,defaultAction --format csv --noquotes)\"",
        "echo \"policy=$(kc get realms/master --fields otpPolicyType,otpPolicyAlgorithm,otpPolicyDigits,otpPolicyPeriod --format csv --noquotes)\"",
        "rm -f /tmp/system-kcadm-master.config",
      ].join("\n"),
    ],
    { input: `${secret("keycloak_bootstrap_password")}\n${secret("keycloak_truststore_password")}\n` }
  )
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)
  expect(r.out.trim().split("\n")).toEqual(["totp=true,true", "policy=totp,HmacSHA256,6,30"])
})
