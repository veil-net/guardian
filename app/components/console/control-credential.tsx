"use client"

import * as React from "react"
import { DownloadIcon, KeyRoundIcon } from "lucide-react"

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
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { CodeBlock } from "@/components/console/code-block"
import { PanelHeader } from "@/components/console/primitives"
import { useIssueControlCredential } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import type { ApiControlCredential } from "@/lib/guardian/api-types"
import { ftime } from "@/lib/guardian/format"

type Power = ApiControlCredential["powers"][number]

/** Each power as the console names it, and who may hand it out: block and taint an admin, subnets a manager. */
const POWERS: { power: Power; label: string; what: string; admin: boolean }[] = [
  { power: "block", label: "Block", what: "anchorctl block and unblock", admin: true },
  { power: "taint", label: "Compartments", what: "anchorctl taints", admin: true },
  { power: "subnets", label: "Networks", what: "anchorctl subnets", admin: false },
]

const HOURS = [1, 4, 8, 24] as const

/** anchor's AnchorID, as `anchorctl keygen` prints it. */
const ANCHOR_ID = /^anchor[a-z0-9]+$/

/**
 * In CLI mode, where a realm's machines are acted on from: an operator's own
 * anchor, with a credential this guardian issues for it.
 */
export function ControlCredentialCard({ r }: { r: RealmView }) {
  const g = useConsole()
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Control from the CLI" meta="console control is off" />
      <div className="space-y-3 p-4 text-xs/relaxed text-muted-foreground">
        <p>
          This guardian&apos;s console acts on no machine. Block, move and serve from anchorctl, on your own anchor,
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

/** Asks for a control credential, then hands it over once: the file, and the commands to use it. */
export function ControlCredentialDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "control-credential" ? modal : null
  const shown = useLatest(mine)
  const realm = shown ? g.realmById(shown.realmId) : undefined
  const [issued, setIssued] = React.useState<ApiControlCredential | null>(null)

  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(o) => {
        if (o) return
        g.closeModal()
        setIssued(null)
      }}
    >
      <DialogContent className="sm:max-w-xl">
        {realm &&
          (issued ? (
            <Issued c={issued} realmName={realm.name} />
          ) : (
            <Ask key={realm.id} realmId={realm.id} realmName={realm.name} onIssued={setIssued} />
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
  const [anchorId, setAnchorId] = React.useState("")
  const [powers, setPowers] = React.useState<Power[]>([])
  const [hours, setHours] = React.useState<(typeof HOURS)[number]>(1)
  const [error, setError] = React.useState("")
  const issue = useIssueControlCredential()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const id = anchorId.trim()
    if (!ANCHOR_ID.test(id)) return setError("Give your anchor’s AnchorID, as anchorctl keygen printed it: anchor…")
    if (!powers.length) return setError("Choose what it may do.")
    try {
      onIssued(await issue.mutateAsync({ realmId, anchorId: id, powers, hours }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Control credential for {realmName}</DialogTitle>
        <DialogDescription>
          For your own anchor. Make its key on your machine with anchorctl keygen, which prints its AnchorID; the key
          never leaves it.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="cc-anchor">Your anchor’s AnchorID</FieldLabel>
          <Input
            id="cc-anchor"
            className="font-mono"
            value={anchorId}
            onChange={(e) => {
              setAnchorId(e.target.value)
              setError("")
            }}
            placeholder="anchor…"
            autoComplete="off"
            autoFocus
          />
        </Field>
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
          <FieldDescription>Long enough for the job. Whatever it did stands after it lapses.</FieldDescription>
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

/** The credential, once: op.cred to download, and the commands with this realm's values in them. */
function Issued({ c, realmName }: { c: ApiControlCredential; realmName: string }) {
  const g = useConsole()
  const target = "<AnchorID of the machine>"

  function download() {
    const bytes = Uint8Array.from(atob(c.chain), (ch) => ch.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }))
    const a = document.createElement("a")
    a.href = url
    a.download = "op.cred"
    a.click()
    URL.revokeObjectURL(url)
    g.flash("op.cred downloaded.")
  }

  const orders = [
    ...(c.powers.includes("block")
      ? [`anchorctl block -target ${target} -reason 'why'`, `anchorctl unblock -target ${target}`]
      : []),
    ...(c.powers.includes("taint") ? [`anchorctl taints -peer ${target} -set a,b`] : []),
    ...(c.powers.includes("subnets") ? [`anchorctl subnets -peer ${target} -set lan0`] : []),
  ]

  return (
    <>
      <DialogHeader>
        <DialogTitle>Your credential for {realmName}</DialogTitle>
        <DialogDescription>Shown once. Store op.cred beside your key; it is only good with it.</DialogDescription>
      </DialogHeader>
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
      {/* min-w-0: the start line is wider than the dialog, and scrolls inside
          its block rather than widening the dialog's one column. */}
      <div className="min-w-0 space-y-2">
        <p className="text-xs/relaxed text-muted-foreground">
          With anchord running on your machine: start your anchor in {realmName}, connect to the machine — a block
          needs the realm to have seen it — and act.
        </p>
        <CodeBlock
          prompt
          lines={[
            `printf '%s' ${c.genesis} > genesis.pub`,
            `anchorctl start -identity op.key -root genesis.pub -cred op.cred -taints ${c.taint} -peers ${c.bootstrap.join(",")} -dir ~/.anchor/${realmName} -relay no`,
            `anchorctl connect -to ${target}`,
            ...orders,
          ]}
        />
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={download}>
          <DownloadIcon />
          Download op.cred
        </Button>
        <DialogClose render={<Button />}>Done</DialogClose>
      </DialogFooter>
    </>
  )
}
