"use client"

import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query"

import type {
  ApiAuditDetail,
  ApiAuditEvidenceItem,
  ApiAuditRequest,
  ApiAuditSummary,
  ApiAuditTest,
  ApiAuditTestDetail,
  ApiCatalogue,
  ApiEvidenceItem,
  ApiKeycloakChange,
  ApiPack,
  ApiPage,
  ApiReview,
  ApiReviewDetail,
  ApiReviewItem,
  ApiSignIn,
  ApiSigningKey,
} from "@/lib/guardian/api-types"
import { useRefresh } from "@/hooks/use-refresh"
import { byId, jsonBody, pageItems, putEntry, read, retryUnlessAnswered, type ById, type RecordRange } from "@/lib/query"

/**
 * The audit area: Keycloak's own records, as guardian keeps them. Auditor and up.
 * Each collection is a map by id; the order a page shows is the page's.
 *
 *     ["audit", "catalogue"]                             what guardian evidences, framework by framework
 *     ["audit", "sign-ins", { from, to, type, user }]    sign-ins and their failures, newest first; one person's with user
 *     ["audit", "keycloak-changes", { from, to }]        changes made through Keycloak's admin API
 *     ["audit", "evidence"]                              every evidence item, by id
 *     ["audit", "packs"]                                 every pack built, by id
 *     ["audit", "signing-keys"]                          the keys packs are signed with, by id
 *     ["audit", "reviews"]                               every access review, by id
 *     ["audit", "reviews", id]                           one, with its rows
 *     ["audit", "tests"]                                 every test, as it last ran, by id
 *     ["audit", "tests", id]                             one, with what it found and its history
 *     ["audit", "audits"]                                the audits outside auditors work in, by id, each
 *                                                        with who is admitted and its requests counted
 *     ["audit", "audits", id]                            one, with its members and requests
 *     ["audit", "audits", id, "evidence"]                the evidence items its frameworks call on, by id
 */
const auditKeys = {
  audit: ["audit"] as const,
  catalogue: ["audit", "catalogue"] as const,
  signIns: (filter: SignInFilter) => [...auditKeys.audit, "sign-ins", filter] as const,
  changes: (range: RecordRange) => [...auditKeys.audit, "keycloak-changes", range] as const,
  evidence: ["audit", "evidence"] as const,
  packs: ["audit", "packs"] as const,
  signingKeys: ["audit", "signing-keys"] as const,
  reviews: ["audit", "reviews"] as const,
  review: (id: string) => [...auditKeys.reviews, id] as const,
  tests: ["audit", "tests"] as const,
  test: (id: string) => [...auditKeys.tests, id] as const,
  audits: ["audit", "audits"] as const,
  auditOf: (id: string) => [...auditKeys.audits, id] as const,
  auditEvidence: (id: string) => [...auditKeys.auditOf(id), "evidence"] as const,
}

/**
 * A period, and optionally one of Keycloak's event types (`LOGIN`,
 * `LOGIN_ERROR`, …) and one person, by their Keycloak id: the API reads that
 * person's record alone, so a person's page pages through theirs, not
 * everyone's.
 */
type SignInFilter = RecordRange & { type?: string; user?: string }

/**
 * `GET /audit/catalogue`: each framework's requirements, the evidence and tests
 * that bear on them with each one's status from its tests, and the known gaps.
 */
