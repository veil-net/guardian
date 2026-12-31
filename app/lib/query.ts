import { infiniteQueryOptions, keepPreviousData, type QueryClient, type QueryKey } from "@tanstack/react-query"

import type { ApiPage } from "@/lib/guardian/api-types"

/**
 * A non-2xx answer, carrying the status so a hook can branch on it — a 503 from
 * the metrics store is a state to show, a 401 is a session that ended.
 */
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = "ApiError"
  }
}

/**
 * Reads what a `fetch` in a query or mutation function got back: the parsed body,
 * or an `ApiError` in the API's own words. NestJS puts them in `message` — a
 * string, or a list for a validation failure.
 */
async function read<T>(response: Response): Promise<T> {
  if (response.ok) return response.status === 204 ? (undefined as T) : ((await response.json()) as T)
  const upstreamRaw = response.headers.get("X-Guardian-Upstream-Status")
  const effectiveStatus =
    upstreamRaw === "502" || upstreamRaw === "504" ? Number(upstreamRaw) : response.status
  let message = response.statusText || `The API answered ${effectiveStatus}.`
  try {
    const body = (await response.json()) as { message?: unknown }
    if (typeof body.message === "string") message = body.message
    else if (Array.isArray(body.message)) message = body.message.join("; ")
  } catch {
    if (effectiveStatus === 502 || effectiveStatus === 503 || effectiveStatus === 504) {
      message = `The upstream gateway returned HTTP ${effectiveStatus} (no JSON error body). Try again in a moment.`
    }
  }
  throw new ApiError(effectiveStatus, message)
}

/** The JSON body and header a mutation sends. */
const jsonBody = (body: unknown): RequestInit => ({
  headers: { Accept: "application/json", "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

/**
 * A collection as the cache holds it: a map keyed by id, so a write can replace
 * one entry instead of refetching the whole collection.
 */
type ById<T> = Record<string, T>

const byId = <T extends { id: string }>(items: T[]): ById<T> => Object.fromEntries(items.map((x) => [x.id, x]))

/**
 * Writes one document into its collection's map and its own key, immutably.
 *
 * A collection nobody has loaded is left alone — undefined is "no change" to
 * React Query — so an entry is never conjured into a map holding one guess.
 */
function putEntry<T extends { id: string }>(client: QueryClient, collectionKey: QueryKey, documentKey: QueryKey, doc: T) {
  client.setQueryData<ById<T>>(collectionKey, (map) => (map ? { ...map, [doc.id]: doc } : map))
  client.setQueryData(documentKey, doc)
}

/**
 * Worth one more try, twice at most: a request that never reached the API, or
 * a 500 that may not happen again. Anything under 500 is the API's answer — a
 * 400, a 404 or a 409 says the same the second time, and a 429 asked again a
 * second later is throttled again and adds to what tripped it — and so is a
 * 503, a state the console shows.
 */
const retryUnlessAnswered = (count: number, error: Error) =>
  count < 2 && !(error instanceof ApiError && (error.status < 500 || error.status === 503))

/**
 * A paged record's pages as one list, newest first: what a component reads from
 * an infinite query's `select`. The next page is the query's to fetch.
 */
function pageItems<T>(data: { pages: { items: T[] }[] }): T[] {
  return data.pages.flatMap((p) => p.items)
}

/** A log's read as a merge needs it: its entries so far, newest first, and its next page. */
interface LogRead {
  data?: { at: string }[]
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isPending: boolean
  error: Error | null
  fetchNextPage: () => Promise<unknown>
}

/**
 * Logs shown as one record, newest first. Each is read a page at a time, so
 * below the oldest entry read of a log with more to read another log's entries
 * would sit among ones not read yet: the record shows only entries `at` or
 * after `cutoff`, and `readOlder` asks for the next page of the log it stops
 * at alone (another with more already has entries read below it).
 */
function mergedRecord(reads: LogRead[]) {
  const edge = (r: LogRead) => (r.hasNextPage && r.data?.length ? r.data[r.data.length - 1].at : "")
  const cutoff = reads.map(edge).sort().at(-1) ?? ""
  return {
    cutoff,
    more: reads.some((r) => r.hasNextPage),
    reading: reads.some((r) => r.isFetchingNextPage),
    readOlder: () => {
      for (const r of reads) if (r.hasNextPage && edge(r) === cutoff) void r.fetchNextPage()
    },
    pending: reads.some((r) => r.isPending),
    error: reads.find((r) => r.error)?.error ?? null,
  }
}

/** A period a record is read over: ISO instants, `from` inclusive, `to` exclusive. */
interface RecordRange {
  from?: string
  to?: string
}

/**
 * A log's read, a page at a time: `GET <path>?<params>&limit=200&cursor=…`,
 * newest first, each page's entries put in the console's shape by `map` when
 * one is given. `select: pageItems` makes the pages one list; the next page is
 * the query's `fetchNextPage`. The one request this module makes, the same for
 * every log; its path and filters are the hook's, written where it is used.
 */
function recordQuery<T, R = T, F extends { [K in keyof F]?: string } = RecordRange>(
  queryKey: QueryKey,
  path: string,
  params?: F,
  map?: (item: T) => R
) {
  return infiniteQueryOptions({
    queryKey,
    queryFn: async ({ pageParam }): Promise<ApiPage<R>> => {
      const q = new URLSearchParams({ ...(params as Record<string, string>), limit: "200", ...(pageParam ? { cursor: pageParam } : {}) })
      // eslint-disable-next-line no-restricted-globals -- every log's page, asked the same; its path and filters are the hook's
      const page = await read<ApiPage<T>>(await fetch(`${path}?${q}`, { headers: { Accept: "application/json" } }))
      return { items: map ? page.items.map(map) : (page.items as unknown as R[]), next: page.next }
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    select: pageItems,
    retry: retryUnlessAnswered,
  })
}

/**
 * A document read once and never again: the API records every read of it (a
 * node's manifest, a readiness report), so the cache keeps nothing, refetches
 * on nothing, and a failed read is said rather than asked again.
 */
const readOnce = {
  staleTime: Infinity,
  gcTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const

/** A 503 is an upstream dependency state to show, not a console failure. */
const isServiceUnavailable = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 503

/**
 * Keeps previous data while a filter changes within the same entity key segment,
 * never showing another entity's data under the new one's name.
 */
const sameKeyAt =
  (index: number, value: string) =>
  <T>(previous: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
    previousQuery?.queryKey[index] === value ? keepPreviousData(previous) : undefined

export {
  ApiError,
  byId,
  isServiceUnavailable,
  jsonBody,
  mergedRecord,
  putEntry,
  read,
  readOnce,
  recordQuery,
  retryUnlessAnswered,
  sameKeyAt,
  type ById,
  type RecordRange,
}
