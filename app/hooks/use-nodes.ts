"use client"

import {
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query"

import type { ApiCreatedOwner, ApiNode, CommissionBody, OwnerAccountBody, UpdateNodeBody } from "@/lib/guardian/api-types"
import { nodeFromApi } from "@/lib/guardian/map"
import type { ConfluxNode, NodeFallback } from "@/lib/guardian/types"
import { byId, type ById, jsonBody, putEntry, read, readOnce, retryUnlessAnswered } from "@/lib/query"
import { accountKeys } from "@/hooks/use-accounts"
import { dataKeys } from "@/hooks/use-data"
import { defenceKeys } from "@/hooks/use-defence"
import { realmKeys } from "@/hooks/use-realms"
import { telemetryKeys } from "@/hooks/use-telemetry"

/**
 * The machines commissioned into an overlay realm.
 *
 *     ["realms", realmId, "nodes"]                       that realm's nodes, by id
 *     ["realms", realmId, "nodes", nodeId]               one node
 *     ["realms", realmId, "nodes", nodeId, "manifest"]   its manifest
 */
const nodeKeys = {
  nodes: (realmId: string) => [...realmKeys.realm(realmId), "nodes"] as const,
  node: (realmId: string, nodeId: string) => [...nodeKeys.nodes(realmId), nodeId] as const,
  manifest: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "manifest"] as const,
}

const enc = encodeURIComponent
const nodesPath = (realmId: string) => `/api/guardian/realms/${enc(realmId)}/nodes`

/** `GET /realms/:id/nodes`, every status, as a map. */
const nodesQuery = (realmId: string) =>
  queryOptions({
    queryKey: nodeKeys.nodes(realmId),
    queryFn: async (): Promise<ById<ConfluxNode>> =>
      byId((await read<ApiNode[]>(await fetch(nodesPath(realmId)))).map(nodeFromApi)),
    retry: retryUnlessAnswered,
  })

function combineNodes(results: UseQueryResult<ById<ConfluxNode>>[]) {
  return {
    data: results.flatMap((r) => (r.data ? Object.values(r.data) : [])),
    /** The same nodes, every realm's map in one, for a lookup by id. */
    byId: Object.assign({}, ...results.map((r) => r.data ?? {})) as ById<ConfluxNode>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error)?.error ?? null,
  }
}

/** The nodes of every overlay realm given, flattened into one list and joined into one map. */
function useRealmNodes(realmIds: string[]) {
  return useQueries({ queries: realmIds.map(nodesQuery), combine: combineNodes })
}

/** One node, fresh from `GET /realms/:id/nodes/:id`, seeded from its realm's map. */
function useNode(realmId: string | undefined, nodeId: string | undefined) {
  const client = useQueryClient()
  return useQuery({
    queryKey: nodeKeys.node(realmId ?? "", nodeId ?? ""),
    queryFn: async () => nodeFromApi(await read<ApiNode>(await fetch(`${nodesPath(realmId!)}/${enc(nodeId!)}`))),
    enabled: !!realmId && !!nodeId,
    initialData: () => (realmId && nodeId ? client.getQueryData<ById<ConfluxNode>>(nodeKeys.nodes(realmId))?.[nodeId] : undefined),
    initialDataUpdatedAt: () => (realmId ? client.getQueryState(nodeKeys.nodes(realmId))?.dataUpdatedAt : undefined),
    retry: retryUnlessAnswered,
  })
}

/**
 * The record, its realm's and every realm's, each with its latest page beneath
 * it: `controlKeys.events` and `controlKeys.all`, spelled out, since those keys
 * build on these and a parent never imports a child.
 */
const settleControl = (client: QueryClient, realmId: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: [...realmKeys.realm(realmId), "control-events"] }),
    client.invalidateQueries({ queryKey: ["control-events"] }),
  ])

/**
 * A node's manifest, fetched when a dialog asks for it and never again on its
 * own: the API logs every fetch, so no refetch on focus and no retry.
 * `GET /realms/:id/nodes/:id/manifest`. Requires manager, or user on owned active nodes.
 */
