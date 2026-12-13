"use client"

import { queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import type { ApiAuthorizeRequest, ApiLinkPreview, ApiLinkRefusal } from "@/lib/guardian/api-types"
import { jsonBody, read, readOnce } from "@/lib/query"

/**
 * A person's AI agent: linking an AI client to it by OAuth.
 *
 *     ["agent", "oauth", "preview", request]   what the approval page shows, read once
 */
const agentKeys = {
  all: ["agent"] as const,
  linkPreview: (request: ApiAuthorizeRequest) => ["agent", "oauth", "preview", request] as const,
}

/**
 * The approval page's question, read once: the API checks the client and its
 * return address before anything is sent back, and a second read would only
 * ask again.
 */
const linkPreviewQuery = (request: ApiAuthorizeRequest) =>
  queryOptions({
    queryKey: agentKeys.linkPreview(request),
    queryFn: async () =>
      read<ApiLinkPreview | ApiLinkRefusal>(
        await fetch("/api/guardian/agent/oauth/preview", {
          method: "POST",
          ...jsonBody(request),
        })
      ),
    ...readOnce,
  })

function useLinkPreview(request: ApiAuthorizeRequest) {
  return useQuery(linkPreviewQuery(request))
}

/** The owner's answer: where the browser goes next, the client's return address with a code or `access_denied`. */
function useAnswerLink() {
  return useMutation({
    mutationFn: async (body: ApiAuthorizeRequest & { approve: boolean }) =>
      read<{ redirectTo: string }>(
        await fetch("/api/guardian/agent/oauth/approve", {
          method: "POST",
          ...jsonBody(body),
        })
      ),
    gcTime: 0,
  })
}

export { agentKeys, useAnswerLink, useLinkPreview }
