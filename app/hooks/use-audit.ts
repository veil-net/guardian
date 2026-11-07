"use client"

import { useInfiniteQuery, useQuery } from "@tanstack/react-query"

import type { ApiCatalogue, ApiKeycloakChange, ApiKeycloakRecords, ApiPage, ApiSignIn } from "@/lib/guardian/api-types"
import { pageItems, read, retryUnlessAnswered, type RecordRange } from "@/lib/query"

/**
 * The audit area: Keycloak's own records, as guardian keeps them. Auditor and up.
 *
 *     ["audit", "catalogue"]                        what guardian evidences, framework by framework
 *     ["audit", "keycloak"]                         how far they reach, and the last read
 *     ["audit", "sign-ins", { from, to, type }]     sign-ins and their failures, newest first
 *     ["audit", "keycloak-changes", { from, to }]   changes made through Keycloak's admin API
 */
const auditKeys = {
  audit: ["audit"] as const,
  catalogue: ["audit", "catalogue"] as const,
  records: ["audit", "keycloak"] as const,
  signIns: (filter: SignInFilter) => [...auditKeys.audit, "sign-ins", filter] as const,
  changes: (range: RecordRange) => [...auditKeys.audit, "keycloak-changes", range] as const,
}

/** A period, and optionally one of Keycloak's event types: `LOGIN`, `LOGIN_ERROR`, … */
type SignInFilter = RecordRange & { type?: string }

/**
 * `GET /audit/catalogue`: each framework's requirements, the evidence and tests
 * that bear on them, and the known gaps. Versioned with guardian, so read once.
 */
function useAuditCatalogue(enabled: boolean) {
  return useQuery({
    queryKey: auditKeys.catalogue,
    queryFn: async () => read<ApiCatalogue>(await fetch("/api/guardian/audit/catalogue")),
    staleTime: Infinity,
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

export {
  auditKeys,
  keycloakChangesCsvHref,
  signInsCsvHref,
  useAuditCatalogue,
  useKeycloakChanges,
  useKeycloakRecords,
  useSignIns,
}
export type { SignInFilter }