function useNodeManifest(node: ConfluxNode | undefined, enabled: boolean) {
  return useQuery({
    queryKey: nodeKeys.manifest(node?.realm ?? "", node?.id ?? ""),
    queryFn: async () =>
      (await read<{ manifest: string }>(await fetch(`${nodesPath(node!.realm)}/${enc(node!.id)}/manifest`))).manifest,
    enabled: enabled && !!node,
    ...readOnce,
  })
}

/**
 * Commissions a node: its identity drawn and its credential signed by the API,
 * the manifest handed back once. `POST /realms/:id/nodes`. Requires manager.
 */
function useCommissionNode() {
  return useMutation({
    mutationFn: async ({ realmId, body }: { realmId: string; body: CommissionBody }) => {
      const res = await read<{ node: ApiNode; manifest: string }>(
        await fetch(nodesPath(realmId), { method: "POST", ...jsonBody(body) })
      )
      return { node: nodeFromApi(res.node), manifest: res.manifest }
    },
    // The answer carries the identity seed: gone from the mutation cache once the dialog lets go of it.
    gcTime: 0,
    onSuccess: ({ node }, _vars, _result, { client }) =>
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node),
    // It joins its realm's telemetry, defence, and storage fleet, which only the API can say.
    onSettled: (_res, _error, { realmId }, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: telemetryKeys.telemetry(realmId), exact: true }),
        client.invalidateQueries({ queryKey: defenceKeys.all }),
        client.invalidateQueries({ queryKey: dataKeys.cluster("all"), exact: true }),
        client.invalidateQueries({ queryKey: dataKeys.cluster(realmId), exact: true }),
      ]),
  })
}

/**
 * Revocation is this guardian refusing to renew; nothing is pushed.
 * `DELETE /realms/:id/nodes/:id`. Requires manager.
 */
function useRevokeNode() {
  return useMutation({
    mutationFn: async (node: ConfluxNode) =>
      nodeFromApi(await read<ApiNode>(await fetch(`${nodesPath(node.realm)}/${enc(node.id)}`, { method: "DELETE" }))),
    onSuccess: (node, _vars, _result, { client }) =>
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node),
    // Its collector credential is removed at once, so it leaves telemetry, defence, and storage.
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: telemetryKeys.telemetry(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: defenceKeys.all }),
        client.invalidateQueries({ queryKey: dataKeys.cluster("all"), exact: true }),
        client.invalidateQueries({ queryKey: dataKeys.cluster(node.realm), exact: true }),
      ]),
  })
}

/**
 * Hands a node to another account: `PATCH /realms/:id/nodes/:id { owner }`,
 * an enabled person's Keycloak id. Requires manager; recorded as a control
 * event, which is the one thing the answer cannot tell the cache.
 */
function useSetNodeOwner() {
  return useMutation({
    mutationFn: async ({ node, owner }: { node: Pick<ConfluxNode, "id" | "realm">; owner: string }) =>
      nodeFromApi(
        await read<ApiNode>(
          await fetch(`${nodesPath(node.realm)}/${enc(node.id)}`, { method: "PATCH", ...jsonBody({ owner } satisfies UpdateNodeBody) })
        )
      ),
    onSuccess: (node, _vars, _result, { client }) =>
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node),
    onSettled: (_res, _error, { node }, _result, { client }) => settleControl(client, node.realm),
  })
}

/**
 * Makes a user who owns a node: `POST /realms/:id/nodes/:id/owner-account`,
 * how a manager makes one, in a realm they operate. The answer carries the
 * temporary password, shown once; the hand-over is a control event.
 */
function useCreateOwnerAccount() {
  return useMutation({
    mutationFn: async ({ node, body }: { node: Pick<ConfluxNode, "id" | "realm">; body: OwnerAccountBody }) => {
      const res = await read<ApiCreatedOwner>(
        await fetch(`${nodesPath(node.realm)}/${enc(node.id)}/owner-account`, { method: "POST", ...jsonBody(body) })
      )
      return { account: res.account, temporaryPassword: res.temporaryPassword, node: nodeFromApi(res.node) }
    },
    gcTime: 0,
    onSuccess: ({ account, node }, _vars, _result, { client }) => {
      putEntry(client, accountKeys.accounts, accountKeys.account(account.id), account)
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node)
      void client.invalidateQueries({ queryKey: accountKeys.owners, exact: true })
      void client.invalidateQueries({ queryKey: accountKeys.events, exact: true })
    },
    onSettled: (_res, _error, { node }, _result, { client }) => settleControl(client, node.realm),
  })
}

