import { environmentManager, QueryClient } from "@tanstack/react-query"

/**
 * One QueryClient per server render and one for the browser's whole session,
 * as TanStack's App Router guide sets it up. Held at module scope rather than in
 * `useState`, which React would discard if the first render suspended.
 */
function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Long enough not to refetch straight after the page mounts.
        staleTime: 60 * 1000,
      },
    },
  })
}

let browserQueryClient: QueryClient | undefined

export function getQueryClient() {
  if (environmentManager.isServer()) return makeQueryClient()
  return (browserQueryClient ??= makeQueryClient())
}
