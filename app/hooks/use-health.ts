"use client"

import { queryOptions, useQuery } from "@tanstack/react-query"

import type { ApiHealth } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"

/** The API's readiness: the database, Keycloak's keys and the signer, anchord. */
const healthKeys = {
  ready: ["health", "ready"] as const,
}

/** `GET /health/ready`, polled while the console is open on live data. */
const healthQuery = (poll: boolean) =>
  queryOptions({
    queryKey: healthKeys.ready,
    queryFn: async () => read<ApiHealth>(await fetch("/api/guardian/health/ready")),
    refetchInterval: poll ? 30_000 : false,
    retry: retryUnlessAnswered,
  })

function useHealth(poll: boolean) {
  return useQuery(healthQuery(poll))
}

export { healthKeys, healthQuery, useHealth }
