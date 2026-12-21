"use client"

import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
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
import { Spinner } from "@/components/ui/spinner"
import { ChoiceList } from "@/components/console/choice-list"
import { ConsequenceList } from "@/components/console/consequence-list"
import { CopyButton } from "@/components/console/copy-button"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { PermissionCataloguePicker } from "@/components/console/permission-catalogue-picker"
import { FactList } from "@/components/console/primitives"
import { ShownOnce } from "@/components/console/shown-once"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { SubRealmMultiSelect, type SubRealmOption } from "@/components/console/sub-realm-multi-select"
import { useAgentAccount, useChangeAgentAccount, useRevokeAgentAccount } from "@/hooks/use-agent"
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
import type { Tone } from "@/lib/guardian/tone"
import {
  heldCatalogue,
  SERVICE_ACCOUNT_RESOURCE_CATALOGUE,
  SLUG_ID,
  summarizeCapabilities,
  type RealmScope,
  type ServiceAccountScope,
} from "@/lib/guardian/types"
import type { Overlay } from "@/stores/ui"

const NEW_SA_STEPS: Step[] = [
  { id: "identity", label: "Identity" },
  { id: "capabilities", label: "Privileges" },
  { id: "realms", label: "Realm scope" },
  { id: "review", label: "Review" },
]

export const REALM_SCOPE_LABEL: Record<RealmScope, string> = {
  all: "All realms",
  specific: "Specific sub-realms",
  "own-created": "Own created sub-realms",
  "owned-nodes": "Its owner's own nodes",
}

