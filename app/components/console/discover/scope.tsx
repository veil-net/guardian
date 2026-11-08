"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { ChevronDownIcon, DownloadIcon, LockIcon } from "lucide-react"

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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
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
import { useConsole } from "@/hooks/use-console"
import { allRealmsCbomHref, inventoryExportHref } from "@/hooks/use-inventory"
import type { InventoryPolicy, InventorySource, InventoryWindow } from "@/lib/guardian/api-types"

/**
 * What every Discover page shares: the realm it reads (or every realm), the
 * window, where pairs were seen and the policy, each in the address so a link
 * opens any of them, and the controls that choose them.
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

/** The realm a page opens on when the address names none: every realm, or the first sub-realm, where the workstations are. */
export function useFallbackRealm(fallback: "all" | "first") {
  const g = useConsole()
  if (fallback === "all" && g.realms.length > 1) return ALL_REALMS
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
export function ScopeControls({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">{children}</div>
}

/** The realm a page reads, or every realm. `stacked` puts its name over it, as a form lays a control out. */
export function RealmChoice({
  value,
  onChange,
  all = true,
  stacked = false,
}: {
  value: string
  onChange: (realm: string) => void
  all?: boolean
  stacked?: boolean
}) {
  const g = useConsole()
  return (
    <label className={stacked ? "flex flex-col gap-1.5 text-xs font-medium text-muted-foreground" : "flex items-center gap-2 text-sm font-medium"}>
      Realm
      <NativeSelect
        className={stacked ? "w-48 text-sm font-normal text-foreground max-sm:w-full" : "w-44 font-normal max-sm:w-auto max-sm:flex-1"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {all && g.realms.length > 1 && <NativeSelectOption value={ALL_REALMS}>All realms</NativeSelectOption>}
        {g.realms.map((r) => (
          <NativeSelectOption key={r.id} value={r.id}>
            {r.depth === 0 ? "guardian realm" : `${r.name} · ${r.cidr}`}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  )
}

export function PolicyChoice({ value, onChange }: { value: InventoryPolicy; onChange: (policy: InventoryPolicy) => void }) {
  return (
    <span className="flex items-center gap-1.5 max-sm:*:first:flex-1">
      <Segmented
        label="Policy"
        listClassName="max-sm:w-full"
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

export function WindowChoice({ value, onChange }: { value: InventoryWindow; onChange: (window: InventoryWindow) => void }) {
  return (
    <Segmented
      label="Window"
      listClassName="max-sm:w-full"
      value={value}
      onValueChange={onChange}
      items={WINDOWS.map((w) => ({ value: w, label: WINDOW_LABEL[w] }))}
    />
  )
}

export function SourceChoice({ value, onChange }: { value: InventorySource; onChange: (source: InventorySource) => void }) {
  return (
    <Segmented
      label="Network"
      listClassName="max-sm:w-full"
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
            <DropdownMenuItem render={<a href={allRealmsCbomHref(filters)} download />}>
              CycloneDX CBOM <span className="text-muted-foreground">(JSON, all realms)</span>
            </DropdownMenuItem>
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

/** A Discover page for a role that may not read it: its header, and why not. */
export function NeedsAuditor({ header, title, text }: { header: React.ReactNode; title: string; text: string }) {
  return (
    <Page className="flex-1">
      {header}
      <Empty className="flex-none bg-card px-5 py-14 ring-1 ring-foreground/10">
        <EmptyHeader className="max-w-md">
          <EmptyMedia>
            <LockIcon className="size-5 text-muted-foreground" />
          </EmptyMedia>
          <EmptyTitle className="font-semibold">{title}</EmptyTitle>
          <EmptyDescription>{text}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </Page>
  )
}
