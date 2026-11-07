"use client"

import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query"

import type {
  ApiCatalogue,
  ApiEvidenceItem,
  ApiKeycloakChange,
  ApiKeycloakRecords,
  ApiPack,
  ApiPage,
  ApiSignIn,
  ApiSigningKey,
} from "@/lib/guardian/api-types"
import { pageItems, read, retryUnlessAnswered, type RecordRange } from "@/lib/query"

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

export {
  auditKeys,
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
