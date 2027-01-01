import { fixtureCsv, fixtureCsvName, fixturePage } from "@/lib/server/fixture-paging"
import type {
  ApiAccount,
  ApiAuditDetail,
  ApiAuditEvidenceItem,
  ApiAuditRequest,
  ApiAuditSummary,
  ApiAuditTest,
  ApiAuditTestDetail,
  ApiCatalogue,
  ApiCatalogueControl,
  ApiKeycloakChange,
  ApiKeycloakRecords,
  ApiPack,
  ApiReviewDetail,
  ApiReviewItem,
  ApiSignIn,
  ApiSigningKey,
} from "@/lib/guardian/api-types"
import { OUTSIDE_AUDITOR } from "@/lib/guardian/fixtures"
import { getNow } from "@/lib/guardian/format"
import type { Attachment } from "@/lib/server/fixture-inventory"
import { FixtureRefusal } from "@/lib/server/fixture-refusal"

/** A file the audit routes hand back, as the API sends one. */
export class AuditFile {
  constructor(readonly file: Attachment) {}
}

/** Where the operators sign in from, as caddy sees them. */
const OFFICE = "10.4.0.12"

/**
 * Who asks, as the fixture console was signed in (`guardian_fixture_role`):
 * a role of the ladder, or an outside auditor holding
 * guardian-external-auditor alone. The fleet's admin when unset.
 */
export interface FixtureCaller {
  role?: string
  headers?: Record<string, string>
}

/** The outside auditor's Keycloak id: a member of the open audit, and of nothing else. */
const OUTSIDER_ID = "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0007"

/** The instant the audit fixtures stand at: their tests last ran then. */
const AUDIT_NOW = "2026-11-03T06:00:00Z"

/** How far apart the API's scheduled test runs are. */
const HOUR = 3_600_000

/**
 * The audit area as the API answers it (`/audit/…`), over the fixture fleet:
 *
 * - Keycloak's own records as guardian keeps them, drawn from the fixture's
 *   people so the two agree: each account's last sign-in is the newest `LOGIN`
 *   here, and the one Keycloak has locked out failed after it. The two service
 *   accounts' token requests are here too, as Keycloak keeps them, and a
 *   sign-in read leaves them out as the API does;
 * - the catalogue, every requirement's status worked out from its tests' last
 *   run as the API works it out; the tests, with what each found, its history,
 *   and an owner and deadline an admin sets;
 * - the evidence items, single downloads, the packs built (one more for every
 *   pack asked for) and the keys that sign them;
 * - access reviews, separation of duties as the API enforces it: nobody decides
 *   their own row, and the admin who started it no admin's; closing is for an
 *   admin other than the starter, or the starter when no other is enabled now,
 *   once every row some admin may decide is decided; a row nobody may decide
 *   stays open, and the review closes saying it had no independent reviewer;
 * - the auditor workspace: an outside auditor lists the audits it is a member
 *   of, raises and decides requests in them, and gets 404 for any other.
 */