function useAuditCatalogue(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.catalogue,
    queryFn: async () => read<ApiCatalogue>(await fetch("/api/guardian/audit/catalogue")),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/sign-ins`: newest first, two hundred at a time; the next page is `fetchNextPage`. */
function useSignIns(filter: SignInFilter, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: auditKeys.signIns(filter),
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ ...filter, limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      return read<ApiPage<ApiSignIn>>(await fetch(`/api/guardian/audit/sign-ins?${q}`))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/keycloak-changes`: newest first, two hundred at a time. */
function useKeycloakChanges(range: RecordRange, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: auditKeys.changes(range),
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ ...range, limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      return read<ApiPage<ApiKeycloakChange>>(await fetch(`/api/guardian/audit/keycloak-changes?${q}`))
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** A period, the realms, and for a pack the frameworks: what evidence is asked for. */
type EvidenceQuery = RecordRange & { realms?: string[]; frameworks?: string[] }

const evidenceParams = ({ realms, frameworks, ...range }: EvidenceQuery) =>
  new URLSearchParams({
    ...range,
    ...(realms?.length ? { realms: realms.join(",") } : {}),
    ...(frameworks?.length ? { frameworks: frameworks.join(",") } : {}),
  })

/** `GET /audit/evidence`: every item, and whether this guardian makes it. */
function useEvidenceItems(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.evidence,
    queryFn: async () => byId(await read<ApiEvidenceItem[]>(await fetch("/api/guardian/audit/evidence"))),
    staleTime: Infinity,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/evidence/:item`: one item as a file to save. Recorded. */
const evidenceHref = (item: string, q: EvidenceQuery = {}) =>
  `/api/guardian/audit/evidence/${encodeURIComponent(item)}?${evidenceParams(q)}`

/**
 * `GET /audit/packs/new`: a signed pack, built as it downloads. A link, not a
 * fetch: the browser saves it, and the pack list refetches when it is back.
 */
const packHref = (q: EvidenceQuery = {}) => `/api/guardian/audit/packs/new?${evidenceParams(q)}`

/** `GET /audit/packs/:id/manifest.json`: the manifest exactly as signed. */
const packManifestHref = (id: string) => `/api/guardian/audit/packs/${encodeURIComponent(id)}/manifest.json`

/** A signature's algorithm as the route names it: `ES384` is `es384`, `ML-DSA-87` is `ml-dsa-87`. */
const SIGNATURE_PATH: Record<string, string> = { ES384: "es384", "ML-DSA-87": "ml-dsa-87" }

/** `GET /audit/packs/:id/signatures/:algorithm`: a signature over that manifest, DER, as the pack holds it. */
const packSignatureHref = (id: string, algorithm: string) =>
  `/api/guardian/audit/packs/${encodeURIComponent(id)}/signatures/${SIGNATURE_PATH[algorithm] ?? encodeURIComponent(algorithm.toLowerCase())}`

/**
 * `GET /audit/packs`: every pack built, newest first. Read again every few
 * seconds while one is building, so it settles on screen as it settles on the
 * record; never otherwise.
 */
function usePacks(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.packs,
    queryFn: async () => byId(await read<ApiPack[]>(await fetch("/api/guardian/audit/packs"))),
    enabled,
    retry: retryUnlessAnswered,
    refetchInterval: (query) => (Object.values(query.state.data ?? {}).some((p) => p.status === "building") ? 3_000 : false),
  })
}

/**
 * A pack's link followed: the browser saves the pack as it is built, and the
 * record holds it as building from before its first byte, so the list is read
 * again a moment later, and then while it builds.
 */
function useFollowPack() {
  const client = useQueryClient()
  return () => {
    setTimeout(() => void client.invalidateQueries({ queryKey: auditKeys.packs, exact: true }), 1_500)
  }
}

/** The packs and the keys that sign them, read again on the operator's ask. */
function useRefreshPacks() {
  return useRefresh([auditKeys.packs, auditKeys.signingKeys])
}

/** `GET /audit/signing-keys`: every key, retired ones included. */
function useSigningKeys(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.signingKeys,
    queryFn: async () => byId(await read<ApiSigningKey[]>(await fetch("/api/guardian/audit/signing-keys"))),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/**
 * `POST /audit/signing-keys/rotate`: retires the keys in use and makes new ones.
 * Admin. It answers the new keys alone, so the list, retired ones included, is
 * read again.
 */
function useRotateSigningKeys() {
  return useMutation({
    mutationFn: async () =>
      read<ApiSigningKey[]>(await fetch("/api/guardian/audit/signing-keys/rotate", { method: "POST" })),
    onSettled: (_data, _error, _vars, _result, { client }) =>
      client.invalidateQueries({ queryKey: auditKeys.signingKeys, exact: true }),
  })
}

/** `GET /audit/reviews`: every access review. */
function useReviews(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.reviews,
    queryFn: async () => byId(await read<ApiReview[]>(await fetch("/api/guardian/audit/reviews"))),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/reviews/:id`: one review, with every row. */
function useReview(id: string, enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.review(id),
    queryFn: async () => read<ApiReviewDetail>(await fetch(`/api/guardian/audit/reviews/${encodeURIComponent(id)}`)),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** The reviews, and the one on screen, read again on the operator's ask. */
function useRefreshReviews(id?: string) {
  return useRefresh(id ? [auditKeys.reviews, auditKeys.review(id)] : [auditKeys.reviews])
}

/** `GET /audit/reviews/:id/review.csv`: the review as a file. */
const reviewCsvHref = (id: string) => `/api/guardian/audit/reviews/${encodeURIComponent(id)}/review.csv`

/** A review as the API answers it, with its rows: under its own key, and its figures in the list. */
const putReview = (client: QueryClient, review: ApiReviewDetail) => putEntry<ApiReview>(client, auditKeys.reviews, auditKeys.review(review.id), review)

/** `POST /audit/reviews`: starts one, every account as it stands. Admin. */
function useStartReview() {
  return useMutation({
    mutationFn: async (body: { title?: string; from?: string; to?: string }) =>
      read<ApiReviewDetail>(await fetch("/api/guardian/audit/reviews", { method: "POST", ...jsonBody(body) })),
    onSuccess: (review, _vars, _result, { client }) => putReview(client, review),
  })
}

/** `PATCH /audit/reviews/:id/items/:accountId`: keep, change or remove. Admin. */
function useDecideReviewItem() {
  return useMutation({
    mutationFn: async ({ id, accountId, ...body }: { id: string; accountId: string; decision: "keep" | "change" | "remove"; note?: string }) =>
      read<ApiReviewItem>(
        await fetch(`/api/guardian/audit/reviews/${encodeURIComponent(id)}/items/${encodeURIComponent(accountId)}`, { method: "PATCH", ...jsonBody(body) })
      ),
    onSuccess: (item, { id }, _result, { client }) => {
      const review = client.setQueryData<ApiReviewDetail>(auditKeys.review(id), (review) =>
        review
          ? {
              ...review,
              rows: review.rows.map((r) => (r.accountId === item.accountId ? item : r)),
              decided: review.rows.filter((r) => (r.accountId === item.accountId ? item : r).decision).length,
            }
          : review
      )
      // How far it has got, in the list: from the review on screen, or read again without it.
      if (review) putReview(client, review)
      else void client.invalidateQueries({ queryKey: auditKeys.reviews, exact: true })
    },
  })
}

/** `POST /audit/reviews/:id/close`. Admin. */
function useCloseReview() {
  return useMutation({
    mutationFn: async ({ id, note }: { id: string; note?: string }) =>
      read<ApiReviewDetail>(await fetch(`/api/guardian/audit/reviews/${encodeURIComponent(id)}/close`, { method: "POST", ...jsonBody({ note }) })),
    onSuccess: (review, _vars, _result, { client }) => putReview(client, review),
  })
}

/** `GET /audit/tests`: every test, as it last ran. */
function useAuditTests(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.tests,
    queryFn: async () => byId(await read<ApiAuditTest[]>(await fetch("/api/guardian/audit/tests"))),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** The tests as they last ran, read again on the operator's ask: the record, not a run. */
function useRefreshAuditTests() {
  return useRefresh([auditKeys.tests])
}

/** The catalogue and its requirements' statuses, read again on the operator's ask. */
function useRefreshCatalogue() {
  return useRefresh([auditKeys.catalogue])
}

/** `GET /audit/tests/:id`: what it found, and every change of status. */
function useAuditTest(id: string, enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.test(id),
    queryFn: async () => read<ApiAuditTestDetail>(await fetch(`/api/guardian/audit/tests/${encodeURIComponent(id)}`)),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `POST /audit/tests/run`: every test now, answered as each now stands. Manager. */
function useRunAuditTests() {
  return useMutation({
    mutationFn: async () => read<ApiAuditTest[]>(await fetch("/api/guardian/audit/tests/run", { method: "POST" })),
    onSuccess: (tests, _vars, _result, { client }) => client.setQueryData(auditKeys.tests, byId(tests)),
    // What the answer cannot say: each test's findings and history, and the requirements' statuses.
    onSettled: (tests, _error, _vars, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: auditKeys.catalogue, exact: true }),
        ...(tests ?? []).map((t) => client.invalidateQueries({ queryKey: auditKeys.test(t.id), exact: true })),
      ]),
  })
}

/** `PATCH /audit/tests/:id`: who answers for it, and its deadline. Admin. */
function useConfigureAuditTest() {
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; owner?: string | null; deadlineDays?: number | null }) =>
      read<ApiAuditTest>(await fetch(`/api/guardian/audit/tests/${encodeURIComponent(id)}`, { method: "PATCH", ...jsonBody(body) })),
    // Its owner and deadline, in the list and on its sheet: its findings and history are as they were.
    onSuccess: (test, _vars, _result, { client }) => {
      client.setQueryData<ById<ApiAuditTest>>(auditKeys.tests, (map) => (map ? { ...map, [test.id]: test } : map))
      client.setQueryData<ApiAuditTestDetail>(auditKeys.test(test.id), (detail) => (detail ? { ...detail, ...test } : detail))
    },
  })
}

