"use client"

import * as React from "react"
import { KeyRoundIcon, Trash2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { ChoiceList } from "@/components/console/choice-list"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { PermissionCataloguePicker } from "@/components/console/permission-catalogue-picker"
import { Eyebrow, FactList, SheetSection, StatusDot } from "@/components/console/primitives"
import { SubRealmMultiSelect, type SubRealmOption } from "@/components/console/sub-realm-multi-select"
import { useAgentAccount, useAgents, useChangeAgentAccount } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import { useServiceAccounts, useUpdateServiceAccount } from "@/hooks/use-service-accounts"
import { parseExpiryDays, serviceAccountStatus, useMcpUrl } from "@/components/console/service-account-dialogs"
import type { ApiServiceAccount } from "@/lib/guardian/api-types"
import { ago, fdate } from "@/lib/guardian/format"
import {
  heldCatalogue,
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  type RealmScope,
  type ResourceCatalogueEntry,
  type ServiceAccountScope,
} from "@/lib/guardian/types"

/**
 * Slide-over side panel (`Sheet`, right on desktop / bottom on phone) for
 * inspecting and configuring one service account: overview facts, status
 * toggle, details & expiry, scalable RBAC resource catalogue matrix,
 * searchable multi-select sub-realms, secret rotation, and revocation.
 * Opened from a person's Agent page, it is their own agent's account, which
 * they change as its owner (`/agent/account`), offered only what they hold.
 */
export function ServiceAccountSheet() {
  const g = useConsole()
  const [shownId, forget] = useLatest(g.state.serviceAccount)
  const own = g.state.serviceAccountOwn
  const list = useServiceAccounts(g.can.records && shownId !== null && !own)
  const agents = useAgents(g.can.records && shownId !== null && !own)
  const mine = useAgentAccount(own && shownId !== null)
  const sa = !shownId
    ? null
    : own
      ? mine.data?.account?.id === shownId
        ? mine.data.account
        : null
      : (list.data?.serviceAccounts.find((s) => s.id === shownId) ?? null)
  const phone = useIsMobile()
  const derivedMcpUrl = useMcpUrl()

  return (
    <Sheet
      open={g.state.serviceAccount !== null}
      onOpenChange={(open) => !open && g.closeServiceAccount()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        {sa && (
          <ServiceAccountSheetBody
            key={`${sa.id}:${sa.updatedAt}:${own}`}
            sa={sa}
            own={own}
            agentOf={own ? null : (agents.data?.find((a) => a.account?.id === sa.id)?.ownerName ?? null)}
            catalogue={
              own
                ? heldCatalogue(mine.data?.mayHold ?? [], sa.scopes)
                : g.can.readsEveryone
                  ? (list.data?.catalogue ?? SERVICE_ACCOUNT_RESOURCE_CATALOGUE)
                  : heldCatalogue(list.data?.availableScopes ?? [], sa.scopes)
            }
            mcpUrl={list.data?.mcpUrl ?? derivedMcpUrl}
            tokenUrl={list.data?.tokenUrl ?? `${g.deployment.keycloakUrl.replace(/\/+$/, "")}/realms/guardian/protocol/openid-connect/token`}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}


function ServiceAccountSheetBody({
  sa,
  own,
  agentOf,
  catalogue,
  mcpUrl,
  tokenUrl,
}: {
  sa: ApiServiceAccount
  /** The person's own agent's account, changed as its owner. */
  own: boolean
  /** The person whose AI agent it is; null for an account that is no agent's. */
  agentOf: string | null
  catalogue: readonly ResourceCatalogueEntry[]
  mcpUrl: string
  tokenUrl: string
}) {
  const g = useConsole()
  const update = useUpdateServiceAccount()
  const change = useChangeAgentAccount()
  const pending = own ? change.isPending : update.isPending
  const editable = (own || g.can.people) && !sa.revoked
  // An owner, or a manager, gives only realms they operate; a manager of some realms, only those.
  const limited = own || !g.isAdmin
  const st = serviceAccountStatus(sa)
  const { allRealms, canOperateRealm } = g

  // An owner gives their agent only realms they operate, beside those it holds already.
  const subRealms: SubRealmOption[] = React.useMemo(
    () =>
      allRealms
        .filter(
          (r) =>
            r.depth > 0 &&
            (r.status !== "archived" || sa.realmIds.includes(r.id)) &&
            (!limited || canOperateRealm(r.id) || sa.realmIds.includes(r.id))
        )
        .map((r) => ({ id: r.id, name: r.name, cidr: r.cidr, archived: r.status === "archived" })),
    [allRealms, canOperateRealm, limited, sa.realmIds]
  )
  const activeSubRealmIds = React.useMemo(
    () => new Set(subRealms.filter((r) => !r.archived).map((r) => r.id)),
    [subRealms]
  )

  const [description, setDescription] = React.useState(sa.description)
  const [expiresInDays, setExpiresInDays] = React.useState("")
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(sa.scopes)
  const [realmScope, setRealmScope] = React.useState<RealmScope>(sa.realmScope)
  const [realmIds, setRealmIds] = React.useState<string[]>(sa.realmIds)
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  function resetForm() {
    setDescription(sa.description)
    setExpiresInDays("")
    setScopes(sa.scopes)
    setRealmScope(sa.realmScope)
    setRealmIds(sa.realmIds)
    setError("")
    setProblem(null)
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!editable) return
    if (description.trim().length > 240) {
      return setProblem({ field: "sa-sheet-desc", message: "Description must be 240 characters or fewer." })
    }
    let parsedDays: number | undefined
    if (expiresInDays.trim()) {
      const n = parseExpiryDays(expiresInDays)
      if (n === null) {
        return setProblem({ field: "sa-sheet-expiry", message: "Enter a whole number of days between 1 and 365." })
      }
      parsedDays = n
    }
    if (scopes.length === 0) return setError("Select at least one resource privilege.")
    const activeSelected = realmIds.filter((id) => activeSubRealmIds.has(id))
    if (realmScope === "specific" && activeSelected.length === 0) {
      return setError("Select at least one active sub-realm.")
    }

    const body = {
      description: description.trim(),
      scopes,
      // A user's agent is bounded to its owner's nodes, which no one changes here.
      ...(realmScope === "owned-nodes"
        ? {}
        : { realmScope, ...(realmScope === "specific" ? { realmIds: activeSelected } : { realmIds: [] }) }),
      ...(parsedDays !== undefined ? { expiresInDays: parsedDays } : {}),
    }
    try {
      if (own) await change.mutateAsync(body)
      else await update.mutateAsync({ id: sa.id, ...body })
      setExpiresInDays("")
      setError("")
      setProblem(null)
      g.flash(`Updated ${sa.name}. Changes apply on its next request.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void save(e)} className="contents">
      <SheetHeader className="gap-1 border-b py-3.5 pr-12 pl-4 sm:pr-12 sm:pl-5">
        <Eyebrow className="text-foreground/60">
          {own ? "Your AI agent's account" : "Service account · client_credentials"}
        </Eyebrow>
        <SheetTitle className="font-mono text-xl font-semibold">{sa.name}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <StatusDot tone={st.tone} className="size-2" />
            {st.label}
          </span>
          {editable && (
            <Button
              type="button"
              variant={sa.enabled ? "outline" : "default"}
              size="sm"
              onClick={() =>
                g.openModal({ kind: "toggle-service-account", serviceAccountId: sa.id, ...(own ? { own: true } : {}) })
              }
            >
              {sa.enabled ? "Disable" : "Enable"}
            </Button>
          )}
          <span className="text-muted-foreground">·</span>
          <span className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground">
            <span className="select-all">{sa.clientId}</span>
            <CopyButton value={sa.clientId} label="Copy client ID" />
          </span>
        </div>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-5">
        <SheetSection id="sa-overview" title="Overview">
          <FactList
            facts={[
              {
                k: "Expires",
                v: (
                  <span className="font-mono tabular-nums">
                    {sa.revoked && sa.revokedAt ? `Revoked ${fdate(sa.revokedAt)}` : fdate(sa.expiresAt)}
                  </span>
                ),
              },
              { k: "Last used", v: <span className="font-mono tabular-nums">{sa.lastUsedAt ? ago(sa.lastUsedAt) : "Never"}</span> },
              agentOf
                ? {
                    k: "AI agent of",
                    v: (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="font-mono">{agentOf}</span>
                        <InfoTip label="How an agent's privileges change">
                          Its owner&apos;s tasks add what each task needs. A privilege you take off here stays off until
                          an admin gives it back, and it never holds more than its owner may do.
                        </InfoTip>
                      </span>
                    ),
                  }
                : { k: "Created by", v: <span className="font-mono">{sa.createdBy}</span> },
              {
                k: "MCP endpoint",
                v: (
                  <span className="inline-flex items-center gap-1 font-mono text-xs">
                    <span className="break-all select-all">{mcpUrl}</span>
                    <CopyButton value={mcpUrl} label="Copy MCP endpoint" />
                  </span>
                ),
              },
              {
                k: "Token URL",
                v: (
                  <span className="inline-flex items-center gap-1 font-mono text-xs">
                    <span className="break-all select-all">{tokenUrl}</span>
                    <CopyButton value={tokenUrl} label="Copy token URL" />
                  </span>
                ),
              },
            ]}
          />
        </SheetSection>

        <SheetSection id="sa-details" title="Details and expiry" className="border-t pt-4">
          <FieldGroup>
            <FormField id="sa-sheet-desc" label="Description" optional problem={problemOf(problem, "sa-sheet-desc")}>
              {(aria) => (
                <Input
                  {...aria}
                  disabled={!editable}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value)
                    setProblem(null)
                    setError("")
                  }}
                  placeholder="What this agent or integration is authorised to do."
                />
              )}
            </FormField>
            {editable && (
              <FormField
                id="sa-sheet-expiry"
                label="Reset expiry (days from now)"
                optional
                hint={`Leave blank to keep ${fdate(sa.expiresAt)}.`}
                problem={problemOf(problem, "sa-sheet-expiry")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    inputMode="numeric"
                    className="w-36 font-mono tabular-nums"
                    placeholder="90"
                    value={expiresInDays}
                    onChange={(e) => {
                      setExpiresInDays(e.target.value)
                      setProblem(null)
                      setError("")
                    }}
                  />
                )}
              </FormField>
            )}
          </FieldGroup>
        </SheetSection>

        <SheetSection id="sa-privileges" title="Resource privileges" className="border-t pt-4">
          <PermissionCataloguePicker
            catalogue={catalogue}
            selected={scopes}
            realmScope={realmScope}
            disabled={!editable}
            maxHeightClass="max-h-80"
            onChange={(next) => {
              setScopes(next)
              setError("")
            }}
          />
        </SheetSection>

        <SheetSection id="sa-realm-boundary" title="Realm boundary" className="border-t pt-4">
          {realmScope === "owned-nodes" ? (
            <p className="text-sm">{own ? "Your own nodes" : "Its owner's own nodes"}</p>
          ) : (
            <div className="flex flex-col gap-3">
              <ChoiceList
                name="sa-sheet-realm-scope"
                legend="Realm boundary"
                value={realmScope}
                onChange={(v) => {
                  if (!editable) return
                  setRealmScope(v as RealmScope)
                  setError("")
                }}
                choices={realmScopeChoices(limited && g.scopedManager)}
              />
              {realmScope === "specific" && (
                <SubRealmMultiSelect
                  id="sa-sheet-realms"
                  options={subRealms}
                  selectedIds={realmIds}
                  disabled={!editable}
                  onChange={(next) => {
                    setRealmIds(next)
                    setError("")
                  }}
                />
              )}
            </div>
          )}
        </SheetSection>

        {error && <ProblemText>{error}</ProblemText>}
      </div>

      {editable && (
        <SheetFooter className="flex-row flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                g.openModal(own ? { kind: "agent-rotate" } : { kind: "rotate-service-account", serviceAccountId: sa.id })
              }
            >
              <KeyRoundIcon data-icon="inline-start" />
              Rotate secret
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() =>
                g.openModal({ kind: "delete-service-account", serviceAccountId: sa.id, ...(own ? { own: true } : {}) })
              }
            >
              <Trash2Icon data-icon="inline-start" />
              Revoke
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={resetForm} disabled={pending}>
              Reset
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={pending}
              focusableWhenDisabled
              className="data-disabled:opacity-50"
            >
              {pending && <Spinner data-icon="inline-start" />}
              {pending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </SheetFooter>
      )}
    </form>
  )
}

/** The realm boundaries a service account may be given: a manager of some realms gives only specific ones. */
export function realmScopeChoices(specificOnly: boolean) {
  const all = [
    {
      value: "all",
      title: "All realms",
      detail: "Accesses all realms and global endpoints permitted by its privileges.",
    },
    {
      value: "own-created",
      title: "Own created sub-realms",
      detail: "Restricted to sub-realms minted by this service account.",
    },
    {
      value: "specific",
      title: "Specific sub-realms",
      detail: "Restricted strictly to the selected sub-realms below.",
    },
  ]
  return specificOnly ? all.filter((c) => c.value === "specific") : all
}
