import { environmentManager, MutationCache, QueryClient } from "@tanstack/react-query"

import { meKeys } from "@/hooks/use-me"
import { ApiError } from "@/lib/query"

/**
 * One QueryClient per server render and one for the browser's whole session,
 * as TanStack's App Router guide sets it up. Held at module scope rather than in
 * `useState`, which React would discard if the first render suspended.
 */
function makeQueryClient() {
  const client: QueryClient = new QueryClient({
    // A write refused with a 403 usually means the role changed under an open
    // page: ask who this is again, so the controls follow straight away rather
    // than at the next poll.
    mutationCache: new MutationCache({
      onError: (error) => {
        if (error instanceof ApiError && error.status === 403) {
          void client.invalidateQueries({ queryKey: meKeys.me, exact: true })
        }
      },
    }),
    defaultOptions: {
      queries: {
        // Long enough not to refetch straight after the page mounts.
        staleTime: 60 * 1000,
      },
    },
  })
  return client
}

let browserQueryClient: QueryClient | undefined

export function getQueryClient() {
  if (environmentManager.isServer()) return makeQueryClient()
  return (browserQueryClient ??= makeQueryClient())
}