const auditPath = (id: string) => `/api/guardian/audit/audits/${encodeURIComponent(id)}`

/**
 * `GET /audit/audits`: every audit, or an outside auditor's own, each with
 * who is admitted now, how many were removed and its requests by status --
 * what the list shows, without a read of each audit.
 */
function useAudits(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.audits,
    queryFn: async () => byId(await read<ApiAuditSummary[]>(await fetch("/api/guardian/audit/audits"))),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/audits/:id`: members, requests and their conversations. */
const auditQuery = (id: string) =>
  queryOptions({
    queryKey: auditKeys.auditOf(id),
    queryFn: async () => read<ApiAuditDetail>(await fetch(auditPath(id))),
    retry: retryUnlessAnswered,
  })

function useAudit(id: string, enabled: boolean) {
  return useQuery({ ...auditQuery(id), enabled })
}

function combineAudits(results: UseQueryResult<ApiAuditDetail>[]) {
  return {
    data: results.flatMap((r) => (r.data ? [r.data] : [])),
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** Each of these audits with its requests, one read each under the audit's own key: the overview's, for the audits the list counts requests open in. */
function useAuditDetails(ids: string[], enabled: boolean) {
  return useQueries({ queries: enabled ? ids.map(auditQuery) : [], combine: combineAudits })
}

/**
 * `GET /audit/audits/:id/evidence`: the items the audit's frameworks call on,
 * by id, named -- what its auditors download through it and an answer may
 * cite, and all an outside auditor, who reads no catalogue, knows of them.
 * The catalogue is guardian's version's, so it is read once.
 */
function useAuditEvidence(id: string) {
  return useQuery({
    queryKey: auditKeys.auditEvidence(id),
    queryFn: async () => byId(await read<ApiAuditEvidenceItem[]>(await fetch(`${auditPath(id)}/evidence`))),
    staleTime: Infinity,
    retry: retryUnlessAnswered,
  })
}

/** The audits, read again on the operator's ask: the list, and the one on screen. */
function useRefreshAudits(id?: string) {
  return useRefresh(id ? [auditKeys.audits, auditKeys.auditOf(id)] : [auditKeys.audits])
}

/** An audit's entry in the list, as the API counts it, from the audit with its members and requests. */
const summaryOf = ({ members, requests, ...audit }: ApiAuditDetail): ApiAuditSummary => {
  const n = (status: ApiAuditRequest["status"]) => requests.filter((r) => r.status === status).length
  return {
    ...audit,
    admitted: members.filter((m) => !m.removedAt).map((m) => m.username),
    removed: members.filter((m) => m.removedAt).length,
    requestCounts: { open: n("open"), answered: n("answered"), accepted: n("accepted"), rejected: n("rejected") },
  }
}

/** An audit as a write answers it: under its own key, and its entry in the list counted from it. */
const putAudit = (client: QueryClient, audit: ApiAuditDetail) => {
  client.setQueryData(auditKeys.auditOf(audit.id), audit)
  client.setQueryData<ById<ApiAuditSummary>>(auditKeys.audits, (map) => (map ? { ...map, [audit.id]: summaryOf(audit) } : map))
}

/**
 * `POST /audit/audits`. Admin. Into the list as answered, nobody admitted and
 * nothing raised; its own key holds the audit with its members and requests,
 * which its page reads.
 */
function useCreateAudit() {
  return useMutation({
    mutationFn: async (body: { name: string; frameworks: string[]; from: string; to: string }) =>
      read<ApiAuditSummary>(await fetch("/api/guardian/audit/audits", { method: "POST", ...jsonBody(body) })),
    onSuccess: (audit, _vars, _result, { client }) =>
      client.setQueryData<ById<ApiAuditSummary>>(auditKeys.audits, (map) => (map ? { ...map, [audit.id]: audit } : map)),
  })
}

/**
 * `POST /audit/audits/:id/members`, or `DELETE …/members/:subject` with
 * `remove`. Admin. It answers the audit with its members: its own key holds
 * it, and the list who is admitted and removed.
 */
function useAuditMember() {
  return useMutation({
    mutationFn: async ({ id, account, remove }: { id: string; account: string; remove?: boolean }) =>
      read<ApiAuditDetail>(
        remove
          ? await fetch(`${auditPath(id)}/members/${encodeURIComponent(account)}`, { method: "DELETE" })
          : await fetch(`${auditPath(id)}/members`, { method: "POST", ...jsonBody({ account }) })
      ),
    onSuccess: (audit, _vars, _result, { client }) => putAudit(client, audit),
  })
}

/**
 * `POST /audit/audits/:id/close`. Admin. It answers the audit as closed, read
 * and never written again: its own key holds it, and the list its state.
 */
function useCloseAudit() {
  return useMutation({
    mutationFn: async (id: string) => read<ApiAuditDetail>(await fetch(`${auditPath(id)}/close`, { method: "POST" })),
    onSuccess: (audit, _vars, _result, { client }) => putAudit(client, audit),
  })
}

/**
 * Raise, comment on, answer or decide a request. Who may do which is the
 * API's. Each answers the request alone, so the audit is read again; the
 * list's counts move with a request's status, so it is read again too after
 * all but a comment.
 */
function useAuditRequest() {
  return useMutation({
    mutationFn: async (
      a:
        | { id: string; raise: { title: string; body: string } }
        | { id: string; request: string; comment: string }
        | { id: string; request: string; answer: string; evidence: string[] }
        | { id: string; request: string; decision: "accepted" | "rejected" }
    ) => {
      const base = auditPath(a.id)
      if ("raise" in a) return read<ApiAuditRequest>(await fetch(`${base}/requests`, { method: "POST", ...jsonBody(a.raise) }))
      const req = `${base}/requests/${encodeURIComponent(a.request)}`
      if ("comment" in a) return read<ApiAuditRequest>(await fetch(`${req}/comments`, { method: "POST", ...jsonBody({ body: a.comment }) }))
      if ("answer" in a) return read<ApiAuditRequest>(await fetch(`${req}/answer`, { method: "POST", ...jsonBody({ answer: a.answer, evidence: a.evidence }) }))
      return read<ApiAuditRequest>(await fetch(`${req}/decision`, { method: "POST", ...jsonBody({ decision: a.decision }) }))
    },
    onSettled: (_r, _e, a, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: auditKeys.auditOf(a.id), exact: true }),
        ...("comment" in a ? [] : [client.invalidateQueries({ queryKey: auditKeys.audits, exact: true })]),
      ]),
  })
}

/** An item for the audit's period, and a pack for its frameworks: links, as files are. */
const auditEvidenceHref = (id: string, item: string) => `${auditPath(id)}/evidence/${encodeURIComponent(item)}`
const auditPackHref = (id: string) => `${auditPath(id)}/packs/new`

export {
  auditKeys,
  auditEvidenceHref,
  auditPackHref,
  useAudit,
  useAuditDetails,
  useAuditEvidence,
  useAuditMember,
  useAuditRequest,
  useAudits,
  useCloseAudit,
  useCreateAudit,
  useRefreshAudits,
  useAuditTest,
  useAuditTests,
  useConfigureAuditTest,
  useRefreshAuditTests,
  useRefreshCatalogue,
  useRunAuditTests,
  reviewCsvHref,
  useCloseReview,
  useDecideReviewItem,
  useRefreshReviews,
  useReview,
  useReviews,
  useStartReview,
  evidenceHref,
  packHref,
  packManifestHref,
  packSignatureHref,
  useEvidenceItems,
  useFollowPack,
  usePacks,
  useRefreshPacks,
  useRotateSigningKeys,
  useSigningKeys,
  useAuditCatalogue,
  useKeycloakChanges,
  useSignIns,
}
export type { EvidenceQuery, SignInFilter }
