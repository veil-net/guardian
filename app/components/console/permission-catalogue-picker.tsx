"use client"

import * as React from "react"
import { SearchIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import {
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  summarizeCapabilities,
  type RealmScope,
  type ResourceCatalogueEntry,
  type ResourceGroup,
  type ServiceAccountScope,
} from "@/lib/guardian/types"

const GROUP_ORDER: readonly ResourceGroup[] = ["Protect", "Discover", "Data", "Manage", "Audit", "Stack"]

/**
 * Searchable, domain-grouped Resource Catalogue Read / Write selector built on
 * official shadcn `InputGroup`, `Switch`, `Badge`, and `Button` primitives.
 *
 * `Write` implies `Read` on the same resource: enabling Write enables Read,
 * and disabling Read disables Write.
 */
export function PermissionCataloguePicker({
  catalogue = SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  selected,
  realmScope,
  disabled = false,
  fillHeight = false,
  maxHeightClass,
  onChange,
}: {
  catalogue?: readonly ResourceCatalogueEntry[]
  selected: readonly ServiceAccountScope[]
  realmScope?: RealmScope
  disabled?: boolean
  /** Fill available flex height so only the resource rows scroll inside a bounded dialog. */
  fillHeight?: boolean
  maxHeightClass?: string
  onChange: (next: ServiceAccountScope[]) => void
}) {
  const [query, setQuery] = React.useState("")
  const [group, setGroup] = React.useState<"all" | "selected" | ResourceGroup>("all")

  const selectedSet = React.useMemo(() => new Set<string>(selected), [selected])
  const summary = React.useMemo(() => summarizeCapabilities(selected, catalogue), [selected, catalogue])
  const availableGroups = React.useMemo(
    () => GROUP_ORDER.filter((g) => catalogue.some((r) => r.group === g)),
    [catalogue]
  )

  const q = query.trim().toLowerCase()
  const filtered = React.useMemo(
    () =>
      catalogue.filter((r) => {
        if (group === "selected") {
          const has = selectedSet.has(`${r.id}:read`) || selectedSet.has(`${r.id}:write`)
          if (!has) return false
        } else if (group !== "all" && r.group !== group) {
          return false
        }
        if (!q) return true
        return `${r.label} ${r.id} ${r.group} ${r.description} ${r.readDetail} ${r.writeDetail ?? ""}`
          .toLowerCase()
          .includes(q)
      }),
    [catalogue, group, q, selectedSet]
  )

  const visibleGroups = React.useMemo(
    () => GROUP_ORDER.filter((g) => filtered.some((r) => r.group === g)),
    [filtered]
  )

  function toggle(resourceId: string, action: "read" | "write", nextChecked: boolean) {
    if (disabled) return
    const next = new Set<string>(selected)
    const readKey = `${resourceId}:read`
    const writeKey = `${resourceId}:write`
    if (action === "write") {
      if (nextChecked) {
        next.add(readKey)
        next.add(writeKey)
      } else {
        next.delete(writeKey)
      }
    } else if (nextChecked) {
      next.add(readKey)
    } else {
      next.delete(readKey)
      next.delete(writeKey)
    }
    onChange([...next] as ServiceAccountScope[])
  }

  const scrollable = fillHeight || Boolean(maxHeightClass)

  return (
    <div className={cn("flex min-w-0 flex-col gap-2.5", fillHeight && "min-h-0 flex-1")}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground tabular-nums">
          {summary.items.length === 0
            ? "No privileges selected (Write implies Read)"
            : `${summary.items.length} ${summary.items.length === 1 ? "resource" : "resources"} · ${summary.readCount} read, ${summary.writeCount} write (Write implies Read)`}
        </div>
        {!disabled && selected.length > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange([])}>
            Clear all
          </Button>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-2">
        <InputGroup>
          <InputGroupAddon align="inline-start">
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Filter resource catalogue"
            placeholder="Filter resources by name or description…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </InputGroup>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter resource group">
          {(
            [
              ["all", "All"],
              ["selected", `Selected (${summary.items.length})`],
              ...availableGroups.map((g) => [g, g] as const),
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={group === key ? "default" : "outline"}
              onClick={() => setGroup(key)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className={cn("min-w-0 border", fillHeight && "flex min-h-0 flex-1 flex-col")}>
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center gap-1.5 border-b bg-muted/50 px-2.5 py-1.5 text-xs font-medium text-foreground/60 sm:grid-cols-[minmax(0,1fr)_4.25rem_4.25rem] sm:gap-2 sm:px-3">
          <span>Resource</span>
          <span className="text-center">Read</span>
          <span className="text-center">Write</span>
        </div>
        <div
          data-slot="permission-catalogue-rows"
          role={scrollable ? "region" : undefined}
          aria-label={scrollable ? "Resource privilege list" : undefined}
          tabIndex={scrollable ? 0 : undefined}
          className={cn(
            "divide-y",
            scrollable && "overflow-y-auto overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            fillHeight && "min-h-32 flex-1 max-h-80",
            maxHeightClass
          )}
        >
          {visibleGroups.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">No resources match.</div>
          ) : (
            visibleGroups.map((g) => (
              <React.Fragment key={g}>
                <div className="bg-muted/30 px-3 py-1 text-xs font-medium text-foreground/60">{g}</div>
                {filtered
                  .filter((r) => r.group === g)
                  .map((r) => {
                    const hasWrite = selectedSet.has(`${r.id}:write`)
                    const hasRead = hasWrite || selectedSet.has(`${r.id}:read`)
                    const canWrite = r.serviceAccount.includes("write")
                    const needsAll = r.scope === "global" && realmScope !== undefined && realmScope !== "all"
                    return (
                      <div
                        key={r.id}
                        className={cn(
                          "grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem] items-center gap-1.5 px-2.5 py-2.5 text-sm transition-colors sm:grid-cols-[minmax(0,1fr)_4.25rem_4.25rem] sm:gap-2 sm:px-3",
                          hasRead && "bg-muted/40"
                        )}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium">
                            <span>{r.label}</span>
                            {r.scope === "global" && (
                              <Badge variant="outline" className="text-xs text-muted-foreground">
                                All realms
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {r.description}
                            {needsAll ? " Requires realm scope set to All realms." : ""}
                          </p>
                        </div>
                        <div className="flex justify-center">
                          <Switch
                            size="sm"
                            aria-label={`${r.label} read`}
                            checked={hasRead}
                            disabled={disabled}
                            onCheckedChange={(checked) => toggle(r.id, "read", checked)}
                          />
                        </div>
                        <div className="flex justify-center">
                          {canWrite ? (
                            <Switch
                              size="sm"
                              aria-label={`${r.label} write`}
                              checked={hasWrite}
                              disabled={disabled}
                              onCheckedChange={(checked) => toggle(r.id, "write", checked)}
                            />
                          ) : (
                            <span className="text-xs text-muted-foreground" aria-label={`${r.label} is read-only`}>
                              —
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })}
              </React.Fragment>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
