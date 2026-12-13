import type { Metadata } from "next"
import { connection } from "next/server"

import { LinkApproval, LinkIncomplete, LinkSignIn, type LinkSigner } from "@/components/agent/link-approval"
import { authorizeRequest } from "@/lib/guardian/agent-link"
import { ROLE_LADDER } from "@/lib/guardian/types"
import { currentSession } from "@/lib/server/api"
import { dataMode } from "@/lib/server/config"
import { consoleInit } from "@/lib/server/console"

export const metadata: Metadata = { title: "Link an AI client" }

const ROLE_NAME: Record<string, string> = {
  "guardian-admin": "Admin",
  "guardian-manager": "Manager",
  "guardian-auditor": "Auditor",
  "guardian-user": "User",
}

/** The highest role of the ladder among a person's, as the console names it. */
function roleOf(roles: readonly string[]): string | null {
  const top = ROLE_LADDER.find((r) => roles.includes(r.id))
  return top ? ROLE_NAME[top.id] : null
}

/**
 * Guardian's OAuth approval page (`authorization_endpoint`): where Claude,
 * ChatGPT or a desktop client sends a person to link it to their agent. It
 * looks like the sign-in page, the globe beside it. Signed out, it asks them to
 * sign in and comes back here; signed in, the API checks the request and its
 * owner approves or denies (docs/mcp.md, "Linking an AI client with OAuth").
 */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  // The mode is the running container's environment, not the build's.
  await connection()
  const request = authorizeRequest(params)
  let signer: LinkSigner | undefined
  if (dataMode() === "live") {
    const current = await currentSession().catch(() => undefined)
    if (current) signer = { username: current.session.user.username, role: roleOf(current.session.user.roles) }
  } else {
    // The fixture person, tried as the tier the UI suite's cookie names.
    const init = await consoleInit()
    if ("session" in init) {
      const ladder = ROLE_LADDER.find((r) => r.role === init.session.role)
      signer = { username: init.session.username, role: ladder ? ROLE_NAME[ladder.id] : null }
    }
  }

  let body: React.ReactNode
  if (!signer) {
    const query = new URLSearchParams(
      Object.entries(params).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : []))
    )
    let host: string | null = null
    try {
      host = request ? new URL(request.redirect_uri).host : null
    } catch {
      host = null
    }
    body = <LinkSignIn next={`/oauth/authorize?${query}`} host={host} />
  } else if (!request) {
    body = <LinkIncomplete signer={signer} />
  } else {
    body = <LinkApproval request={request} signer={signer} />
  }
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted px-6 py-10">
      <div className="w-full max-w-md md:max-w-240">{body}</div>
    </div>
  )
}
