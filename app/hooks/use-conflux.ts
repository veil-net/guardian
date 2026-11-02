"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import type { ApiConflux, ApiConfluxCheck } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"

/**
 * conflux, as this guardian serves it: the live release's build for each
 * platform, with its digest and the genesis it is pinned to, and where the
 * hourly updater stands. Any role reads it: a user installs machines with it.
 *
 *     ["conflux"]    the release, its builds and the updater's state
 */
const confluxKeys = {
  conflux: ["conflux"] as const,
}

/** `GET /conflux`. The release moves at most hourly, so it is read when a page asks and not polled. */
const confluxQuery = () =>
  queryOptions({
    queryKey: confluxKeys.conflux,
    queryFn: async () => read<ApiConflux>(await fetch("/api/guardian/conflux")),
    staleTime: 60_000,
    retry: retryUnlessAnswered,
  })

function useConflux() {
  return useQuery(confluxQuery())
}

/**
 * `POST /conflux/check`: admin. Asks GitHub for the channel's newest release
 * now, ahead of the hourly check. The answer is the updater's state, written
 * back; a release that went live changes the builds too, which only a fresh
 * read can say.
 */
function useCheckConflux() {
  return useMutation({
    mutationFn: async () => read<ApiConfluxCheck>(await fetch("/api/guardian/conflux/check", { method: "POST" })),
    onSuccess: ({ changed, status }, _vars, _result, { client }) => {
      client.setQueryData<ApiConflux>(confluxKeys.conflux, (view) => (view ? { ...view, status } : view))
      if (changed) void client.invalidateQueries({ queryKey: confluxKeys.conflux, exact: true })
    },
  })
}

/**
 * Where a build, or `SHA256SUMS`, downloads from: through the BFF, which passes
 * on the API's name and length for it. A link, not a query: the browser saves it.
 */
const confluxDownloadHref = (name: string) => `/api/guardian/conflux/${encodeURIComponent(name)}`

export { confluxDownloadHref, confluxKeys, useCheckConflux, useConflux }
