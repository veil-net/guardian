"use client"

import * as React from "react"
import { KeyRoundIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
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
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { useIssueControlCredential } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import type { ApiControlCredential } from "@/lib/guardian/api-types"
import { ftime } from "@/lib/guardian/format"

type Power = ApiControlCredential["powers"][number]

/** Each power as the console names it, and who may hand it out: block and taint an admin, subnets a manager. */
const POWERS: { power: Power; label: string; what: string; admin: boolean }[] = [
  { power: "block", label: "Block", what: "conflux block and unblock", admin: true },
  { power: "taint", label: "Compartments", what: "conflux taints", admin: true },
  { power: "subnets", label: "Networks", what: "conflux subnets", admin: false },
]

const HOURS = [1, 4, 8, 24] as const

/**
 * In CLI mode, where a realm's machines are acted on from: conflux, on an
 * operator's own machine, with a credential this guardian issues for it.
 */
export function ControlCredentialCard({ r }: { r: RealmView }) {
  const g = useConsole()
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Control from the CLI" meta="console control is off" />
      <div className="space-y-3 p-4 text-xs/relaxed text-muted-foreground">
        <p className="flex items-center gap-1.5">
          Act on {r.name}&apos;s machines from conflux, with a credential.
          <InfoTip label="About control from the CLI">
            This guardian&apos;s console acts on no machine. Block, move and serve from conflux, on a machine of your
            own, with a credential for {r.name} that lasts a day at most.
          </InfoTip>
        </p>
        <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "control-credential", realmId: r.id })}>
          <KeyRoundIcon />
          Issue a control credential
        </Button>
      </div>
    </Card>
  )
}

/** Asks for a control credential, then hands it over once: the manifest, and the commands to use it. */
export function ControlCredentialDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "control-credential" ? modal : null
  const [shown, forget] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  // Kept with the opening it was issued in, and shown only there: a dialog
  // closed by another taking its place (from the command palette, say) gets no
  // onOpenChange, so this is also forgotten once any close has finished.
  const [held, setHeld] = React.useState<{ for: NonNullable<typeof mine>; c: ApiControlCredential } | null>(null)
  const issued = held && held.for === shown ? held.c : null
  // The dialog open now. A credential that lands after its dialog was closed,
  // or reopened for another realm, is dropped: it lapses unused, and is never
  // shown under a name it was not issued for.
  const open = React.useRef(mine)
  React.useEffect(() => {
    open.current = mine
  }, [mine])

  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(o) => {
        if (o) return
        g.closeModal()
        setHeld(null)
      }}
      onOpenChangeComplete={(o) => {
        if (o) return
        setHeld(null)
        forget()
      }}
    >
      <DialogContent className={issued ? "max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl" : stepsDialog}>
        {realm &&
          (issued ? (
            <Issued c={issued} realmName={realm.name} />
          ) : (
            <Ask
              key={realm.id}
              realmId={realm.id}
              realmName={realm.name}
              onIssued={(c) => mine && open.current === mine && setHeld({ for: mine, c })}
            />
          ))}
      </DialogContent>
    </Dialog>
  )
}

const CREDENTIAL_STEPS: Step[] = [
  { id: "powers", label: "Powers" },
  { id: "lifetime", label: "Lifetime" },
  { id: "review", label: "Review" },
]

