"use client"

import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ChoiceList } from "@/components/console/choice-list"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { FactList } from "@/components/console/primitives"
import { ShownOnce } from "@/components/console/shown-once"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import {
  useCreateServiceAccount,
  useDeleteServiceAccount,
  useRotateServiceAccountSecret,
  useServiceAccounts,
  useUpdateServiceAccount,
} from "@/hooks/use-service-accounts"
import type { ApiServiceAccount } from "@/lib/guardian/api-types"
import {
  SERVICE_ACCOUNT_SCOPE_CATALOG,
  type RealmScope,
  type ScopeMeta,
  type ServiceAccountScope,
} from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

const SA_NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/

const NEW_SA_STEPS: Step[] = [
  { id: "identity", label: "Identity" },
  { id: "capabilities", label: "Capabilities" },
  { id: "realms", label: "Realm scope" },
  { id: "review", label: "Review" },
]

const SCOPE_GROUPS: { key: ScopeMeta["group"]; heading: string }[] = [
  { key: "Realms & Accounts", heading: "Realms and accounts" },
  { key: "Nodes & Control", heading: "Nodes and control" },
  { key: "Observability & Audit", heading: "Observability and audit" },
  { key: "PKI", heading: "Certificate authorities and PKI" },
]

const REALM_SCOPE_LABEL: Record<RealmScope, string> = {
  all: "All realms",
  specific: "Specific sub-realms",
  "own-created": "Own created sub-realms",
}

function toBase64Utf8(value: string): string {
  if (typeof window === "undefined") return ""
  try {
    const bytes = new TextEncoder().encode(value)
    let binary = ""
    for (const b of bytes) binary += String.fromCharCode(b)
    return window.btoa(binary)
  } catch {
    return ""
  }
}

function parseExpiryDays(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const n = Number.parseInt(raw.trim(), 10)
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null
}

