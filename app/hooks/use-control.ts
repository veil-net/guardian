"use client"

import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query"

import type {
  ApiBlock,
  ApiBlocked,
  ApiCompartments,
  ApiControlCredential,
  ApiControlEvent,
  ApiKillFlows,
  ApiPage,
  ApiQuarantine,
  ApiQuarantined,
  ApiRealmCompartments,
  ApiRealmControlEvent,
  ApiRekey,
  ApiSnapshot,
  ApiSubnets,
} from "@/lib/guardian/api-types"
import type { ConfluxNode } from "@/lib/guardian/types"
import {
  isServiceUnavailable,
  jsonBody,
  read,
  recordQuery,
  retryUnlessAnswered,
  type ById,
  type RecordRange,
} from "@/lib/query"
import { nodeKeys } from "@/hooks/use-nodes"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"

const enc = encodeURIComponent
/** How many of the latest actions a summary reads. */
const LATEST = 5
const realmPath = (realmId: string) => `/api/guardian/realms/${enc(realmId)}`

/**
 * Realm control: what operators do to a realm's nodes through its admin node,
 * and the record of it.
 *
 *     ["control-events"]                               what operators did in every realm, newest first
 *     ["control-events", {limit}]                      its latest few, for a summary
 *     ["realms", realmId, "blocks"]                    the blocks in force there, by AnchorID
 *     ["realms", realmId, "quarantines"]               the soft quarantines in force there, by AnchorID
 *     ["realms", realmId, "control-events"]            what operators did there, newest first
 *     ["realms", realmId, "control-events", {node}]    the same, one node's alone
 *     ["realms", realmId, "compartments"]              where every active node sits, by node id
 *     ["realms", realmId, "nodes", nodeId, "taints"]   where a node sits, for an admin
 *     ["realms", realmId, "nodes", nodeId, "subnets"]  what a node serves, as it says
 *
 * An action is on two records, its realm's and every realm's: a write reaches
 * both by their prefixes (`settleRecord`).
 */
const controlKeys = {
  all: ["control-events"] as const,
  latest: () => [...controlKeys.all, { limit: LATEST }] as const,
  blocks: (realmId: string) => [...realmKeys.realm(realmId), "blocks"] as const,
  quarantines: (realmId: string) => [...realmKeys.realm(realmId), "quarantines"] as const,
  events: (realmId: string) => [...realmKeys.realm(realmId), "control-events"] as const,
  nodeEvents: (realmId: string, node: string) => [...controlKeys.events(realmId), { node }] as const,
  compartments: (realmId: string) => [...realmKeys.realm(realmId), "compartments"] as const,
  taints: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "taints"] as const,
  subnets: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "subnets"] as const,
}

type NodeRef = Pick<ConfluxNode, "id" | "realm">

/**
 * What an action leaves for the API alone to say: the record of it, in its
 * realm's log and in every realm's, each with the latest page under it.
 */
const settleRecord = (client: QueryClient, realmId: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: controlKeys.events(realmId) }),
    client.invalidateQueries({ queryKey: controlKeys.all }),
  ])
const nodePath = (node: NodeRef) => `${realmPath(node.realm)}/nodes/${enc(node.id)}`

interface RealmBlocks {
  realmId: string
  /** By the AnchorID blocked. */
  byAnchor: ById<ApiBlock>
}

/** `GET /realms/:id/blocks`: what the realm's admin node holds in force. Needs no power. */
const blocksQuery = (realmId: string, poll: boolean) =>
  queryOptions({
    queryKey: controlKeys.blocks(realmId),
    queryFn: async (): Promise<RealmBlocks> => ({
      realmId,
      byAnchor: Object.fromEntries(
        (await read<ApiBlock[]>(await fetch(`${realmPath(realmId)}/blocks`))).map((b) => [b.anchorId, b])
      ),
    }),
    refetchInterval: poll ? 15_000 : false,
    retry: retryUnlessAnswered,
  })

