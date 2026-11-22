"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import type { ApiRealm } from "@/lib/guardian/api-types"
import { realmFromApi } from "@/lib/guardian/map"
import type { OverlayRealm } from "@/lib/guardian/types"
import { byId, jsonBody, putEntry, read, retryUnlessAnswered, type ById } from "@/lib/query"

/**
 * Overlay realms: the guardian realm this deployment was delegated, and the
 * sub-realms minted beneath it. `/realms/...` is never the Keycloak realm.
 *
 *     ["realms"]             every overlay realm, active and archived, by id
 *     ["realms", realmId]    one overlay realm
 */
const realmKeys = {
  realms: ["realms"] as const,
  realm: (realmId: string) => [...realmKeys.realms, realmId] as const,
}

const enc = encodeURIComponent

/** `GET /realms`: every overlay realm, active and archived, as one map. */
const realmsQuery = () =>
  queryOptions({
    queryKey: realmKeys.realms,
    queryFn: async (): Promise<ById<OverlayRealm>> =>
      byId((await read<ApiRealm[]>(await fetch("/api/guardian/realms"))).map(realmFromApi)),
    retry: retryUnlessAnswered,
  })

/** Not asked (`enabled` false) by an account holding no role, which the API would refuse. */
function useRealms({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ ...realmsQuery(), enabled })
}

/** Mints a sub-realm of the guardian realm. `POST /realms`. Requires admin. */
function useMintRealm() {
  return useMutation({
    mutationFn: async (body: { name: string; cidr: string; description?: string }) =>
      realmFromApi(await read<ApiRealm>(await fetch("/api/guardian/realms", { method: "POST", ...jsonBody(body) }))),
    onSuccess: (realm, _body, _result, { client }) => putEntry(client, realmKeys.realms, realmKeys.realm(realm.id), realm),
  })
}

/** Name and description only; the range never changes. `PATCH /realms/:id`. Requires admin. */
function useRenameRealm() {
  return useMutation({
    mutationFn: async ({ realmId, name, description }: { realmId: string; name: string; description: string }) =>
      realmFromApi(
        await read<ApiRealm>(
          await fetch(`/api/guardian/realms/${enc(realmId)}`, { method: "PATCH", ...jsonBody({ name, description }) })
        )
      ),
    onSuccess: (realm, _vars, _result, { client }) => putEntry(client, realmKeys.realms, realmKeys.realm(realm.id), realm),
  })
}

/** Archives a sub-realm; its record is kept and it answers as archived. `DELETE /realms/:id`. Requires admin. */
function useArchiveRealm() {
  return useMutation({
    mutationFn: async (realmId: string) =>
      realmFromApi(await read<ApiRealm>(await fetch(`/api/guardian/realms/${enc(realmId)}`, { method: "DELETE" }))),
    onSuccess: (realm, _realmId, _result, { client }) => putEntry(client, realmKeys.realms, realmKeys.realm(realm.id), realm),
  })
}

export { realmKeys, realmsQuery, useArchiveRealm, useMintRealm, useRealms, useRenameRealm }
