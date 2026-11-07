import { fixtureCsv, fixtureCsvName, fixturePage } from "@/lib/server/fixture-paging"
import type { ApiAccount, ApiKeycloakChange, ApiKeycloakRecords, ApiSignIn } from "@/lib/guardian/api-types"
import type { Attachment } from "@/lib/server/fixture-inventory"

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

  return (method: string, parts: string[], query: URLSearchParams): unknown => {
    const [, what] = parts
    if (method !== "GET") return undefined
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