function combineBlocks(results: UseQueryResult<RealmBlocks>[]) {
  return {
    /** Every block in force in every realm asked, by AnchorID. */
    byAnchor: Object.assign({}, ...results.map((r) => r.data?.byAnchor ?? {})) as ById<ApiBlock>,
    /** The same, by realm, for the realm's own list. */
    byRealm: Object.fromEntries(results.flatMap((r) => (r.data ? [[r.data.realmId, Object.values(r.data.byAnchor)]] : []))) as Record<
      string,
      ApiBlock[]
    >,
    /** Realms whose blocks could not be read, and why. */
    unreadable: Object.fromEntries(
      results.flatMap((r, i) => (isServiceUnavailable(r.error) ? [[i, r.error.message]] : []))
    ) as Record<number, string>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !isServiceUnavailable(r.error))?.error ?? null,
  }
}

/** The blocks in force in every overlay realm given, joined into one map. */
function useRealmBlocks(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  const blocks = useQueries({
    queries: enabled ? realmIds.map((id) => blocksQuery(id, poll)) : [],
    combine: combineBlocks,
  })
  return {
    ...blocks,
    /** Why a realm's blocks cannot be read just now, if they cannot. */
    unreadableIn: (realmId: string) => blocks.unreadable[realmIds.indexOf(realmId)] ?? null,
  }
}

/**
 * Blocks a node: every member of its realm treats it as an outsider until the
 * end given, or until it is unblocked. `POST /realms/:id/nodes/:id/block`.
 * Requires admin.
 */
function useBlockNode() {
  return useMutation({
    mutationFn: async ({ node, reason, notAfter }: { node: ConfluxNode; reason: string; notAfter: string | null }) =>
      read<ApiBlocked>(
        await fetch(`${nodePath(node)}/block`, {
          method: "POST",
          ...jsonBody({ reason, notAfter }),
        })
      ),
    // What is in force is the realm's admin node's to say, and the record the API's.
    onSettled: (_res, _error, { node }, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: controlKeys.blocks(node.realm), exact: true }), settleRecord(client, node.realm)]),
  })
}

/** Lifts a block, whoever issued it. `DELETE /realms/:id/nodes/:id/block`. Requires admin. */
function useUnblockNode() {
  return useMutation({
    mutationFn: async (node: Pick<ConfluxNode, "id" | "realm">) =>
      read<{ nodeId: string; reached: number }>(
        await fetch(`${nodePath(node)}/block`, { method: "DELETE" })
      ),
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([client.invalidateQueries({ queryKey: controlKeys.blocks(node.realm), exact: true }), settleRecord(client, node.realm)]),
  })
}

interface RealmQuarantines {
  realmId: string
  /** By the AnchorID quarantined. */
  byAnchor: ById<ApiQuarantine>
}

const quarantinesQuery = (realmId: string, poll: boolean) =>
  queryOptions({
    queryKey: controlKeys.quarantines(realmId),
    queryFn: async (): Promise<RealmQuarantines> => ({
      realmId,
      byAnchor: Object.fromEntries(
        (await read<ApiQuarantine[]>(await fetch(`${realmPath(realmId)}/quarantines`))).map((q) => [q.anchorId, q])
      ),
    }),
    refetchInterval: poll ? 15_000 : false,
    retry: retryUnlessAnswered,
  })

function combineQuarantines(results: UseQueryResult<RealmQuarantines>[]) {
  return {
    byAnchor: Object.assign({}, ...results.map((r) => r.data?.byAnchor ?? {})) as ById<ApiQuarantine>,
    byRealm: Object.fromEntries(
      results.flatMap((r) => (r.data ? [[r.data.realmId, Object.values(r.data.byAnchor)]] : []))
    ) as Record<string, ApiQuarantine[]>,
    unreadable: Object.fromEntries(
      results.flatMap((r, i) => (isServiceUnavailable(r.error) ? [[i, r.error.message]] : []))
    ) as Record<number, string>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !isServiceUnavailable(r.error))?.error ?? null,
  }
}

