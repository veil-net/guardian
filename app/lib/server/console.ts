import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { connection } from "next/server"

import type { SessionInit } from "@/components/console/session-hydrator"
import { DEPLOYMENT, fixtureRole, OUTSIDE_AUDITOR, SCOPED_MANAGER_SESSION, SESSION } from "@/lib/guardian/fixtures"
import { highestRole } from "@/lib/guardian/map"
import { EXTERNAL_AUDITOR, type Products } from "@/lib/guardian/types"
import type { ApiMe } from "@/lib/guardian/api-types"
import { apiFetch, currentSession, KeycloakUnreachable } from "./api"
import { dataMode, liveConfig } from "./config"
import { fixtureBackendFor } from "./fixture-backend"
import { readSession, SESSION_COOKIE, updateSession, type SessionUser } from "./session"

const FIXTURE_ROLE = "guardian_fixture_role"
/** The fixture console as an outside auditor sees it: its audits, and nothing else. */
const FIXTURE_OUTSIDER = "external-auditor"
/** The fixture console as a sub-realm-scoped manager sees it: allocated sub-realms alone. */
const FIXTURE_SCOPED_MANAGER = "scoped-manager"
/**
 * The products a fixture console turns off, as GUARDIAN_PROTECT and GUARDIAN_AUDIT
 * would: `protect`, `audit`, or both, comma-separated. Never read live.
 */
const FIXTURE_OFF = "guardian_fixture_off"
/** The fixture console's own backend, one per browser (`app/api/guardian/[...path]/route.ts`). */
const FIXTURE_COOKIE = "guardian_fixture"
/**
 * The fixture console as a new account's first sign-in: no AI agent yet, and
 * "Connect your AI" unanswered (`lib/server/fixture-backend.ts`). Never read live.
 */
const FIXTURE_FRESH = "guardian_fixture_fresh"
/** A fixture session as a brokered stack's (`e2e/fixtures.ts`, `brokered`). Never read live. */
const FIXTURE_BROKERED = "guardian_fixture_brokered"
/**
 * Set by "Connect your AI" when its answer could not be kept: the console opens
 * all the same for the rest of this browser session, and the step is offered
 * again at the next sign-in. The step is an offer, never a gate.
 */
export const ONBOARDING_LATER = "guardian_onboarding_later"

