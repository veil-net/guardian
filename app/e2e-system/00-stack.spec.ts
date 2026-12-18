import { lookup } from "node:dns/promises"

import { expect, test } from "@playwright/test"

import { docker } from "./support/docker"
import { BASE, service } from "./support/env"
import { kcadm } from "./support/keycloak"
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
  // /oauth/authorize accepts GET/HEAD only, and refuses non-agent client IDs or
  // malformed redirect URIs before offering sign-in.
  for (const method of ["POST", "PUT", "DELETE"] as const) {
    const res = await request.fetch("/oauth/authorize", { method })
    expect(res.status(), method).toBe(405)
    expect(res.headers()["allow"], method).toBe("GET, HEAD")
  }
  const badAuth = await request.get(
    "/oauth/authorize?client_id=guardian-app&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&response_type=code"
  )
  expect(badAuth.status()).toBe(200)
  const badAuthHtml = await badAuth.text()
  // Next.js App Router includes the requested URL's query string in its
  // <script> flight router state; rendered markup must never reflect it, and
  // neither markup nor flight payload may carry a /api/auth/login?next= link.
  const visibleHtml = badAuthHtml.replace(/<script[\s\S]*?<\/script>/gi, "")
  expect(visibleHtml).toContain("This client can’t be linked")
  expect(visibleHtml).not.toContain("Sign in to link an AI client")
  expect(visibleHtml).not.toContain("evil.example")
  expect(badAuthHtml).not.toContain("/api/auth/login?next=")
  // Security headers and stripped origin stack headers on root and console pages.
  for (const path of ["/", "/login"]) {
    const res = await request.get(path, { maxRedirects: 0 })
    const h = res.headers()
    expect(h["strict-transport-security"], path).toBe("max-age=31536000; includeSubDomains")
    for (const leaked of ["server", "via", "x-nextjs-cache", "x-nextjs-prerender", "x-nextjs-stale-time"]) {
      expect(h[leaked], `${path} leaked ${leaked}`).toBeUndefined()
    }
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
  // As the bootstrap admin, through kcadm in Keycloak's own container.
  const r = kcadm([
    "kc get-roles -r guardian --uusername service-account-guardian-accounts --cclientid realm-management --fields name --format csv --noquotes",
    "kc get-roles -r guardian --uusername service-account-guardian-accounts --fields name --format csv --noquotes | grep -c '^guardian-' || true",
    // Its client's default scopes, on one line: Keycloak's admin API takes
    // only a token carrying kc-admin-api (26.8.2 on).
    "id=$(kc get clients -r guardian -q clientId=guardian-accounts --fields id --format csv --noquotes)",
    "echo \"scopes=$(kc get clients/$id/default-client-scopes -r guardian --fields name --format csv --noquotes | sort | paste -sd, -)\"",
  ])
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
  const r = kcadm([
    "echo \"management=$(kc get-roles -r guardian --uusername service-account-guardian-audit --cclientid realm-management --fields name --format csv --noquotes | sort | paste -sd, -)\"",
    "echo \"realm=$(kc get-roles -r guardian --uusername service-account-guardian-audit --fields name --format csv --noquotes | grep -c '^guardian-' || true)\"",
    "id=$(kc get clients -r guardian -q clientId=guardian-audit --fields id --format csv --noquotes)",
    "echo \"scopes=$(kc get clients/$id/default-client-scopes -r guardian --fields name --format csv --noquotes | sort | paste -sd, -)\"",
    "echo \"flows=$(kc get clients/$id -r guardian --fields standardFlowEnabled,directAccessGrantsEnabled,implicitFlowEnabled,serviceAccountsEnabled --format csv --noquotes)\"",
    // The outside auditor's role: outside the ladder, inside no composite.
    "echo \"external=$(kc get roles/guardian-external-auditor -r guardian --fields composite --format csv --noquotes)\"",
    "echo \"inladder=$(for r in guardian-admin guardian-manager guardian-auditor guardian-user; do kc get roles/$r/composites -r guardian --fields name --format csv --noquotes; done | grep -c '^guardian-external-auditor$' || true)\"",
  ])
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
  const r = kcadm([
    "echo \"totp=$(kc get authentication/required-actions/CONFIGURE_TOTP -r master --fields enabled,defaultAction --format csv --noquotes)\"",
    "echo \"policy=$(kc get realms/master --fields otpPolicyType,otpPolicyAlgorithm,otpPolicyDigits,otpPolicyPeriod --format csv --noquotes)\"",
  ])
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)
  expect(r.out.trim().split("\n")).toEqual(["totp=true,true", "policy=totp,HmacSHA256,6,30"])
})

test("Keycloak's guardian realm disables admin-cli and refuses password grants on it", async ({ request }) => {
  // Keycloak synthesises a public direct-grant admin-cli in every new realm unless
  // the template disables it and setup.sh reconciles it. master's admin-cli stays
  // enabled for kcadm and bootstrap-admin replacement.
  const r = kcadm([
    "gid=$(kc get clients -r guardian -q clientId=admin-cli --fields id --format csv --noquotes)",
    "echo \"guardian=$(kc get clients/$gid -r guardian --fields enabled,directAccessGrantsEnabled --format csv --noquotes)\"",
    "mid=$(kc get clients -r master -q clientId=admin-cli --fields id --format csv --noquotes)",
    "echo \"master=$(kc get clients/$mid -r master --fields enabled,directAccessGrantsEnabled --format csv --noquotes)\"",
  ])
  expect(r.code, r.out.replace(/[A-Za-z0-9_-]{30,}/g, "…")).toBe(0)
  expect(r.out.trim().split("\n")).toEqual(["guardian=false,false", "master=true,true"])

  const token = await request.post("/auth/realms/guardian/protocol/openid-connect/token", {
    form: {
      client_id: "admin-cli",
      grant_type: "password",
      username: "admin",
      password: "wrong-password",
    },
  })
  expect([400, 401]).toContain(token.status())
  const body = (await token.json()) as { error?: string }
  // Never invalid_grant (which would mean client validation passed and reached credential checking).
  expect(["invalid_client", "unauthorized_client"]).toContain(body.error)
})