/** The soft quarantines in force in every overlay realm given, joined into one map. */
function useRealmQuarantines(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  const quarantines = useQueries({
    queries: enabled ? realmIds.map((id) => quarantinesQuery(id, poll)) : [],
    combine: combineQuarantines,
  })
  return {
    ...quarantines,
    unreadableIn: (realmId: string) => quarantines.unreadable[realmIds.indexOf(realmId)] ?? null,
  }
}

/** Soft-quarantines a node. `POST /realms/:id/nodes/:id/quarantine`. Requires admin. */
function useQuarantineNode() {
  return useMutation({
    mutationFn: async ({
      node,
      ...body
    }: {
      node: ConfluxNode
      reason: string
      allowPeers?: string[]
      allowPrefixes?: string[]
      allowTaints?: string[]
      notAfter: string | null
    }) =>
      read<ApiQuarantined>(
        await fetch(`${nodePath(node)}/quarantine`, {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    onSettled: (_res, _error, { node }, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: controlKeys.quarantines(node.realm), exact: true }),
        settleRecord(client, node.realm),
      ]),
  })
}

/** Lifts a soft quarantine. `DELETE /realms/:id/nodes/:id/quarantine`. Requires admin. */
function useUnquarantineNode() {
  return useMutation({
    mutationFn: async (node: Pick<ConfluxNode, "id" | "realm">) =>
      read<{ nodeId: string; reached: number }>(
        await fetch(`${nodePath(node)}/quarantine`, { method: "DELETE" })
      ),
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: controlKeys.quarantines(node.realm), exact: true }),
        settleRecord(client, node.realm),
      ]),
  })
}

