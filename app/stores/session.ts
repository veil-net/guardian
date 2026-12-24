import { create } from "zustand"

import type { DeploymentSettings } from "@/lib/guardian/map"
import type { Session } from "@/lib/guardian/types"

/**
 * Who is signed in, whether the console is on live data or fixtures, and what
 * the server knows about this deployment that no API route reports.
 *
 * Filled once, on the client, from what the server layout read — see
 * `components/console/session-hydrator.tsx`. Never a copy of a record the API
 * owns; those live in the query cache.
 */
interface SessionState {
  ready: boolean
  mode: "live" | "fixtures"
  session: Session
  settings: DeploymentSettings
  hydrate: (init: { mode: "live" | "fixtures"; session: Session; settings: DeploymentSettings }) => void
  reset: () => void
}

const nobody: Pick<SessionState, "ready" | "mode" | "session" | "settings"> = {
  ready: false,
  mode: "fixtures",
  session: { role: "user", subject: "", name: "", username: "", initials: "", idleSeconds: 900 },
  settings: {
    appUrl: "",
    apiUrl: "",
    host: "",
    identityMode: "standalone",
    profile: "us-dod",
    keycloakUrl: "",
    otlpEndpoint: "",
    bindAddr: "",
    tls: "internal",
    nodeBase: "",
    ingress: "direct",
    products: { protect: true, audit: true, data: true },
  },
}

const useSessionStore = create<SessionState>()((set) => ({
  ...nobody,
  hydrate: (init) => set({ ...init, ready: true }),
  reset: () => set(nobody),
}))

export { useSessionStore }
