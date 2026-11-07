"use client"

import { queryOptions, useInfiniteQuery, useMutation, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type {
  ApiBlock,
  ApiBlocked,
  ApiCompartments,
  ApiControlCredential,
  ApiControlEvent,
  ApiPage,
  ApiRealmCompartments,
  ApiSubnets,
} from "@/lib/guardian/api-types"
import type { ConfluxNode } from "@/lib/guardian/types"
import { ApiError, jsonBody, pageItems, read, retryUnlessAnswered, type ById, type RecordRange } from "@/lib/query"
import { nodeKeys } from "@/hooks/use-nodes"
import { realmKeys } from "@/hooks/use-realms"
import { useRefresh } from "@/hooks/use-refresh"

const enc = encodeURIComponent
const realmPath = (realmId: string) => `/api/guardian/realms/${enc(realmId)}`

/**
 * Realm control: what operators do to a realm's nodes through its admin node,
 * and the record of it.
 *
 *     ["realms", realmId, "blocks"]                    the blocks in force there, by AnchorID
 *     ["realms", realmId, "control-events"]            what operators did there, newest first
 *     ["realms", realmId, "compartments"]              where every active node sits, by node id
 *     ["realms", realmId, "nodes", nodeId, "taints"]   where a node sits, for an admin
 *     ["realms", realmId, "nodes", nodeId, "subnets"]  what a node serves, as it says
 */
const controlKeys = {
  blocks: (realmId: string) => [...realmKeys.realm(realmId), "blocks"] as const,
  events: (realmId: string) => [...realmKeys.realm(realmId), "control-events"] as const,
  compartments: (realmId: string) => [...realmKeys.realm(realmId), "compartments"] as const,
  taints: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "taints"] as const,
  subnets: (realmId: string, nodeId: string) => [...nodeKeys.node(realmId, nodeId), "subnets"] as const,
}

type NodeRef = Pick<ConfluxNode, "id" | "realm">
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

/** A 503 is the realm's admin node not running yet: a state to show, not a failure of the console. */
const unavailable = (e: unknown) => e instanceof ApiError && e.status === 503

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
      results.flatMap((r, i) => (unavailable(r.error) ? [[i, (r.error as ApiError).message]] : []))
    ) as Record<number, string>,
    pending: results.some((r) => r.isPending),
    error: results.find((r) => r.error && !unavailable(r.error))?.error ?? null,
  }
}

/** The blocks in force in every overlay realm given, joined into one map. */
function useRealmBlocks(realmIds: string[], { enabled, poll }: { enabled: boolean; poll: boolean }) {
  const blocks = useQueries({
    queries: realmIds.map((id) => ({ ...blocksQuery(id, poll), enabled })),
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
      Promise.all([
        client.invalidateQueries({ queryKey: controlKeys.blocks(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: controlKeys.events(node.realm), exact: true }),
      ]),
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
      Promise.all([
        client.invalidateQueries({ queryKey: controlKeys.blocks(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: controlKeys.events(node.realm), exact: true }),
      ]),
  })
}

/**
 * `GET /realms/:id/control-events`: the realm's record, newest first, two
 * hundred at a time; the next page is the query's `fetchNextPage`. Requires auditor.
 */
function useControlEvents(realmId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: controlKeys.events(realmId),
    queryFn: async ({ pageParam }) =>
      read<ApiPage<ApiControlEvent>>(
        await fetch(`${realmPath(realmId)}/control-events?limit=200${pageParam ? `&cursor=${enc(pageParam)}` : ""}`)
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    enabled,
    retry: retryUnlessAnswered,
  })
}

/** `GET /realms/:id/control-events.csv`: the realm's record over a period as a file, whole. */
const controlEventsCsvHref = (realmId: string, range: RecordRange = {}) =>
  `${realmPath(realmId)}/control-events.csv?${new URLSearchParams({ ...range })}`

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
    onSettled: (_res, _error, { node }, _result, { client }) =>
      client.invalidateQueries({ queryKey: controlKeys.events(node.realm), exact: true }),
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
    onSettled: (_res, _error, { node }, _result, { client }) =>
      client.invalidateQueries({ queryKey: controlKeys.events(node.realm), exact: true }),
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
    onSettled: (_res, _error, { realmId }, _result, { client }) =>
      client.invalidateQueries({ queryKey: controlKeys.events(realmId), exact: true }),
  })
}

/** A realm's control record and the blocks in force there, read again on the operator's ask. */
function useRefreshControl(realmId: string) {
  return useRefresh([controlKeys.events(realmId), controlKeys.blocks(realmId)])
}

export {
  controlEventsCsvHref,
  controlKeys,
  useBlockNode,
  useControlEvents,
  useIssueControlCredential,
  useMoveTaints,
  useNodeCompartments,
  useNodeSubnets,
  useRealmBlocks,
  useRealmCompartments,
  useRefreshControl,
  useSetSubnets,
  useUnblockNode,
}
