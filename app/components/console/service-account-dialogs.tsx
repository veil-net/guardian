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
import {
  SERVICE_ACCOUNT_SCOPE_CATALOG,
  type RealmScope,
  type ScopeMeta,
  type ServiceAccountScope,
} from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

const NEW_SA_STEPS: Step[] = [
  { id: "identity", label: "Identity" },
  { id: "capabilities", label: "Capabilities" },
  { id: "realms", label: "Realm scope" },
  { id: "review", label: "Review" },
]

const SCOPE_GROUPS: ScopeMeta["group"][] = [
  "Realms & Accounts",
  "Nodes & Control",
  "Observability & Audit",
  "PKI",
]

const REALM_SCOPE_LABEL: Record<RealmScope, string> = {
  all: "All realms",
  specific: "Specific sub-realms",
  "own-created": "Own created sub-realms",
}

function ScopePicker({
  selected,
  onToggle,
}: {
  selected: ServiceAccountScope[]
  onToggle: (scope: ServiceAccountScope) => void
}) {
  return (
    <div className="flex flex-col gap-4">
      {SCOPE_GROUPS.map((group) => {
        const items = SERVICE_ACCOUNT_SCOPE_CATALOG.filter((s) => s.group === group)
        return (
          <fieldset key={group} className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{group}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((item) => {
                const checked = selected.includes(item.scope)
                const id = `sa-scope-${item.scope}`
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
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {item.scope}
                        </Badge>
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{item.detail}</span>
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
  return (
    <Dialog open={g.state.modal?.kind === "new-service-account"} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className={stepsDialog}>
        <NewServiceAccountForm />
      </DialogContent>
    </Dialog>
  )
}

function NewServiceAccountForm() {
  const g = useConsole()
  const steps = useSteps(NEW_SA_STEPS.length)
  const create = useCreateServiceAccount()
  const subRealms = g.realms.filter((r) => r.depth > 0)
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(["realms:read", "telemetry:read"])
  const [realmScope, setRealmScope] = React.useState<RealmScope>("all")
  const [realmIds, setRealmIds] = React.useState<string[]>([])
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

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
    const trimmed = name.trim()
    if (!trimmed) return { field: "sa-name", message: "Enter a name for the service account." }
    if (trimmed.length > 64) return { field: "sa-name", message: "Name must be 64 characters or fewer." }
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

    const asked = g.state.modal
    try {
      const { serviceAccount, clientSecret } = await create.mutateAsync({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        scopes,
        realmScope,
        ...(realmScope === "specific" ? { realmIds } : {}),
      })
      if (
        !g.replaceModalIf(asked, {
          kind: "service-account-secret",
          name: serviceAccount.name,
          clientId: serviceAccount.clientId,
          clientSecret,
          rotated: false,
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
          <FormField id="sa-name" label="Name" hint="Human-readable label shown in audit logs and the console." problem={problemOf(problem, "sa-name")}>
            {(aria) => (
              <Input
                {...aria}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setProblem(null)
                  setError("")
                }}
                placeholder="SOC Flow Analyst"
                autoComplete="off"
                autoFocus
              />
            )}
          </FormField>
          <FormField id="sa-desc" label="Description" optional>
            {(aria) => (
              <Input
                {...aria}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What this agent or integration is authorised to do."
                autoComplete="off"
              />
            )}
          </FormField>
        </FieldGroup>
      )}

      {steps.at === 1 && (
        <div className="flex flex-col gap-3">
          <ScopePicker selected={scopes} onToggle={toggleScope} />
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
                <p className="text-sm text-muted-foreground">No active sub-realms exist yet. Choose &ldquo;Own created sub-realms&rdquo; or mint a sub-realm first.</p>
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
            ["Name", name.trim(), 0],
            ["Description", description.trim() || "—", 0],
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
      <DialogContent className="sm:max-w-xl">
        {shown && <ServiceAccountSecretContent shown={shown} />}
      </DialogContent>
    </Dialog>
  )
}

function ServiceAccountSecretContent({ shown }: { shown: SecretOverlay }) {
  const g = useConsole()
  const mcpUrl = `${g.deployment.appUrl.replace(/\/+$/, "")}/mcp`
  const [copiedSnippet, setCopiedSnippet] = React.useState(false)
  const basic = typeof window !== "undefined" ? window.btoa(`${shown.clientId}:${shown.clientSecret}`) : ""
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
      <div className="flex flex-col gap-4">
        <FactList
          facts={[
            { k: "Client ID", v: <span className="font-mono select-all">{shown.clientId}</span> },
            { k: "MCP Endpoint", v: <span className="font-mono select-all">{mcpUrl}</span> },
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
  const target = list.data?.find((s) => s.id === saId) ?? null
  return (
    <Dialog open={!!saId} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        {target && <EditServiceAccountForm key={target.id} target={target} />}
      </DialogContent>
    </Dialog>
  )
}

function EditServiceAccountForm({
  target,
}: {
  target: NonNullable<ReturnType<typeof useServiceAccounts>["data"]>[number]
}) {
  const g = useConsole()
  const update = useUpdateServiceAccount()
  const subRealms = g.realms.filter((r) => r.depth > 0)
  const [name, setName] = React.useState(target.name)
  const [description, setDescription] = React.useState(target.description)
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(target.scopes)
  const [realmScope, setRealmScope] = React.useState<RealmScope>(target.realmScope)
  const [realmIds, setRealmIds] = React.useState<string[]>(target.realmIds)
  const [error, setError] = React.useState("")

  const toggleScope = (scope: ServiceAccountScope) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]))
    setError("")
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return setError("Name is required.")
    if (scopes.length === 0) return setError("Select at least one capability scope.")
    if (realmScope === "specific" && realmIds.length === 0) return setError("Select at least one sub-realm.")
    try {
      await update.mutateAsync({
        id: target.id,
        name: name.trim(),
        description: description.trim(),
        scopes,
        realmScope,
        ...(realmScope === "specific" ? { realmIds } : { realmIds: [] }),
      })
      g.closeModal()
      g.flash(`Updated ${name.trim()}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void save(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Edit {target.name}</DialogTitle>
        <DialogDescription>
          Changes apply immediately on the service account&apos;s next request (<span className="font-mono">{target.clientId}</span>).
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <FormField id="sa-edit-name" label="Name">
          {(aria) => <Input {...aria} value={name} onChange={(e) => setName(e.target.value)} />}
        </FormField>
        <FormField id="sa-edit-desc" label="Description" optional>
          {(aria) => <Input {...aria} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </FormField>
      </FieldGroup>
      <ScopePicker selected={scopes} onToggle={toggleScope} />
      <ChoiceList
        name="sa-edit-realm-scope"
        legend="Realm boundary"
        value={realmScope}
        onChange={(v) => setRealmScope(v as RealmScope)}
        choices={[
          { value: "all", title: "All realms", detail: "Accesses all realms and global endpoints permitted by scopes." },
          { value: "own-created", title: "Own created sub-realms", detail: "Restricted to sub-realms minted by this service account." },
          { value: "specific", title: "Specific sub-realms", detail: "Restricted strictly to the selected sub-realms." },
        ]}
      />
      {realmScope === "specific" && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {subRealms.map((r) => (
            <label key={r.id} className="flex cursor-pointer items-center gap-2 border p-2 text-sm">
              <Checkbox
                checked={realmIds.includes(r.id)}
                onCheckedChange={() =>
                  setRealmIds((prev) => (prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]))
                }
              />
              <span className="truncate font-medium">{r.name}</span>
            </label>
          ))}
        </div>
      )}
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={update.isPending}>
          {update.isPending ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function RotateServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "rotate-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const target = list.data?.find((s) => s.id === saId) ?? null
  const rotate = useRotateServiceAccountSecret()
  const [error, setError] = React.useState("")

  async function confirm() {
    if (!target) return
    const asked = g.state.modal
    try {
      const { serviceAccount, clientSecret } = await rotate.mutateAsync(target.id)
      if (
        !g.replaceModalIf(asked, {
          kind: "service-account-secret",
          name: serviceAccount.name,
          clientId: serviceAccount.clientId,
          clientSecret,
          rotated: true,
        })
      ) {
        g.flash(`Rotated secret for ${serviceAccount.name}.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={!!saId} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rotate client secret?</DialogTitle>
          <DialogDescription>
            Generates a new client secret for <span className="font-medium text-foreground">{target?.name}</span> (
            <span className="font-mono">{target?.clientId}</span>).
          </DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={[
            { key: "now", when: "Now", what: "The existing client secret is invalidated in Keycloak immediately." },
            { key: "next", when: "Next", what: "A new secret is shown once; update every agent using this account." },
          ]}
        />
        {error && <ProblemText>{error}</ProblemText>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button variant="destructive" disabled={rotate.isPending} onClick={() => void confirm()}>
            {rotate.isPending ? "Rotating…" : "Rotate secret"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "delete-service-account" ? modal.serviceAccountId : null
  const list = useServiceAccounts(!!saId)
  const target = list.data?.find((s) => s.id === saId) ?? null
  const del = useDeleteServiceAccount()
  const [error, setError] = React.useState("")

  async function confirm() {
    if (!target) return
    try {
      await del.mutateAsync(target.id)
      g.closeModal()
      g.flash(`Deleted service account ${target.name}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={!!saId} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {target?.name}?</DialogTitle>
          <DialogDescription>
            Removes <span className="font-mono">{target?.clientId}</span> from Keycloak and revokes all access.
          </DialogDescription>
        </DialogHeader>
        <ConsequenceList
          items={[
            { key: "now", when: "Now", what: "The Keycloak OIDC client is deleted and active tokens are rejected immediately." },
            { key: "kept", when: "Retained", what: "Sub-realms, nodes, and audit events previously created by this account remain." },
          ]}
        />
        {error && <ProblemText>{error}</ProblemText>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button variant="destructive" disabled={del.isPending} onClick={() => void confirm()}>
            {del.isPending ? "Deleting…" : "Delete service account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