/** Which products the console shows: the environment's, or with fixtures the cookie's. */
export async function consoleProducts(): Promise<Products> {
  await connection()
  if (dataMode() === "live") return liveConfig().products
  const off = ((await cookies()).get(FIXTURE_OFF)?.value ?? "").split(",")
  return { protect: !off.includes("protect"), audit: !off.includes("audit") }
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
 * `noRole` when the account exists but carries no guardian role yet. An account
 * holding guardian-external-auditor alone is an outside auditor's
 * (`session.externalAuditor`): the console is its audits, and nothing else.
 */
export async function consoleInit(): Promise<SessionInit | { noRole: SessionUser }> {
  // At request time, never at build: fixtures or live is decided by the
  // environment the container runs with, and one image serves both. Without
  // this, a build with no API_INTERNAL_URL prerenders the fixture session into
  // the console and serves it to every live operator.
  await connection()
  if (dataMode() === "fixtures") {
    // A fixture session may be tried as another tier: the `guardian_fixture_role`
    // cookie names it (the UI suite's role checks set it). Never read live.
    const asked = (await cookies()).get(FIXTURE_ROLE)?.value
    const role = fixtureRole(asked)
    return {
      mode: "fixtures",
      session:
        asked === FIXTURE_OUTSIDER
          ? { ...OUTSIDE_AUDITOR }
          : asked === FIXTURE_SCOPED_MANAGER
            ? { ...SCOPED_MANAGER_SESSION }
            : { ...SESSION, role },
      settings: {
        appUrl: DEPLOYMENT.appUrl,
        apiUrl: DEPLOYMENT.apiUrl,
        host: DEPLOYMENT.host,
        identityMode: (await cookies()).has(FIXTURE_BROKERED) ? "brokered" : DEPLOYMENT.identityMode,
        profile: DEPLOYMENT.profile,
        keycloakUrl: DEPLOYMENT.keycloakUrl,
        otlpEndpoint: DEPLOYMENT.otlpEndpoint,
        bindAddr: DEPLOYMENT.bindAddr,
        tls: DEPLOYMENT.tls,
        nodeBase: DEPLOYMENT.nodeBase,
        ingress: DEPLOYMENT.ingress,
        products: await consoleProducts(),
      },
    }
  }

  // Keycloak out of reach is no reason to sign anyone out: the shell is drawn
  // from the session as it stands, and the console's first read of the fleet
  // answers 503 and offers to try again.
  let current = await currentSession().catch(async (error: unknown) => {
    if (!(error instanceof KeycloakUnreachable)) throw error
    const id = (await cookies()).get(SESSION_COOKIE)?.value
    const session = readSession(id)
    return id && session ? { id, session } : undefined
  })
  if (!current) redirect("/login")
  // Roles change only when the token is refreshed, and the no-role page calls
  // nothing that would bring a refresh about: a role granted since the last one
  // would wait out the token, fifteen minutes, reloads and all. So a page that
  // finds none asks afresh first. A refresh Keycloak refuses ends the session
  // as any does; one it cannot answer leaves things as they are. An outside
  // auditor's account holds a role of its own, so is not asked afresh at every page.
  const ranked = (roles: string[]) => !!highestRole(roles) || roles.includes(EXTERNAL_AUDITOR)
  if (!ranked(current.session.user.roles)) {
    try {
      const fresh = await currentSession({ refuse: current.session.tokens.accessToken })
      if (!fresh) redirect("/login")
      current = fresh
    } catch (error) {
      if (!(error instanceof KeycloakUnreachable)) throw error
    }
  }
  const { user, idleSeconds } = current.session
  const role = highestRole(user.roles) ?? null
  const outsider = !role && user.roles.includes(EXTERNAL_AUDITOR)
  if (!role && !outsider) return { noRole: user }

  const c = liveConfig()
  return {
    mode: "live",
    session: {
      role,
      ...(outsider ? { externalAuditor: true } : {}),
      ...(user.realmScope ? { realmScope: user.realmScope } : {}),
      ...(user.memberships ? { memberships: user.memberships } : {}),
      ...(user.permissions ? { permissions: user.permissions } : {}),
      subject: user.subject,
      name: user.username,
      username: user.username,
      initials: initials(user.username),
      idleSeconds,
    },
    settings: {
      appUrl: c.appUrl,
      apiUrl: c.apiUrl,
      host: new URL(c.appUrl).host,
      identityMode: c.identityMode,
      profile: c.profile as SessionInit["settings"]["profile"],
      keycloakUrl: c.keycloakPublicUrl,
      otlpEndpoint: c.otlpEndpoint,
      bindAddr: c.bindAddr,
      tls: c.tls,
      nodeBase: c.nodeBase,
      ingress: c.ingress,
      products: c.products,
    },
  }
}

/**
 * Whether the signed-in person is still to answer "Connect your AI": `GET
 * /auth/me`'s `onboarding`, asked at each full load until it says the person
 * answered, which the session then keeps for the rest of the sign-in. Only for
 * a role with an Agent page to come back to: an auditor has none, and a user's
 * is under Protect, so with Protect off neither is asked. Anything that stops
 * the read, or an answer the welcome step could not keep (`ONBOARDING_LATER`),
 * leaves the console as it is: the step is an offer, never a gate.
 */
export async function onboardingDue(init: SessionInit): Promise<boolean> {
  const { session, settings } = init
  if (session.externalAuditor || !session.role || session.role === "auditor") return false
  if (session.role === "user" && !settings.products.protect) return false
  const jar = await cookies()
  if (jar.has(ONBOARDING_LATER)) return false
  if (init.mode === "fixtures") {
    const id = jar.get(FIXTURE_COOKIE)?.value
    const fresh = jar.has(FIXTURE_FRESH)
    // No backend yet: nothing has been answered in this browser.
    if (!id) return fresh
    const me = fixtureBackendFor(id, { fresh })("GET", "/auth/me", new URLSearchParams(), undefined, {
      role: jar.get(FIXTURE_ROLE)?.value,
    })
    return (me.body as ApiMe).onboarding === "due"
  }
  try {
    const current = await currentSession()
    if (!current) return false
    if (current.session.onboarded) return false
    const res = await apiFetch(current.session, "/auth/me", { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return false
    const { onboarding } = (await res.json()) as ApiMe
    // Answered: kept with the sign-in, so later loads ask nothing. A role that has no step ("none") may gain one.
    const now = readSession(current.id)
    if ((onboarding === "connected" || onboarding === "skipped") && now) updateSession(current.id, { ...now, onboarded: true })
    return onboarding === "due"
  } catch {
    return false
  }
}
