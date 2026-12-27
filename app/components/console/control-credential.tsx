"use client"

import * as React from "react"
import { cn } from "cn"
import { KeyRoundIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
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
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { CodeBlock } from "@/components/console/code-block"
import { ManifestFile } from "@/components/console/manifest-file"
import { InfoTip, LabelWithInfo } from "@/components/console/info-tip"
import { Eyebrow, Note, PanelHeader } from "@/components/console/primitives"
import { SIGNER_DOWN } from "@/components/console/protect/vocabulary"
import { ShownOnce } from "@/components/console/shown-once"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useOnce } from "@/hooks/use-latest"
import { useIssueControlCredential } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import type { ApiControlCredential } from "@/lib/guardian/api-types"
import { ftime } from "@/lib/guardian/format"

type ControlPower = "block" | "taint" | "subnets" | "policy" | "data" | "defense"

/** Each permission as the console names it, and who may grant it: block, taint, policy, data and defense an admin, subnets a manager. */
const POWER_META: Record<ControlPower, { label: string; what: string; admin: boolean }> = {
  block: { label: "Block", what: "conflux block and unblock", admin: true },
  taint: { label: "Compartments", what: "conflux taints", admin: true },
  subnets: { label: "Networks", what: "conflux subnets", admin: false },
  policy: { label: "Policy", what: "conflux policy-rules, quarantine, jit, kill-flows, rekey, …", admin: true },
  data: { label: "Data", what: "conflux data-acl and data-freeze", admin: true },
  defense: { label: "Defence", what: "conflux active-defense and canary", admin: true },
}

const POWERS: { power: ControlPower; label: string; what: string; admin: boolean }[] = (
  ["block", "taint", "subnets", "policy", "data", "defense"] as const
).map((power) => ({ power, ...POWER_META[power] }))

const HOURS = [1, 4, 8, 24] as const

/**
 * In CLI mode, where a realm's nodes are acted on from: the conflux CLI, on an
 * operator's own workstation, with a credential this guardian issues for it.
 */
export function ControlCredentialCard({ r, issue = true, className }: { r: RealmView; issue?: boolean; className?: string }) {
  const g = useConsole()
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <PanelHeader title="Control from the CLI" meta="Console control is off" />
      <div className="flex flex-col items-start gap-3 p-4 text-xs/relaxed text-foreground/60">
        <p className="flex items-center gap-1.5">
          Block nodes, move compartments, set networks, and manage policy or data access in {r.name} from the conflux
          CLI, with a control credential valid for at most 24 hours.
          <InfoTip label="About control from the CLI">
            This guardian&apos;s console sends no control orders. The credential is delivered as a conflux manifest for
            the operator&apos;s own workstation, and shown once.
          </InfoTip>
        </p>
        {/* Where the page header already offers it (Access), the card says what it grants instead. */}
        {issue ? (
          <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "control-credential", realmId: r.id })}>
            <KeyRoundIcon data-icon="inline-start" />
            Issue control credential
          </Button>
        ) : (
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-foreground">
            <dt className="text-muted-foreground">Permissions</dt>
            <dd>Block, Compartments, Policy, Data and Defence (Admin) · Networks (Manager)</dd>
            <dt className="text-muted-foreground">Validity</dt>
            <dd>1, 4, 8 or 24 hours</dd>
          </dl>
        )}
      </div>
    </Card>
  )
}

/** Asks for a control credential, then hands it over once: the manifest, and the commands to use it. */
export function ControlCredentialDialog() {
  const g = useConsole()
  // Kept with the opening it was issued in, and shown only there. A credential
  // that lands after its dialog was closed, or reopened for another realm, is
  // dropped: it lapses unused, and is never shown under a name it was not issued for.
  const once = useOnce<{ kind: "control-credential"; realmId: string }, ApiControlCredential>("control-credential")
  const realm = once.shown ? g.realmById(once.shown.realmId) : undefined
  const issued = once.done

  return (
    <Dialog {...once.dialog}>
      <DialogContent className={issued ? "max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl" : stepsDialog}>
        {realm &&
          (issued ? (
            <Issued c={issued} realmName={realm.name} />
          ) : (
            <Ask key={realm.id} realmId={realm.id} realmName={realm.name} onIssued={once.hold} />
          ))}
      </DialogContent>
    </Dialog>
  )
}

const CREDENTIAL_STEPS: Step[] = [
  { id: "powers", label: "Permissions" },
  { id: "lifetime", label: "Validity" },
  { id: "review", label: "Review" },
]