/**
 * Updates a genesis node's stream-fallback listener settings:
 * `PATCH /realms/:id/nodes/:id { fallback }`. Requires manager; recorded as a
 * `fallback-changed` control event.
 */
function useSetNodeFallback() {
  return useMutation({
    mutationFn: async ({ node, fallback }: { node: Pick<ConfluxNode, "id" | "realm">; fallback: NodeFallback }) =>
      nodeFromApi(
        await read<ApiNode>(
          await fetch(`${nodesPath(node.realm)}/${enc(node.id)}`, { method: "PATCH", ...jsonBody({ fallback } satisfies UpdateNodeBody) })
        )
      ),
    onSuccess: (node, _vars, _result, { client }) =>
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node),
    onSettled: (_res, _error, { node }, _result, { client }) => settleControl(client, node.realm),
  })
}

/**
 * Permanently deletes a revoked (retired) node:
 * `DELETE /realms/:id/nodes/:id/permanent`. Requires manager.
 */
function useDeleteNode() {
  return useMutation({
    mutationFn: async (node: Pick<ConfluxNode, "id" | "realm">) =>
      read<void>(await fetch(`${nodesPath(node.realm)}/${enc(node.id)}/permanent`, { method: "DELETE" })),
    onSuccess: (_res, node, _result, { client }) => {
      client.setQueryData<ById<ConfluxNode>>(nodeKeys.nodes(node.realm), (map) => {
        if (!map) return map
        const rest = { ...map }
        delete rest[node.id]
        return rest
      })
      client.removeQueries({ queryKey: nodeKeys.node(node.realm, node.id), exact: true })
    },
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: telemetryKeys.telemetry(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: defenceKeys.all }),
        client.invalidateQueries({ queryKey: dataKeys.cluster("all"), exact: true }),
        client.invalidateQueries({ queryKey: dataKeys.cluster(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: dataKeys.auditAll }),
        settleControl(client, node.realm),
      ]),
  })
}

/**
 * Updates a storage node's failure-domain zone, storage quota hint, and
 * display-only S3 endpoint hint:
 * `PATCH /realms/:id/nodes/:id { dataZone, dataS3Endpoint, dataMaxSize }`. Requires manager.
 */
function useSetNodeStorage() {
  return useMutation({
    mutationFn: async ({
      node,
      dataZone,
      dataS3Endpoint,
      dataMaxSize,
    }: {
      node: Pick<ConfluxNode, "id" | "realm">
      dataZone?: string | null
      dataS3Endpoint?: string | null
      dataMaxSize?: string | null
    }) =>
      nodeFromApi(
        await read<ApiNode>(
          await fetch(`${nodesPath(node.realm)}/${enc(node.id)}`, {
            method: "PATCH",
            ...jsonBody({ dataZone, dataS3Endpoint, dataMaxSize } satisfies UpdateNodeBody),
          })
        )
      ),
    onSuccess: (node, _vars, _result, { client }) =>
      putEntry(client, nodeKeys.nodes(node.realm), nodeKeys.node(node.realm, node.id), node),
    onSettled: (_res, _error, { node }, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: dataKeys.cluster("all"), exact: true }),
        client.invalidateQueries({ queryKey: dataKeys.cluster(node.realm), exact: true }),
        settleControl(client, node.realm),
      ]),
  })
}

export {
  useCreateOwnerAccount,
  nodeKeys,
  nodesQuery,
  useCommissionNode,
  useDeleteNode,
  useNode,
  useNodeManifest,
  useRealmNodes,
  useRevokeNode,
  useSetNodeFallback,
  useSetNodeOwner,
  useSetNodeStorage,
}
