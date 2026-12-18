import type { Metadata } from "next"
import { connection } from "next/server"

import {
  LinkApproval,
  LinkIncomplete,
  LinkInvalid,
  LinkRepeated,
  LinkRoleRefused,
  LinkSignIn,
  LinkTooLong,
  LinkUnavailable,
  type LinkSigner,
} from "@/components/agent/link-approval"
import {
  authorizeQuery,
  authorizeRequest,
  isPlausibleAuthorizeRequest,
  repeatedParams,
} from "@/lib/guardian/agent-link"
import { highestRole } from "@/lib/guardian/map"
import { ROLE_LADDER, type Role } from "@/lib/guardian/types"
import { currentSession, KeycloakUnreachable } from "@/lib/server/api"
import { dataMode } from "@/lib/server/config"
import { consoleInit, consoleProducts } from "@/lib/server/console"

export const metadata: Metadata = { title: "Link an AI client" }

/**
 * Who is signed in, and whether their role may have an agent here: an admin's
 * or a manager's, and a user's while Protect is on, where a user's agent lives
 * (an auditor has none).
 */
function signerOf(username: string, role: Role | null | undefined, protect: boolean): LinkSigner & { mayLink: boolean } {
  return {
    username,
    role: ROLE_LADDER.find((r) => r.role === role)?.word ?? null,
    mayLink: role === "admin" || role === "manager" || (role === "user" && protect),
  }
}

/**
 * Guardian's OAuth approval page (`authorization_endpoint`): where Claude,
 * ChatGPT or a desktop client sends a person to link it to their agent. It
 * looks like the sign-in page, the globe beside it. Signed out, it asks them to
 * sign in and comes back here; signed in, the API checks the request and its
 * owner approves or denies (docs/mcp.md, "Linking an AI client with OAuth").
 * It says only its own sentences: nothing the request carries is shown until
 * the API has checked it.
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  // The mode is the running container's environment, not the build's.
  await connection()
  let signer: (LinkSigner & { mayLink: boolean }) | undefined
  let unavailable = false
  const { protect } = await consoleProducts()
  if (dataMode() === "live") {
    const current = await currentSession().catch((error: unknown) => {
      // Keycloak restarting is a moment's wait, not a reason to sign in again.
      if (error instanceof KeycloakUnreachable) return "unavailable" as const
      throw error
    })
    unavailable = current === "unavailable"
    if (current && current !== "unavailable")
      signer = signerOf(current.session.user.username, highestRole(current.session.user.roles), protect)
  } else {
    // The fixture person, tried as the tier the UI suite's cookie names.
    const init = await consoleInit()
    if ("session" in init) signer = signerOf(init.session.username, init.session.role, protect)
  }

  const repeated = repeatedParams(params)
  const request = authorizeRequest(params)
  // What a sign-in carries back here, and null for a request no client sends:
  // one check, signed in or out, so a long request is told it is long.
  const query = authorizeQuery(
    new URLSearchParams(
      Object.entries(params).flatMap(([k, v]) => (v === undefined ? [] : [v].flat().map((x) => [k, x])))
    )
  )
  let body: React.ReactNode
  if (unavailable) {
    body = <LinkUnavailable />
  } else if (signer && !signer.mayLink) {
    body = <LinkRoleRefused signer={signer} />
  } else if (query === null) {
    body = <LinkTooLong signer={signer} />
  } else if (repeated.length > 0) {
    body = <LinkRepeated signer={signer} params={repeated} />
  } else if (!request) {
    body = <LinkIncomplete signer={signer} />
  } else if (!isPlausibleAuthorizeRequest(request)) {
    body = <LinkInvalid signer={signer} />
  } else if (!signer) {
    body = <LinkSignIn next={query ? `/oauth/authorize?${query}` : "/oauth/authorize"} />
  } else {
    body = <LinkApproval request={request} signer={signer} />
  }
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted px-6 py-10">
      <div className="w-full max-w-md md:max-w-240">{body}</div>
    </div>
  )
}
