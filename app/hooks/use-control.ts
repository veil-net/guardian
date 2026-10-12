"use client"

import { queryOptions, useMutation, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query"

import type { ApiBlock, ApiBlocked, ApiControlEvent } from "@/lib/guardian/api-types"
import type { ConfluxNode } from "@/lib/guardian/types"
import { ApiError, jsonBody, read, retryUnlessAnswered, type ById } from "@/lib/query"
import { realmKeys } from "@/hooks/use-realms"

/**
 * Realm control: what operators do to a realm's nodes through its admin node,
 * and the record of it.
 *
 *     ["realms", realmId, "blocks"]           the blocks in force there, by AnchorID
 *     ["realms", realmId, "control-events"]   what operators did there, newest first
 */
const controlKeys = {
  blocks: (realmId: string) => [...realmKeys.realm(realmId), "blocks"] as const,
  events: (realmId: string) => [...realmKeys.realm(realmId), "control-events"] as const,
}

const enc = encodeURIComponent
const realmPath = (realmId: string) => `/api/guardian/realms/${enc(realmId)}`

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
        await fetch(`${realmPath(node.realm)}/nodes/${enc(node.id)}/block`, {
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
        await fetch(`${realmPath(node.realm)}/nodes/${enc(node.id)}/block`, { method: "DELETE" })
      ),
    onSettled: (_res, _error, node, _result, { client }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: controlKeys.blocks(node.realm), exact: true }),
        client.invalidateQueries({ queryKey: controlKeys.events(node.realm), exact: true }),
      ]),
  })
}

/** `GET /realms/:id/control-events`: the realm's record, newest first. Requires auditor. */
function useControlEvents(realmId: string, enabled: boolean) {
  return useQuery({
    queryKey: controlKeys.events(realmId),
    queryFn: async () => read<ApiControlEvent[]>(await fetch(`${realmPath(realmId)}/control-events?limit=200`)),
    enabled,
    retry: retryUnlessAnswered,
  })
}

export { controlKeys, useBlockNode, useControlEvents, useRealmBlocks, useUnblockNode }