/** Sends a one-time `OrderKillFlows` order. `POST /realms/:id/nodes/:id/kill-flows`. Requires admin. */
function useKillFlows() {
  return useMutation({
    mutationFn: async ({
      node,
      ...body
    }: {
      node: Pick<ConfluxNode, "id" | "realm">
      peer?: string
      proto?: number
      dstPort?: number
      grantId?: string
    }) =>
      read<ApiKillFlows>(
        await fetch(`${nodePath(node)}/kill-flows`, {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    onSettled: (_res, _error, { node }, _result, { client }) => settleRecord(client, node.realm),
  })
}

/** Sends a one-time `OrderRekey` order. `POST /realms/:id/nodes/:id/rekey`. Requires admin. */
function useRekeyNode() {
  return useMutation({
    mutationFn: async ({ node, peer }: { node: Pick<ConfluxNode, "id" | "realm">; peer?: string }) =>
      read<ApiRekey>(
        await fetch(`${nodePath(node)}/rekey`, {
          method: "POST",
          ...jsonBody(peer ? { peer } : {}),
        })
      ),
    onSettled: (_res, _error, { node }, _result, { client }) => settleRecord(client, node.realm),
  })
}

/** Collects an ephemeral forensic snapshot over standing telemetry. `POST /realms/:id/nodes/:id/snapshot`. */
function useCollectSnapshot() {
  return useMutation({
    mutationFn: async ({
      node,
      includeCbom,
      maxEntries,
    }: {
      node: Pick<ConfluxNode, "id" | "realm">
      includeCbom?: boolean
      maxEntries?: number
    }) =>
      read<ApiSnapshot>(
        await fetch(`${nodePath(node)}/snapshot`, {
          method: "POST",
          ...jsonBody({
            ...(includeCbom !== undefined ? { includeCbom } : {}),
            ...(maxEntries !== undefined ? { maxEntries } : {}),
          }),
        })
      ),
    gcTime: 0,
    onSettled: (_res, _error, { node }, _result, { client }) => settleRecord(client, node.realm),
  })
}

/**
 * `GET /realms/:id/control-events`: the realm's record, newest first, two
 * hundred at a time; the next page is the query's `fetchNextPage`. Requires
 * auditor or manager for accessible realms.
 */
function useControlEvents(realmId: string, enabled: boolean) {
  return useInfiniteQuery({ ...recordQuery<ApiControlEvent>(controlKeys.events(realmId), `${realmPath(realmId)}/control-events`), enabled })
}

/**
 * `GET /realms/:id/control-events?node=`: one node's record alone, newest
 * first, a page at a time, under its realm's record's key, so every write
 * that reaches the realm's reaches it. Requires auditor or manager for
 * accessible realms.
 */
function useNodeControlEvents(node: NodeRef, enabled: boolean) {
  return useInfiniteQuery({
    ...recordQuery<ApiControlEvent, ApiControlEvent, { node: string }>(controlKeys.nodeEvents(node.realm, node.id), `${realmPath(node.realm)}/control-events`, {
      node: node.id,
    }),
    enabled,
  })
}

/** `GET /realms/:id/control-events.csv`: the realm's record over a period as a file, whole. */
const controlEventsCsvHref = (realmId: string, range: RecordRange = {}) =>
  `${realmPath(realmId)}/control-events.csv?${new URLSearchParams({ ...range })}`

/**
 * `GET /control-events`: every realm's record in one, archived realms'
 * included, newest first, two hundred at a time, each action naming its
 * realm; the next page is the query's `fetchNextPage`. Requires auditor.
 */
function useAllControlEvents(enabled: boolean) {
  return useInfiniteQuery({ ...recordQuery<ApiRealmControlEvent>(controlKeys.all, "/api/guardian/control-events"), enabled })
}

/**
 * The latest few actions in every realm, newest first: Protect's overview,
 * which reads a few rather than the whole record. `GET /control-events?limit=5`.
 * Requires auditor.
 */
function useLatestControlEvents(enabled: boolean) {
  return useQuery({
    queryKey: controlKeys.latest(),
    queryFn: async () => (await read<ApiPage<ApiRealmControlEvent>>(await fetch(`/api/guardian/control-events?limit=${LATEST}`))).items,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /control-events.csv`: every realm's record over a period as a file, whole, each row's realm named. */
const allControlEventsCsvHref = (range: RecordRange = {}) => `/api/guardian/control-events.csv?${new URLSearchParams({ ...range })}`

/**
 * `GET /realms/:id/nodes/:id/taints`: where a node sits — commissioned, and
 * where an admin last moved it. From guardian's record, so asking is cheap.
 * Requires admin.
 */
function useNodeCompartments(node: NodeRef | undefined, enabled: boolean) {
  return useQuery({
    queryKey: controlKeys.taints(node?.realm ?? "", node?.id ?? ""),
    queryFn: async () => read<ApiCompartments>(await fetch(`${nodePath(node!)}/taints`)),
    enabled: enabled && !!node,
    retry: retryUnlessAnswered,
  })
}

/**
 * `GET /realms/:id/compartments`: where every active node in the realm sits,
 * in one read, by node id, for the access grid. From guardian's record.
 * Requires admin.
 */
function useRealmCompartments(realmId: string, enabled: boolean) {
  return useQuery({
    queryKey: controlKeys.compartments(realmId),
    queryFn: async (): Promise<ById<ApiRealmCompartments>> =>
      Object.fromEntries(
        (await read<ApiRealmCompartments[]>(await fetch(`${realmPath(realmId)}/compartments`))).map((c) => [c.nodeId, c])
      ),
    enabled,
    retry: retryUnlessAnswered,
  })
}

/**
 * Moves a node to other compartments: a Taints order from its realm's admin
 * node. `PUT /realms/:id/nodes/:id/taints`. Requires admin.
 */
function useMoveTaints() {
  return useMutation({
    mutationFn: async ({ node, taints }: { node: NodeRef; taints: string[] }) =>
      read<ApiCompartments>(await fetch(`${nodePath(node)}/taints`, { method: "PUT", ...jsonBody({ taints }) })),
    onSuccess: (moved, { node }, _result, { client }) => {
      client.setQueryData(controlKeys.taints(node.realm, node.id), moved)
      // The realm's map, if loaded, holds the same node: written, not refetched.
      client.setQueryData<ById<ApiRealmCompartments>>(controlKeys.compartments(node.realm), (map) =>
        map?.[node.id] ? { ...map, [node.id]: { ...map[node.id], ...moved } } : map
      )
    },
    onSettled: (_res, _error, { node }, _result, { client }) => settleRecord(client, node.realm),
  })
}

/**
 * `GET /realms/:id/nodes/:id/subnets`: what a node serves, asked of the
 * machine through its realm's admin node every time — the machine has the last
 * word. Never polled nor asked again on focus or reconnect, and a failure is
 * said rather than retried: each ask is an order. Requires manager.
 */
function useNodeSubnets(node: NodeRef | undefined, enabled: boolean) {
  return useQuery({
    queryKey: controlKeys.subnets(node?.realm ?? "", node?.id ?? ""),
    queryFn: async () => read<ApiSubnets>(await fetch(`${nodePath(node!)}/subnets`)),
    enabled: enabled && !!node,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

/**
 * Overwrites what a node serves, whole: a Subnets order from its realm's admin
 * node. `PUT /realms/:id/nodes/:id/subnets`. Requires manager.
 */
function useSetSubnets() {
  return useMutation({
    mutationFn: async ({ node, subnets }: { node: NodeRef; subnets: string[] }) =>
      read<ApiSubnets>(await fetch(`${nodePath(node)}/subnets`, { method: "PUT", ...jsonBody({ subnets }) })),
    onSuccess: (served, { node }, _result, { client }) => client.setQueryData(controlKeys.subnets(node.realm, node.id), served),
    onSettled: (_res, _error, { node }, _result, { client }) => settleRecord(client, node.realm),
  })
}

/**
 * A control credential for an operator, in CLI mode: a conflux manifest for an
 * anchor guardian mints, `POST /realms/:id/control-credentials`. Never cached —
 * it is shown once, in the dialog that asked for it. Requires manager; block
 * and taint, admin.
 */
function useIssueControlCredential() {
  return useMutation({
    mutationFn: async ({
      realmId,
      ...ask
    }: {
      realmId: string
      powers: ApiControlCredential["powers"]
      hours: number
    }) =>
      read<ApiControlCredential>(
        await fetch(`${realmPath(realmId)}/control-credentials`, { method: "POST", ...jsonBody(ask) })
      ),
    // The answer carries the identity seed: gone from the mutation cache once the dialog lets go of it.
    gcTime: 0,
    onSettled: (_res, _error, { realmId }, _result, { client }) => settleRecord(client, realmId),
  })
}

/** A realm's control record, blocks, and quarantines, read again on the operator's ask. */
function useRefreshControl(realmId: string) {
  return useRefresh([controlKeys.events(realmId), controlKeys.blocks(realmId), controlKeys.quarantines(realmId)])
}

export {
  allControlEventsCsvHref,
  controlEventsCsvHref,
  controlKeys,
  useAllControlEvents,
  useBlockNode,
  useCollectSnapshot,
  useControlEvents,
  useIssueControlCredential,
  useKillFlows,
  useLatestControlEvents,
  useMoveTaints,
  useNodeControlEvents,
  useNodeCompartments,
  useNodeSubnets,
  useQuarantineNode,
  useRealmBlocks,
  useRealmCompartments,
  useRealmQuarantines,
  useRefreshControl,
  useRekeyNode,
  useSetSubnets,
  useUnblockNode,
  useUnquarantineNode,
}
