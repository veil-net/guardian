"use client"

import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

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

/** `GET /realms?status=active` and `?status=archived`, as one map. */
const realmsQuery = () =>
  queryOptions({
    queryKey: realmKeys.realms,
    queryFn: async (): Promise<ById<OverlayRealm>> => {
      const [active, archived] = await Promise.all([
        fetch("/api/guardian/realms?status=active").then(read<ApiRealm[]>),
        fetch("/api/guardian/realms?status=archived").then(read<ApiRealm[]>),
      ])
      return byId([...active, ...archived].map(realmFromApi))
    },
    retry: retryUnlessAnswered,
  })

function useRealms() {
  return useQuery(realmsQuery())
}

/** One overlay realm, fresh from `GET /realms/:id`, seeded from the map so it never opens empty. */
function useRealm(realmId: string | undefined) {
  const client = useQueryClient()
  return useQuery({
    queryKey: realmKeys.realm(realmId ?? ""),
    queryFn: async () => realmFromApi(await read<ApiRealm>(await fetch(`/api/guardian/realms/${enc(realmId!)}`))),
    enabled: !!realmId,
    initialData: () => (realmId ? client.getQueryData<ById<OverlayRealm>>(realmKeys.realms)?.[realmId] : undefined),
    initialDataUpdatedAt: () => client.getQueryState(realmKeys.realms)?.dataUpdatedAt,
    retry: retryUnlessAnswered,
  })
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

export { realmKeys, realmsQuery, useArchiveRealm, useMintRealm, useRealm, useRealms, useRenameRealm }