/** Asking for a control credential in three steps: its permissions, how long it is valid, then both once more. */
function Ask({
  realmId,
  realmName,
  onIssued,
}: {
  realmId: string
  realmName: string
  onIssued: (c: ApiControlCredential) => void
}) {
  const g = useConsole()
  const steps = useSteps(CREDENTIAL_STEPS.length)
  const [powers, setPowers] = React.useState<ControlPower[]>([])
  const [hours, setHours] = React.useState<(typeof HOURS)[number]>(1)
  const [error, setError] = React.useState("")
  const issue = useIssueControlCredential()
  const powersProblem = () => (powers.length ? null : "Select at least one permission.")

  async function submit() {
    const problem = powersProblem()
    if (problem) {
      steps.go(0)
      return setError(problem)
    }
    try {
      onIssued(await issue.mutateAsync({ realmId, powers, hours }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <StepsForm
      title={`Control credential for ${realmName}`}
      description="A separate identity to issue control orders from, delivered as a conflux manifest and shown once."
      steps={CREDENTIAL_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? powersProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Issue credential"
      pendingLabel="Signing…"
      pending={issue.isPending}
      blocked={g.signerDown ? SIGNER_DOWN : undefined}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <FieldSet>
          <FieldLegend variant="label" className="flex items-center gap-1.5">
            Permissions
            <InfoTip label="About these permissions">
              It has its own compartment, so it exchanges no data with nodes in the realm; it can only issue control
              orders.
            </InfoTip>
          </FieldLegend>
          {/* Only what the role may grant: block, compartments, policy and data are an admin's, absent for anyone else. */}
          {POWERS.filter((p) => !p.admin || g.can.realm).map((p) => (
            <Field key={p.power} orientation="horizontal">
              <Checkbox
                id={`cc-${p.power}`}
                checked={powers.includes(p.power)}
                onCheckedChange={(v) => {
                  setPowers((now) => (v === true ? [...now, p.power] : now.filter((x) => x !== p.power)))
                  setError("")
                }}
              />
              <FieldContent>
                <FieldLabel htmlFor={`cc-${p.power}`}>{p.label}</FieldLabel>
                <FieldDescription>
                  <span className="font-mono">{p.what}</span>
                </FieldDescription>
              </FieldContent>
            </Field>
          ))}
        </FieldSet>
      )}

      {steps.at === 1 && (
        <Field>
          <LabelWithInfo
            htmlFor="cc-hours"
            infoLabel="About its validity"
            info="It is not renewed. Actions taken with it remain in effect after it expires."
          >
            Validity
          </LabelWithInfo>
          <NativeSelect
            id="cc-hours"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value) as typeof hours)}
            autoFocus
          >
            {HOURS.map((h) => (
              <NativeSelectOption key={h} value={h}>
                {h === 1 ? "1 hour" : `${h} hours`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>Choose the shortest period needed.</FieldDescription>
        </Field>
      )}

      {steps.at === 2 && (
        <StepsReview
          label="What will be issued"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Realm", realmName, 0],
            ["Permissions", POWERS.filter((p) => powers.includes(p.power)).map((p) => p.label).join(", "), 0],
            ["Validity", hours === 1 ? "1 hour" : `${hours} hours`, 1],
          ]}
        >
          <Note className="text-xs">
            Anyone holding it can issue control orders to nodes in {realmName} until it expires. It is shown once,
            after signing.
          </Note>
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** The credential, once: the manifest to download, and the conflux commands with this realm's values in them. */
function Issued({ c, realmName }: { c: ApiControlCredential; realmName: string }) {
  const target = "<AnchorID of the node>"
  const file = `${realmName}-control.b64`

  const orders = [
    ...(c.powers.includes("block")
      ? [`sudo conflux block -target ${target} -reason 'why'`, `sudo conflux unblock -target ${target}`]
      : []),
    ...(c.powers.includes("taint") ? [`sudo conflux taints -peer ${target} -set a,b`] : []),
    ...(c.powers.includes("subnets") ? [`sudo conflux subnets -peer ${target} -set lan0`] : []),
    ...(c.powers.includes("policy")
      ? [`sudo conflux quarantine -target ${target} -reason 'why'`, `sudo conflux kill-flows -target ${target}`]
      : []),
    ...(c.powers.includes("data")
      ? ["sudo conflux data-acl", `sudo conflux data-freeze -publish -bucket <bucket> -reason 'why'`]
      : []),
    ...(c.powers.includes("defense")
      ? [`sudo conflux active-defense -kind tarpit -suspect ${target} -ttl 1h`, "sudo conflux canary"]
      : []),
  ]

  return (
    <>
      <DialogHeader>
        <DialogTitle>Control credential issued for {realmName}</DialogTitle>
        <DialogDescription>A conflux manifest for a separate control identity · valid until {ftime(c.notAfter)}.</DialogDescription>
      </DialogHeader>

      {/* min-w-0: the command lines are wider than the dialog, and scroll inside
          their block rather than widening the dialog's one column. */}
      <div className="-mx-4 flex min-w-0 flex-col gap-4 overflow-y-auto px-4">
        <ShownOnce>
          It contains an identity seed and a credential that can issue control orders to nodes in {realmName} until it
          expires.
        </ShownOnce>

        <dl className="grid gap-1.5 bg-muted p-3 text-xs">
          {[
            { k: "AnchorID", v: c.anchorId },
            { k: "Permissions", v: POWERS.filter((p) => c.powers.includes(p.power)).map((p) => p.label).join(", ") },
            { k: "Compartment", v: `${c.taint} · isolated, exchanges no data` },
            { k: "Valid until", v: ftime(c.notAfter) },
          ].map((x) => (
            <div key={x.k} className="flex gap-2.5">
              <dt className="w-24 shrink-0 text-foreground/60">{x.k}</dt>
              <dd className="min-w-0 font-mono wrap-anywhere">{x.v}</dd>
            </div>
          ))}
        </dl>

        <ManifestFile blob={c.manifest} file={file} />

        <section className="flex min-w-0 flex-col gap-2">
          <Eyebrow>Next, on your workstation</Eyebrow>
          <p className="text-xs/relaxed text-muted-foreground">
            Use a system with no conflux credential: conflux holds one per system, and enrol refuses a second. Never
            uninstall conflux from a node in {realmName} to make room; that discards its identity.
          </p>
          <CodeBlock
            prompt
            lines={[
              `sudo conflux enrol --manifest ${file} && rm ${file}`,
              "sudo conflux up --no-ipv4",
              `sudo conflux connect -to ${target}`,
              ...orders,
              "sudo conflux uninstall --yes",
            ]}
          />
          <p className="text-xs/relaxed text-muted-foreground">
            Connect first: a block or policy action requires the realm to have seen this identity. Uninstall when
            finished; the credential expires at {ftime(c.notAfter)} regardless.
          </p>
        </section>
      </div>

      <DialogFooter>
        <DialogClose render={<Button />}>Done</DialogClose>
      </DialogFooter>
    </>
  )
}
