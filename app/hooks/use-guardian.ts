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
const guardianQuery = () =>
  queryOptions({
    queryKey: guardianKeys.guardian,
    queryFn: async () => read<ApiGuardian>(await fetch("/api/guardian/guardian")),
    retry: retryUnlessAnswered,
  })

function useGuardian() {
  return useQuery(guardianQuery())
}

export { guardianKeys, guardianQuery, useGuardian }
