"use client"

import * as React from "react"
import { PlusIcon, Trash2Icon, UsersIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { Loading, PanelHeader } from "@/components/console/primitives"
import { ShownOnce } from "@/components/console/shown-once"
import { ReadError } from "@/components/console/states"
import { useConsole, type RealmView } from "@/hooks/use-console"
import {
  useProvisionScopedAccount,
  useRealmMembers,
  useRemoveRealmMember,
  useUpdateRealmMember,
} from "@/hooks/use-realm-members"
import type { ApiRealmMember } from "@/lib/guardian/api-types"
import { fdate } from "@/lib/guardian/format"
import { toneBadge } from "@/lib/guardian/tone"

const USERNAME = /^[a-z0-9][a-z0-9._-]{1,62}$/

/**
 * Sub-realm membership panel (`depth > 0` only): lists `guardian-realm-member`
 * accounts scoped to this sub-realm (`viewer` or `operator`), lets admins
 * provision a new standalone scoped account (with TOTP + password reset at
 * first sign-in), adjust access, or remove membership.
 */
export function RealmMembersPanel({ r }: { r: RealmView }) {
  const g = useConsole()
  const members = useRealmMembers(r.id, !r.isRoot && g.can.audit)
  const update = useUpdateRealmMember(r.id)
  const remove = useRemoveRealmMember(r.id)
  const brokered = g.deployment.identityMode === "brokered"
  const [provisionOpen, setProvisionOpen] = React.useState(false)
  const [removing, setRemoving] = React.useState<ApiRealmMember | null>(null)
  const [provisioned, setProvisioned] = React.useState<{ username: string; password: string } | null>(null)

  const list = members.data ?? []

  async function changeAccess(member: ApiRealmMember, access: "viewer" | "operator") {
    try {
      await update.mutateAsync({ subject: member.subject, access })
      g.flash(`${member.username} is now ${access === "operator" ? "an operator" : "a viewer"} in ${r.name}.`)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  async function confirmRemove() {
    if (!removing) return
    try {
      await remove.mutateAsync(removing.subject)
      g.flash(`Removed ${removing.username} from ${r.name}.`)
      setRemoving(null)
    } catch (err) {
      g.flash(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <Card className="gap-0 py-0">
        <PanelHeader
          title={
            <span className="flex items-center gap-1.5">
              Members
              <InfoTip label="About sub-realm members">
                Scoped user accounts (`guardian-realm-member`) see only their assigned sub-realms and cannot view other
                realms, global settings, or audit logs.
              </InfoTip>
            </span>
          }
          meta={`${list.length} scoped ${list.length === 1 ? "account" : "accounts"}`}
          action={
            g.can.realm && !brokered ? (
              <Button variant="outline" size="sm" onClick={() => setProvisionOpen(true)}>
                <PlusIcon data-icon="inline-start" />
                Provision account
              </Button>
            ) : undefined
          }
        />

        <div className="p-4">
          {members.isPending ? (
            <Loading label="Loading members…" />
          ) : members.isError ? (
            <ReadError title="Could not load sub-realm members" error={members.error} retry={members} />
          ) : list.length === 0 ? (
            <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
              <UsersIcon className="size-4 shrink-0" />
              <span>No scoped accounts assigned to this sub-realm.</span>
            </div>
          ) : (
            <ul aria-label={`Members of ${r.name}`} className="divide-y">
              {list.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm font-medium">{m.username}</div>
                    <div className="text-xs text-muted-foreground">
                      Added {fdate(m.addedAt)} by {m.addedBy}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {g.can.realm ? (
                      <NativeSelect
                        size="sm"
                        aria-label={`Access for ${m.username}`}
                        value={m.access}
                        disabled={update.isPending}
                        onChange={(e) => void changeAccess(m, e.target.value as "viewer" | "operator")}
                      >
                        <NativeSelectOption value="operator">Operator</NativeSelectOption>
                        <NativeSelectOption value="viewer">Viewer</NativeSelectOption>
                      </NativeSelect>
                    ) : (
                      <Badge variant="outline" className={cn(m.access === "operator" ? toneBadge.ok : toneBadge.muted)}>
                        {m.access === "operator" ? "Operator" : "Viewer"}
                      </Badge>
                    )}
                    {g.can.realm && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove ${m.username}`}
                        onClick={() => setRemoving(m)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <ProvisionScopedAccountDialog
        realm={r}
        open={provisionOpen}
        onOpenChange={setProvisionOpen}
        onProvisioned={(res) => {
          setProvisionOpen(false)
          setProvisioned(res)
        }}
      />

      <Dialog open={!!provisioned} onOpenChange={(o) => !o && setProvisioned(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Scoped account created</DialogTitle>
            <DialogDescription>
              <span className="font-mono">{provisioned?.username}</span> is restricted strictly to{" "}
              <span className="font-medium text-foreground">{r.name}</span>.
            </DialogDescription>
          </DialogHeader>
          {provisioned && (
            <ShownOnce secret={{ label: "Temporary password", value: provisioned.password }}>
              At first sign-in, <span className="font-mono">{provisioned.username}</span> must choose a new password
              and set up a one-time code (TOTP).
            </ShownOnce>
          )}
          <DialogFooter>
            <DialogClose render={<Button />}>Done</DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.username} from {r.name}?</DialogTitle>
            <DialogDescription>Revokes this account&apos;s access to the sub-realm immediately.</DialogDescription>
          </DialogHeader>
          <ConsequenceList
            items={[
              { key: "now", when: "Now", what: `${removing?.username} will no longer see ${r.name} or its nodes.` },
              { key: "acct", when: "Account", what: "The Keycloak user account itself remains until deleted separately." },
            ]}
          />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => void confirmRemove()}>
              {remove.isPending ? "Removing…" : "Remove member"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ProvisionScopedAccountDialog({
  realm,
  open,
  onOpenChange,
  onProvisioned,
}: {
  realm: RealmView
  open: boolean
  onOpenChange: (open: boolean) => void
  onProvisioned: (res: { username: string; password: string }) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && <ProvisionScopedAccountForm realm={realm} onProvisioned={onProvisioned} />}
      </DialogContent>
    </Dialog>
  )
}

function ProvisionScopedAccountForm({
  realm,
  onProvisioned,
}: {
  realm: RealmView
  onProvisioned: (res: { username: string; password: string }) => void
}) {
  const provision = useProvisionScopedAccount(realm.id)
  const [username, setUsername] = React.useState("")
  const [firstName, setFirstName] = React.useState("")
  const [lastName, setLastName] = React.useState("")
  const [email, setEmail] = React.useState("")
  const [access, setAccess] = React.useState<"viewer" | "operator">("operator")
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const u = username.trim().toLowerCase()
    if (!USERNAME.test(u) || u.startsWith("service-account-")) {
      return setProblem({
        field: "rm-username",
        message: "Use 2–63 lowercase letters, digits, dots, hyphens or underscores.",
      })
    }
    if (!firstName.trim()) return setProblem({ field: "rm-first", message: "First name is required." })
    if (!lastName.trim()) return setProblem({ field: "rm-last", message: "Last name is required." })
    try {
      const res = await provision.mutateAsync({
        username: u,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        access,
      })
      onProvisioned({ username: res.member.username, password: res.temporaryPassword })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Provision scoped account</DialogTitle>
        <DialogDescription>
          Creates a standalone <span className="font-mono">guardian-realm-member</span> user locked to{" "}
          <span className="font-medium text-foreground">{realm.name}</span>.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <FormField id="rm-username" label="Username" problem={problemOf(problem, "rm-username")}>
          {(aria) => (
            <Input
              {...aria}
              className="font-mono"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value)
                setProblem(null)
              }}
              placeholder="t.chen"
              autoComplete="off"
              autoFocus
            />
          )}
        </FormField>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField id="rm-first" label="First name" problem={problemOf(problem, "rm-first")}>
            {(aria) => <Input {...aria} value={firstName} onChange={(e) => setFirstName(e.target.value)} />}
          </FormField>
          <FormField id="rm-last" label="Last name" problem={problemOf(problem, "rm-last")}>
            {(aria) => <Input {...aria} value={lastName} onChange={(e) => setLastName(e.target.value)} />}
          </FormField>
        </div>
        <FormField id="rm-email" label="Email" optional>
          {(aria) => <Input {...aria} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </FormField>
        <FormField id="rm-access" label="Sub-realm access">
          {(aria) => (
            <NativeSelect
              {...aria}
              className="w-full"
              value={access}
              onChange={(e) => setAccess(e.target.value as "viewer" | "operator")}
            >
              <NativeSelectOption value="operator">Operator — commission, manifest, revoke, and view telemetry</NativeSelectOption>
              <NativeSelectOption value="viewer">Viewer — read-only nodes, telemetry, and blocks</NativeSelectOption>
            </NativeSelect>
          )}
        </FormField>
      </FieldGroup>
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={provision.isPending}>
          {provision.isPending ? "Provisioning…" : "Provision account"}
        </Button>
      </DialogFooter>
    </form>
  )
}
