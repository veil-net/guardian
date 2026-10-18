"use client"

import * as React from "react"
import { useQueryClient, type QueryKey } from "@tanstack/react-query"

/**
 * Reads `keys` again now, for a table's refresh button: each by its full key
 * (`exact`), never the cache around it. `pending` while they are in flight, and
 * `lastUpdated()` for when the newest of them last answered — a function, so a
 * label that ticks reads it fresh without its table rendering again.
 *
 * Polling stays `useFleetPolling`'s; this is the operator asking now.
 */
export function useRefresh(keys: QueryKey[]) {
  const client = useQueryClient()
  const [pending, setPending] = React.useState(false)
  return {
    pending,
    lastUpdated: () => Math.max(0, ...keys.map((queryKey) => client.getQueryState(queryKey)?.dataUpdatedAt ?? 0)),
    refresh: async () => {
      setPending(true)
      try {
        await Promise.all(keys.map((queryKey) => client.refetchQueries({ queryKey, exact: true })))
      } finally {
        setPending(false)
      }
    },
  }
}

export type Refresh = ReturnType<typeof useRefresh>
