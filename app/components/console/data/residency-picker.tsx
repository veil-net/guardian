"use client"

import * as React from "react"
import { PlusIcon, ShieldAlertIcon, XIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Callout, StatusDot } from "@/components/console/primitives"
import { ProblemText } from "@/components/console/form-field"
import type { ApiDataClusterNode } from "@/lib/guardian/data"
import { plural, short } from "@/lib/guardian/format"
import { evaluateBucketResidency } from "@/lib/guardian/residency"
import { toneBadge } from "@/lib/guardian/tone"

const TAINT_LABEL_RE = /^[a-zA-Z0-9._:/-]+$/
const MAX_NODE_CHIPS = 6

function realmValueOf(realm: { id: string; anchorRealmId?: string | null }): string {
  const anchor = realm.anchorRealmId?.trim()
  return anchor || realm.id
}

function resolveRealmName(
  realms: readonly { id: string; name: string; anchorRealmId?: string | null }[],
  value: string
): string {
  const hit = realms.find((r) => (r.anchorRealmId && r.anchorRealmId === value) || r.id === value)
  return hit ? hit.name : short(value)
}

/**
 * Scalable residency selector for realms and compartment taints with live
 * storage-node eligibility and Reed-Solomon placement evaluation.
 */
export function ResidencyPicker({
  selectedRealms,
  onRealmsChange,
  selectedTaints,
  onTaintsChange,
  taintsRedacted = false,
  realms,
  nodes,
  knownTaints = [],
  disabled = false,
  idPrefix = "residency",
}: {
  selectedRealms: string[]
  onRealmsChange: (next: string[]) => void
  selectedTaints: string[]
  onTaintsChange: (next: string[]) => void
  taintsRedacted?: boolean
  realms: readonly { id: string; name: string; anchorRealmId?: string | null; status?: string }[]
  nodes: readonly ApiDataClusterNode[]
  knownTaints?: readonly string[]
  disabled?: boolean
  idPrefix?: string
}) {
  const [realmQuery, setRealmQuery] = React.useState("")
  const [taintQuery, setTaintQuery] = React.useState("")
  const [customTaint, setCustomTaint] = React.useState("")
  const [taintError, setTaintError] = React.useState("")

  const selectableRealms = React.useMemo(() => {
    const selectedSet = new Set(selectedRealms)
    return realms.filter((r) => r.status !== "archived" || selectedSet.has(realmValueOf(r)))
  }, [realms, selectedRealms])

  const rq = realmQuery.trim().toLowerCase()
  const filteredRealms = React.useMemo(
    () =>
      selectableRealms.filter((r) => {
        if (!rq) return true
        return (
          r.name.toLowerCase().includes(rq) ||
          r.id.toLowerCase().includes(rq) ||
          (r.anchorRealmId ?? "").toLowerCase().includes(rq)
        )
      }),
    [selectableRealms, rq]
  )

  const allTaintSuggestions = React.useMemo(() => {
    const seen = new Set<string>()
    for (const t of knownTaints) {
      const trimmed = t.trim()
      if (trimmed) seen.add(trimmed)
    }
    for (const n of nodes) {
      if (n.compartmentsRedacted) continue
      for (const c of n.compartments) {
        const trimmed = c.trim()
        if (trimmed) seen.add(trimmed)
      }
    }
    return [...seen].sort((a, b) => a.localeCompare(b))
  }, [knownTaints, nodes])

  const tq = taintQuery.trim().toLowerCase()
  const filteredTaints = React.useMemo(
    () => allTaintSuggestions.filter((t) => !tq || t.toLowerCase().includes(tq)),
    [allTaintSuggestions, tq]
  )

  const evaluation = React.useMemo(
    () =>
      evaluateBucketResidency(nodes, realms, {
        residencyRealms: selectedRealms,
        residencyTaints: selectedTaints,
        taintsRedacted,
      }),
    [nodes, realms, selectedRealms, selectedTaints, taintsRedacted]
  )

  const totalActiveNodes = React.useMemo(
    () => nodes.filter((n) => n.dataNode && n.status === "active").length,
    [nodes]
  )

  const toggleRealm = (value: string) => {
    if (disabled) return
    if (selectedRealms.includes(value)) {
      onRealmsChange(selectedRealms.filter((v) => v !== value))
    } else {
      onRealmsChange([...selectedRealms, value])
    }
  }

  const toggleTaint = (value: string) => {
    if (disabled || taintsRedacted) return
    if (selectedTaints.includes(value)) {
      onTaintsChange(selectedTaints.filter((v) => v !== value))
    } else {
      onTaintsChange([...selectedTaints, value])
    }
  }

  const addCustomTaint = () => {
    if (disabled || taintsRedacted) return
    const next = customTaint.trim()
    if (!next) return
    if (!TAINT_LABEL_RE.test(next)) {
      setTaintError("Use letters, digits, dots, colons, slashes, underscores, or hyphens.")
      return
    }
    setTaintError("")
    if (!selectedTaints.includes(next)) {
      onTaintsChange([...selectedTaints, next])
    }
    setCustomTaint("")
  }

  const visibleNodes = evaluation.eligibleNodes.slice(0, MAX_NODE_CHIPS)
  const overflowNodes = Math.max(0, evaluation.eligibleNodes.length - MAX_NODE_CHIPS)
  const rsLabel = evaluation.rsProfile?.label ?? "No RS"
  const matchLine = `Matches ${evaluation.eligibleNodes.length} of ${totalActiveNodes} storage node${totalActiveNodes === 1 ? "" : "s"} across ${plural(evaluation.zones.length, "zone")} → ${rsLabel}`

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        {evaluation.redacted ? (
          <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
            <StatusDot tone="warn" />
            <span className="min-w-0 flex-1 text-foreground">
              {evaluation.warningText ??
                "Taint eligibility cannot be fully computed without compartment read access."}
            </span>
            <Badge variant="outline" className={toneBadge.warn}>
              Partial
            </Badge>
          </div>
        ) : evaluation.warningTone === "ok" ? (
          <div className="flex flex-wrap items-center gap-2 border border-border bg-muted/40 px-3 py-2 text-xs">
            <StatusDot tone="ok" />
            <span className="min-w-0 flex-1 text-foreground">{matchLine}</span>
            <Badge variant="outline" className={toneBadge.ok}>
              {rsLabel}
            </Badge>
          </div>
        ) : (
          <Callout tone={evaluation.warningTone} className="text-xs">
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold">{matchLine}</span>
              {evaluation.warningText && <span>{evaluation.warningText}</span>}
            </div>
          </Callout>
        )}

        {evaluation.eligibleNodes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Eligible storage nodes">
            {visibleNodes.map((n) => (
              <Badge key={n.id} variant="outline" className={cn("font-mono", toneBadge.muted)}>
                <StatusDot tone={n.online === true ? "ok" : n.online === false ? "bad" : "muted"} className="mr-1" />
                {n.name}
              </Badge>
            ))}
            {overflowNodes > 0 && (
              <Badge variant="outline" className={toneBadge.muted}>
                +{overflowNodes} more
              </Badge>
            )}
          </div>
        )}
      </div>

      <Field>
        <FieldLabel htmlFor={`${idPrefix}-realm-search`}>Residency realms</FieldLabel>
        <FieldDescription>
          Restrict shards to specific realms. Leave empty to allow any active storage node realm.
        </FieldDescription>
        {selectedRealms.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Selected residency realms">
            {selectedRealms.map((val) => {
              const name = resolveRealmName(realms, val)
              return (
                <Badge key={val} variant="outline" className={cn("gap-1 pr-1", toneBadge.muted)}>
                  <span>realm: {name}</span>
                  {!disabled && (
                    <button
                      type="button"
                      aria-label={`Remove realm ${name}`}
                      onClick={() => toggleRealm(val)}
                      className="inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  )}
                </Badge>
              )
            })}
          </div>
        )}
        <Input
          id={`${idPrefix}-realm-search`}
          value={realmQuery}
          disabled={disabled}
          onChange={(e) => setRealmQuery(e.target.value)}
          placeholder="Filter realms by name or AnchorID…"
        />
        <div
          role="group"
          aria-label="Residency realm options"
          className="max-h-40 overflow-y-auto divide-y border border-border bg-background"
        >
          {filteredRealms.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">No realms match.</p>
          ) : (
            filteredRealms.map((r) => {
              const value = realmValueOf(r)
              const checked = selectedRealms.includes(value)
              return (
                <label
                  key={r.id}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2 text-xs",
                    disabled ? "opacity-60" : "cursor-pointer hover:bg-muted/40"
                  )}
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={() => toggleRealm(value)}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {r.anchorRealmId ? short(r.anchorRealmId) : r.id}
                  </span>
                </label>
              )
            })
          )}
        </div>
      </Field>

      <Field>
        <FieldLabel htmlFor={`${idPrefix}-taint-add`}>Residency compartments (taints)</FieldLabel>
        {taintsRedacted ? (
          <div className="flex items-start gap-2 border border-border bg-muted/40 px-3 py-2.5 text-xs">
            <ShieldAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="text-foreground">
              Residency compartments are redacted for this role and cannot be modified here.
            </span>
          </div>
        ) : (
          <>
            <FieldDescription>
              Storage nodes must advertise at least one matching compartment taint to hold shards.
            </FieldDescription>
            {selectedTaints.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Selected residency compartments">
                {selectedTaints.map((t) => (
                  <Badge key={t} variant="outline" className={cn("gap-1 pr-1 font-mono", toneBadge.muted)}>
                    <span>taint: {t}</span>
                    {!disabled && (
                      <button
                        type="button"
                        aria-label={`Remove taint ${t}`}
                        onClick={() => toggleTaint(t)}
                        className="inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <XIcon className="size-3" aria-hidden />
                      </button>
                    )}
                  </Badge>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <Input
                id={`${idPrefix}-taint-add`}
                value={customTaint}
                disabled={disabled}
                className="font-mono text-xs"
                onChange={(e) => {
                  setCustomTaint(e.target.value)
                  if (taintError) setTaintError("")
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    addCustomTaint()
                  }
                }}
                placeholder="Add compartment label (e.g. restricted)"
              />
              <Button
                type="button"
                variant="outline"
                disabled={disabled || !customTaint.trim()}
                onClick={addCustomTaint}
              >
                <PlusIcon data-icon="inline-start" aria-hidden />
                Add
              </Button>
            </div>
            {taintError && <ProblemText>{taintError}</ProblemText>}
            {allTaintSuggestions.length > 0 && (
              <>
                <Input
                  aria-label="Filter known compartments"
                  value={taintQuery}
                  disabled={disabled}
                  onChange={(e) => setTaintQuery(e.target.value)}
                  placeholder="Filter known compartments…"
                />
                <div
                  role="group"
                  aria-label="Known compartment options"
                  className="max-h-24 overflow-y-auto divide-y border border-border bg-background"
                >
                  {filteredTaints.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-muted-foreground">No compartments match.</p>
                  ) : (
                    filteredTaints.map((t) => {
                      const checked = selectedTaints.includes(t)
                      return (
                        <label
                          key={t}
                          className={cn(
                            "flex items-center gap-2.5 px-3 py-1.5 font-mono text-xs",
                            disabled ? "opacity-60" : "cursor-pointer hover:bg-muted/40"
                          )}
                        >
                          <Checkbox
                            checked={checked}
                            disabled={disabled}
                            onCheckedChange={() => toggleTaint(t)}
                          />
                          <span className="truncate">{t}</span>
                        </label>
                      )
                    })
                  )}
                </div>
              </>
            )}
          </>
        )}
      </Field>
    </div>
  )
}
