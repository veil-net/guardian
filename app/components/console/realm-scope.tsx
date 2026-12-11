"use client"

/**
 * One realm scope for the whole console, chosen in the top bar (on a phone,
 * beside the title of a page that reads a realm): one realm, or every realm
 * the role reads. Every page that reads by realm reads it here, and none has
 * a realm control of its own.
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
import { ChevronDownIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useAddressParams } from "@/components/console/discover/scope"
import { useConsole } from "@/hooks/use-console"
import { useIsMobile } from "@/hooks/use-mobile"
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
 * The scope as it stands, and `choose` to change it as the top bar does: the
 * address when it names a realm (the scope then follows it), else the scope.
 * What a phone's scope sheets (`RealmScopeSheet`, Discover's `ScopeSheet`) choose with.
 */
export function useRealmChoice() {
  const { realm } = useScopeNow()
  const setRealm = useScopeStore((s) => s.setRealm)
  const choose = (next: string) => {
    const q = new URLSearchParams(window.location.search)
    if (q.has("realm")) {
      // The address leads, and the scope follows it as it lands.
      q.set("realm", next)
      window.history.replaceState(null, "", `${window.location.pathname}?${q}`)
    } else setRealm(next)
  }
  return { realm, choose }
}

/**
 * The realm scope's select: every realm, then each active realm with its
 * range. From `md` up it sits in the top bar beside the breadcrumb, on every
 * page (`place="header"`); on a phone, beside the title of a page that reads a
 * realm, as the phone artboards put it, pinned with the page's header
 * (`place="page"`, through `PageHeader`'s `scope`): a button saying the realm
 * that opens a sheet of them (`RealmScopeSheet`). One is drawn at a time. None
 * with a single realm, where there is nothing to choose.
 */
export function RealmScope({ place }: { place: "header" | "page" }) {
  const g = useConsole()
  const { realm, choose } = useRealmChoice()
  const phone = useIsMobile()
  const id = React.useId()
  if (g.realms.length < 2 || (place === "page") !== phone) return null
  if (place === "page") return <RealmScopeSheet />

  // Hidden by the breakpoint as well, so the first paint, before the viewport is known, shows the right one.
  return (
    <div className="ml-1 flex shrink-0 items-center gap-2 border-l pl-3 max-md:hidden">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        Realm
      </label>
      <NativeSelect id={id} value={realm} onChange={(e) => choose(e.target.value)} className="w-44">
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

/**
 * The realm scope on a phone: a button at the title's end saying the realm
 * ("All realms", "office"), opening a sheet from the bottom with every realm
 * as a radio; a choice lands as it is made, and Done closes it.
 */
function RealmScopeSheet() {
  const g = useConsole()
  const { realm, choose } = useRealmChoice()
  const [open, setOpen] = React.useState(false)
  const name = React.useId()
  const current = g.realms.find((r) => r.id === realm)
  const words = current ? g.realmLabel(current) : "All realms"
  return (
    <>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Realm: ${words}`}
        onClick={() => setOpen(true)}
        className="ml-auto min-w-0 shrink justify-start md:hidden"
      >
        <span className="min-w-0 truncate">{words}</span>
        <ChevronDownIcon data-icon="inline-end" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[calc(100svh-2.5rem)] gap-0">
          <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />
          <SheetHeader className="border-b py-2 pr-12">
            <SheetTitle className="text-base font-semibold">Scope</SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
            <fieldset className="flex flex-col">
              <legend className="mb-1 text-xs font-semibold">Realm</legend>
              {[{ id: ALL_REALMS, label: "All realms", cidr: "" }, ...g.realms.map((r) => ({ id: r.id, label: g.realmLabel(r), cidr: r.cidr }))].map((r) => (
                <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                  <input
                    type="radio"
                    name={name}
                    value={r.id}
                    checked={realm === r.id}
                    onChange={() => choose(r.id)}
                    className="size-4 shrink-0 accent-primary"
                  />
                  <span className="min-w-0 flex-1">{r.label}</span>{" "}
                  {r.cidr && <span className="font-mono text-xs text-muted-foreground">{r.cidr}</span>}
                </label>
              ))}
            </fieldset>
            <p className="text-xs text-muted-foreground">Applies to every page that reads by realm.</p>
          </div>
          <SheetFooter className="mt-0 border-t">
            <SheetClose render={<Button size="lg" />}>Done</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  )
}