export function createFixtureAudit(accounts: () => ApiAccount[]) {
  // A clock for what is done here: each write a minute after the last, from the fixtures' latest run.
  let tick = 0
  const at = () => new Date(Date.parse(AUDIT_NOW) + ++tick * 60_000).toISOString()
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

  /**
   * `?type` for one of Keycloak's types, and `?user` for one person's by Keycloak id, as the API filters them; `only`,
   * the accounts a manager reads the sign-ins of (null: everyone's).
   */
  const filtered = (query: URLSearchParams, only: ReadonlySet<string> | null) => {
    const type = query.get("type")
    const user = query.get("user")
    return signIns().filter(
      (s) =>
        (type ? s.type === type : s.type !== "CLIENT_LOGIN") &&
        (!user || s.userId === user) &&
        (!only || (s.userId !== null && only.has(s.userId)))
    )
  }

  // --- tests -------------------------------------------------------------
  const tests: TestState[] = TESTS.map((t) => ({ ...t, history: [...t.history], items: [...t.items] }))
  const testView = (t: TestState): ApiAuditTest => ({
    id: t.id,
    title: t.title,
    area: t.area,
    status: t.status,
    since: t.since,
    checkedAt: t.checkedAt,
    // The next whole hour by the fixtures' clock, as the hourly runs fall on it: the
    // console says it relative to that clock, so it reads the same on every run.
    nextRunAt: new Date((Math.floor(getNow() / HOUR) + 1) * HOUR).toISOString(),
    everySeconds: HOUR / 1000,
    total: t.total,
    found: t.found,
    owner: t.owner,
    deadlineDays: t.deadlineDays,
    overdue:
      t.status !== "passing" && t.since !== null && t.deadlineDays !== null && Date.parse(AUDIT_NOW) - Date.parse(t.since) > t.deadlineDays * 86_400_000,
  })
  const testDetail = (t: TestState): ApiAuditTestDetail => ({ ...testView(t), items: t.items, history: [...t.history].reverse() })

  // --- the catalogue, its statuses from the tests ---------------------------
  const statusOf = (ids: string[]): ApiCatalogueControl["status"] => {
    const found = ids.map((id) => tests.find((t) => t.id === id)?.status).filter((s): s is NonNullable<typeof s> => !!s)
    if (!found.length) return "untested"
    return found.includes("failing") ? "failing" : found.includes("attention") ? "attention" : "passing"
  }
  const catalogue = (): ApiCatalogue => ({
    version: "2026.11.4",
    frameworks: FRAMEWORKS.map((f) => ({ ...f, controls: f.controls.map((c) => ({ ...c, status: statusOf(c.tests) })) })),
    evidence: EVIDENCE,
    tests: tests.map(({ id, title, area }) => ({ id, title, area })),
    gaps: GAPS,
  })

  // --- packs and keys ------------------------------------------------------
  let keys = [...KEYS]
  const packs: ApiPack[] = [
    { id: "5f1c0a2e-0000-4000-8000-00000000a002", status: "aborted", builtBy: "s.ibarra", sourceAddr: "10.4.0.31", startedAt: "2026-10-28T09:10:00Z", finishedAt: "2026-10-28T09:10:12Z", period: { from: "2026-01-01T00:00:00Z", to: "2026-10-01T00:00:00Z" }, frameworks: ["cps234"], realms: ["field"], signatures: [], error: "The download ended before the pack was complete." },
    { id: "5f1c0a2e-0000-4000-8000-00000000a001", status: "complete", builtBy: "r.okafor", sourceAddr: OFFICE, startedAt: "2026-10-01T09:00:00Z", finishedAt: "2026-10-01T09:00:41Z", period: { from: "2025-07-01T00:00:00Z", to: "2026-07-01T00:00:00Z" }, frameworks: ["soc2", "iso27001"], realms: [], signatures: [{ algorithm: "ES384", keyId: KEYS[0].id }, { algorithm: "ML-DSA-87", keyId: KEYS[1].id }], error: null },
  ]
  const me = () => accounts().find((a) => a.self)!
  /** A pack asked for, recorded as the API records one: complete, signed with the keys in use. */
  const recordPack = (query: URLSearchParams, frameworks: string[], builtBy: string) => {
    const started = at()
    packs.unshift({
      id: `5f1c0a2e-0000-4000-8000-${String(0xa100 + packs.length).padStart(12, "0")}`,
      status: "complete",
      builtBy,
      sourceAddr: OFFICE,
      startedAt: started,
      finishedAt: started,
      period: { from: query.get("from"), to: query.get("to") },
      frameworks,
      realms: query.get("realms")?.split(",").filter(Boolean) ?? [],
      signatures: keys.filter((k) => !k.retiredAt).map((k) => ({ algorithm: k.algorithm, keyId: k.id })),
      error: null,
    })
  }
  const zip = (query: URLSearchParams) =>
    new AuditFile({ type: "application/zip", filename: fixtureCsvName("evidence-pack", query).replace(/\.csv$/, ".zip"), text: EMPTY_ZIP })

  // --- access reviews ------------------------------------------------------
  const reviews: ApiReviewDetail[] = seedReviews(accounts())
  const summary = ({ rows, ...review }: ApiReviewDetail) => ({ ...review, items: rows.length, decided: rows.filter((r) => r.decision).length })
  /** The enabled admins there are now, not as the review saw them: one disabled since decides nothing, and one made since may. */
  const adminsNow = () => accounts().filter((a) => a.enabled && a.role === "guardian-admin").map((a) => a.username)

  // --- the auditor workspace -----------------------------------------------
  const audits: ApiAuditDetail[] = seedAudits()
  let raised = 0
  const isMember = (a: ApiAuditDetail) => a.members.some((m) => m.subject === OUTSIDER_ID && !m.removedAt)
  /** An audit as the list answers it: who is admitted now, how many were removed, and its requests by status. */
  const auditOf = ({ members, requests, ...audit }: ApiAuditDetail): ApiAuditSummary => {
    const n = (status: ApiAuditRequest["status"]) => requests.filter((r) => r.status === status).length
    return {
      ...audit,
      admitted: members.filter((m) => !m.removedAt).map((m) => m.username),
      removed: members.filter((m) => m.removedAt).length,
      requestCounts: { open: n("open"), answered: n("answered"), accepted: n("accepted"), rejected: n("rejected") },
    }
  }

  return (
    method: string,
    parts: string[],
    query: URLSearchParams,
    body: unknown,
    caller: FixtureCaller = {},
    signInsOf: ReadonlySet<string> | null = null
  ): unknown => {
    const [, what, id] = parts
    const outsider = caller.role === "external-auditor"
    // The role policy for each route is the fixture backend's to check
    // (`ALLOWED` + `EFFECTIVE_ROLES`), as the API's roles guard checks it;
    // here, what in an audit an outside auditor may not do.
    const insiders = () => {
      if (outsider) throw new FixtureRefusal(403, "Forbidden resource")
    }
    const b = (body ?? {}) as Record<string, unknown>

    if (what === "audits") {
      const [, , aid, sub, rid, act] = parts
      if (method === "GET" && !aid) return audits.filter((a) => !outsider || isMember(a)).map(auditOf)
      if (method === "POST" && !aid) {
        insiders()
        const name = String(b.name ?? "").trim()
        const frameworks = (b.frameworks as string[] | undefined) ?? []
        if (!name || !frameworks.length || !b.from || !b.to) throw new FixtureRefusal(400, "A name, at least one framework and a period are required.")
        if (String(b.from) >= String(b.to)) throw new FixtureRefusal(400, "The start of the period must be before its end.")
        const audit: ApiAuditDetail = {
          id: `5f1c0a2e-0000-4000-8000-${String(0xc000 + audits.length + 1).padStart(12, "0")}`,
          name,
          frameworks,
          period: { from: String(b.from), to: String(b.to) },
          status: "open",
          createdBy: me().username,
          createdAt: at(),
          closedBy: null,
          closedAt: null,
          members: [],
          requests: [],
        }
        audits.unshift(audit)
        return auditOf(audit)
      }
      const audit = audits.find((a) => a.id === aid && (!outsider || isMember(a)))
      if (!audit) throw new FixtureRefusal(404, "Audit not found.")
      if (method === "GET" && !sub) return audit
      // Read whatever the audit's state, as a closed audit's evidence still is.
      if (method === "GET" && sub === "evidence" && !rid) return evidenceOf(audit.frameworks)
      if (method === "GET" && sub === "evidence" && rid) {
        if (!evidenceOf(audit.frameworks).some((e) => e.id === rid)) throw new FixtureRefusal(404, `This audit's frameworks do not include the evidence item ${rid}.`)
        return new AuditFile({ type: "text/csv; charset=utf-8", filename: `${rid}.csv`, text: `item\r\n${rid}\r\n` })
      }
      if (method === "GET" && sub === "packs" && rid === "new") {
        recordPack(new URLSearchParams({ from: audit.period.from, to: audit.period.to }), audit.frameworks, outsider ? OUTSIDE_AUDITOR.username : me().username)
        return zip(new URLSearchParams({ from: audit.period.from, to: audit.period.to }))
      }
      if (method === "GET" && sub === "signing-keys" && !rid) return keys
      if (audit.status !== "open") throw new FixtureRefusal(409, "This audit is closed.")
      if (method === "POST" && sub === "close" && !rid) {
        insiders()
        Object.assign(audit, { status: "closed", closedBy: me().username, closedAt: at() })
        return audit
      }
      if (sub === "members") {
        insiders()
        if (method === "POST" && !rid) {
          const account = accounts().find((a) => a.id === b.account)
          if (!account) throw new FixtureRefusal(404, "Account not found.")
          if (!account.enabled) throw new FixtureRefusal(400, `${account.username} is disabled.`)
          if (!account.externalAuditor) throw new FixtureRefusal(400, `${account.username} does not hold the guardian-external-auditor role. Grant it in Keycloak first.`)
          if (audit.members.some((m) => m.subject === account.id && !m.removedAt)) throw new FixtureRefusal(409, `${account.username} is already a member of this audit.`)
          audit.members.push({ subject: account.id, username: account.username, addedBy: me().username, addedAt: at(), removedBy: null, removedAt: null })
          return audit
        }
        if (method === "DELETE" && rid) {
          const member = audit.members.find((m) => m.subject === rid && !m.removedAt)
          if (!member) throw new FixtureRefusal(404, "This account is not a member of the audit.")
          Object.assign(member, { removedBy: me().username, removedAt: at() })
          return audit
        }
      }
      if (sub === "requests") {
        const by = outsider ? OUTSIDE_AUDITOR.username : me().username
        if (method === "POST" && !rid) {
          const request: ApiAuditRequest = {
            id: `5f1c0a2e-0000-4000-8000-${String(0xd100 + ++raised).padStart(12, "0")}`,
            title: String(b.title ?? "").trim(),
            body: String(b.body ?? "").trim(),
            raisedBy: by,
            raisedAt: at(),
            status: "open",
            answer: null,
            evidence: [],
            answeredBy: null,
            answeredAt: null,
            decidedBy: null,
            decidedAt: null,
            comments: [],
          }
          if (!request.title || !request.body) throw new FixtureRefusal(400, "A request requires a title and a description.")
          audit.requests.push(request)
          return request
        }
        const request = audit.requests.find((r) => r.id === rid)
        if (!request) throw new FixtureRefusal(404, "Request not found in this audit.")
        if (method === "POST" && act === "comments") {
          request.comments.push({ at: at(), author: by, body: String(b.body ?? "").trim() })
          return request
        }
        if (method === "POST" && act === "answer") {
          insiders()
          const allowed = new Set(evidenceOf(audit.frameworks).map((e) => e.id))
          const evidence = (b.evidence as string[] | undefined) ?? []
          const outside = evidence.filter((e) => !allowed.has(e))
          if (outside.length) throw new FixtureRefusal(400, `This audit's frameworks do not include the evidence item ${outside.join(", ")}.`)
          Object.assign(request, { status: "answered", answer: String(b.answer ?? "").trim(), evidence, answeredBy: by, answeredAt: at(), decidedBy: null, decidedAt: null })
          return request
        }
        if (method === "POST" && act === "decision") {
          if (request.status !== "answered") throw new FixtureRefusal(409, "Only an answered request can be accepted or rejected.")
          Object.assign(request, { status: b.decision === "rejected" ? "rejected" : "accepted", decidedBy: by, decidedAt: at() })
          return request
        }
      }
      return undefined
    }
    // Nothing else of the audit area is an outside auditor's.
    if (outsider) throw new FixtureRefusal(403, "Forbidden resource")

    if (what === "tests") {
      const [, , tid, sub] = parts
      if (method === "POST" && tid === "run") {
        for (const t of tests) t.checkedAt = AUDIT_NOW
        return tests.map(testView)
      }
      if (method === "GET" && !tid) return tests.map(testView)
      const test = tests.find((t) => t.id === tid)
      if (!test) return undefined
      if (method === "GET" && !sub) return testDetail(test)
      if (method === "PATCH") {
        if (b.owner !== undefined) {
          if (b.owner === null) Object.assign(test, { owner: null, ownerId: null })
          else {
            const owner = accounts().find((a) => a.id === b.owner && a.enabled)
            if (!owner) throw new FixtureRefusal(400, "The owner must be an enabled account.")
            Object.assign(test, { owner: owner.username, ownerId: owner.id })
          }
        }
        if (b.deadlineDays !== undefined) {
          const days = b.deadlineDays as number | null
          if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw new FixtureRefusal(400, "deadlineDays must not be greater than 365")
          test.deadlineDays = days
        }
        return testView(test)
      }
      return undefined
    }
    if (what === "reviews") {
      const self = me()
      const [, , rid, sub, accountId] = parts
      const review = reviews.find((r) => r.id === rid)
      if (method === "POST" && !rid) {
        const r: ApiReviewDetail = {
          id: `5f1c0a2e-0000-4000-8000-${String(0xb000 + reviews.length + 1).padStart(12, "0")}`,
          title: String(b.title ?? "").trim() || "Access review 2026-11-03",
          status: "open",
          period: { from: (b.from as string | undefined) ?? null, to: (b.to as string | undefined) ?? null },
          startedBy: self.username,
          startedAt: at(),
          closedBy: null,
          closedAt: null,
          noIndependentReviewer: false,
          note: null,
          items: 0,
          decided: 0,
          rows: snapshot(accounts()),
        }
        reviews.unshift(r)
        return { ...r, ...summary(r) }
      }
      if (method === "GET" && !rid) return reviews.map(summary)
      if (!review) return undefined
      if (method === "GET" && !sub) return { ...review, ...summary(review) }
      if (method === "GET" && sub === "review.csv") {
        return new AuditFile({
          type: "text/csv; charset=utf-8",
          filename: `access-review-${review.id}.csv`,
          text: fixtureCsv(
            ["username", "role", "enabled", "pending", "nodes", "certificates", "access_changes", "last_sign_in_at", "decision", "decided_by", "decided_at", "note"],
            review.rows.map((r) => ({ ...r, id: r.accountId, at: review.startedAt })),
            new URLSearchParams(),
            (r) => [r.username, r.role, String(r.enabled), r.pending.join(" "), String(r.machines), String(r.certificates), String(r.accessChanges), r.lastSignInAt, r.decision, r.decidedBy, r.decidedAt, r.note]
          ),
        })
      }
      if (method === "PATCH" && sub === "items") {
        if (review.status !== "open") throw new FixtureRefusal(409, "This access review is closed.")
        const row = review.rows.find((r) => r.accountId === accountId)
        if (!row) throw new FixtureRefusal(404, "This account is not part of the access review.")
        if (row.accountId === self.id) throw new FixtureRefusal(409, "You cannot review your own account. Another admin must decide it.")
        if (row.role === "guardian-admin" && review.startedBy === self.username)
          throw new FixtureRefusal(409, `${row.username} is an admin. An admin other than the one who started the review must decide it.`)
        const decision = b.decision as ApiReviewItem["decision"]
        if (decision !== "keep" && decision !== "change" && decision !== "remove") throw new FixtureRefusal(400, "decision must be one of the following values: keep, change, remove")
        Object.assign(row, { decision, note: String(b.note ?? "").trim() || null, decidedBy: self.username, decidedAt: at() })
        return row
      }
      if (method === "POST" && sub === "close") {
        if (review.status !== "open") throw new FixtureRefusal(409, "This access review is already closed.")
        const starter = review.startedBy
        const admins = adminsNow()
        if (self.username === starter && admins.some((a) => a !== starter))
          throw new FixtureRefusal(409, "An admin other than the one who started the review must close it.")
        // Every row some admin may decide is decided first; one nobody may stays open.
        const undecided = review.rows.filter((r) => !r.decision)
        const open = undecided.filter((r) => admins.some((a) => a !== r.username && !(r.role === "guardian-admin" && a === starter))).length
        if (open) throw new FixtureRefusal(409, `${open} account${open === 1 ? " is" : "s are"} still undecided.`)
        const noIndependentReviewer = self.username === starter || undecided.length > 0
        Object.assign(review, { status: "closed", closedBy: self.username, closedAt: at(), noIndependentReviewer, note: String(b.note ?? "").trim() || null })
        return { ...review, ...summary(review) }
      }
      return undefined
    }
    if (method === "POST" && what === "signing-keys" && id === "rotate") {
      const now = at()
      keys = [
        ...keys.filter((k) => !k.retiredAt).map((k) => ({ ...k, id: k.id.split("").reverse().join(""), createdAt: now })),
        ...keys.map((k) => (k.retiredAt ? k : { ...k, retiredAt: now })),
      ]
      return keys.filter((k) => !k.retiredAt)
    }
    if (method !== "GET") return undefined
    if (what === "signing-keys") return keys
    if (what === "packs" && !id) return packs
    if (what === "packs" && id === "new") {
      const named = query.get("frameworks")?.split(",").filter(Boolean)
      recordPack(query, named?.length ? named : FRAMEWORKS.map((f) => f.id), me().username)
      return zip(query)
    }
    if (what === "packs" && id) {
      const pack = packs.find((p) => p.id === id)
      if (!pack) return undefined
      const [, , , file, algorithm] = parts
      if (!file) return pack
      if (pack.status !== "complete") throw new FixtureRefusal(404, "This pack has no manifest because it did not complete.")
      if (file === "manifest.json") {
        return new AuditFile({ type: "application/json", filename: `manifest-${id}.json`, text: `${JSON.stringify({ pack: id, catalogue: "2026.11.4", frameworks: pack.frameworks, period: pack.period }, null, 2)}\n` })
      }
      if (file === "signatures" && algorithm) {
        const known = { es384: "ES384", "ml-dsa-87": "ML-DSA-87" }[algorithm]
        if (!pack.signatures.some((s) => s.algorithm === known)) throw new FixtureRefusal(404, `This pack has no ${algorithm} signature.`)
        return new AuditFile({ type: "application/octet-stream", filename: `manifest-${id}.json.${algorithm.replace(/-/g, "")}.sig`, text: "fixture signature\n" })
      }
      return undefined
    }
    if (what === "evidence" && !id) return EVIDENCE.map((e) => ({ ...e, available: true }))
    if (what === "evidence" && id) {
      if (!EVIDENCE.some((e) => e.id === id)) throw new FixtureRefusal(404, `Evidence item ${id} not found.`)
      return new AuditFile({ type: "text/csv; charset=utf-8", filename: fixtureCsvName(id, query), text: `item\r\n${id}\r\n` })
    }
    if (what === "catalogue") return catalogue()
    if (what === "keycloak") return records()
    if (what === "sign-ins") return fixturePage(filtered(query, signInsOf), query)
    if (what === "sign-ins.csv") {
      return new AuditFile({
        type: "text/csv; charset=utf-8",
        filename: fixtureCsvName("sign-ins", query),
        text: fixtureCsv(
          ["at", "type", "username", "user_id", "client", "ip_address", "error", "details"],
          filtered(query, signInsOf),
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

/** A framework as the catalogue holds it, before its requirements take their status from the tests. */
type Framework = Omit<ApiCatalogue["frameworks"][number], "controls"> & { controls: Omit<ApiCatalogueControl, "status">[] }

/**
 * The API's catalogue (`api/src/audit/catalogue/`), version 2026.11.4, as data:
 * the API's is the one that counts, and is reviewed there.
 */
const FRAMEWORKS: Framework[] = [
  {
    id: "soc2",
    name: "SOC 2",
    edition: "Trust Services Criteria 2017 (points of focus revised 2022)",
    controls: [
      { id: "CC3.2", title: "Risks to objectives are identified and analysed", coverage: "partial", evidence: ["cbom"], tests: ["no-weak-transport", "endpoints-hold-pqc"], gaps: [], note: "Covers the cryptographic part of a risk assessment: traffic a quantum-capable adversary could decrypt later. The assessment itself is the entity's responsibility." },
      { id: "CC4.1", title: "Controls are evaluated on an ongoing basis", coverage: "partial", evidence: ["known-gaps"], tests: ["no-weak-transport", "endpoints-hold-pqc", "no-expired-machine-credential", "no-refused-renewals", "named-commissioner", "revoked-refused", "blocks-have-reasons", "everyone-has-an-authenticator", "certificates-on-quantum-safe-keys", "fewest-admins", "no-self-change", "changes-settled", "changes-by-admins", "revocation-lists-current", "no-expired-certificate", "authorities-sign-with-ml-dsa"], gaps: [], note: "Guardian's audit tests run continuously on its own records; evaluation of other controls is the entity's responsibility." },
      { id: "CC6.1", title: "Access is limited to identified and authenticated people and nodes", coverage: "evidence", evidence: ["people-roles", "sign-ins", "machine-inventory", "platform-configuration"], tests: ["everyone-has-an-authenticator", "named-commissioner"], gaps: [] },
      { id: "CC6.2", title: "Users are registered and authorised before access is granted", coverage: "evidence", evidence: ["access-changes", "people-roles", "keycloak-changes", "access-review"], tests: ["changes-settled", "changes-by-admins"], gaps: [] },
      { id: "CC6.3", title: "Access is changed and removed by role, with least privilege", coverage: "evidence", evidence: ["access-changes", "privileged-accounts", "revocations", "access-review"], tests: ["no-self-change", "fewest-admins"], gaps: [] },
      { id: "CC6.5", title: "Access is withdrawn from retired assets", coverage: "evidence", evidence: ["revocations", "machine-inventory"], tests: ["revoked-refused", "no-expired-machine-credential", "revocation-lists-current"], gaps: [9] },
      { id: "CC6.6", title: "The system boundary is protected from external threats", coverage: "evidence", evidence: ["platform-configuration", "blocks-in-force"], tests: ["blocks-have-reasons"], gaps: [6] },
      { id: "CC6.7", title: "Data in transit is restricted and protected", coverage: "evidence", evidence: ["cbom", "tls-probes", "certificate-inventory"], tests: ["no-weak-transport", "endpoints-hold-pqc", "certificates-on-quantum-safe-keys", "no-expired-certificate", "authorities-sign-with-ml-dsa"], gaps: [] },
      { id: "CC6.8", title: "Unauthorised software is prevented or detected", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [], note: "Guardian runs only a conflux release whose checksums and anchor pin it has verified; endpoint protection elsewhere is the entity's responsibility." },
      { id: "CC7.1", title: "Configuration changes and vulnerabilities are detected", coverage: "partial", evidence: ["network-control-changes", "cbom"], tests: [], gaps: [] },
      { id: "CC7.2", title: "Components are monitored for anomalies", coverage: "evidence", evidence: ["monitoring-coverage", "credential-renewals", "sign-ins"], tests: ["no-refused-renewals"], gaps: [5] },
      { id: "CC7.3", title: "Security events are evaluated", coverage: "partial", evidence: ["sign-ins", "credential-renewals"], tests: ["no-refused-renewals"], gaps: [], note: "Guardian retains the events; evaluating them is the entity's responsibility." },
      { id: "CC8.1", title: "Changes are authorised and recorded", coverage: "evidence", evidence: ["network-control-changes", "key-management-record", "keycloak-changes", "access-changes"], tests: ["changes-by-admins"], gaps: [] },
    ],
    outside: ["CC1.1", "CC1.2", "CC1.3", "CC1.4", "CC1.5", "CC2.1", "CC2.2", "CC2.3", "CC3.1", "CC3.3", "CC3.4", "CC4.2", "CC5.1", "CC5.2", "CC5.3", "CC6.4", "CC7.4", "CC7.5", "CC9.1", "CC9.2", "A1.1", "A1.2", "A1.3", "C1.1", "C1.2", "PI1.1", "PI1.2", "PI1.3", "PI1.4", "PI1.5", "P1.1", "P2.1", "P3.1", "P3.2", "P4.1", "P4.2", "P4.3", "P5.1", "P5.2", "P6.1", "P6.2", "P6.3", "P6.4", "P6.5", "P6.6", "P6.7", "P7.1", "P8.1"],
  },
  {
    id: "iso27001",
    name: "ISO/IEC 27001",
    edition: "ISO/IEC 27001:2022, Annex A",
    controls: [
      { id: "5.9", title: "Assets are inventoried with assigned owners", coverage: "evidence", evidence: ["machine-inventory", "certificate-inventory", "cbom"], tests: ["named-commissioner"], gaps: [] },
      { id: "5.15", title: "Access is controlled by defined rules", coverage: "evidence", evidence: ["people-roles", "platform-configuration"], tests: [], gaps: [] },
      { id: "5.16", title: "Identities are managed throughout their lifecycle", coverage: "evidence", evidence: ["people-roles", "access-changes"], tests: ["changes-settled"], gaps: [] },
      { id: "5.17", title: "Authentication information is issued and stored securely", coverage: "evidence", evidence: ["people-roles", "credential-renewals"], tests: ["everyone-has-an-authenticator", "no-expired-machine-credential"], gaps: [] },
      { id: "5.18", title: "Access rights are granted, reviewed and removed", coverage: "evidence", evidence: ["access-changes", "access-review", "revocations"], tests: ["no-self-change", "changes-settled"], gaps: [] },
      { id: "8.2", title: "Privileged access is restricted and managed", coverage: "evidence", evidence: ["privileged-accounts"], tests: ["fewest-admins", "changes-by-admins"], gaps: [] },
      { id: "8.5", title: "Authentication is secure", coverage: "evidence", evidence: ["sign-ins", "people-roles"], tests: ["everyone-has-an-authenticator"], gaps: [] },
      { id: "8.8", title: "Technical vulnerabilities are identified and managed", coverage: "partial", evidence: ["cbom"], tests: ["no-weak-transport", "endpoints-hold-pqc"], gaps: [], note: "Covers cryptographic weaknesses in traffic the overlay carries; patching is the entity's responsibility." },
      { id: "8.9", title: "Configurations are defined and maintained", coverage: "evidence", evidence: ["platform-configuration"], tests: [], gaps: [] },
      { id: "8.15", title: "Activity is logged and logs are protected", coverage: "evidence", evidence: ["access-changes", "network-control-changes", "key-management-record", "sign-ins", "keycloak-changes", "credential-renewals"], tests: [], gaps: [5, 13, 19] },
      { id: "8.16", title: "Networks and systems are monitored", coverage: "evidence", evidence: ["monitoring-coverage", "credential-renewals"], tests: ["no-refused-renewals"], gaps: [] },
      { id: "8.20", title: "Networks are secured", coverage: "evidence", evidence: ["blocks-in-force", "platform-configuration"], tests: ["blocks-have-reasons"], gaps: [6] },
      { id: "8.22", title: "Networks are segregated", coverage: "evidence", evidence: ["network-control-changes", "machine-inventory"], tests: [], gaps: [] },
      { id: "8.24", title: "Cryptography is used according to defined rules", coverage: "evidence", evidence: ["cbom", "certificate-inventory", "key-management-record", "tls-probes"], tests: ["no-weak-transport", "endpoints-hold-pqc", "certificates-on-quantum-safe-keys", "no-expired-certificate", "authorities-sign-with-ml-dsa", "revocation-lists-current"], gaps: [1, 17, 18] },
      { id: "8.32", title: "Changes are controlled", coverage: "evidence", evidence: ["network-control-changes", "keycloak-changes"], tests: [], gaps: [] },
    ],
    outside: ["5.1", "5.2", "5.3", "5.4", "5.5", "5.6", "5.7", "5.8", "5.10", "5.11", "5.12", "5.13", "5.14", "5.19", "5.20", "5.21", "5.22", "5.23", "5.24", "5.25", "5.26", "5.27", "5.28", "5.29", "5.30", "5.31", "5.32", "5.33", "5.34", "5.35", "5.36", "5.37", "6.1", "6.2", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8", "7.1", "7.2", "7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9", "7.10", "7.11", "7.12", "7.13", "7.14", "8.1", "8.3", "8.4", "8.6", "8.7", "8.10", "8.11", "8.12", "8.13", "8.14", "8.17", "8.18", "8.19", "8.21", "8.23", "8.25", "8.26", "8.27", "8.28", "8.29", "8.30", "8.31", "8.33", "8.34"],
  },
  {
    id: "cps234",
    name: "APRA CPS 234",
    edition: "CPS 234 Information Security (effective 1 July 2019)",
    controls: [
      { id: "assets", title: "Information assets are identified and classified", coverage: "evidence", evidence: ["machine-inventory", "certificate-inventory", "cbom"], tests: ["named-commissioner"], gaps: [] },
      { id: "controls", title: "Controls protect information assets in proportion to their criticality", coverage: "evidence", evidence: ["people-roles", "access-changes", "privileged-accounts", "access-review", "blocks-in-force", "platform-configuration", "certificate-inventory"], tests: ["everyone-has-an-authenticator", "fewest-admins", "no-self-change", "changes-by-admins", "authorities-sign-with-ml-dsa", "certificates-on-quantum-safe-keys"], gaps: [] },
      { id: "incidents", title: "Incidents are detected and responded to", coverage: "partial", evidence: ["sign-ins", "credential-renewals", "monitoring-coverage"], tests: ["no-refused-renewals"], gaps: [5], note: "Guardian retains the records detection requires; the response plan and its testing are the entity's responsibility." },
      { id: "testing", title: "Control effectiveness is tested and weaknesses are reported", coverage: "evidence", evidence: ["tls-probes", "known-gaps"], tests: ["no-weak-transport", "endpoints-hold-pqc", "no-expired-machine-credential", "no-refused-renewals", "named-commissioner", "revoked-refused", "blocks-have-reasons", "everyone-has-an-authenticator", "certificates-on-quantum-safe-keys", "fewest-admins", "no-self-change", "changes-settled", "changes-by-admins", "revocation-lists-current", "no-expired-certificate", "authorities-sign-with-ml-dsa"], gaps: [] },
      { id: "internal-audit", title: "Internal audit reviews the controls", coverage: "partial", evidence: ["known-gaps"], tests: [], gaps: [], note: "Guardian provides internal audit with its evidence and known gaps; the review is the entity's responsibility." },
    ],
    outside: ["roles", "capability", "policy", "third-parties", "notification"],
  },
  {
    id: "cps230",
    name: "APRA CPS 230",
    edition: "CPS 230 Operational Risk Management (effective 1 July 2025)",
    controls: [
      { id: "operational-risk", title: "Operational risk is managed, with controls monitored", coverage: "partial", evidence: ["monitoring-coverage", "credential-renewals", "network-control-changes", "known-gaps"], tests: ["no-refused-renewals", "no-expired-machine-credential"], gaps: [], note: "Guardian evidences the operation of its own controls; the risk profile and risk appetite are the entity's responsibility." },
      { id: "continuity", title: "Critical operations continue through disruption", coverage: "partial", evidence: ["machine-inventory", "monitoring-coverage", "credential-renewals"], tests: ["no-expired-machine-credential"], gaps: [10], note: "Which nodes support a critical operation and whether they are reporting; tolerance levels and the continuity plan are the entity's responsibility." },
    ],
    outside: ["governance", "incidents-escalation", "service-providers"],
  },
  {
    id: "ism",
    name: "ASD ISM",
    edition: "Information Security Manual, guidelines as of 2026",
    controls: [
      { id: "access", title: "Access to systems is granted, reviewed and withdrawn", coverage: "evidence", evidence: ["people-roles", "access-changes", "privileged-accounts", "access-review"], tests: ["fewest-admins", "no-self-change", "changes-by-admins"], gaps: [] },
      { id: "authentication", title: "Users authenticate with multiple factors", coverage: "evidence", evidence: ["people-roles", "sign-ins"], tests: ["everyone-has-an-authenticator"], gaps: [14] },
      { id: "cryptography", title: "Approved cryptography protects data in transit", coverage: "evidence", evidence: ["cbom", "tls-probes", "certificate-inventory", "key-management-record"], tests: ["no-weak-transport", "endpoints-hold-pqc", "certificates-on-quantum-safe-keys", "authorities-sign-with-ml-dsa"], gaps: [2, 7] },
      { id: "logging", title: "Events are logged and monitored", coverage: "evidence", evidence: ["sign-ins", "keycloak-changes", "access-changes", "network-control-changes", "monitoring-coverage"], tests: ["no-refused-renewals"], gaps: [] },
      { id: "networking", title: "Networks are segmented and their boundaries controlled", coverage: "evidence", evidence: ["blocks-in-force", "network-control-changes", "platform-configuration"], tests: ["blocks-have-reasons"], gaps: [] },
      { id: "administration", title: "Systems are administered and changed under control", coverage: "evidence", evidence: ["network-control-changes", "key-management-record", "platform-configuration"], tests: ["changes-settled"], gaps: [] },
    ],
    outside: ["governance", "physical", "personnel", "communications", "ict-equipment", "media", "software-development", "email", "data-transfers", "outsourcing"],
  },
  {
    id: "nist-800-53",
    name: "NIST SP 800-53",
    edition: "SP 800-53 Revision 5",
    controls: [
      { id: "AC-2", title: "Account management", coverage: "evidence", evidence: ["people-roles", "access-changes", "access-review"], tests: ["changes-settled", "changes-by-admins"], gaps: [] },
      { id: "AC-2(4)", title: "Account management: automated audit actions", coverage: "evidence", evidence: ["access-changes", "keycloak-changes"], tests: ["changes-settled"], gaps: [13] },
      { id: "AC-3", title: "Access enforcement", coverage: "evidence", evidence: ["platform-configuration", "machine-inventory"], tests: [], gaps: [] },
      { id: "AC-6", title: "Least privilege", coverage: "evidence", evidence: ["privileged-accounts", "people-roles"], tests: ["fewest-admins", "no-self-change"], gaps: [] },
      { id: "AC-7", title: "Unsuccessful sign-in attempts", coverage: "evidence", evidence: ["sign-ins", "access-changes"], tests: [], gaps: [] },
      { id: "AC-17", title: "Remote access", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [16] },
      { id: "AU-2", title: "Event logging", coverage: "evidence", evidence: ["access-changes", "network-control-changes", "key-management-record", "sign-ins", "keycloak-changes"], tests: [], gaps: [19] },
      { id: "AU-3", title: "Content of audit records", coverage: "evidence", evidence: ["access-changes", "credential-renewals"], tests: [], gaps: [12] },
      { id: "AU-7", title: "Audit record reduction and report generation", coverage: "evidence", evidence: ["access-changes", "credential-renewals", "network-control-changes", "key-management-record", "sign-ins", "keycloak-changes"], tests: [], gaps: [] },
      { id: "AU-9", title: "Protection of audit information", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [5, 13, 20] },
      { id: "AU-11", title: "Audit record retention", coverage: "partial", evidence: ["sign-ins", "credential-renewals"], tests: [], gaps: [11, 19] },
      { id: "AU-12", title: "Audit record generation", coverage: "evidence", evidence: ["access-changes", "network-control-changes", "key-management-record", "credential-renewals"], tests: [], gaps: [] },
      { id: "CA-5", title: "Plan of action and milestones", coverage: "evidence", evidence: ["known-gaps"], tests: [], gaps: [] },
      { id: "CA-7", title: "Continuous monitoring", coverage: "partial", evidence: ["monitoring-coverage", "tls-probes"], tests: ["no-refused-renewals", "no-weak-transport"], gaps: [21] },
      { id: "CM-2", title: "Baseline configuration", coverage: "evidence", evidence: ["platform-configuration"], tests: [], gaps: [] },
      { id: "CM-3", title: "Configuration change control", coverage: "evidence", evidence: ["network-control-changes", "keycloak-changes"], tests: [], gaps: [10] },
      { id: "CM-8", title: "System component inventory", coverage: "evidence", evidence: ["machine-inventory", "certificate-inventory", "cbom"], tests: ["named-commissioner"], gaps: [] },
      { id: "CP-10", title: "System recovery and reconstitution", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [10] },
      { id: "IA-2", title: "Identification and authentication of people", coverage: "evidence", evidence: ["people-roles", "sign-ins"], tests: ["everyone-has-an-authenticator"], gaps: [] },
      { id: "IA-2(12)", title: "Acceptance of PIV credentials", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [14] },
      { id: "IA-5", title: "Authenticator management", coverage: "evidence", evidence: ["credential-renewals", "machine-inventory"], tests: ["no-expired-machine-credential", "revoked-refused"], gaps: [9] },
      { id: "IA-5(1)", title: "Password-based authentication", coverage: "partial", evidence: ["people-roles"], tests: [], gaps: [8] },
      { id: "IA-5(2)", title: "Public key-based authentication", coverage: "evidence", evidence: ["certificate-inventory", "key-management-record"], tests: ["revocation-lists-current", "no-expired-certificate"], gaps: [4] },
      { id: "SC-7", title: "Boundary protection", coverage: "evidence", evidence: ["platform-configuration", "blocks-in-force"], tests: ["blocks-have-reasons"], gaps: [6, 16] },
      { id: "SC-8", title: "Transmission confidentiality and integrity", coverage: "evidence", evidence: ["cbom", "tls-probes"], tests: ["no-weak-transport", "endpoints-hold-pqc"], gaps: [1] },
      { id: "SC-8(1)", title: "Cryptographic protection in transit", coverage: "evidence", evidence: ["cbom", "tls-probes"], tests: ["no-weak-transport"], gaps: [15] },
      { id: "SC-12", title: "Cryptographic key establishment and management", coverage: "evidence", evidence: ["key-management-record", "certificate-inventory"], tests: ["authorities-sign-with-ml-dsa"], gaps: [17, 20] },
      { id: "SC-13", title: "Cryptographic protection", coverage: "evidence", evidence: ["cbom", "certificate-inventory"], tests: ["certificates-on-quantum-safe-keys", "authorities-sign-with-ml-dsa"], gaps: [2, 7, 15] },
      { id: "SC-17", title: "Public key infrastructure certificates", coverage: "evidence", evidence: ["certificate-inventory", "key-management-record"], tests: ["revocation-lists-current", "no-expired-certificate"], gaps: [18] },
      { id: "SC-28", title: "Protection of information at rest", coverage: "partial", evidence: ["platform-configuration"], tests: [], gaps: [3] },
      { id: "SI-4", title: "System monitoring", coverage: "evidence", evidence: ["monitoring-coverage", "credential-renewals", "sign-ins"], tests: ["no-refused-renewals"], gaps: [] },
    ],
    outside: ["AT", "CP-2", "IR", "MA", "MP", "PE", "PL", "PM", "PS", "PT", "RA", "SA", "SR"],
  },
]

const EVIDENCE: ApiCatalogue["evidence"] = [
  { id: "people-roles", name: "People and roles", kind: "snapshot", description: "Every account with its role, sign-in status, authenticator setup and last sign-in." },
  { id: "access-changes", name: "Access changes", kind: "log", description: "Account changes (created, role changed, disabled, enabled, password reset, deleted, signed out, unlocked), with the actor, source address and Keycloak outcome." },
  { id: "privileged-accounts", name: "Privileged accounts", kind: "snapshot", description: "Admin and manager accounts, with the nodes each commissioned and the certificates each issued." },
  { id: "machine-inventory", name: "Node inventory", kind: "snapshot", description: "Every commissioned node with its realm, address, owner, commissioner, credential and expiry." },
  { id: "credential-renewals", name: "Credential renewals", kind: "log", description: "Every node's renewal attempts, with the reason and source address of each refusal." },
  { id: "revocations", name: "Revocations", kind: "log", description: "Revoked nodes and certificates, with the actor, time and reason." },
  { id: "network-control-changes", name: "Network control changes", kind: "log", description: "Blocks, compartment changes, served networks and control credentials issued, with the actor and outcome." },
  { id: "blocks-in-force", name: "Blocks in force", kind: "snapshot", description: "Nodes currently blocked from the overlay, with the start time and reason." },
  { id: "cbom", name: "Cryptographic inventory", kind: "snapshot", description: "A CycloneDX CBOM per realm: every key exchange observed, and its risk to a quantum-capable adversary." },
  { id: "certificate-inventory", name: "Certificate inventory", kind: "snapshot", description: "Every certificate guardian issued, with its key, validity period and revocation status." },
  { id: "key-management-record", name: "Key management record", kind: "log", description: "Certificate authorities created and changed; certificates issued, renewed and revoked; revocation lists published." },
  { id: "tls-probes", name: "Encryption-in-transit tests", kind: "snapshot", description: "The latest probe of each watched TLS endpoint: protocol version, key exchange and certificate." },
  { id: "monitoring-coverage", name: "Monitoring coverage", kind: "snapshot", description: "Which nodes report telemetry and which observe flows." },
  { id: "platform-configuration", name: "Platform configuration", kind: "document", description: "Published ports, conflux release, control mode and stack components, as declared by setup.sh." },
  { id: "sign-ins", name: "Sign-ins", kind: "log", description: "Every successful and failed sign-in recorded by Keycloak, as retained by guardian." },
  { id: "keycloak-changes", name: "Identity provider changes", kind: "log", description: "Every change made through Keycloak's admin API, from guardian or from the Keycloak admin console." },
  { id: "access-review", name: "Access review", kind: "document", description: "Each recorded periodic access review: every account, its role and access, and the reviewer's decision." },
  { id: "known-gaps", name: "Known gaps", kind: "document", description: "Limitations documented in guardian's compliance document, each mapped to the requirements it affects." },
]

/**
 * The evidence items an audit's frameworks call on, as the API's
 * `PackService.itemsFor` has them -- the known gaps always -- in the
 * catalogue's order and named as it names them: what the audit's own list
 * answers, and all it reads or cites.
 */
function evidenceOf(frameworks: string[]): ApiAuditEvidenceItem[] {
  const ids = new Set(["known-gaps", ...FRAMEWORKS.filter((f) => frameworks.includes(f.id)).flatMap((f) => f.controls.flatMap((c) => c.evidence))])
  return EVIDENCE.filter((e) => ids.has(e.id))
}

const GAPS: ApiCatalogue["gaps"] = [
  { number: 1, title: "Internal hops behind caddy use plaintext HTTP", status: "open", against: ["nist-800-53:SC-8", "iso27001:8.24"] },
  { number: 2, title: "OS-layer FIPS validation is not claimed", status: "open", against: ["nist-800-53:SC-13", "ism:cryptography"] },
  { number: 3, title: "Encryption at rest is asserted, not enforced", status: "open", against: ["nist-800-53:SC-28"] },
  { number: 4, title: "Revocation checking may fail closed in an air-gapped site", status: "open", against: ["nist-800-53:IA-5(2)"] },
  { number: 5, title: "Audit log forwarding is not implemented", status: "open", against: ["nist-800-53:AU-9", "iso27001:8.15", "soc2:CC7.2", "cps234:incidents"] },
  { number: 6, title: "The renewal endpoint, CA distribution point and collector are reachable from the network", status: "open", against: ["nist-800-53:SC-7", "iso27001:8.20", "soc2:CC6.6"] },
  { number: 7, title: "anchord signs outside the validated provider", status: "accepted", against: ["nist-800-53:SC-13", "ism:cryptography"] },
  { number: 8, title: "Collector credentials are stored unhashed", status: "by design", against: ["nist-800-53:IA-5(1)"] },
  { number: 9, title: "A revoked node keeps overlay access until its credential expires", status: "open", against: ["nist-800-53:IA-5", "soc2:CC6.5"] },
  { number: 10, title: "A schema change resets guardian's database", status: "open", against: ["nist-800-53:CP-10", "nist-800-53:CM-3", "cps230:continuity"] },
  { number: 11, title: "Renewal history grows without a retention policy", status: "open", against: ["nist-800-53:AU-11"] },
  { number: 12, title: "Source addresses are as observed by caddy", status: "closed", against: ["nist-800-53:AU-3"] },
  { number: 13, title: "Account management uses service accounts from a single API instance", status: "open", against: ["nist-800-53:AU-9", "nist-800-53:AC-2(4)", "iso27001:8.15"] },
  { number: 14, title: "Smartcard sign-in does not reach Keycloak behind caddy", status: "open", against: ["nist-800-53:IA-2(12)", "ism:authentication"] },
  { number: 15, title: "Edge and database TLS run outside a validated module", status: "open", against: ["nist-800-53:SC-13", "nist-800-53:SC-8(1)"] },
  { number: 16, title: "Keycloak's administration console is reachable at the edge", status: "open", against: ["nist-800-53:AC-17", "nist-800-53:SC-7"] },
  { number: 17, title: "The sealing key cannot be rotated in place", status: "open", against: ["nist-800-53:SC-12", "iso27001:8.24"] },
  { number: 18, title: "Certificates: no OCSP, revocation lists over HTTPS, ML-DSA outside the validated module", status: "open", against: ["nist-800-53:SC-17", "iso27001:8.24"] },
  { number: 19, title: "Keycloak sign-in records are retained past Keycloak's expiry, but not for the master realm", status: "open", against: ["nist-800-53:AU-11", "nist-800-53:AU-2", "iso27001:8.15"] },
  { number: 20, title: "Evidence packs are signed by keys guardian itself holds", status: "open", against: ["nist-800-53:AU-9", "nist-800-53:SC-12"] },
  { number: 21, title: "The readiness report is unsigned", status: "open", against: ["nist-800-53:CA-7"] },
]

/** An empty zip, as fixtures answer a pack: its end-of-directory record alone. */
const EMPTY_ZIP = "PK\u0005\u0006" + "\u0000".repeat(18)

/** The fixture's two signing keys, as the API lists them. */
const KEYS: ApiSigningKey[] = [
  { id: "9c41d2a7e0b3f6c58d1e2a4b7c9f0e3d6a8b1c4e7f2a5d8b0c3e6f9a1b4d7e0f", algorithm: "ES384", publicPem: "-----BEGIN PUBLIC KEY-----\nMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE\n-----END PUBLIC KEY-----\n", createdAt: "2026-06-02T09:20:00Z", retiredAt: null },
  { id: "3e7a0c5f9b2d8e1a4c6f0b3d7e9a2c5f8b1d4e7a0c3f6b9d2e5a8c1f4b7d0e3a", algorithm: "ML-DSA-87", publicPem: "-----BEGIN PUBLIC KEY-----\nMIIKMjALBglghkgBZQMEAxMDggohAA==\n-----END PUBLIC KEY-----\n", createdAt: "2026-06-02T09:20:00Z", retiredAt: null },
]

type Status = "passing" | "attention" | "failing"

/** A test as the fixture holds it: as it last ran, what it found, its history (oldest first) and who answers for it. */
interface TestState extends Omit<ApiAuditTest, "overdue" | "nextRunAt" | "everySeconds"> {
  status: Status
  since: string
  ownerId: string | null
  items: { label: string; detail: string }[]
  history: { at: string; status: Status; total: number; found: number }[]
}

const testOf = (
  id: string,
  title: string,
  area: ApiAuditTest["area"],
  history: [string, Status, number, number][],
  items: [string, string][] = []
): TestState => {
  const [since, status, total, found] = history.at(-1)!
  return {
    id,
    title,
    area,
    status,
    since,
    checkedAt: AUDIT_NOW,
    total,
    found,
    owner: null,
    ownerId: null,
    deadlineDays: null,
    items: items.map(([label, detail]) => ({ label, detail })),
    history: history.map(([at, status, total, found]) => ({ at, status, total, found })),
  }
}

/** The tests as they last ran, consistent with the fixture fleet. */
const TESTS: TestState[] = [
  testOf("no-weak-transport", "No connection uses a NULL cipher or TLS older than 1.2", "discover", [["2026-06-02T09:00:00Z", "passing", 31, 0], ["2026-08-30T08:00:00Z", "attention", 38, 2], ["2026-09-21T08:00:00Z", "failing", 43, 6]], [
    ["10.20.0.12:5432 · office", "NULL cipher suite: traffic not encrypted"],
    ["10.20.0.40:389 · office", "TLS 1.0"],
    ["10.20.0.41:21 · office", "SSLv3"],
    ["10.30.0.8:443 · field", "TLS 1.0"],
    ["10.30.0.9:8443 · field", "TLS 1.1"],
    ["10.20.0.15:25 · office", "TLS 1.1"],
  ]),
  testOf("endpoints-hold-pqc", "Watched TLS endpoints use post-quantum key exchange", "discover", [["2026-06-02T09:00:00Z", "passing", 2, 0], ["2026-10-02T06:00:00Z", "attention", 6, 3]], [
    ["mail.example.gov:443", "Key exchange X25519 (classical)"],
    ["ldap.office.example.gov:636", "Key exchange P-256 (classical)"],
    ["vpn.example.gov:443", "Key exchange P-384 (classical)"],
  ]),
  testOf("no-expired-machine-credential", "No commissioned node runs on an expired credential", "protect", [["2026-06-02T09:00:00Z", "passing", 12, 0], ["2026-10-27T08:00:00Z", "failing", 17, 1]], [["rugged-04 · field", "Credential expired 2026-09-12T00:00:00Z"]]),
  testOf("no-refused-renewals", "No renewal refused in the last 24 hours", "protect", [["2026-06-02T09:00:00Z", "passing", 0, 0], ["2026-11-02T22:00:00Z", "attention", 1, 1]], [["rugged-05 · field", "Refused 2026-11-02T22:00:00Z, node is revoked"]]),
  testOf("named-commissioner", "Every node was commissioned by a named person", "protect", [["2026-06-02T09:00:00Z", "passing", 18, 0]]),
  testOf("revoked-refused", "Revoked nodes are refused at renewal", "protect", [["2026-06-02T09:00:00Z", "passing", 1, 0]]),
  testOf("blocks-have-reasons", "Every block in force has a reason", "protect", [["2026-06-02T09:00:00Z", "passing", 1, 0]]),
  testOf("everyone-has-an-authenticator", "Everyone who can sign in has an authenticator", "manage", [["2026-06-02T09:00:00Z", "passing", 4, 0], ["2026-09-22T16:00:00Z", "attention", 5, 1]], [["t.nguyen", "No authenticator configured"]]),
  testOf("certificates-on-quantum-safe-keys", "Certificates are issued on quantum-safe keys", "manage", [["2026-06-02T09:00:00Z", "passing", 4, 0], ["2026-07-14T10:00:00Z", "attention", 20, 2]], [
    ["ldap.office.example.gov", "ECDSA P-256"],
    ["staging.office.example.gov", "ECDSA P-384"],
  ]),
  testOf("fewest-admins", "Admin accounts are kept to a minimum", "manage", [["2026-06-02T09:20:00Z", "attention", 6, 2]], [
    ["r.okafor", "Admin"],
    ["kc-break-glass", "holds realm-management realm-admin in Keycloak"],
  ]),
  testOf("no-self-change", "No one changes their own access", "manage", [["2026-06-02T09:00:00Z", "passing", 23, 0]]),
  testOf("changes-settled", "Every access change was confirmed by Keycloak", "manage", [["2026-06-02T09:00:00Z", "passing", 23, 0]]),
  testOf("changes-by-admins", "Every access change was made by an admin", "manage", [["2026-06-02T09:00:00Z", "passing", 23, 0]]),
  testOf("revocation-lists-current", "Revocation lists are current", "manage", [["2026-06-02T09:00:00Z", "passing", 2, 0]]),
  testOf("no-expired-certificate", "No expired certificate is still in service", "manage", [["2026-06-02T09:00:00Z", "passing", 10, 0], ["2026-09-14T00:00:00Z", "failing", 22, 2]], [
    ["old-wiki.office.example.gov", "Expired, still served by an endpoint"],
    ["printer.office.example.gov", "Expired, still served by an endpoint"],
  ]),
  testOf("authorities-sign-with-ml-dsa", "Every certificate authority signs with ML-DSA", "manage", [["2026-06-02T09:00:00Z", "passing", 2, 0]]),
]

/** Each account as a review sees it when it starts: its counts as guardian's record holds them. */
function snapshot(accounts: ApiAccount[], decided: Record<string, [ApiReviewItem["decision"], string, string, string?]> = {}): ApiReviewItem[] {
  const COUNTS: Record<string, [number, number, number]> = { "r.okafor": [6, 9, 2], "m.hale": [4, 8, 1], "s.ibarra": [0, 0, 1], "t.nguyen": [0, 0, 1], "j.wren": [2, 3, 2] }
  return accounts
    .map((a) => {
      const [machines, certificates, accessChanges] = COUNTS[a.username] ?? [0, 0, 0]
      const [decision, decidedBy, decidedAt, note] = decided[a.username] ?? [null, null, null]
      return {
        accountId: a.id,
        username: a.username,
        role: a.role,
        enabled: a.enabled,
        pending: [...a.pending],
        federated: a.federated,
        protected: a.protected,
        machines,
        certificates,
        accessChanges,
        lastSignInAt: a.lastSignInAt,
        decision,
        decidedBy,
        decidedAt,
        note: note ?? null,
      }
    })
    .sort((x, y) => x.username.localeCompare(y.username))
}

/**
 * The reviews on record, newest first, each as the API's rule leaves it with
 * two admins: November's, open, started by the break-glass admin, who decided
 * two people's rows, so the fixture's admin decides the rest but her own, which
 * no other admin may decide, and closes it; Q3's, started by the fixture's
 * admin and closed by the other, whose own row stayed undecided; Q2's, closed
 * by its starter alone, with no other enabled admin then, the admins' rows
 * undecided. Both closed ones say they had no independent reviewer.
 */
function seedReviews(accounts: ApiAccount[]): ApiReviewDetail[] {
  const review = (r: Omit<ApiReviewDetail, "items" | "decided">): ApiReviewDetail => ({ ...r, items: r.rows.length, decided: r.rows.filter((x) => x.decision).length })
  const all = (by: string, date: string, but: string[] = []) =>
    Object.fromEntries(accounts.filter((a) => !but.includes(a.username)).map((a) => [a.username, ["keep", by, date, "Still needed"]])) as Record<string, [ApiReviewItem["decision"], string, string, string]>
  const q2 = snapshot(accounts, {
    ...all("r.okafor", "2026-06-30T10:00:00Z", ["r.okafor", "kc-break-glass"]),
    "j.wren": ["change", "r.okafor", "2026-06-30T10:05:00Z", "Moves to field support: user from August"],
  })
  // Q2's break-glass admin was not yet enabled: there was no other admin.
  for (const row of q2) if (row.username === "kc-break-glass") row.enabled = false
  return [
    review({
      id: "5f1c0a2e-0000-4000-8000-00000000b003",
      title: "Access review · November 2026",
      status: "open",
      period: { from: "2026-08-01T00:00:00Z", to: "2026-11-01T00:00:00Z" },
      startedBy: "kc-break-glass",
      startedAt: "2026-11-02T09:00:00Z",
      closedBy: null,
      closedAt: null,
      noIndependentReviewer: false,
      note: null,
      rows: snapshot(accounts, {
        "m.hale": ["keep", "kc-break-glass", "2026-11-02T09:12:00Z"],
        "t.nguyen": ["keep", "kc-break-glass", "2026-11-02T09:14:00Z", "Started in September"],
      }),
    }),
    review({
      id: "5f1c0a2e-0000-4000-8000-00000000b002",
      title: "Access review · Q3 2026",
      status: "closed",
      period: { from: "2026-07-01T00:00:00Z", to: "2026-10-01T00:00:00Z" },
      startedBy: "r.okafor",
      startedAt: "2026-10-01T08:00:00Z",
      closedBy: "kc-break-glass",
      closedAt: "2026-10-02T08:30:00Z",
      noIndependentReviewer: true,
      note: "Quarterly review",
      rows: snapshot(accounts, { ...all("r.okafor", "2026-10-01T09:00:00Z", ["r.okafor", "kc-break-glass"]), "r.okafor": ["keep", "kc-break-glass", "2026-10-02T08:20:00Z"] }),
    }),
    review({
      id: "5f1c0a2e-0000-4000-8000-00000000b001",
      title: "Access review · Q2 2026",
      status: "closed",
      period: { from: "2026-04-01T00:00:00Z", to: "2026-07-01T00:00:00Z" },
      startedBy: "r.okafor",
      startedAt: "2026-06-30T09:00:00Z",
      closedBy: "r.okafor",
      closedAt: "2026-06-30T11:00:00Z",
      noIndependentReviewer: true,
      note: "First review",
      rows: q2,
    }),
  ]
}

/**
 * The audits on record: SOC 2's, open, with the fixture's outside auditor a
 * member (and one removed), its requests answered, accepted and open; and
 * ISO 27001's, opened since, with nobody admitted yet.
 */
function seedAudits(): ApiAuditDetail[] {
  return [
    {
      id: "5f1c0a2e-0000-4000-8000-00000000c002",
      name: "ISO 27001 surveillance 2026",
      frameworks: ["iso27001"],
      period: { from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z" },
      status: "open",
      createdBy: "r.okafor",
      createdAt: "2026-11-01T10:00:00Z",
      closedBy: null,
      closedAt: null,
      members: [],
      requests: [],
    },
    {
      id: "5f1c0a2e-0000-4000-8000-00000000c001",
      name: "SOC 2 Type II · FY2026",
      frameworks: ["soc2"],
      period: { from: "2025-07-01T00:00:00Z", to: "2026-07-01T00:00:00Z" },
      status: "open",
      createdBy: "r.okafor",
      createdAt: "2026-10-20T09:00:00Z",
      closedBy: null,
      closedAt: null,
      members: [
        { subject: "0b0f1c55-1a51-4d7e-9a0b-5f3e1d2c0008", username: "k.lowe", addedBy: "r.okafor", addedAt: "2026-10-20T09:05:00Z", removedBy: "r.okafor", removedAt: "2026-10-24T15:00:00Z" },
        { subject: OUTSIDER_ID, username: OUTSIDE_AUDITOR.username, addedBy: "r.okafor", addedAt: "2026-10-20T09:06:00Z", removedBy: null, removedAt: null },
      ],
      requests: [
        {
          id: "5f1c0a2e-0000-4000-8000-00000000d001",
          title: "Access changes in the period",
          body: "Every change to who may sign in, and with which role, for the audit period.",
          raisedBy: OUTSIDE_AUDITOR.username,
          raisedAt: "2026-10-21T08:00:00Z",
          status: "accepted",
          answer: "The access changes and the Q2 access review, both for the period.",
          evidence: ["access-changes", "access-review"],
          answeredBy: "m.hale",
          answeredAt: "2026-10-21T13:00:00Z",
          decidedBy: OUTSIDE_AUDITOR.username,
          decidedAt: "2026-10-22T08:30:00Z",
          comments: [],
        },
        {
          id: "5f1c0a2e-0000-4000-8000-00000000d002",
          title: "Encryption in transit",
          body: "How traffic between nodes is protected, including any traffic without cryptography.",
          raisedBy: OUTSIDE_AUDITOR.username,
          raisedAt: "2026-10-23T08:00:00Z",
          status: "answered",
          answer: "The cryptographic inventory and the endpoint probes. Six service pairs use a NULL cipher or TLS older than 1.2; each is on the migration plan.",
          evidence: ["cbom", "tls-probes"],
          answeredBy: "m.hale",
          answeredAt: "2026-10-24T10:00:00Z",
          decidedBy: null,
          decidedAt: null,
          comments: [{ at: "2026-10-23T09:00:00Z", author: "m.hale", body: "Reading the field realm too: answering tomorrow." }],
        },
        {
          id: "5f1c0a2e-0000-4000-8000-00000000d003",
          title: "Break-glass account",
          body: "Who holds kc-break-glass, how it is sealed, and each time it was used.",
          raisedBy: OUTSIDE_AUDITOR.username,
          raisedAt: "2026-10-28T08:00:00Z",
          status: "open",
          answer: null,
          evidence: [],
          answeredBy: null,
          answeredAt: null,
          decidedBy: null,
          decidedAt: null,
          comments: [],
        },
      ],
    },
  ]
}