function ScopePicker({
  prefix,
  selected,
  realmScope,
  onToggle,
}: {
  prefix: string
  selected: ServiceAccountScope[]
  realmScope?: RealmScope
  onToggle: (scope: ServiceAccountScope) => void
}) {
  return (
    <div className="flex flex-col gap-4">
      {SCOPE_GROUPS.map(({ key, heading }) => {
        const items = SERVICE_ACCOUNT_SCOPE_CATALOG.filter((s) => s.group === key)
        return (
          <fieldset key={key} className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{heading}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((item) => {
                const checked = selected.includes(item.scope)
                const id = `${prefix}-${item.scope}`
                const needsAll = !!item.globalOnly && realmScope !== undefined && realmScope !== "all"
                return (
                  <label
                    key={item.scope}
                    htmlFor={id}
                    className="flex cursor-pointer items-start gap-2.5 border p-2.5 text-sm transition-colors hover:bg-muted/60 has-[:checked]:border-primary has-[:checked]:bg-muted/40"
                  >
                    <Checkbox
                      id={id}
                      checked={checked}
                      onCheckedChange={() => onToggle(item.scope)}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 font-medium">
                        <span>{item.label}</span>
                        <Badge variant="outline" className="font-mono text-xs">
                          {item.scope}
                        </Badge>
                        {item.globalOnly && (
                          <Badge variant="outline" className="text-xs text-muted-foreground">
                            All realms
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {item.detail}
                        {needsAll ? " Requires realm scope set to All realms." : ""}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}

export function NewServiceAccountDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "new-service-account"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className={stepsDialog}>{open && <NewServiceAccountForm />}</DialogContent>
    </Dialog>
  )
}

function NewServiceAccountForm() {
  const g = useConsole()
  const steps = useSteps(NEW_SA_STEPS.length)
  const create = useCreateServiceAccount()
  const subRealms = g.realms.filter((r) => r.depth > 0 && r.status !== "archived")
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [expiresInDays, setExpiresInDays] = React.useState("90")
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(["realms:read", "telemetry:read"])
  const [realmScope, setRealmScope] = React.useState<RealmScope>("all")
  const [realmIds, setRealmIds] = React.useState<string[]>([])
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  const cleanName = name.trim().toLowerCase()

  const toggleScope = (scope: ServiceAccountScope) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
    setProblem(null)
    setError("")
  }

  const toggleRealm = (id: string) => {
    setRealmIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    setProblem(null)
    setError("")
  }

  function identityProblem(): FieldProblem | null {
    if (!SA_NAME.test(cleanName)) {
      return {
        field: "sa-name",
        message: "Use 2–63 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit.",
      }
    }
    if (description.trim().length > 240) {
      return { field: "sa-desc", message: "Description must be 240 characters or fewer." }
    }
    if (parseExpiryDays(expiresInDays) === null) {
      return { field: "sa-expiry", message: "Enter a whole number of days between 1 and 365." }
    }
    return null
  }

  function capabilitiesProblem(): FieldProblem | null {
    if (scopes.length === 0) return { field: "sa-scopes", message: "Select at least one capability scope." }
    return null
  }

  function realmScopeProblem(): FieldProblem | null {
    if (realmScope === "specific" && realmIds.length === 0) {
      return { field: "sa-realms", message: "Select at least one sub-realm for specific scope." }
    }
    return null
  }

  async function submit() {
    const p0 = identityProblem()
    if (p0) {
      steps.go(0)
      return setProblem(p0)
    }
    const p1 = capabilitiesProblem()
    if (p1) {
      steps.go(1)
      return setProblem(p1)
    }
    const p2 = realmScopeProblem()
    if (p2) {
      steps.go(2)
      return setProblem(p2)
    }

    const days = parseExpiryDays(expiresInDays)!
    const asked = g.state.modal
    try {
      const { serviceAccount, clientSecret, mcpUrl } = await create.mutateAsync({
        name: cleanName,
        ...(description.trim() ? { description: description.trim() } : {}),
        scopes,
        realmScope,
        ...(realmScope === "specific" ? { realmIds } : {}),
        expiresInDays: days,
      })
      if (
        !g.replaceModalIf(asked, {
          kind: "service-account-secret",
          name: serviceAccount.name,
          clientId: serviceAccount.clientId,
          clientSecret,
          rotated: false,
          mcpUrl,
        })
      ) {
        g.flash(`${serviceAccount.name} created. Rotate its secret to obtain a new client secret.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title="Create service account"
      description="Provisions a Keycloak OIDC client_credentials account scoped for MCP and automation."
      steps={NEW_SA_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? identityProblem() : at === 1 ? capabilitiesProblem() : at === 2 ? realmScopeProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Create service account"
      pendingLabel="Creating…"
      pending={create.isPending}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <FieldGroup>
          <FormField
            id="sa-name"
            label="Name"
            hint="Lowercase slug (2–63 characters, letters, digits, dots, hyphens or underscores)."
            problem={problemOf(problem, "sa-name")}
          >
            {(aria) => (
              <Input
                {...aria}
                className="font-mono"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setProblem(null)
                  setError("")
                }}
                placeholder="soc-flow-analyst"
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          <FormField id="sa-desc" label="Description" optional problem={problemOf(problem, "sa-desc")}>
            {(aria) => (
              <Input
                {...aria}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value)
                  setProblem(null)
                  setError("")
                }}
                placeholder="What this agent or integration is authorised to do."
                autoComplete="off"
              />
            )}
          </FormField>
          <FormField
            id="sa-expiry"
            label="Expires in (days)"
            hint="Between 1 and 365 days. Can be extended later."
            problem={problemOf(problem, "sa-expiry")}
          >
            {(aria) => (
              <Input
                {...aria}
                inputMode="numeric"
                className="w-36 font-mono tabular-nums"
                value={expiresInDays}
                onChange={(e) => {
                  setExpiresInDays(e.target.value)
                  setProblem(null)
                  setError("")
                }}
                autoComplete="off"
              />
            )}
          </FormField>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <div className="flex flex-col gap-3">
          <ScopePicker prefix="sa-create" selected={scopes} onToggle={toggleScope} />
          {problem?.field === "sa-scopes" && <ProblemText>{problem.message}</ProblemText>}
        </div>
      )}

      {steps.at === 2 && (
        <div className="flex flex-col gap-4">
          <ChoiceList
            name="sa-realm-scope"
            legend="Realm boundary"
            value={realmScope}
            onChange={(v) => {
              setRealmScope(v as RealmScope)
              setProblem(null)
              setError("")
            }}
            choices={[
              {
                value: "all",
                title: "All realms",
                detail: "Can access the root realm, all existing sub-realms, and global endpoints allowed by its scopes.",
              },
              {
                value: "own-created",
                title: "Own created sub-realms",
                detail: "Can mint new sub-realms and operate only on sub-realms created by this service account.",
              },
              {
                value: "specific",
                title: "Specific sub-realms",
                detail: "Restricted strictly to the selected sub-realms below; returns 404 on any other realm.",
              },
            ]}
          />
          {realmScope === "specific" && (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">Allowed sub-realms</legend>
              {subRealms.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No active sub-realms exist yet. Choose &ldquo;Own created sub-realms&rdquo; or mint a sub-realm first.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {subRealms.map((r) => {
                    const id = `sa-realm-${r.id}`
                    return (
                      <label
                        key={r.id}
                        htmlFor={id}
                        className="flex cursor-pointer items-center gap-2.5 border p-2.5 text-sm hover:bg-muted/60"
                      >
                        <Checkbox id={id} checked={realmIds.includes(r.id)} onCheckedChange={() => toggleRealm(r.id)} />
                        <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">{r.cidr}</span>
                      </label>
                    )
                  })}
                </div>
              )}
              {problem?.field === "sa-realms" && <ProblemText>{problem.message}</ProblemText>}
            </fieldset>
          )}
        </div>
      )}

      {steps.at === 3 && (
        <StepsReview
          label="Service account summary"
          onEdit={(i) => {
            setError("")
            setProblem(null)
            steps.go(i)
          }}
          rows={[
            ["Name", cleanName, 0],
            ["Description", description.trim() || "—", 0],
            ["Expires in", `${expiresInDays.trim()} days`, 0],
            ["Capabilities", `${scopes.length} scope${scopes.length === 1 ? "" : "s"} (${scopes.join(", ")})`, 1],
            [
              "Realm scope",
              realmScope === "specific"
                ? `${REALM_SCOPE_LABEL[realmScope]} (${realmIds.map((id) => subRealms.find((r) => r.id === id)?.name ?? id).join(", ")})`
                : REALM_SCOPE_LABEL[realmScope],
              2,
            ],
          ]}
        >
          <p className="bg-muted px-3 py-2.5 text-xs/relaxed text-foreground/60">
            The client secret is shown once on the next screen. Tokens minted by Keycloak expire every 5 minutes and
            are re-checked against live scopes on every request.
          </p>
        </StepsReview>
      )}
    </StepsForm>
  )
}

type SecretOverlay = Extract<Overlay, { kind: "service-account-secret" }>

export function ServiceAccountSecretDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const [shown, forget] = useLatest(modal?.kind === "service-account-secret" ? modal : null)
  return (
    <Dialog
      open={modal?.kind === "service-account-secret"}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="grid max-h-[90svh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
        {shown && <ServiceAccountSecretContent shown={shown} />}
      </DialogContent>
    </Dialog>
  )
}

function ServiceAccountSecretContent({ shown }: { shown: SecretOverlay }) {
  const g = useConsole()
  const mcpUrl = shown.mcpUrl ?? `${g.deployment.apiUrl.replace(/\/+$/, "")}/mcp`
  const [copiedSnippet, setCopiedSnippet] = React.useState(false)
  const basic = toBase64Utf8(`${shown.clientId}:${shown.clientSecret}`)
  const snippet = JSON.stringify(
    {
      mcpServers: {
        guardian: {
          url: mcpUrl,
          headers: {
            Authorization: `Basic ${basic}`,
          },
        },
      },
    },
    null,
    2
  )

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(snippet)
      setCopiedSnippet(true)
    } catch {
      g.flash("Clipboard access was denied. Copy the configuration manually.")
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{shown.rotated ? `Secret rotated for ${shown.name}` : `Service account ${shown.name} created`}</DialogTitle>
        <DialogDescription>
          Connect an MCP client to <span className="font-mono">{mcpUrl}</span> using these credentials or a Keycloak
          <span className="font-mono"> client_credentials</span> Bearer JWT.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
        <FactList
          facts={[
            { k: "Client ID", v: <span className="font-mono select-all">{shown.clientId}</span> },
            { k: "MCP endpoint", v: <span className="font-mono select-all">{mcpUrl}</span> },
          ]}
        />
        <ShownOnce secret={{ label: "Client secret", value: shown.clientSecret }}>
          {shown.rotated
            ? "The previous client secret is immediately invalid."
            : "Store this client secret in your agent or integration secret manager."}
        </ShownOnce>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">MCP client configuration</span>
            <Button type="button" variant="outline" size="sm" onClick={copySnippet}>
              {copiedSnippet ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
              {copiedSnippet ? "Copied" : "Copy JSON"}
            </Button>
          </div>
          <pre
            data-sensitive
            className="max-h-48 overflow-auto bg-muted p-3 font-mono text-xs leading-relaxed select-all"
          >
            {snippet}
          </pre>
        </div>
      </div>
      <DialogFooter>
        <DialogClose render={<Button />}>Done</DialogClose>
      </DialogFooter>
    </>
  )
}

export function EditServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "edit-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const found = list.data?.serviceAccounts.find((s) => s.id === saId) ?? null
  const [target, forget] = useLatest(found)
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="grid max-h-[90svh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        {target && <EditServiceAccountForm key={target.id} target={target} />}
      </DialogContent>
    </Dialog>
  )
}

function EditServiceAccountForm({ target }: { target: ApiServiceAccount }) {
  const g = useConsole()
  const update = useUpdateServiceAccount()
  const subRealms = g.allRealms.filter(
    (r) => r.depth > 0 && (r.status !== "archived" || target.realmIds.includes(r.id)),
  )
  const [description, setDescription] = React.useState(target.description)
  const [expiresInDays, setExpiresInDays] = React.useState("")
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(target.scopes)
  const [realmScope, setRealmScope] = React.useState<RealmScope>(target.realmScope)
  const [realmIds, setRealmIds] = React.useState<string[]>(target.realmIds)
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  const toggleScope = (scope: ServiceAccountScope) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
    setProblem(null)
    setError("")
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (description.trim().length > 240) {
      return setProblem({ field: "sa-edit-desc", message: "Description must be 240 characters or fewer." })
    }
    let parsedDays: number | undefined
    if (expiresInDays.trim()) {
      const n = parseExpiryDays(expiresInDays)
      if (n === null) {
        return setProblem({ field: "sa-edit-expiry", message: "Enter a whole number of days between 1 and 365." })
      }
      parsedDays = n
    }
    if (scopes.length === 0) return setError("Select at least one capability scope.")
    if (realmScope === "specific" && realmIds.length === 0) return setError("Select at least one sub-realm.")

    const asked = g.state.modal
    try {
      await update.mutateAsync({
        id: target.id,
        description: description.trim(),
        scopes,
        realmScope,
        ...(realmScope === "specific" ? { realmIds } : { realmIds: [] }),
        ...(parsedDays !== undefined ? { expiresInDays: parsedDays } : {}),
      })
      g.closeModalIf(asked)
      g.flash(`Updated ${target.name}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void save(e)} className="contents">
      <DialogHeader>
        <DialogTitle>Edit {target.name}</DialogTitle>
        <DialogDescription>
          Changes apply immediately on the next request (<span className="font-mono">{target.clientId}</span>). Service
          account names are immutable.
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
        <FieldGroup>
          <FormField id="sa-edit-desc" label="Description" optional problem={problemOf(problem, "sa-edit-desc")}>
            {(aria) => (
              <Input
                {...aria}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value)
                  setProblem(null)
                  setError("")
                }}
              />
            )}
          </FormField>
          <FormField
            id="sa-edit-expiry"
            label="Reset expiry (days from now)"
            optional
            hint="Leave blank to keep the current expiry date."
            problem={problemOf(problem, "sa-edit-expiry")}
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
        </FieldGroup>
        <ScopePicker prefix="sa-edit" selected={scopes} realmScope={realmScope} onToggle={toggleScope} />
        <ChoiceList
          name="sa-edit-realm-scope"
          legend="Realm boundary"
          value={realmScope}
          onChange={(v) => {
            setRealmScope(v as RealmScope)
            setError("")
          }}
          choices={[
            { value: "all", title: "All realms", detail: "Accesses all realms and global endpoints permitted by scopes." },
            { value: "own-created", title: "Own created sub-realms", detail: "Restricted to sub-realms minted by this service account." },
            { value: "specific", title: "Specific sub-realms", detail: "Restricted strictly to the selected sub-realms." },
          ]}
        />
        {realmScope === "specific" && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Allowed sub-realms</legend>
            {subRealms.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active sub-realms exist yet.</p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {subRealms.map((r) => {
                  const id = `sa-edit-realm-${r.id}`
                  return (
                    <label key={r.id} htmlFor={id} className="flex cursor-pointer items-center gap-2 border p-2 text-sm">
                      <Checkbox
                        id={id}
                        checked={realmIds.includes(r.id)}
                        onCheckedChange={() => {
                          setRealmIds((prev) => (prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]))
                          setError("")
                        }}
                      />
                      <span className="truncate font-medium">
                        {r.name}
                        {r.status === "archived" && (
                          <span className="ml-1 font-normal text-muted-foreground">(archived)</span>
                        )}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
          </fieldset>
        )}
        {error && <ProblemText>{error}</ProblemText>}
      </div>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={update.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {update.isPending ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function ToggleServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "toggle-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const found = list.data?.serviceAccounts.find((s) => s.id === saId) ?? null
  const [target, forget] = useLatest(found)
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent>{target && <ToggleServiceAccountForm key={target.id} target={target} />}</DialogContent>
    </Dialog>
  )
}

function ToggleServiceAccountForm({ target }: { target: ApiServiceAccount }) {
  const g = useConsole()
  const update = useUpdateServiceAccount()
  const [error, setError] = React.useState("")
  const disabling = target.enabled

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      await update.mutateAsync({ id: target.id, enabled: !disabling })
      g.closeModalIf(asked)
      g.flash(`${target.name} ${disabling ? "disabled" : "enabled"}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{disabling ? `Disable ${target.name}?` : `Enable ${target.name}?`}</DialogTitle>
        <DialogDescription>
          {disabling
            ? `Suspends ${target.clientId} in Keycloak and rejects active tokens immediately.`
            : `Re-enables ${target.clientId} so it can authenticate to /mcp again.`}
        </DialogDescription>
      </DialogHeader>
      {disabling && (
        <ConsequenceList
          items={[
            { key: "now", when: "Now", what: "Active tokens and new token exchanges are rejected immediately." },
            { key: "kept", when: "Kept", what: "Scopes, realm limits, and the client secret remain intact." },
            { key: "undo", when: "Undo", what: "Enable this service account again at any time." },
          ]}
        />
      )}
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant={disabling ? "destructive" : "default"}
          disabled={update.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {update.isPending ? (disabling ? "Disabling…" : "Enabling…") : disabling ? "Disable" : "Enable"}
        </Button>
      </DialogFooter>
    </>
  )
}

export function RotateServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "rotate-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const found = list.data?.serviceAccounts.find((s) => s.id === saId) ?? null
  const [target, forget] = useLatest(found)
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent>
        {target && <RotateServiceAccountForm key={target.id} target={target} mcpUrl={list.data?.mcpUrl} />}
      </DialogContent>
    </Dialog>
  )
}

function RotateServiceAccountForm({ target, mcpUrl }: { target: ApiServiceAccount; mcpUrl?: string }) {
  const g = useConsole()
  const rotate = useRotateServiceAccountSecret()
  const [error, setError] = React.useState("")

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      const rotated = await rotate.mutateAsync(target.id)
      if (
        !g.replaceModalIf(asked, {
          kind: "service-account-secret",
          name: target.name,
          clientId: rotated.clientId,
          clientSecret: rotated.clientSecret,
          rotated: true,
          mcpUrl,
        })
      ) {
        g.flash(`Rotated secret for ${target.name}.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Rotate client secret?</DialogTitle>
        <DialogDescription>
          Generates a new client secret for <span className="font-mono text-foreground">{target.name}</span> (
          <span className="font-mono">{target.clientId}</span>).
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: "The existing client secret and previously minted tokens are invalidated immediately." },
          { key: "next", when: "Next", what: "A new secret is shown once; update every agent using this account." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={rotate.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {rotate.isPending ? "Rotating…" : "Rotate secret"}
        </Button>
      </DialogFooter>
    </>
  )
}

export function DeleteServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "delete-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const found = list.data?.serviceAccounts.find((s) => s.id === saId) ?? null
  const [target, forget] = useLatest(found)
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent>{target && <DeleteServiceAccountForm key={target.id} target={target} />}</DialogContent>
    </Dialog>
  )
}

function DeleteServiceAccountForm({ target }: { target: ApiServiceAccount }) {
  const g = useConsole()
  const del = useDeleteServiceAccount()
  const [error, setError] = React.useState("")

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      await del.mutateAsync(target.id)
      g.closeModalIf(asked)
      g.flash(`Revoked service account ${target.name}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Revoke {target.name}?</DialogTitle>
        <DialogDescription>
          Deletes <span className="font-mono">{target.clientId}</span> from Keycloak and permanently revokes all access.
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: "The Keycloak OIDC client is deleted and active tokens are rejected immediately." },
          { key: "kept", when: "Retained", what: "Sub-realms, nodes, and audit events previously created by this account remain." },
          { key: "undo", when: "Permanent", what: "Revoked service accounts cannot be re-enabled; create a new one if needed." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={del.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {del.isPending ? "Revoking…" : "Revoke service account"}
        </Button>
      </DialogFooter>
    </>
  )
}
