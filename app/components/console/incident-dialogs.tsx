"use client"

import * as React from "react"
import { CheckIcon, CopyIcon } from "lucide-react"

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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ConsequenceList } from "@/components/console/consequence-list"
import { FormField, ProblemText, problemOf, type FieldProblem } from "@/components/console/form-field"
import { StatusDot } from "@/components/console/primitives"
import {
  useCollectSnapshot,
  useKillFlows,
  useQuarantineNode,
  useRekeyNode,
  useUnquarantineNode,
} from "@/hooks/use-control"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import type { ApiSnapshot } from "@/lib/guardian/api-types"
import { ANCHOR_ID, GRANT_ID_PRINTABLE, isValidCidr } from "@/lib/guardian/control"
import { ftime, getNow, plural } from "@/lib/guardian/format"
import { splitList, TAINT } from "@/lib/guardian/taints"

const QUARANTINE_ENDS = [
  { value: "30m", label: "30 minutes", ms: 30 * 60_000 },
  { value: "1h", label: "1 hour", ms: 3_600_000 },
  { value: "4h", label: "4 hours", ms: 4 * 3_600_000 },
  { value: "1d", label: "1 day", ms: 86_400_000 },
  { value: "never", label: "Until unquarantined", ms: null },
] as const

const REASON_BYTES = 256
const GRANT_ID_BYTES = 64
const MAX_ALLOWS = 64
const DECIMAL_INT = /^\d+$/

function useIncidentOverlay(kind: "quarantine" | "unquarantine" | "kill-flows" | "rekey" | "snapshot") {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === kind ? modal : null
  const [shown, forget] = useLatest(mine)
  const node = shown ? g.nodeById(shown.nodeId) : undefined
  return { g, open: mine !== null, forget, n: node ? g.nodeView(node) : undefined }
}

function findDuplicate(items: string[]): string | undefined {
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item)) return item
    seen.add(item)
  }
  return undefined
}

