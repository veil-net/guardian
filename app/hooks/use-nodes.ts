"use client"

import { queryOptions, useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query"

import type { ApiManifestLink, ApiManifestLinkStatus, ApiNode, CommissionBody, UpdateNodeBody } from "@/lib/guardian/api-types"
import { nodeFromApi } from "@/lib/guardian/map"
import type { ConfluxNode } from "@/lib/guardian/types"
import { byId, type ById, jsonBody, putEntry, read, readOnce, retryUnlessAnswered } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"
import { telemetryKeys } from "@/hooks/use-telemetry"

/**
 * The machines commissioned into an overlay realm.
 *
 *     ["realms", realmId, "nodes"]                       that realm's nodes, by id
 *     ["realms", realmId, "nodes", nodeId]               one node
 *     ["realms", realmId, "nodes", nodeId, "manifest"]   its manifest
 *     ["realms", realmId, "nodes", nodeId, "manifest-links", linkId]
 *                                                        what became of a phone's one-time manifest link
 */
const nodeKeys = {
  nodes: (realmId: string) => [...realmKeys.realm(realmId), "nodes"] as const,
  node: (realmId: string, nodeId: string) => [...nodeKeys.nodes(realmId), nodeId] as const,
  manifest: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "manifest"] as const,
  manifestLink: (realmId: string, nodeId: string, linkId: string) =>
    [...nodeKeys.node(realmId, nodeId), "manifest-links", linkId] as const,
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
 * A node's manifest, fetched when a dialog asks for it and never again on its
 * own: the API logs every fetch, so no refetch on focus and no retry.
 * `GET /realms/:id/nodes/:id/manifest`. Requires manager.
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

/** How often a pending manifest link is asked after: the phone scans it within moments, or not at all. */
const LINK_POLL_MS = 3_000

/**
 * What became of a phone's manifest link: pending, collected (when, and from
 * which address) or expired. `GET /realms/:id/nodes/:id/manifest-links/:linkId`.
 * Requires manager. Never the link itself, which only its issue answers.
 *
 * Read by the one panel that shows the link, and asked again every few
 * seconds only while it is pending: a link collected or expired is settled,
 * and the panel going away with its dialog stops the read.
 */
const manifestLinkQuery = (realmId: string, nodeId: string, linkId: string) =>
  queryOptions({
    queryKey: nodeKeys.manifestLink(realmId, nodeId, linkId),
    queryFn: async () =>
      read<ApiManifestLinkStatus>(await fetch(`${nodesPath(realmId)}/${enc(nodeId)}/manifest-links/${enc(linkId)}`)),
    refetchInterval: (query) => (query.state.data?.state === "pending" ? LINK_POLL_MS : false),
    retry: retryUnlessAnswered,
  })

function useManifestLinkStatus(node: Pick<ConfluxNode, "id" | "realm">, linkId: string | undefined) {
  return useQuery({ ...manifestLinkQuery(node.realm, node.id, linkId ?? ""), enabled: !!linkId })
}

/**
 * Issues a one-time link to a phone's manifest, which the console shows as a
 * QR code: `POST /realms/:id/nodes/:id/manifest-links`. Requires manager; a
 * phone only, and not a revoked one. The link works once, for ten minutes,
 * and a newer one for the same node ends it.
 */
function useIssueManifestLink() {
  return useMutation({
    mutationFn: async (node: Pick<ConfluxNode, "id" | "realm">) =>
      read<ApiManifestLink>(await fetch(`${nodesPath(node.realm)}/${enc(node.id)}/manifest-links`, { method: "POST" })),
    // The answer is the link, the way to the node's identity seed: gone from the mutation cache once the dialog lets go of it.
    gcTime: 0,
    // Its status starts from the answer, with no read of its own: everything in it but the link, which the cache never holds.
    onSuccess: ({ id, state, expiresAt, usedAt, usedFrom }, node, _result, { client }) => {
      client.setQueryData(manifestLinkQuery(node.realm, node.id, id).queryKey, { id, state, expiresAt, usedAt, usedFrom })
    },
    // Issuing one is recorded as a control event: its realm's record and every
    // realm's, spelled out as `useSetNodeOwner` spells them.
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: [...realmKeys.realm(node.realm), "control-events"] }),
        client.invalidateQueries({ queryKey: ["control-events"] }),
      ]),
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
    // It joins its realm's telemetry, which only the API can say.
    onSettled: (_res, _error, { realmId }, _result, { client }) =>
      client.invalidateQueries({ queryKey: telemetryKeys.telemetry(realmId), exact: true }),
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
    // Its collector credential is removed at once, so it leaves telemetry.
    onSettled: (_res, _error, node, _result, { client }) =>
      client.invalidateQueries({ queryKey: telemetryKeys.telemetry(node.realm), exact: true }),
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
    // The record, its realm's and every realm's, each with its latest page
    // beneath it: `controlKeys.events` and `controlKeys.all`, spelled out, since
    // those keys build on these and a parent never imports a child.
    onSettled: (_res, _error, { node }, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: [...realmKeys.realm(node.realm), "control-events"] }),
        client.invalidateQueries({ queryKey: ["control-events"] }),
      ]),
  })
}

export {
  nodeKeys,
  nodesQuery,
  useCommissionNode,
  useIssueManifestLink,
  useManifestLinkStatus,
  useNode,
  useNodeManifest,
  useRealmNodes,
  useRevokeNode,
  useSetNodeOwner,
}
