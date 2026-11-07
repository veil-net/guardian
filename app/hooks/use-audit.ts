"use client"

import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"

import type {
  ApiAuditTest,
  ApiAuditTestDetail,
  ApiCatalogue,
  ApiEvidenceItem,
  ApiKeycloakChange,
  ApiKeycloakRecords,
  ApiPack,
  ApiPage,
  ApiReview,
  ApiReviewDetail,
  ApiReviewItem,
  ApiSignIn,
  ApiSigningKey,
} from "@/lib/guardian/api-types"
import { jsonBody, pageItems, read, retryUnlessAnswered, type RecordRange } from "@/lib/query"

/**
 * The audit area: Keycloak's own records, as guardian keeps them. Auditor and up.
 *
 *     ["audit", "catalogue"]                        what guardian evidences, framework by framework
 *     ["audit", "keycloak"]                         how far they reach, and the last read
 *     ["audit", "sign-ins", { from, to, type }]     sign-ins and their failures, newest first
 *     ["audit", "keycloak-changes", { from, to }]   changes made through Keycloak's admin API
 *     ["audit", "evidence"]                        every evidence item
 *     ["audit", "packs"]                           every pack built, newest first
 *     ["audit", "signing-keys"]                    the keys packs are signed with
 *     ["audit", "reviews"]                         every access review
 *     ["audit", "reviews", id]                     one, with its rows
 *     ["audit", "tests"]                           every test, as it last ran
 *     ["audit", "tests", id]                       one, with what it found and its history
 */
const auditKeys = {
  audit: ["audit"] as const,
  catalogue: ["audit", "catalogue"] as const,
  records: ["audit", "keycloak"] as const,
  signIns: (filter: SignInFilter) => [...auditKeys.audit, "sign-ins", filter] as const,
  changes: (range: RecordRange) => [...auditKeys.audit, "keycloak-changes", range] as const,
  evidence: ["audit", "evidence"] as const,
  packs: ["audit", "packs"] as const,
  signingKeys: ["audit", "signing-keys"] as const,
  reviews: ["audit", "reviews"] as const,
  review: (id: string) => [...auditKeys.reviews, id] as const,
  tests: ["audit", "tests"] as const,
  test: (id: string) => [...auditKeys.tests, id] as const,
}

/** A period, and optionally one of Keycloak's event types: `LOGIN`, `LOGIN_ERROR`, … */
type SignInFilter = RecordRange & { type?: string }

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

