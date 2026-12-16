"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import type { ApiMe, ApiOnboarding } from "@/lib/guardian/api-types"
import { jsonBody, read, retryUnlessAnswered } from "@/lib/query"

/**
 * Who the signed-in operator is now, as the API reads their token — not as the
 * console first heard it at sign-in.
 *
 * An admin can change somebody's role, or disable them, while their console is
 * open. The API refuses their older tokens at once; this is how the open page
 * follows: polled, refetched when the window regains focus, and invalidated
 * whenever a write is refused with a 403 (`lib/query-client.ts`), so a demoted
 * manager's buttons go within seconds of the change and a disabled account's
 * page says its session has ended.
 */
const meKeys = {
  me: ["auth", "me"] as const,
}

/** `GET /auth/me`. Any signed-in account may read its own. */
const meQuery = () =>
  queryOptions({
    queryKey: meKeys.me,
    queryFn: async () => read<ApiMe>(await fetch("/api/guardian/auth/me")),
    retry: retryUnlessAnswered,
    staleTime: 15_000,
  })

/**
 * Live only: with fixtures the session is the fixture's, and never changes.
 * Polled every 30 s with `poll`, which only the fleet poller sets: every reader
 * with an interval of its own would ask again on its own timer.
 */
function useMe(live: boolean, { poll }: { poll: boolean }) {
  return useQuery({
    ...meQuery(),
    enabled: live,
    refetchInterval: live && poll ? 30_000 : false,
    refetchOnWindowFocus: true,
  })
}

/**
 * `PUT /auth/me/onboarding`: the person's answer to "Connect your AI", kept with
 * their account, so the step never comes back on any browser.
 */
function useAnswerOnboarding() {
  return useMutation({
    mutationFn: async (outcome: Exclude<ApiOnboarding, "due" | "none">) =>
      read<{ onboarding: ApiOnboarding }>(
        await fetch("/api/guardian/auth/me/onboarding", { method: "PUT", ...jsonBody({ outcome }) })
      ),
    // The answer is what /auth/me now says of it: written in, and read again in case it settled otherwise.
    onSuccess: ({ onboarding }, _outcome, _result, { client }) =>
      client.setQueryData<ApiMe>(meKeys.me, (me) => (me ? { ...me, onboarding } : me)),
    onSettled: (_data, _error, _outcome, _result, { client }) =>
      client.invalidateQueries({ queryKey: meKeys.me, exact: true }),
  })
}

export { meKeys, meQuery, useAnswerOnboarding, useMe }
