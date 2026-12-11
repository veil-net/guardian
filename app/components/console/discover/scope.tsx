"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { cn } from "cn"
import { ChevronDownIcon, DownloadIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { InfoTip } from "@/components/console/info-tip"
import {
  ALL_REALMS,
  POLICY_LABEL,
  SOURCE_LABEL,
  WINDOW_LABEL,
  WINDOW_WORDS,
  WINDOWS,
  type DiscoverScope,
} from "@/components/console/inventory/vocabulary"
import { Page, Segmented } from "@/components/console/primitives"
import { useRealmChoice } from "@/components/console/realm-scope"
import { RoleRequired } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { useIsMobile } from "@/hooks/use-mobile"
import { allRealmsCbomHref, inventoryExportHref } from "@/hooks/use-inventory"
import type { InventoryPolicy, InventorySource, InventoryWindow } from "@/lib/guardian/api-types"

/**
 * What every Discover page shares: the realm it reads (the top bar's scope,
 * `realm-scope.tsx`), the window, where pairs were seen and the policy, each
 * in the address so a link opens any of them, and the controls that choose
 * the page's own.
 */

/**
 * A page's choices as the address holds them, and `set` to change them. A
 * choice made here replaces the entry, built on the address as it is now
 * rather than as last rendered: two quick choices would otherwise each undo
 * the other. A change worked out from a choice (a box ticked among others)
 * is a function of the address now. The back button undoes the last link.
 */
export function useAddressParams<P>(parse: (sp: URLSearchParams) => P, href: (p: P) => string) {
  const sp = useSearchParams()
  const params = parse(new URLSearchParams(sp.toString()))
  const set = (change: Partial<P> | ((now: P) => Partial<P>)) => {
    const now = parse(new URLSearchParams(window.location.search))
    window.history.replaceState(null, "", href({ ...now, ...(typeof change === "function" ? change(now) : change) }))
  }
  return [params, set] as const
}

/** The realm a one-realm page shows while the scope is every realm: the first sub-realm, where the workstations are. */
export function useFallbackRealm() {
  const g = useConsole()
  return (g.realms.find((r) => r.depth > 0) ?? g.realms[0])?.id ?? ""
}

/** The realms a scope reads: every one for "all", else the one. */
export function useScopeRealms(realm: string) {
  const g = useConsole()
  return realm === ALL_REALMS ? g.realms.map((r) => r.id) : [realm]
}

/** A realm's name as Discover says it: "all realms", "office". */
export function useRealmName() {
  const g = useConsole()
  return (realmId: string) => {
    if (realmId === ALL_REALMS) return "all realms"
    const realm = g.realmById(realmId)
    return realm ? g.realmLabel(realm) : realmId
  }
}

/** The page header's controls, one child of its actions so a phone stacks them full width. */
export function ScopeControls({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch", className)}>{children}</div>
}

/** `wide` spreads a choice across its row, as a phone's scope sheet lays it out. */
export function PolicyChoice({ value, onChange, wide = false }: { value: InventoryPolicy; onChange: (policy: InventoryPolicy) => void; wide?: boolean }) {
  return (
    <span className={cn("flex items-center gap-1.5 max-sm:*:first:flex-1", wide && "*:first:flex-1")}>
      <Segmented
        label="Policy"
        className={cn(wide && "w-full")}
        listClassName={cn("max-sm:w-full", wide && "w-full")}
        value={value}
        onValueChange={onChange}
        items={[
          { value: "nist", label: "NIST" },
          { value: "cnsa", label: "CNSA 2.0" },
        ]}
      />
      <InfoTip label="About the policies">
        The policy sets which groups pass. NIST / OMB accepts ML-KEM-768 hybrids; CNSA 2.0 requires ML-KEM-1024. sntrup
        and draft Kyber groups are Medium risk: post-quantum, but not FIPS 203.
      </InfoTip>
    </span>
  )
}

export function WindowChoice({ value, onChange, wide = false }: { value: InventoryWindow; onChange: (window: InventoryWindow) => void; wide?: boolean }) {
  return (
    <Segmented
      label="Window"
      className={cn(wide && "w-full")}
      listClassName={cn("max-sm:w-full", wide && "w-full")}
      value={value}
      onValueChange={onChange}
      items={WINDOWS.map((w) => ({ value: w, label: WINDOW_LABEL[w] }))}
    />
  )
}

export function SourceChoice({ value, onChange, wide = false }: { value: InventorySource; onChange: (source: InventorySource) => void; wide?: boolean }) {
  return (
    <Segmented
      label="Network"
      className={cn(wide && "w-full")}
      listClassName={cn("max-sm:w-full", wide && "w-full")}
      value={value}
      onValueChange={onChange}
      items={[
        { value: "all", label: "All" },
        { value: "interfaces", label: "Host network" },
        { value: "overlay", label: "Overlay" },
      ]}
    />
  )
}

/** "office · 7 days · NIST / OMB": what an export covers. */
export function useScopeWords() {
  const name = useRealmName()
  return (s: DiscoverScope) =>
    [
      s.realm === ALL_REALMS ? "All realms" : name(s.realm),
      WINDOW_WORDS[s.window],
      s.source === "all" ? null : SOURCE_LABEL[s.source],
      POLICY_LABEL[s.policy],
    ]
      .filter(Boolean)
      .join(" · ")
}

/**
 * The exports over the scope on screen: links the browser saves. One realm
 * has its CBOM and its CSV; every realm, the API's one CBOM of them all and a
 * CSV per realm, since a CSV covers one.
 */
export function ExportMenu({ scope, label = "Export" }: { scope: DiscoverScope; label?: string }) {
  const g = useConsole()
  const words = useScopeWords()
  const filters = { window: scope.window, source: scope.source, policy: scope.policy }
  if (g.realms.length === 0 && !g.can.discoverGlobal) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <DownloadIcon data-icon="inline-start" />
        {label}
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{words(scope)}</DropdownMenuLabel>
          {scope.realm === ALL_REALMS ? (
            g.can.discoverGlobal ? (
              <DropdownMenuItem render={<a href={allRealmsCbomHref(filters)} download />}>
                CycloneDX CBOM <span className="text-muted-foreground">(JSON, all realms)</span>
              </DropdownMenuItem>
            ) : (
              g.realms.map((r) => (
                <DropdownMenuItem key={r.id} render={<a href={inventoryExportHref(r.id, "cbom", filters)} download />}>
                  {g.realmLabel(r)} CBOM <span className="text-muted-foreground">(JSON)</span>
                </DropdownMenuItem>
              ))
            )
          ) : (
            <>
              <DropdownMenuItem render={<a href={inventoryExportHref(scope.realm, "cbom", filters)} download />}>
                CycloneDX CBOM <span className="text-muted-foreground">(JSON)</span>
              </DropdownMenuItem>
              <DropdownMenuItem render={<a href={inventoryExportHref(scope.realm, "csv", filters)} download />}>
                Inventory <span className="text-muted-foreground">(CSV, M-23-02 columns)</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuGroup>
        {scope.realm === ALL_REALMS && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Inventory CSV per realm</DropdownMenuLabel>
              {g.realms.map((r) => (
                <DropdownMenuItem key={r.id} render={<a href={inventoryExportHref(r.id, "csv", filters)} download />}>
                  {g.realmLabel(r)} <span className="text-muted-foreground">(CSV)</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A phone's one control for a Discover page's scope: a button that says it
 * ("office · 7 days · NIST / OMB") at the title's end, opening a sheet from
 * the bottom with the realm, the policy, the window and, where the page asks
 * it (`onSource`), the network; each choice lands as it is made, and Done
 * closes it. From `md` up the top bar holds the realm and the page header the
 * rest, so it draws nothing there.
 */
export function ScopeSheet({
  scope,
  set,
  onSource,
}: {
  scope: DiscoverScope
  set: (change: { policy: InventoryPolicy } | { window: InventoryWindow }) => void
  /** For a page that asks where pairs were seen: its network choice. */
  onSource?: (source: InventorySource) => void
}) {
  const g = useConsole()
  const phone = useIsMobile()
  const words = useScopeWords()
  const { realm, choose } = useRealmChoice()
  const [open, setOpen] = React.useState(false)
  const name = React.useId()
  if (!phone) return null
  const [first, ...rest] = words(scope).split(" · ")
  return (
    <>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Scope: ${words(scope)}`}
        onClick={() => setOpen(true)}
        className="ml-auto min-w-0 shrink justify-start md:hidden"
      >
        <span className="min-w-0 truncate">
          {first}
          {rest.length > 0 && <span className="text-muted-foreground"> · {rest.join(" · ")}</span>}
        </span>
        <ChevronDownIcon data-icon="inline-end" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="max-h-[calc(100svh-2.5rem)] gap-0">
          <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />
          <SheetHeader className="border-b py-2 pr-12">
            <SheetTitle className="text-base font-semibold">Scope</SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
            {g.realms.length > 1 && (
              <fieldset className="flex flex-col border-b pb-3">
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
            )}
            <div className="flex flex-col gap-2 border-b pb-4">
              <span className="text-xs font-semibold">Policy</span>
              <PolicyChoice value={scope.policy} onChange={(policy) => set({ policy })} wide />
            </div>
            <div className={cn("flex flex-col gap-2", onSource && "border-b pb-4")}>
              <span className="text-xs font-semibold">Window</span>
              <WindowChoice value={scope.window} onChange={(window) => set({ window })} wide />
            </div>
            {onSource && (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-semibold">Network</span>
                <SourceChoice value={scope.source} onChange={onSource} wide />
              </div>
            )}
          </div>
          <SheetFooter className="mt-0 border-t">
            <SheetClose render={<Button size="lg" />}>Done</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  )
}

/** A page for a role that may not read it: its header, and why not (`RoleRequired`). */
export function NeedsAuditor({ header, title, text }: { header: React.ReactNode; title: string; text: string }) {
  return (
    <Page className="flex-1">
      {header}
      <RoleRequired title={title}>{text}</RoleRequired>
    </Page>
  )
}