/** Asking for a control credential in three steps: what it may do, how long it lasts, then both once more. */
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
  const [powers, setPowers] = React.useState<Power[]>([])
  const [hours, setHours] = React.useState<(typeof HOURS)[number]>(1)
  const [error, setError] = React.useState("")
  const issue = useIssueControlCredential()
  const powersProblem = () => (powers.length ? null : "Choose what it may do.")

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
      description="An anchor of its own for you to act from: a conflux manifest, shown once."
      steps={CREDENTIAL_STEPS}
      flow={steps}
      check={(at) => (at === 0 ? powersProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Issue credential"
      pendingLabel="Signing…"
      pending={issue.isPending}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <FieldSet>
          <FieldLegend variant="label" className="flex items-center gap-1.5">
            What it may do
            <InfoTip label="About these powers">
              Its compartment is its own, so it exchanges no data with the realm&apos;s machines; it only gives orders.
            </InfoTip>
          </FieldLegend>
          {POWERS.map((p) => {
            const allowed = !p.admin || g.can.realm
            return (
              <Field key={p.power} orientation="horizontal" data-disabled={!allowed || undefined}>
                <Checkbox
                  id={`cc-${p.power}`}
                  checked={powers.includes(p.power)}
                  disabled={!allowed}
                  onCheckedChange={(v) => {
                    setPowers((now) => (v === true ? [...now, p.power] : now.filter((x) => x !== p.power)))
                    setError("")
                  }}
                />
                <FieldContent>
                  <FieldLabel htmlFor={`cc-${p.power}`}>{p.label}</FieldLabel>
                  <FieldDescription>
                    <span className="font-mono">{p.what}</span>
                    {allowed ? "" : " · guardian-admin’s to hand out"}
                  </FieldDescription>
                </FieldContent>
              </Field>
            )
          })}
        </FieldSet>
      )}

      {steps.at === 1 && (
        <Field>
          <LabelWithInfo
            htmlFor="cc-hours"
            infoLabel="About its lifetime"
            info="Nothing renews it, and whatever it did stands after it lapses."
          >
            Lasts
          </LabelWithInfo>
          <NativeSelect
            id="cc-hours"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value) as typeof hours)}
            autoFocus
          >
            {HOURS.map((h) => (
              <NativeSelectOption key={h} value={h}>
                {h === 1 ? "An hour" : `${h} hours`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>Long enough for the job.</FieldDescription>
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
            ["May", POWERS.filter((p) => powers.includes(p.power)).map((p) => p.label).join(", "), 0],
            ["Lasts", hours === 1 ? "an hour" : `${hours} hours`, 1],
          ]}
        >
          <Note className="text-xs">
            Anyone holding it can act on {realmName}&apos;s machines until it lapses. It is shown once, after signing.
          </Note>
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** The credential, once: the manifest to download, and the conflux commands with this realm's values in them. */
function Issued({ c, realmName }: { c: ApiControlCredential; realmName: string }) {
  const target = "<AnchorID of the machine>"
  const file = `${realmName}-control.b64`

  const orders = [
    ...(c.powers.includes("block")
      ? [`sudo conflux block -target ${target} -reason 'why'`, `sudo conflux unblock -target ${target}`]
      : []),
    ...(c.powers.includes("taint") ? [`sudo conflux taints -peer ${target} -set a,b`] : []),
    ...(c.powers.includes("subnets") ? [`sudo conflux subnets -peer ${target} -set lan0`] : []),
  ]

  return (
    <>
      <DialogHeader>
        <DialogTitle>Your credential for {realmName}</DialogTitle>
        <DialogDescription>A conflux manifest for an anchor of its own · until {ftime(c.notAfter)}.</DialogDescription>
      </DialogHeader>

      {/* min-w-0: the command lines are wider than the dialog, and scroll inside
          their block rather than widening the dialog's one column. */}
      <div className="-mx-4 flex min-w-0 flex-col gap-4 overflow-y-auto px-4">
        <Alert className="bg-muted">
          <KeyRoundIcon className="text-destructive" />
          <AlertDescription className="text-foreground">
            <b className="font-semibold">Shown once.</b> It carries the identity seed and a credential that can act on
            {` ${realmName}`}&apos;s machines — anyone holding it can, until it lapses. Guardian keeps no copy.
          </AlertDescription>
        </Alert>

        <dl className="grid gap-1.5 bg-muted p-3 text-xs">
          {[
            { k: "Anchor", v: c.anchorId },
            { k: "May", v: POWERS.filter((p) => c.powers.includes(p.power)).map((p) => p.label).join(", ") },
            { k: "Compartment", v: `${c.taint} · its own, so it exchanges no data` },
            { k: "Until", v: ftime(c.notAfter) },
          ].map((x) => (
            <div key={x.k} className="flex gap-2.5">
              <dt className="w-24 shrink-0 text-foreground/60">{x.k}</dt>
              <dd className="min-w-0 font-mono wrap-anywhere">{x.v}</dd>
            </div>
          ))}
        </dl>

        <ManifestFile blob={c.manifest} file={file} />

        <section className="flex min-w-0 flex-col gap-2">
          <Eyebrow>Then, on a machine of your own</Eyebrow>
          <p className="text-xs/relaxed text-muted-foreground">
            One that holds no conflux credential: conflux keeps one per machine, and enrol refuses a second. Never
            uninstall one of {realmName}&apos;s own machines to make room — that discards its identity.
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
            Connect first: a block needs the realm to have seen the machine. Uninstall when you are done; it removes
            this anchor, which lapses at {ftime(c.notAfter)} regardless.
          </p>
        </section>
      </div>

      <DialogFooter>
        <DialogClose render={<Button />}>I have stored it</DialogClose>
      </DialogFooter>
    </>
  )
}