export function QuarantineDialog() {
  const { g, open, forget, n } = useIncidentOverlay("quarantine")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {n && <QuarantineForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function QuarantineForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [reason, setReason] = React.useState("")
  const [ends, setEnds] = React.useState<(typeof QUARANTINE_ENDS)[number]["value"]>("1h")
  const [peers, setPeers] = React.useState("")
  const [prefixes, setPrefixes] = React.useState("")
  const [taints, setTaints] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const quarantine = useQuarantineNode()

  const clearFeedback = () => {
    setProblem(null)
    setError("")
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const why = reason.trim()
    if (!why) return setProblem({ field: "q-reason", message: "Enter a reason for quarantining this node." })
    if (new TextEncoder().encode(why).length > REASON_BYTES) {
      return setProblem({ field: "q-reason", message: `The reason can be at most ${REASON_BYTES} bytes.` })
    }
    const allowPeers = splitList(peers)
    if (allowPeers.length > MAX_ALLOWS) {
      return setProblem({ field: "q-peers", message: `At most ${MAX_ALLOWS} remediation peers.` })
    }
    const dupPeer = findDuplicate(allowPeers)
    if (dupPeer) return setProblem({ field: "q-peers", message: `Duplicate anchor ID: ${dupPeer}` })
    const badPeer = allowPeers.find((p) => !ANCHOR_ID.test(p))
    if (badPeer) return setProblem({ field: "q-peers", message: `Invalid anchor ID: ${badPeer}` })

    const allowPrefixes = splitList(prefixes)
    if (allowPrefixes.length > MAX_ALLOWS) {
      return setProblem({ field: "q-prefixes", message: `At most ${MAX_ALLOWS} CIDR prefixes.` })
    }
    const dupPrefix = findDuplicate(allowPrefixes)
    if (dupPrefix) return setProblem({ field: "q-prefixes", message: `Duplicate CIDR prefix: ${dupPrefix}` })
    const badPrefix = allowPrefixes.find((p) => !isValidCidr(p))
    if (badPrefix) return setProblem({ field: "q-prefixes", message: `Invalid CIDR prefix: ${badPrefix}` })

    const allowTaints = splitList(taints)
    if (allowTaints.length > MAX_ALLOWS) {
      return setProblem({ field: "q-taints", message: `At most ${MAX_ALLOWS} compartments.` })
    }
    const dupTaint = findDuplicate(allowTaints)
    if (dupTaint) return setProblem({ field: "q-taints", message: `Duplicate compartment label: ${dupTaint}` })
    const badTaint = allowTaints.find((t) => !TAINT.test(t))
    if (badTaint) return setProblem({ field: "q-taints", message: `Invalid compartment label: ${badTaint}` })

    clearFeedback()
    const ms = QUARANTINE_ENDS.find((x) => x.value === ends)?.ms ?? null
    try {
      const done = await quarantine.mutateAsync({
        node: n,
        reason: why,
        allowPeers,
        allowPrefixes,
        allowTaints,
        notAfter: ms === null ? null : new Date(getNow() + ms).toISOString(),
      })
      g.closeModalIf(asked)
      g.flash(`${n.name} quarantined · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Quarantine {n.name}?</DialogTitle>
        <DialogDescription>
          Data traffic in {n.realmName} is cut off in both directions except allowlisted remediation access. Policy and order sync stay alive.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <ConsequenceList
            items={[
              {
                key: "now",
                when: "Now",
                what: `Members drop overlay data traffic to and from ${n.name} unless exempted below.`,
              },
              {
                key: "control",
                when: "Control",
                what: "Policy sync, credential renewal, and incident-response orders remain reachable for triage.",
              },
              {
                key: "undo",
                when: "Undo",
                what: "Lift the quarantine from the node sheet or the realm page, or let the duration expire.",
              },
            ]}
          />
          <FieldGroup>
            <FormField id="q-reason" label="Reason" problem={problemOf(problem, "q-reason")}>
              {(aria) => (
                <Input
                  {...aria}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="Investigating anomalous egress"
                  autoComplete="off"
                  autoFocus
                />
              )}
            </FormField>
            <FormField id="q-duration" label="Duration" hint="Automatically lifts when it expires.">
              {(aria) => (
                <NativeSelect
                  {...aria}
                  className="w-full"
                  value={ends}
                  onChange={(e) => {
                    setEnds(e.target.value as (typeof QUARANTINE_ENDS)[number]["value"])
                    clearFeedback()
                  }}
                >
                  {QUARANTINE_ENDS.map((x) => (
                    <NativeSelectOption key={x.value} value={x.value}>
                      {x.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField
              id="q-peers"
              label="Allow peers (optional)"
              hint="Comma-separated Anchor IDs allowed to reach this node."
              problem={problemOf(problem, "q-peers")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={peers}
                  onChange={(e) => {
                    setPeers(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="anchor…"
                  autoComplete="off"
                />
              )}
            </FormField>
            <FormField
              id="q-prefixes"
              label="Allow CIDR prefixes (optional)"
              hint="Comma-separated IPv4 or IPv6 CIDR prefixes."
              problem={problemOf(problem, "q-prefixes")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={prefixes}
                  onChange={(e) => {
                    setPrefixes(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="10.20.0.0/16"
                  autoComplete="off"
                />
              )}
            </FormField>
            <FormField
              id="q-taints"
              label="Allow compartments (optional)"
              hint="Comma-separated compartment labels. Never logged by name in the control record."
              problem={problemOf(problem, "q-taints")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={taints}
                  onChange={(e) => {
                    setTaints(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="soc, remediation"
                  autoComplete="off"
                />
              )}
            </FormField>
          </FieldGroup>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={quarantine.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {quarantine.isPending && <Spinner aria-hidden data-icon="inline-start" />}
          {quarantine.isPending ? "Quarantining…" : `Quarantine ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function UnquarantineDialog() {
  const { g, open, forget, n } = useIncidentOverlay("unquarantine")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {n && <UnquarantineForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function UnquarantineForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [error, setError] = React.useState("")
  const unquarantine = useUnquarantineNode()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    setError("")
    try {
      const done = await unquarantine.mutateAsync(n)
      g.closeModalIf(asked)
      g.flash(`${n.name} unquarantined · reached ${plural(done.reached, "member")}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Lift quarantine on {n.name}?</DialogTitle>
        <DialogDescription>
          Normal overlay traffic for {n.name} resumes across {n.realmName} as the policy update propagates.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-3">
          {n.quarantine && (
            <p className="bg-muted p-3 text-xs/relaxed text-foreground/80">
              “{n.quarantine.reason}” · since {ftime(n.quarantine.since)} ·{" "}
              {n.quarantine.until ? `until ${ftime(n.quarantine.until)}` : "until lifted"}
            </p>
          )}
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={unquarantine.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {unquarantine.isPending && <Spinner aria-hidden data-icon="inline-start" />}
          {unquarantine.isPending ? "Lifting…" : `Unquarantine ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function KillFlowsDialog() {
  const { g, open, forget, n } = useIncidentOverlay("kill-flows")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {n && <KillFlowsForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function KillFlowsForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [peer, setPeer] = React.useState("")
  const [proto, setProto] = React.useState("")
  const [dstPort, setDstPort] = React.useState("")
  const [grantId, setGrantId] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const killFlows = useKillFlows()

  const clearFeedback = () => {
    setProblem(null)
    setError("")
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const peerVal = peer.trim()
    if (peerVal && !ANCHOR_ID.test(peerVal)) {
      return setProblem({ field: "kf-peer", message: "Enter a valid anchor ID or leave blank." })
    }
    const protoRaw = proto.trim()
    if (protoRaw && !DECIMAL_INT.test(protoRaw)) {
      return setProblem({ field: "kf-proto", message: "Protocol must be a decimal integer from 0 to 255." })
    }
    const protoVal = protoRaw ? Number(protoRaw) : undefined
    if (protoVal !== undefined && (protoVal < 0 || protoVal > 255)) {
      return setProblem({ field: "kf-proto", message: "Protocol must be an integer from 0 to 255." })
    }
    const portRaw = dstPort.trim()
    if (portRaw && !DECIMAL_INT.test(portRaw)) {
      return setProblem({ field: "kf-port", message: "Port must be a decimal integer from 0 to 65535." })
    }
    const portVal = portRaw ? Number(portRaw) : undefined
    if (portVal !== undefined && (portVal < 0 || portVal > 65535)) {
      return setProblem({ field: "kf-port", message: "Port must be an integer from 0 to 65535." })
    }
    const grantVal = grantId.trim()
    if (grantVal && !GRANT_ID_PRINTABLE.test(grantVal)) {
      return setProblem({ field: "kf-grant", message: "Grant ID must contain only printable ASCII characters." })
    }
    if (grantVal && new TextEncoder().encode(grantVal).length > GRANT_ID_BYTES) {
      return setProblem({ field: "kf-grant", message: `Grant ID can be at most ${GRANT_ID_BYTES} bytes.` })
    }

    clearFeedback()
    try {
      const done = await killFlows.mutateAsync({
        node: n,
        ...(peerVal ? { peer: peerVal } : {}),
        ...(protoVal !== undefined ? { proto: protoVal } : {}),
        ...(portVal !== undefined ? { dstPort: portVal } : {}),
        ...(grantVal ? { grantId: grantVal } : {}),
      })
      g.closeModalIf(asked)
      g.flash(`Killed ${plural(done.flowsKilled, "flow")} on ${n.name} (${plural(done.rstsSent, "RST")} sent).`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Kill active flows on {n.name}?</DialogTitle>
        <DialogDescription>
          Sends a one-time OrderKillFlows command. Leave all filters empty to sever every active flow.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <FieldGroup>
            <FormField id="kf-peer" label="Peer Anchor ID (optional)" problem={problemOf(problem, "kf-peer")}>
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={peer}
                  onChange={(e) => {
                    setPeer(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="anchor…"
                  autoComplete="off"
                  autoFocus
                />
              )}
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField id="kf-proto" label="IP protocol (0–255)" problem={problemOf(problem, "kf-proto")}>
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    inputMode="numeric"
                    value={proto}
                    onChange={(e) => {
                      setProto(e.target.value)
                      clearFeedback()
                    }}
                    placeholder="6 (TCP)"
                  />
                )}
              </FormField>
              <FormField id="kf-port" label="Destination port" problem={problemOf(problem, "kf-port")}>
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    inputMode="numeric"
                    value={dstPort}
                    onChange={(e) => {
                      setDstPort(e.target.value)
                      clearFeedback()
                    }}
                    placeholder="443"
                  />
                )}
              </FormField>
            </div>
            <FormField id="kf-grant" label="JIT grant ID (optional)" problem={problemOf(problem, "kf-grant")}>
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={grantId}
                  onChange={(e) => {
                    setGrantId(e.target.value)
                    clearFeedback()
                  }}
                  placeholder="jit-…"
                  autoComplete="off"
                />
              )}
            </FormField>
          </FieldGroup>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={killFlows.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {killFlows.isPending && <Spinner aria-hidden data-icon="inline-start" />}
          {killFlows.isPending ? "Killing…" : "Kill flows"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function RekeyDialog() {
  const { g, open, forget, n } = useIncidentOverlay("rekey")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        {n && <RekeyForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function RekeyForm({ n }: { n: NodeView }) {
  const g = useConsole()
  const [peer, setPeer] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const rekey = useRekeyNode()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const asked = g.state.modal
    const peerVal = peer.trim()
    if (peerVal && !ANCHOR_ID.test(peerVal)) {
      return setProblem({ field: "rk-peer", message: "Enter a valid anchor ID or leave blank to rekey all sessions." })
    }
    setProblem(null)
    setError("")
    try {
      const done = await rekey.mutateAsync({ node: n, ...(peerVal ? { peer: peerVal } : {}) })
      g.closeModalIf(asked)
      g.flash(
        `Rekeyed ${n.name} · ${plural(done.sessionsRotated, "session")} rotated${done.certRotated ? " · KEM epoch rotated" : ""}.`
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Rekey {n.name}?</DialogTitle>
        <DialogDescription>
          Forces immediate ML-KEM session rotation. Leave the peer blank to rotate all active sessions and the local KEM epoch.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <FieldGroup>
            <FormField
              id="rk-peer"
              label="Peer Anchor ID (optional)"
              hint="Blank rotates every active session and the local KEM epoch."
              problem={problemOf(problem, "rk-peer")}
            >
              {(aria) => (
                <Input
                  {...aria}
                  className="font-mono"
                  value={peer}
                  onChange={(e) => {
                    setPeer(e.target.value)
                    setProblem(null)
                    setError("")
                  }}
                  placeholder="All sessions"
                  autoComplete="off"
                  autoFocus
                />
              )}
            </FormField>
          </FieldGroup>
          {error && <ProblemText>{error}</ProblemText>}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={rekey.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {rekey.isPending && <Spinner aria-hidden data-icon="inline-start" />}
          {rekey.isPending ? "Rekeying…" : `Rekey ${n.name}`}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function SnapshotDialog() {
  const { g, open, forget, n } = useIncidentOverlay("snapshot")
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="grid max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        {n && <SnapshotForm key={n.id} n={n} />}
      </DialogContent>
    </Dialog>
  )
}

function SnapshotForm({ n }: { n: NodeView }) {
  const cbomId = React.useId()
  const includeCbomId = React.useId()
  const [includeCbom, setIncludeCbom] = React.useState(true)
  const [maxEntries, setMaxEntries] = React.useState("50")
  const [result, setResult] = React.useState<ApiSnapshot | null>(null)
  const [cbomOpen, setCbomOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const copyTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [error, setError] = React.useState("")
  const snapshot = useCollectSnapshot()

  React.useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    },
    []
  )

  async function collect(e: React.FormEvent) {
    e.preventDefault()
    const raw = maxEntries.trim()
    if (raw && !DECIMAL_INT.test(raw)) {
      return setProblem({ field: "snap-max", message: "Max entries must be a decimal integer from 0 to 65535." })
    }
    const limit = raw ? Number(raw) : 0
    if (limit < 0 || limit > 65535) {
      return setProblem({ field: "snap-max", message: "Max entries must be an integer from 0 to 65535." })
    }
    setProblem(null)
    setError("")
    try {
      setResult(await snapshot.mutateAsync({ node: n, includeCbom, maxEntries: limit }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function copyCbom() {
    if (!result?.cbom) return
    try {
      await navigator.clipboard.writeText(result.cbom)
      setCopied(true)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  return (
    <form onSubmit={collect} className="contents">
      <DialogHeader className="border-b px-4 py-3.5 sm:px-5">
        <DialogTitle>Collect snapshot from {n.name}</DialogTitle>
        <DialogDescription>
          Pulls an ephemeral live flow and optional CBOM snapshot over standing telemetry. Raw data is not stored in the control record.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start gap-4">
            <Field orientation="horizontal" className="w-auto pt-7">
              <Checkbox
                id={includeCbomId}
                checked={includeCbom}
                onCheckedChange={(v) => setIncludeCbom(v === true)}
              />
              <FieldLabel htmlFor={includeCbomId}>Include CBOM</FieldLabel>
            </Field>
            <div className="w-56">
              <FormField
                id="snap-max"
                label="Max flow entries"
                hint="0 or above 1024 is capped at 1024 by anchor."
                problem={problemOf(problem, "snap-max")}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    inputMode="numeric"
                    value={maxEntries}
                    onChange={(e) => {
                      setMaxEntries(e.target.value)
                      setProblem(null)
                      setError("")
                    }}
                  />
                )}
              </FormField>
            </div>
          </div>

          {error && <ProblemText>{error}</ProblemText>}

          {result && (
            <div className="flex flex-col gap-3 border-t pt-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <StatusDot tone={result.observerRunning ? "ok" : "warn"} className="size-2" />
                  Observer {result.observerRunning ? "running" : "stopped"}
                </span>
                <span className="font-mono">{plural(result.activeFlows, "active flow")}</span>
                <span className="font-mono">{plural(result.activeSessions, "session")}</span>
                {result.truncated && <span>Truncated</span>}
              </div>

              {result.entries.length > 0 ? (
                <div className="overflow-x-auto border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Service</TableHead>
                        <TableHead>Protocol</TableHead>
                        <TableHead>Key exchange</TableHead>
                        <TableHead>Process</TableHead>
                        <TableHead className="text-right">Flows</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {result.entries.map((entry, idx) => (
                        <TableRow key={`${entry.source}-${entry.port}-${entry.process}-${idx}`}>
                          <TableCell className="font-mono text-xs">
                            {entry.service || entry.application || "—"}:{entry.port}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{entry.protocol || entry.ipProtocol}</TableCell>
                          <TableCell className="font-mono text-xs">{entry.keyExchange || "—"}</TableCell>
                          <TableCell className="font-mono text-xs">{entry.process || "—"}</TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums">{entry.flows}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">No active flow entries reported.</p>
              )}

              {result.cbom && (
                <div className="border bg-muted/40">
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      aria-expanded={cbomOpen}
                      aria-controls={cbomOpen ? cbomId : undefined}
                      onClick={() => setCbomOpen((o) => !o)}
                    >
                      {cbomOpen ? "Hide" : "Show"} CBOM payload ({new TextEncoder().encode(result.cbom).length} bytes)
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={() => void copyCbom()}>
                      {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
                      {copied ? "Copied" : "Copy CBOM"}
                    </Button>
                  </div>
                  {cbomOpen && (
                    <pre id={cbomId} className="max-h-60 overflow-auto border-t p-3 font-mono text-xs">
                      {result.cbom}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0">
        <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
        <Button type="submit" disabled={snapshot.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {snapshot.isPending && <Spinner aria-hidden data-icon="inline-start" />}
          {snapshot.isPending ? "Collecting…" : result ? "Collect again" : "Collect snapshot"}
        </Button>
      </DialogFooter>
    </form>
  )
}
