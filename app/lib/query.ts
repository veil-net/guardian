import type { QueryClient, QueryKey } from "@tanstack/react-query"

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
  let message = response.statusText || `The API answered ${response.status}.`
  try {
    const body = (await response.json()) as { message?: unknown }
    if (typeof body.message === "string") message = body.message
    else if (Array.isArray(body.message)) message = body.message.join("; ")
  } catch {
    // Not JSON; the status text is all there is.
  }
  throw new ApiError(response.status, message)
}

/** The JSON body and header a mutation sends. */
const jsonBody = (body: unknown): RequestInit => ({
  headers: { "Content-Type": "application/json" },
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
 * A 503, 401, 403 or 429 is an answer; anything else is worth one more try. A
 * throttled request asked again a second later is throttled again, and adds to
 * what tripped it.
 */
const retryUnlessAnswered = (count: number, error: Error) =>
  !(error instanceof ApiError && [401, 403, 429, 503].includes(error.status)) && count < 2

export { ApiError, byId, jsonBody, putEntry, read, retryUnlessAnswered, type ById }
