"use client"

import { queryOptions, useQuery } from "@tanstack/react-query"

import type { ApiGuardian } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"

/**
 * This deployment's own realm credential: whether one is adopted, its tier and
 * signed pathLen, and how renewal with Traveller is going.
 */
const guardianKeys = {
  guardian: ["guardian"] as const,
}

/** `GET /guardian`. Any role may read it. */
const guardianQuery = (poll: boolean) =>
  queryOptions({
    queryKey: guardianKeys.guardian,
    queryFn: async () => read<ApiGuardian>(await fetch("/api/guardian/guardian")),
    // Renewal's outcome and the cut change while a console is open.
    refetchInterval: poll ? 30_000 : false,
    retry: retryUnlessAnswered,
  })

/** Polled every 30 s with `poll`, which only the fleet poller sets: one timer per query, not per reader. */
function useGuardian({ poll }: { poll: boolean }) {
  return useQuery(guardianQuery(poll))
}

export { guardianKeys, guardianQuery, useGuardian }
