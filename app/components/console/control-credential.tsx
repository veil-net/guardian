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
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet, FieldLegend } from "@/components/ui/field"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { CodeBlock } from "@/components/console/code-block"
import { ManifestFile } from "@/components/console/manifest-file"
import { Eyebrow, PanelHeader } from "@/components/console/primitives"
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
        <p>
          This guardian&apos;s console acts on no machine. Block, move and serve from conflux, on a machine of your own,
          with a credential for {r.name} that lasts a day at most.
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
  const [shown] = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  const [issued, setIssued] = React.useState<ApiControlCredential | null>(null)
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
        setIssued(null)
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
        {realm &&
          (issued ? (
            <Issued c={issued} realmName={realm.name} />
          ) : (
            <Ask
              key={realm.id}
              realmId={realm.id}
              realmName={realm.name}
              onIssued={(c) => open.current === mine && setIssued(c)}
            />
          ))}
      </DialogContent>
    </Dialog>
  )
}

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
  const [powers, setPowers] = React.useState<Power[]>([])
  const [hours, setHours] = React.useState<(typeof HOURS)[number]>(1)
  const [error, setError] = React.useState("")
  const issue = useIssueControlCredential()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!powers.length) return setError("Choose what it may do.")
    try {
      onIssued(await issue.mutateAsync({ realmId, powers, hours }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Control credential for {realmName}</DialogTitle>
        <DialogDescription>
          An anchor of its own in {realmName}, for you to act from: a conflux manifest, shown once, in a compartment
          nobody else&apos;s contains.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <FieldSet>
          <FieldLegend variant="label">What it may do</FieldLegend>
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
        <Field>
          <FieldLabel htmlFor="cc-hours">Lasts</FieldLabel>
          <NativeSelect id="cc-hours" value={hours} onChange={(e) => setHours(Number(e.target.value) as typeof hours)}>
            {HOURS.map((h) => (
              <NativeSelectOption key={h} value={h}>
                {h === 1 ? "An hour" : `${h} hours`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <FieldDescription>Long enough for the job. Nothing renews it, and whatever it did stands after it lapses.</FieldDescription>
        </Field>
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={issue.isPending}>
          {issue.isPending ? "Signing…" : "Issue credential"}
        </Button>
      </DialogFooter>
    </form>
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
