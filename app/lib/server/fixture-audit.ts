import { fixtureCsv, fixtureCsvName, fixturePage } from "@/lib/server/fixture-paging"
import type {
  ApiAccount,
  ApiCatalogue,
  ApiKeycloakChange,
  ApiKeycloakRecords,
  ApiPack,
  ApiReviewDetail,
  ApiSignIn,
  ApiSigningKey,
} from "@/lib/guardian/api-types"
import type { Attachment } from "@/lib/server/fixture-inventory"

/** A refusal the audit routes answer, as the API words it. */
export class AuditRefusal extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** A file the audit routes hand back, as the API sends one. */
export class AuditFile {
  constructor(readonly file: Attachment) {}
}

/** Where the operators sign in from, as caddy sees them. */
const OFFICE = "10.4.0.12"

/**
 * Keycloak's own records as guardian keeps them (`/audit/…`), drawn from the
 * fixture's people so the two agree: each account's last sign-in is the
 * newest `LOGIN` here, and the one Keycloak has locked out failed after it.
 * The two service accounts' token requests are here too, as Keycloak keeps
 * them, and a sign-in read leaves them out as the API does.
 */
export function createFixtureAudit(accounts: () => ApiAccount[]) {
  const signIn = (n: number, at: string, type: string, username: string | null, extra: Partial<ApiSignIn> = {}): ApiSignIn => {
    const account = accounts().find((a) => a.username === username)
    return {
      id: `k${String(n).padStart(4, "0")}`,
      at,
      type,
      username,
      userId: account?.id ?? null,
      client: "guardian-app",
      ipAddress: OFFICE,
      error: null,
      details: username ? { username, auth_method: "openid-connect" } : {},
      ...extra,
    }
  }

  const signIns = (): ApiSignIn[] => {
    let n = 0
    const rows: ApiSignIn[] = []
    for (const a of accounts()) {
      if (!a.lastSignInAt) continue
      rows.push(signIn(++n, a.lastSignInAt, "LOGIN", a.username))
      // The same person a day earlier, and their sign-out.
      const before = new Date(Date.parse(a.lastSignInAt) - 86_400_000).toISOString()
      rows.push(signIn(++n, before, "LOGIN", a.username))
      rows.push(signIn(++n, new Date(Date.parse(before) + 3_600_000).toISOString(), "LOGOUT", a.username))
    }
    rows.push(
      signIn(++n, "2026-10-29T07:41:00Z", "LOGIN_ERROR", "s.ibarra", { error: "invalid_user_credentials", ipAddress: "10.4.0.31" }),
      signIn(++n, "2026-10-29T07:41:40Z", "LOGIN_ERROR", "s.ibarra", { error: "invalid_user_credentials", ipAddress: "10.4.0.31" }),
      signIn(++n, "2026-10-29T07:42:15Z", "LOGIN_ERROR", "s.ibarra", { error: "user_temporarily_disabled", ipAddress: "10.4.0.31" }),
      signIn(++n, "2026-11-01T22:10:00Z", "LOGIN_ERROR", "admin", { error: "user_not_found", ipAddress: "203.0.113.50" }),
      signIn(++n, "2026-11-03T06:00:00Z", "CLIENT_LOGIN", "service-account-guardian-accounts", { client: "guardian-accounts", ipAddress: "172.20.0.5" }),
      signIn(++n, "2026-11-03T06:00:05Z", "CLIENT_LOGIN", "service-account-guardian-audit", { client: "guardian-audit", ipAddress: "172.20.0.5" })
    )
    return rows
  }

  const CHANGES: ApiKeycloakChange[] = [
    { id: "a0001", at: "2026-09-22T15:40:01Z", operation: "CREATE", resourceType: "USER", resourcePath: "users/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0004", actor: "service-account-guardian-accounts", actorId: "sa-accounts", ipAddress: "172.20.0.5", error: null },
    { id: "a0002", at: "2026-09-18T07:02:01Z", operation: "UPDATE", resourceType: "USER", resourcePath: "users/0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0005", actor: "service-account-guardian-accounts", actorId: "sa-accounts", ipAddress: "172.20.0.5", error: null },
    // Made around guardian, in Keycloak's own console: it shows here, and in no record of guardian's.
    { id: "a0003", at: "2026-10-04T12:30:00Z", operation: "UPDATE", resourceType: "REALM", resourcePath: "realms/guardian", actor: "kc-break-glass", actorId: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0006", ipAddress: "10.4.0.40", error: null },
  ]

  const records = (): ApiKeycloakRecords => {
    const ins = signIns().map((s) => s.at).sort()
    const ch = CHANGES.map((c) => c.at).sort()
    return {
      configured: true,
      syncedAt: "2026-11-03T06:05:00Z",
      error: null,
      failedAt: null,
      signIns: { oldest: ins[0] ?? null, newest: ins.at(-1) ?? null },
      changes: { oldest: ch[0] ?? null, newest: ch.at(-1) ?? null },
    }
  }

  const filtered = (query: URLSearchParams) => {
    const type = query.get("type")
    return signIns().filter((s) => (type ? s.type === type : s.type !== "CLIENT_LOGIN"))
  }

  const packs: ApiPack[] = [
    { id: "5f1c0a2e-0000-4000-8000-00000000a001", status: "complete", builtBy: "r.okafor", sourceAddr: OFFICE, startedAt: "2026-10-01T09:00:00Z", finishedAt: "2026-10-01T09:00:41Z", period: { from: "2025-07-01T00:00:00Z", to: "2026-07-01T00:00:00Z" }, frameworks: ["soc2", "iso27001"], realms: [], signatures: [{ algorithm: "ES384", keyId: KEYS[0].id }, { algorithm: "ML-DSA-87", keyId: KEYS[1].id }], error: null },
  ]
  let keys = [...KEYS]
  const reviews: ApiReviewDetail[] = []
  const summary = ({ rows, ...review }: ApiReviewDetail) => ({ ...review, items: rows.length, decided: rows.filter((r) => r.decision).length })

  return (method: string, parts: string[], query: URLSearchParams): unknown => {
    const [, what, id] = parts
    // No audit is open in the fixture fleet.
    if (what === "audits" && method === "GET" && !id) return []
    if (what === "tests") {
      const [, , tid, sub] = parts
      if (method === "POST" && tid === "run") return TESTS
      if (method === "GET" && !tid) return TESTS
      const test = TESTS.find((t) => t.id === tid)
      if (!test) return undefined
      if (method === "GET" && !sub) {
        return { ...test, items: test.found ? [{ label: "t.nguyen", detail: "Has not set up an authenticator" }] : [], history: [{ at: test.since, status: test.status, total: test.total, found: test.found }] }
      }
      if (method === "PATCH") return test
      return undefined
    }
    if (what === "reviews") {
      const me = accounts().find((a) => a.self)!
      const [, , rid, sub, accountId] = parts
      const review = reviews.find((r) => r.id === rid)
      if (method === "POST" && !rid) {
        const r: ApiReviewDetail = {
          id: `5f1c0a2e-0000-4000-8000-${String(reviews.length + 1).padStart(12, "0")}`,
          title: "Access review",
          status: "open",
          period: { from: query.get("from"), to: query.get("to") },
          startedBy: me.username,
          startedAt: "2026-11-03T06:20:00Z",
          closedBy: null,
          closedAt: null,
          noIndependentReviewer: false,
          note: null,
          items: 0,
          decided: 0,
          rows: accounts().map((a) => ({ accountId: a.id, username: a.username, role: a.role, enabled: a.enabled, pending: [...a.pending], federated: a.federated, protected: a.protected, machines: 0, certificates: 0, accessChanges: 0, lastSignInAt: a.lastSignInAt, decision: null, decidedBy: null, decidedAt: null, note: null })),
        }
        reviews.unshift(r)
        return { ...r, ...summary(r) }
      }
      if (method === "GET" && !rid) return reviews.map(summary)
      if (!review) return undefined
      if (method === "GET" && !sub) return { ...review, ...summary(review) }
      if (method === "PATCH" && sub === "items") {
        const row = review.rows.find((r) => r.accountId === accountId)
        if (!row) return undefined
        if (row.accountId === me.id) throw new AuditRefusal(409, "That is your own account: another admin reviews it.")
        Object.assign(row, { decision: "keep", decidedBy: me.username, decidedAt: "2026-11-03T06:21:00Z" })
        return row
      }
      if (method === "POST" && sub === "close") {
        Object.assign(review, { status: "closed", closedBy: me.username, closedAt: "2026-11-03T06:30:00Z", noIndependentReviewer: true })
        return { ...review, ...summary(review) }
      }
      return undefined
    }
    if (method === "POST" && what === "signing-keys" && id === "rotate") {
      const at = "2026-11-03T06:10:00Z"
      keys = [
        ...keys.filter((k) => !k.retiredAt).map((k) => ({ ...k, id: k.id.split("").reverse().join(""), createdAt: at })),
        ...keys.map((k) => (k.retiredAt ? k : { ...k, retiredAt: at })),
      ]
      return keys.filter((k) => !k.retiredAt)
    }
    if (method !== "GET") return undefined
    if (what === "signing-keys") return keys
    if (what === "packs" && !id) return packs
    if (what === "packs" && id === "new") {
      return new AuditFile({ type: "application/zip", filename: fixtureCsvName("evidence-pack", query).replace(/\.csv$/, ".zip"), text: EMPTY_ZIP })
    }
    if (what === "packs" && id) return packs.find((p) => p.id === id) ?? undefined
    if (what === "evidence" && !id) return CATALOGUE.evidence.map((e) => ({ ...e, available: e.id !== "access-review" }))
    if (what === "evidence" && id) {
      return new AuditFile({ type: "text/csv; charset=utf-8", filename: fixtureCsvName(id, query), text: `item\r\n${id}\r\n` })
    }
    if (what === "catalogue") return CATALOGUE
    if (what === "keycloak") return records()
    if (what === "sign-ins") return fixturePage(filtered(query), query)
    if (what === "sign-ins.csv") {
      return new AuditFile({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("sign-ins", query),
        text: fixtureCsv(
          ["at", "type", "username", "user_id", "client", "ip_address", "error", "details"],
          filtered(query),
          query,
          (s) => [s.at, s.type, s.username, s.userId, s.client, s.ipAddress, s.error, JSON.stringify(s.details)]
        ),
      })
    }
    if (what === "keycloak-changes") return fixturePage(CHANGES, query)
    if (what === "keycloak-changes.csv") {
      return new AuditFile({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("keycloak-changes", query),
        text: fixtureCsv(
          ["at", "operation", "resource_type", "resource_path", "actor", "actor_id", "ip_address", "error"],
          CHANGES,
          query,
          (c) => [c.at, c.operation, c.resourceType, c.resourcePath, c.actor, c.actorId, c.ipAddress, c.error]
        ),
      })
    }
    return undefined
  }
}

/**
 * A slice of the API's catalogue (`api/src/audit/catalogue/`), enough for the
 * console to lay out: the API's is the one that counts, and is reviewed there.
 */
const CATALOGUE: ApiCatalogue = {
  version: "2026.11.2",
  frameworks: [
    {
      id: "soc2",
      name: "SOC 2",
      edition: "Trust Services Criteria 2017 (points of focus revised 2022)",
      controls: [
        { id: "CC6.1", title: "Access is limited to identified and authenticated people and machines", coverage: "evidence", evidence: ["people-roles", "sign-ins", "machine-inventory", "platform-configuration"], tests: ["everyone-has-an-authenticator", "named-commissioner"], gaps: [], status: "attention" },
        { id: "CC6.3", title: "Access is changed and removed by role, with least privilege", coverage: "evidence", evidence: ["access-changes", "privileged-accounts", "revocations", "access-review"], tests: ["no-self-change", "fewest-admins"], gaps: [], status: "passing" },
        { id: "CC6.6", title: "The system boundary is protected from outside threats", coverage: "evidence", evidence: ["platform-configuration", "blocks-in-force"], tests: ["blocks-have-reasons"], gaps: [6], status: "passing" },
        { id: "CC6.7", title: "Data in transit is restricted and protected", coverage: "evidence", evidence: ["cbom", "tls-probes", "certificate-inventory"], tests: ["no-weak-transport", "endpoints-hold-pqc"], gaps: [], status: "failing" },
        { id: "CC7.3", title: "Security events are evaluated", coverage: "partial", evidence: ["sign-ins", "credential-renewals"], tests: ["no-refused-renewals"], gaps: [], note: "Guardian keeps the events; evaluating them is the entity's process.", status: "attention" },
      ],
      outside: ["CC1.1", "CC1.2", "CC1.3", "CC1.4", "CC1.5", "CC2.1", "CC2.2", "CC2.3", "CC9.1", "CC9.2"],
    },
    {
      id: "iso27001",
      name: "ISO/IEC 27001",
      edition: "ISO/IEC 27001:2022, Annex A",
      controls: [
        { id: "5.18", title: "Access rights are granted, reviewed and removed", coverage: "evidence", evidence: ["access-changes", "access-review", "revocations"], tests: ["no-self-change", "changes-settled"], gaps: [], status: "passing" },
        { id: "8.24", title: "Cryptography is used to rule", coverage: "evidence", evidence: ["cbom", "certificate-inventory", "key-management-record", "tls-probes"], tests: ["no-weak-transport", "authorities-sign-with-ml-dsa"], gaps: [1, 17, 18], status: "failing" },
      ],
      outside: ["5.1", "5.2", "5.3", "6.1", "7.1"],
    },
  ],
  evidence: [
    { id: "people-roles", name: "People and roles", kind: "snapshot", description: "Every account, its role, whether it may sign in, its sign-in setup and last sign-in." },
    { id: "access-changes", name: "Access changes", kind: "log", description: "Accounts made, re-roled, disabled, enabled, reset, deleted, signed out and unlocked." },
    { id: "cbom", name: "Cryptographic inventory", kind: "snapshot", description: "A CycloneDX CBOM per realm." },
    { id: "sign-ins", name: "Sign-ins", kind: "log", description: "Keycloak's record of every sign-in and failed one, as guardian keeps it." },
  ],
  tests: [
    { id: "no-weak-transport", title: "No traffic in the clear or below TLS 1.2", area: "discover" },
    { id: "everyone-has-an-authenticator", title: "Everyone who can sign in has an authenticator", area: "manage" },
    { id: "blocks-have-reasons", title: "Every block in force has a reason", area: "protect" },
  ],
  gaps: [
    { number: 1, title: "Hops behind caddy run over plaintext HTTP", status: "open", against: ["nist-800-53:SC-8", "iso27001:8.24"] },
    { number: 6, title: "The renewal route, the CA distribution point and the collector are reachable from the network", status: "open", against: ["soc2:CC6.6"] },
  ],
}

/** An empty zip, as fixtures answer a pack: its end-of-directory record alone. */
const EMPTY_ZIP = "PK\u0005\u0006" + "\u0000".repeat(18)

/** The fixture's two signing keys, as the API lists them. */
const KEYS: ApiSigningKey[] = [
  { id: "9c41d2a7e0b3f6c58d1e2a4b7c9f0e3d6a8b1c4e7f2a5d8b0c3e6f9a1b4d7e0f", algorithm: "ES384", publicPem: "-----BEGIN PUBLIC KEY-----\nMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE\n-----END PUBLIC KEY-----\n", createdAt: "2026-06-02T09:20:00Z", retiredAt: null },
  { id: "3e7a0c5f9b2d8e1a4c6f0b3d7e9a2c5f8b1d4e7a0c3f6b9d2e5a8c1f4b7d0e3a", algorithm: "ML-DSA-87", publicPem: "-----BEGIN PUBLIC KEY-----\nMIIKMjALBglghkgBZQMEAxMDggohAA==\n-----END PUBLIC KEY-----\n", createdAt: "2026-06-02T09:20:00Z", retiredAt: null },
]

/** The tests as they last ran, consistent with the fixture fleet. */
const TESTS = [
  { id: "no-weak-transport", title: "No traffic in the clear or below TLS 1.2", area: "discover", status: "failing", since: "2026-09-21T08:00:00Z", total: 43, found: 6 },
  { id: "no-expired-machine-credential", title: "No commissioned machine runs on an expired credential", area: "protect", status: "failing", since: "2026-10-27T08:00:00Z", total: 17, found: 1 },
  { id: "everyone-has-an-authenticator", title: "Everyone who can sign in has an authenticator", area: "manage", status: "attention", since: "2026-09-22T16:00:00Z", total: 5, found: 1 },
  { id: "no-self-change", title: "No one changes their own access", area: "manage", status: "passing", since: "2026-06-02T09:00:00Z", total: 23, found: 0 },
].map((t) => ({ ...t, checkedAt: "2026-11-03T06:00:00Z", owner: null, deadlineDays: null, overdue: false })) as {
  id: string; title: string; area: "discover" | "protect" | "manage"; status: "passing" | "attention" | "failing"; since: string; checkedAt: string; total: number; found: number; owner: string | null; deadlineDays: number | null; overdue: boolean
}[]
