"use client"

/**
 * One realm scope for the whole console, chosen in the top bar: one realm, or
 * every realm the role reads. Every page that reads by realm reads it here,
 * and none has a realm control of its own.
 *
 * The scope lives in `stores/scope.ts` and in the address, kept in step:
 *
 * - a `?realm=` arriving (a link, the jump palette, a reload, the back button)
 *   sets the scope, once, when it arrives;
 * - a page that reads a realm writes the scope into its own address when the
 *   address names none, so a reload or a copied link keeps it;
 * - the top bar's choice changes the address when the address names a realm
 *   (the scope then follows it), and the scope itself when it does not.
 *
 * The address names every realm as `all`, or names none.
 */
import * as React from "react"
import { useSearchParams } from "next/navigation"

import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useAddressParams } from "@/components/console/discover/scope"
import { useConsole } from "@/hooks/use-console"
import { ALL_REALMS, useScopeStore } from "@/stores/scope"

/** The scope as it stands: the address's realm when it names one here (or every realm), else the store's. */
function useScopeNow() {
  const g = useConsole()
  const named = useSearchParams().get("realm")
  const stored = useScopeStore((s) => s.realm)
  const known = (id: string | null): id is string => !!id && (id === ALL_REALMS || g.realms.some((r) => r.id === id))
  const fromAddress = known(named) ? named : null
  return { realm: fromAddress ?? (known(stored) ? stored : ALL_REALMS), named, fromAddress }
}

/**
 * A `?realm=` arriving sets the scope. Only a change of the address counts:
 * the scope chosen on a page whose address names no realm stays chosen.
 * Mounted once, in the console's header.
 */
export function useRealmScopeSync() {
  const { fromAddress } = useScopeNow()
  const setRealm = useScopeStore((s) => s.setRealm)
  const seen = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (fromAddress === seen.current) return
    seen.current = fromAddress
    if (fromAddress) setRealm(fromAddress)
  }, [fromAddress, setRealm])
}

/**
 * A page's choices as its address holds them (`useAddressParams`), with the
 * realm the scope's: `parse` is handed the scope (a realm's id, or
 * `ALL_REALMS`) to keep as the page keeps its realm, and the page's own `href`
 * writes it into an address that does not name it yet. The third value is the
 * scope itself.
 */
export function useScopedParams<P>(parse: (sp: URLSearchParams, realm: string) => P, href: (p: P) => string) {
  const { realm, named } = useScopeNow()
  const [params, set] = useAddressParams((sp) => parse(sp, realm), href)
  const fill = realm !== ALL_REALMS && named !== realm
  const setRef = React.useRef(set)
  React.useEffect(() => {
    setRef.current = set
  })
  React.useEffect(() => {
    if (fill) setRef.current({})
  }, [fill, realm])
  return [params, set, realm] as const
}

/**
 * The top bar's realm scope: every realm, then each active realm with its
 * range. On a phone the same select, its name for a screen reader only. None
 * with a single realm, where there is nothing to choose.
 */
export function RealmScope() {
  const g = useConsole()
  const { realm } = useScopeNow()
  const setRealm = useScopeStore((s) => s.setRealm)
  const id = React.useId()
  if (g.realms.length < 2) return null

  const choose = (next: string) => {
    const q = new URLSearchParams(window.location.search)
    if (q.has("realm")) {
      // The address leads, and the scope follows it as it lands.
      q.set("realm", next)
      window.history.replaceState(null, "", `${window.location.pathname}?${q}`)
    } else setRealm(next)
  }

  return (
    <div className="flex shrink-0 items-center gap-2 md:ml-1 md:border-l md:pl-3">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground max-md:sr-only">
        Realm
      </label>
      <NativeSelect id={id} value={realm} onChange={(e) => choose(e.target.value)} className="w-44 max-md:w-28">
        <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>
        {g.realms.map((r) => (
          <NativeSelectOption key={r.id} value={r.id}>
            {`${g.realmLabel(r)} · ${r.cidr}`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}
