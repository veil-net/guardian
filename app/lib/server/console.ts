import { redirect } from "next/navigation"
import { connection } from "next/server"

import type { SessionInit } from "@/components/console/session-hydrator"
import { DEPLOYMENT, SESSION } from "@/lib/guardian/fixtures"
import { p2 } from "@/lib/guardian/format"
import type { Role } from "@/lib/guardian/types"
import { currentSession } from "./api"
import { dataMode, liveConfig } from "./config"
import type { SessionUser } from "./session"

const ORDER: Role[] = ["admin", "manager", "auditor", "user"]

/** The highest Keycloak realm role the token carries; the roles are cumulative. */
export function highestRole(roles: string[]): Role | undefined {
  return ORDER.find((r) => roles.includes(`guardian-${r}`))
}

const initials = (name: string) =>
  name
    .split(/[\s._@-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?"

/**
 * What the console's app store starts from: the mode, the signed-in operator and
 * the settings no API route reports. Sends a visitor with no session to sign in;
 * `noRole` when the account exists but carries no guardian role yet.
 */
export async function consoleInit(): Promise<SessionInit | { noRole: SessionUser }> {
  // At request time, never at build: fixtures or live is decided by the
  // environment the container runs with, and one image serves both. Without
  // this, a build with no API_INTERNAL_URL prerenders the fixture session into
  // the console and serves it to every live operator.
  await connection()
  if (dataMode() === "fixtures") {
    return {
      mode: "fixtures",
      session: SESSION,
      settings: {
        appUrl: DEPLOYMENT.appUrl,
        apiUrl: DEPLOYMENT.apiUrl,
        host: DEPLOYMENT.host,
        identityMode: DEPLOYMENT.identityMode,
        profile: DEPLOYMENT.profile,
        keycloakUrl: DEPLOYMENT.keycloakUrl,
        nodeCredentialDays: DEPLOYMENT.nodeCredentialDays,
        otlpEndpoint: DEPLOYMENT.otlpEndpoint,
        bindAddr: DEPLOYMENT.bindAddr,
        tls: DEPLOYMENT.tls,
        nodeBase: DEPLOYMENT.nodeBase,
      },
    }
  }

  const current = await currentSession()
  if (!current) redirect("/login")
  const { user, tokens } = current.session
  const role = highestRole(user.roles)
  if (!role) return { noRole: user }

  const c = liveConfig()
  const ends = new Date(tokens.refreshExpiresAt)
  return {
    mode: "live",
    session: {
      role,
      name: user.username,
      username: user.username,
      initials: initials(user.username),
      sessionEnds: `${p2(ends.getUTCHours())}:${p2(ends.getUTCMinutes())} UTC`,
    },
    settings: {
      appUrl: c.appUrl,
      apiUrl: c.apiUrl,
      host: new URL(c.appUrl).host,
      identityMode: c.identityMode,
      profile: c.profile as SessionInit["settings"]["profile"],
      keycloakUrl: c.keycloakPublicUrl,
      nodeCredentialDays: c.nodeCredentialDays,
      otlpEndpoint: c.otlpEndpoint,
      bindAddr: c.bindAddr,
      tls: c.tls,
      nodeBase: c.nodeBase,
    },
  }
}
