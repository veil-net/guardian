"use client"

import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import type { ApiGuardian } from "@/lib/guardian/api-types"
import { read, retryUnlessAnswered } from "@/lib/query"

/**
 * This deployment's own realm credential: whether one is adopted, its signed
 * pathLen, quotas, capabilities, and how renewal with Traveller is going.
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

/**
 * Polled every 30 s with `poll`, which only the fleet poller sets: one timer per
 * query, not per reader. Not asked (`enabled` false) by an account holding no
 * role, which the API would refuse.
 */
function useGuardian({ poll, enabled = true }: { poll: boolean; enabled?: boolean }) {
  return useQuery({ ...guardianQuery(poll), enabled })
}

/** Acquires a fresh guardian credential immediately (`POST /guardian/renew`). */
function useRenewGuardian() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () =>
      read<ApiGuardian>(
        await fetch("/api/guardian/guardian/renew", {
          method: "POST",
        })
      ),
    onSuccess: (next) => {
      qc.setQueryData(guardianKeys.guardian, next)
    },
    onSettled: () => qc.invalidateQueries({ queryKey: guardianKeys.guardian }),
  })
}

export { guardianKeys, guardianQuery, useGuardian, useRenewGuardian }
