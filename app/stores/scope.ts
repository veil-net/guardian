import { create } from "zustand"

/** The scope that names no one realm: every realm the role reads. */
const ALL_REALMS = "all"

/**
 * The realm scope the top bar chooses for every page: one realm, by its id,
 * or every realm. A pointer, never the realm itself, which stays in the query
 * cache.
 *
 * The address and the scope are kept in step (`components/console/realm-scope.tsx`):
 * a `?realm=` arriving, by a link, a reload or the back button, sets it, and a
 * page that reads a realm writes it back into its address, so a reload or a
 * copied link keeps it.
 */
interface ScopeState {
  realm: string
  setRealm: (realm: string) => void
  reset: () => void
}

const useScopeStore = create<ScopeState>()((set) => ({
  realm: ALL_REALMS,
  setRealm: (realm) => set({ realm }),
  reset: () => set({ realm: ALL_REALMS }),
}))

export { ALL_REALMS, useScopeStore }
