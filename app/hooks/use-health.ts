"use client"

import { queryOptions, useQuery } from "@tanstack/react-query"

import type { ApiHealth } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"

/** The API's readiness: the database, Keycloak's keys and the signer, anchord. */
const healthKeys = {
  ready: ["health", "ready"] as const,
}

/**
 * `GET /health/ready`. Not ready is still an answer: the API says 503 with the
 * same body, naming what is down, and that is what the console shows. A 503
 * with no checks in it is the API itself out of reach, and fails as any other.
 */
const healthQuery = (poll: boolean) =>
  queryOptions({
    queryKey: healthKeys.ready,
    queryFn: async () => {
      const response = await fetch("/api/guardian/health/ready")
      if (response.status === 503) {
        const body = (await response
          .clone()
          .json()
          .catch(() => null)) as Partial<ApiHealth> | null
        if (body?.checks) return { status: body.status ?? "down", checks: body.checks }
      }
      return read<ApiHealth>(response)
    },
    refetchInterval: poll ? 30_000 : false,
    retry: retryUnlessAnswered,
  })

/** Polled every 30 s with `poll`, which only the fleet poller sets: one timer per query, not per reader. */
function useHealth({ poll }: { poll: boolean }) {
  return useQuery(healthQuery(poll))
}

export { healthKeys, healthQuery, useHealth }