/** `GET /audit/keycloak`: how far the records reach, and whether the last read of Keycloak worked. */
function useKeycloakRecords(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.records,
    queryFn: async () => read<ApiKeycloakRecords>(await fetch("/api/guardian/audit/keycloak")),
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

/** `GET /audit/sign-ins.csv`: the period as a file, whole. */
const signInsCsvHref = (filter: SignInFilter = {}) => `/api/guardian/audit/sign-ins.csv?${new URLSearchParams({ ...filter })}`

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

/** `GET /audit/keycloak-changes.csv`: the period as a file, whole. */
const keycloakChangesCsvHref = (range: RecordRange = {}) =>
  `/api/guardian/audit/keycloak-changes.csv?${new URLSearchParams({ ...range })}`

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
    queryFn: async () => read<ApiEvidenceItem[]>(await fetch("/api/guardian/audit/evidence")),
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

/** `GET /audit/packs`: every pack built, newest first. */
function usePacks(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.packs,
    queryFn: async () => read<ApiPack[]>(await fetch("/api/guardian/audit/packs")),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /audit/signing-keys`: every key, retired ones included. */
function useSigningKeys(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.signingKeys,
    queryFn: async () => read<ApiSigningKey[]>(await fetch("/api/guardian/audit/signing-keys")),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `POST /audit/signing-keys/rotate`: retires the keys in use and makes new ones. Admin. */
function useRotateSigningKeys() {
  return useMutation({
    mutationFn: async () =>
      read<ApiSigningKey[]>(await fetch("/api/guardian/audit/signing-keys/rotate", { method: "POST" })),
    onSettled: (_data, _error, _vars, _result, { client }) =>
      client.invalidateQueries({ queryKey: auditKeys.signingKeys, exact: true }),
  })
}

/** `GET /audit/reviews`: every access review, newest first. */
function useReviews(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.reviews,
    queryFn: async () => read<ApiReview[]>(await fetch("/api/guardian/audit/reviews")),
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

/** `GET /audit/reviews/:id/review.csv`: the review as a file. */
const reviewCsvHref = (id: string) => `/api/guardian/audit/reviews/${encodeURIComponent(id)}/review.csv`

/** `POST /audit/reviews`: starts one, every account as it stands. Admin. */
function useStartReview() {
  return useMutation({
    mutationFn: async (body: { title?: string; from?: string; to?: string }) =>
      read<ApiReviewDetail>(await fetch("/api/guardian/audit/reviews", { method: "POST", ...jsonBody(body) })),
    onSuccess: (review, _vars, _result, { client }) => {
      client.setQueryData(auditKeys.review(review.id), review)
      void client.invalidateQueries({ queryKey: auditKeys.reviews, exact: true })
    },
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
      client.setQueryData<ApiReviewDetail>(auditKeys.review(id), (review) =>
        review
          ? {
              ...review,
              rows: review.rows.map((r) => (r.accountId === item.accountId ? item : r)),
              decided: review.rows.filter((r) => (r.accountId === item.accountId ? item : r).decision).length,
            }
          : review
      )
      void client.invalidateQueries({ queryKey: auditKeys.reviews, exact: true })
    },
  })
}

/** `POST /audit/reviews/:id/close`. Admin. */
function useCloseReview() {
  return useMutation({
    mutationFn: async ({ id, note }: { id: string; note?: string }) =>
      read<ApiReviewDetail>(await fetch(`/api/guardian/audit/reviews/${encodeURIComponent(id)}/close`, { method: "POST", ...jsonBody({ note }) })),
    onSuccess: (review, _vars, _result, { client }) => {
      client.setQueryData(auditKeys.review(review.id), review)
      void client.invalidateQueries({ queryKey: auditKeys.reviews, exact: true })
    },
  })
}

/** `GET /audit/tests`: every test, as it last ran. */
function useAuditTests(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.tests,
    queryFn: async () => read<ApiAuditTest[]>(await fetch("/api/guardian/audit/tests")),
    enabled,
    retry: retryUnlessAnswered,
  })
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

/** `POST /audit/tests/run`: every test now. Manager. */
function useRunAuditTests() {
  return useMutation({
    mutationFn: async () => read<ApiAuditTest[]>(await fetch("/api/guardian/audit/tests/run", { method: "POST" })),
    onSuccess: (tests, _vars, _result, { client }) => {
      client.setQueryData(auditKeys.tests, tests)
      // Each test's detail and the requirements' statuses follow the run.
      void client.invalidateQueries({ queryKey: auditKeys.tests })
      void client.invalidateQueries({ queryKey: auditKeys.catalogue, exact: true })
    },
  })
}

/** `PATCH /audit/tests/:id`: who answers for it, and its deadline. Admin. */
function useConfigureAuditTest() {
  return useMutation({
    mutationFn: async ({ id, ...body }: { id: string; owner?: string | null; deadlineDays?: number | null }) =>
      read<ApiAuditTest>(await fetch(`/api/guardian/audit/tests/${encodeURIComponent(id)}`, { method: "PATCH", ...jsonBody(body) })),
    onSuccess: (test, _vars, _result, { client }) => {
      client.setQueryData<ApiAuditTest[]>(auditKeys.tests, (all) => all?.map((t) => (t.id === test.id ? test : t)))
      void client.invalidateQueries({ queryKey: auditKeys.test(test.id), exact: true })
    },
  })
}

export {
  auditKeys,
  useAuditTest,
  useAuditTests,
  useConfigureAuditTest,
  useRunAuditTests,
  reviewCsvHref,
  useCloseReview,
  useDecideReviewItem,
  useReview,
  useReviews,
  useStartReview,
  evidenceHref,
  packHref,
  packManifestHref,
  useEvidenceItems,
  usePacks,
  useRotateSigningKeys,
  useSigningKeys,
  keycloakChangesCsvHref,
  signInsCsvHref,
  useAuditCatalogue,
  useKeycloakChanges,
  useKeycloakRecords,
  useSignIns,
}
export type { EvidenceQuery, SignInFilter }