export function serviceAccountStatus(sa: ApiServiceAccount): { label: string; tone: Tone; active: boolean } {
  if (sa.revoked) return { label: "Revoked", tone: "muted", active: false }
  if (!sa.enabled) return { label: "Disabled", tone: "muted", active: false }
  if (sa.expired) return { label: "Expired", tone: "warn", active: false }
  return { label: "Active", tone: "ok", active: true }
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

export function parseExpiryDays(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const n = Number.parseInt(raw.trim(), 10)
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null
}

export function NewServiceAccountDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "new-service-account"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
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
  const list = useServiceAccounts(g.can.manage)
  // A manager gives only what they hold, and only realms they operate; a manager of some realms, only those.
  const catalogue = g.can.readsEveryone
    ? (list.data?.catalogue ?? SERVICE_ACCOUNT_RESOURCE_CATALOGUE)
    : heldCatalogue(list.data?.availableScopes ?? [], [])
  const { realms, isAdmin, canOperateRealm, scopedManager } = g
  const subRealms: SubRealmOption[] = React.useMemo(
    () =>
      realms
        .filter((r) => r.depth > 0 && r.status !== "archived" && (isAdmin || canOperateRealm(r.id)))
        .map((r) => ({ id: r.id, name: r.name, cidr: r.cidr })),
    [realms, isAdmin, canOperateRealm]
  )
  const [name, setName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [expiresInDays, setExpiresInDays] = React.useState("90")
  const [scopes, setScopes] = React.useState<ServiceAccountScope[]>(["realms:read", "telemetry:read"])
  const [realmScope, setRealmScope] = React.useState<RealmScope>(scopedManager ? "specific" : "all")
  const [realmIds, setRealmIds] = React.useState<string[]>([])
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  const cleanName = name.trim().toLowerCase()
  const capSummary = summarizeCapabilities(scopes, catalogue)

  function identityProblem(): FieldProblem | null {
    if (!SLUG_ID.test(cleanName)) {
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
    if (scopes.length === 0) return { field: "sa-scopes", message: "Select at least one resource privilege." }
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
      scrollBody={steps.at !== 1}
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
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <PermissionCataloguePicker
            catalogue={catalogue}
            selected={scopes}
            realmScope={realmScope}
            fillHeight
            onChange={(next) => {
              setScopes(next)
              setProblem(null)
              setError("")
            }}
          />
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
                detail: "Can access the root realm, all existing sub-realms, and global endpoints allowed by its privileges.",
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
            ].filter((c) => !scopedManager || c.value === "specific")}
          />
          {realmScope === "specific" && (
            <div className="flex flex-col gap-2">
              <SubRealmMultiSelect
                id="sa-realms"
                options={subRealms}
                selectedIds={realmIds}
                onChange={(next) => {
                  setRealmIds(next)
                  setProblem(null)
                  setError("")
                }}
              />
              {problem?.field === "sa-realms" && <ProblemText>{problem.message}</ProblemText>}
            </div>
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
            [
              "Privileges",
              capSummary.items.map((x) => `${x.label} (${x.mode})`).join(", "),
              1,
            ],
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
            are re-checked against live policy on every request.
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

/**
 * guardian's MCP endpoint: the API's, at `/mcp`. The service-account routes
 * answer it too (`mcpUrl`), and a dialog given one shows that; a role that
 * reads no service account (the agent's owner) has this alone.
 */
export const useMcpUrl = () => {
  const g = useConsole()
  return `${g.deployment.apiUrl.replace(/\/+$/, "")}/mcp`
}

function ServiceAccountSecretContent({ shown }: { shown: SecretOverlay }) {
  const g = useConsole()
  const derived = useMcpUrl()
  const mcpUrl = shown.mcpUrl ?? derived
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
            {
              k: "Client ID",
              v: (
                <span className="inline-flex items-center gap-1 font-mono">
                  <span className="select-all">{shown.clientId}</span>
                  <CopyButton value={shown.clientId} label="Copy client ID" />
                </span>
              ),
            },
            {
              k: "MCP endpoint",
              v: (
                <span className="inline-flex items-center gap-1 font-mono">
                  <span className="break-all select-all">{mcpUrl}</span>
                  <CopyButton value={mcpUrl} label="Copy MCP endpoint" />
                </span>
              ),
            },
          ]}
        />
        <ShownOnce secret={{ label: "Client secret", value: shown.clientSecret }}>
          {shown.rotated
            ? "The previous client secret is immediately invalid."
            : "Store this client secret in your agent or integration secret manager."}
        </ShownOnce>
        {shown.next && <p className="text-sm">{shown.next}</p>}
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

export function ToggleServiceAccountDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const saId = modal?.kind === "toggle-service-account" ? modal.serviceAccountId : null
  const own = modal?.kind === "toggle-service-account" && !!modal.own
  const [target, forget] = useLatest(useTarget(saId, own))
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="sm:max-w-md">
        {target && <ToggleServiceAccountForm key={target.id} target={target} own={own} />}
      </DialogContent>
    </Dialog>
  )
}

/** The account a dialog acts on: from Service accounts' list, or the person's own agent's. */
function useTarget(saId: string | null, own: boolean): ApiServiceAccount | null {
  const list = useServiceAccounts(!!saId && !own)
  const mine = useAgentAccount(!!saId && own)
  if (!saId) return null
  if (own) return mine.data?.account?.id === saId ? mine.data.account : null
  return list.data?.serviceAccounts.find((s) => s.id === saId) ?? null
}

function ToggleServiceAccountForm({ target, own }: { target: ApiServiceAccount; own: boolean }) {
  const g = useConsole()
  const update = useUpdateServiceAccount()
  const change = useChangeAgentAccount()
  const pending = own ? change.isPending : update.isPending
  const [error, setError] = React.useState("")
  const disabling = target.enabled

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      if (own) await change.mutateAsync({ enabled: !disabling })
      else await update.mutateAsync({ id: target.id, enabled: !disabling })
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
            { key: "kept", when: "Kept", what: "Privileges, realm limits, and the client secret remain intact." },
            {
              key: "undo",
              when: "Undo",
              what: "Enable this service account again at any time.",
            },
          ]}
        />
      )}
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant={disabling ? "destructive" : "default"}
          disabled={pending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {pending && <Spinner data-icon="inline-start" />}
          {pending ? (disabling ? "Disabling…" : "Enabling…") : disabling ? "Disable" : "Enable"}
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
      <DialogContent className="sm:max-w-md">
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
          {rotate.isPending && <Spinner data-icon="inline-start" />}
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
  const own = modal?.kind === "delete-service-account" && !!modal.own
  const [target, forget] = useLatest(useTarget(saId, own))
  return (
    <Dialog
      open={!!saId}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="sm:max-w-md">
        {target && <DeleteServiceAccountForm key={target.id} target={target} own={own} />}
      </DialogContent>
    </Dialog>
  )
}

function DeleteServiceAccountForm({ target, own }: { target: ApiServiceAccount; own: boolean }) {
  const g = useConsole()
  const del = useDeleteServiceAccount()
  const revoke = useRevokeAgentAccount()
  const pending = own ? revoke.isPending : del.isPending
  const [error, setError] = React.useState("")

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      if (own) await revoke.mutateAsync()
      else await del.mutateAsync(target.id)
      if (g.closeModalIf(asked) && g.state.serviceAccount === target.id) g.closeServiceAccount()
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
          disabled={pending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {pending && <Spinner data-icon="inline-start" />}
          {pending ? "Revoking…" : "Revoke service account"}
        </Button>
      </DialogFooter>
    </>
  )
}
