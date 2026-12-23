"use client"

/**
 * What can be done to a running node, each beside the value it changes, in its
 * sheet: where it sits (compartments, an admin's), what it serves (networks, a
 * manager's), and whether its realm lets it in (block, an admin's). All three
 * go through its realm's admin node; with console control off they are the
 * CLI's, and the sheet only shows what is in force.
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { BanIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { InfoTip } from "@/components/console/info-tip"
import { FormField, ProblemText } from "@/components/console/form-field"
import { EditButton, EditForm, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { OwnerEdit } from "@/components/console/protect/owner"
import { StateMark } from "@/components/console/protect/vocabulary"
import { useMoveTaints, useNodeCompartments, useNodeSubnets, useSetSubnets } from "@/hooks/use-control"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useSetNodeFallback } from "@/hooks/use-nodes"
import type { ApiCompartments, ApiSubnets } from "@/lib/guardian/api-types"
import {
  CARRIER_LABEL,
  DEFAULT_GENESIS_FALLBACK,
  describeFallback,
  fallbackProblem,
  previewFallbackEndpoints,
  TLS_LABEL,
  toFallbackPayload,
} from "@/lib/guardian/fallback"
import { ftime, short } from "@/lib/guardian/format"
import { splitList, taintsProblem } from "@/lib/guardian/taints"
import type { FallbackCarriers, FallbackTls, NodeFallback } from "@/lib/guardian/types"

/** A set of compartments as a person reads it. */
export function describeTaints(taints: string[]) {
  return taints.length ? taints.join(", ") : "Default compartment"
}

/** The same, in mono when it names compartments and in words when it is the default. */
function TaintsMark({ taints }: { taints: string[] }) {
  return <span className={taints.length ? "font-mono" : undefined}>{describeTaints(taints)}</span>
}

/** Where a node sits now: where it was moved, or else where it was commissioned. */
export function currentTaints(c: ApiCompartments) {
  return c.moved ? c.moved.taints : c.commissioned
}

/** One row of a sheet's facts that change: its name and why on the left, the value and its edit on the right. */
export function ControlRow({
  label,
  info,
  children,
}: {
  label: string
  info?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 border-b py-2.5 text-xs max-sm:min-h-11 max-sm:grid-cols-1 max-sm:gap-1">
      <dt className="flex min-h-6 items-center gap-1 text-muted-foreground">
        {label}
        {info && <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip>}
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

/** The value at rest, with its pencil when the operator may change it. Its children set their own font. */
function AtRest({
  children,
  editLabel,
  onEdit,
  pencil,
}: {
  children: React.ReactNode
  /** What the pencil edits; no pencil without it. */
  editLabel?: string
  onEdit?: () => void
  pencil?: React.Ref<HTMLButtonElement>
}) {
  return (
    <motion.div {...swap} className="flex min-h-6 min-w-0 items-center gap-1.5">
      <span className="min-w-0 wrap-anywhere">{children}</span>
      {editLabel && onEdit && <EditButton ref={pencil} label={editLabel} onClick={onEdit} />}
    </motion.div>
  )
}

/** Small facts over an edit form: what is in force now, and since when. */
function Facts({ facts }: { facts: [string, React.ReactNode][] }) {
  return (
    <dl className="grid gap-1 bg-muted px-2.5 py-2">
      {facts.map(([k, v]) => (
        <div key={k} className="flex gap-2.5">
          <dt className="w-28 shrink-0 text-foreground/60">{k}</dt>
          <dd className="min-w-0 font-mono wrap-anywhere">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Who answers for the node, where it sits and what it serves, as rows of its
 * facts, each edited in place: its owner (a manager's), its compartments (an
 * admin's) and its networks (a manager's, with console control). Whether its
 * realm lets it in is `NodeAccess`, on the sheet's Access tab.
 */
export function PlacementRows({ n }: { n: NodeView }) {
  const g = useConsole()
  return (
    <div className="flex flex-col">
      <dl aria-label={`${n.name} owner and placement`} className="flex flex-col">
        <ControlRow
          label="Owner"
          info="The person responsible for this node: whoever commissioned it, until a manager transfers ownership. Ownership grants no permissions."
        >
          <OwnerEdit n={n} />
        </ControlRow>
        {n.genesis && <FallbackRow n={n} />}
        <CompartmentsRow n={n} />
        {g.canOperateRealm(n.realm) && !n.revoked && !g.cliControl && <NetworksRow n={n} />}
      </dl>
      {g.cliControl && g.canOperateRealm(n.realm) && (
        <p className="pt-2.5 text-xs/relaxed text-foreground/60">
          Console control is off on this guardian. Block {n.name}, move its compartments and set its networks from
          the conflux CLI, with a control credential from Access or the realm page.
        </p>
      )}
    </div>
  )
}

/** Whether the node's realm lets it in, and for an admin the button that changes that. */
export function NodeAccess({ n }: { n: NodeView }) {
  return (
    <dl aria-label={`${n.name} access`} className="flex flex-col">
      <AccessRow n={n} />
      <QuarantineRow n={n} />
      <IncidentResponseRow n={n} />
    </dl>
  )
}

function CompartmentsRow({ n }: { n: NodeView }) {
  const g = useConsole()
  // Sealed, and an admin's to read: where it sits says which nodes can reach which.
  const compartments = useNodeCompartments(n, g.can.realm)
  return (
    <ControlRow
      label="Compartments"
      info="Nodes exchange data only when one carries every compartment the other carries. Moving a node requires no restart."
    >
      {g.can.realm && compartments.isPending ? (
        <span className="inline-flex items-center">
          <Skeleton className="h-5 w-40" />
          <span className="sr-only">Loading compartments…</span>
        </span>
      ) : g.can.realm && compartments.error ? (
        <div className="flex flex-wrap items-center gap-2">
          <ProblemText>{compartments.error.message}</ProblemText>
          <Button variant="outline" size="xs" onClick={() => void compartments.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <CompartmentsEdit n={n} c={compartments.data} />
      )}
    </ControlRow>
  )
}

/**
 * Where a node sits, and for an admin with console control the pencil that
 * moves it, in place: the sheet's row, and each node on Access. `label`
 * names the edit where more than one is on screen.
 */
export function CompartmentsEdit({ n, c, label = "compartments" }: { n: NodeView; c: ApiCompartments | undefined; label?: string }) {
  const g = useConsole()
  const canMove = g.can.realm && !n.revoked && !g.cliControl && !!c
  const { editing, pencil, open, close } = useEditing()

  const atRest = c ? (
    <>
      <TaintsMark taints={currentTaints(c)} />
      <span className="text-muted-foreground">{c.moved ? ` · moved ${ftime(c.moved.at)}` : " · as commissioned"}</span>
    </>
  ) : n.taints === null ? (
    "Sealed · set at commissioning"
  ) : (
    <span className="font-mono">{n.taints.join(", ") || "—"}</span>
  )

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing && c ? (
        <MoveForm key={`edit:${c.moved?.gen ?? "0"}`} n={n} c={c} onDone={close} label={label} />
      ) : (
        <AtRest key="view" editLabel={canMove ? label : undefined} onEdit={open} pencil={pencil}>
          {atRest}
        </AtRest>
      )}
    </AnimatePresence>
  )
}

/**
 * Moves a node to other compartments: its realm's admin node sends a Taints
 * order, which the machine writes down, moves to and publishes. Its credential,
 * and every renewal, keep the set it was commissioned with.
 */
function MoveForm({ n, c, onDone, label }: { n: NodeView; c: ApiCompartments; onDone: () => void; label: string }) {
  const g = useConsole()
  const [typed, setTyped] = React.useState(currentTaints(c).join(", "))
  const [error, setError] = React.useState("")
  const move = useMoveTaints()

  async function save() {
    const taints = splitList(typed)
    const problem = taintsProblem(taints)
    if (problem) return setError(problem)
    try {
      await move.mutateAsync({ node: n, taints })
      g.flash(`${n.name} moved to ${taints.length ? taints.join(", ") : "the default compartment"}. The change propagates to every member of ${n.realmName}.`)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label={label}
      onSubmit={save}
      onCancel={onDone}
      pending={move.isPending}
      error={error}
      saveLabel="Move"
      pendingLabel="Moving…"
      aside={
        c.moved && (
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => setTyped(c.commissioned.join(", "))}
          >
            Use commissioned set
          </button>
        )
      }
    >
      <Facts
        facts={[
          ["Commissioned in", describeTaints(c.commissioned)],
          ...(c.moved
            ? ([["Moved", `${ftime(c.moved.at)} · ${c.moved.by} · generation ${c.moved.gen}`]] as [string, string][])
            : []),
        ]}
      />
      <Input
        aria-label="Compartments"
        aria-invalid={error ? true : undefined}
        className="font-mono"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value)
          setError("")
        }}
        placeholder="Empty for the default compartment"
        autoComplete="off"
        autoFocus
      />
      <span className="text-muted-foreground">Comma-separated; replaces the whole set.</span>
    </EditForm>
  )
}

const SOURCE: Record<ApiSubnets["source"], string> = {
  machine: "Node configuration",
  console: "This console",
  cli: "Operator CLI",
}

/** Whose list a node serves, and since when. */
function sourceOf(s: ApiSubnets) {
  const who = s.source === "cli" && s.by ? `${SOURCE.cli} (${short(s.by)})` : SOURCE[s.source]
  return s.at ? `${who} · ${ftime(s.at)}` : who
}

/**
 * What a node serves to its realm. Asking is an order to the node through
 * its realm's admin node, so it is asked only when the operator edits it, and
 * overwritten whole on Save. `conflux up --subnet` on the node takes
 * precedence.
 */
function NetworksRow({ n }: { n: NodeView }) {
  const { editing, pencil, open, close } = useEditing()
  // What the last save here left it serving, until the sheet closes.
  const [served, setServed] = React.useState<string | null>(null)
  const subnets = useNodeSubnets(n, editing)

  return (
    <ControlRow
      label="Networks"
      info={`Members of ${n.realmName} reach these networks through ${n.name}, which forwards their traffic.`}
    >
      <AnimatePresence mode="wait" initial={false}>
        {!editing ? (
          <AtRest key="view" editLabel="networks" onEdit={open} pencil={pencil}>
            {served !== null ? <span className="font-mono">{served}</span> : <span className="text-muted-foreground">Queried from {n.name} when edited</span>}
          </AtRest>
        ) : subnets.data ? (
          <ServeForm
            key={`edit:${subnets.data.at ?? "machine"}`}
            n={n}
            s={subnets.data}
            onDone={(offered) => {
              if (offered !== undefined) setServed(offered)
              close()
            }}
          />
        ) : (
          <motion.div key="asking" {...swap} className="flex min-h-6 flex-wrap items-center gap-2">
            {subnets.error ? (
              <ProblemText>{subnets.error.message}</ProblemText>
            ) : (
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Spinner aria-hidden className="size-3.5" />
                Querying {n.name} through the {n.realmName} admin node…
              </span>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              Cancel
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </ControlRow>
  )
}

function ServeForm({ n, s, onDone }: { n: NodeView; s: ApiSubnets; onDone: (offered?: string) => void }) {
  const g = useConsole()
  const [typed, setTyped] = React.useState(s.entries.join(", "))
  const [error, setError] = React.useState("")
  const set = useSetSubnets()

  async function save() {
    const subnets = splitList(typed)
    if (subnets.length > 64) return setError("A node can serve at most 64 entries.")
    if (new Set(subnets).size !== subnets.length) return setError("An entry is listed twice.")
    try {
      const done = await set.mutateAsync({ node: n, subnets })
      const offered = done.offered.length ? done.offered.join(", ") : "nothing"
      g.flash(`${n.name} serves ${offered} to ${n.realmName}.`)
      onDone(offered)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label="networks"
      onSubmit={save}
      onCancel={() => onDone()}
      pending={set.isPending}
      error={error}
      saveLabel={splitList(typed).length ? "Serve these" : "Serve nothing"}
      pendingLabel="Sending…"
    >
      <Facts
        facts={[
          ["Serving now", s.offered.length ? s.offered.join(", ") : "nothing"],
          ...(s.withheld.length
            ? ([["Withheld", `${s.withheld.join(", ")} · not present on the node at startup`]] as [string, string][])
            : []),
          ["Set by", sourceOf(s)],
        ]}
      />
      <Input
        aria-label="Serve"
        aria-invalid={error ? true : undefined}
        className="font-mono"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value)
          setError("")
        }}
        placeholder="Empty to serve no networks"
        autoComplete="off"
        autoFocus
      />
      <span className="flex items-center gap-1.5 text-muted-foreground">
        Comma-separated; replaces the whole list.
        <InfoTip label="Accepted network formats">
          An interface name, a private network the node is on, or * for all of them. Bind a network to compartments
          as lan0@finance.
        </InfoTip>
      </span>
    </EditForm>
  )
}

/**
 * A genesis node's stream-fallback listener settings, edited in place by a
 * manager (`PATCH /realms/:id/nodes/:id { fallback }`). Changing them updates
 * the fleet's advertised `fallbackPeers` at each member's next renewal and
 * restarts guardian's admin nodes; the genesis machine itself picks up a new
 * listener setting when its manifest is re-installed or restarted with the
 * matching flags.
 */
function FallbackRow({ n }: { n: NodeView }) {
  const g = useConsole()
  const canEdit = g.canOperateRealm(n.realm) && !n.revoked
  const { editing, pencil, open, close } = useEditing()
  const current = n.fallback ?? DEFAULT_GENESIS_FALLBACK
  const endpoints = previewFallbackEndpoints(n.publicAddr, current)

  return (
    <ControlRow
      label="Stream fallback"
      info="TCP TLS and/or HTTPS carriers this genesis node advertises when UDP is blocked. Managers can change these in place."
    >
      <AnimatePresence mode="wait" initial={false}>
        {editing && canEdit ? (
          <FallbackForm key={`edit:${JSON.stringify(current)}`} n={n} initial={current} onDone={close} />
        ) : (
          <AtRest key="view" editLabel={canEdit ? "stream fallback" : undefined} onEdit={open} pencil={pencil}>
            <span className="block">{describeFallback(current)}</span>
            {endpoints.length > 0 && (
              <span className="mt-0.5 block font-mono text-muted-foreground">{endpoints.join(" · ")}</span>
            )}
          </AtRest>
        )}
      </AnimatePresence>
    </ControlRow>
  )
}

function FallbackForm({ n, initial, onDone }: { n: NodeView; initial: NodeFallback; onDone: () => void }) {
  const g = useConsole()
  const [carriers, setCarriers] = React.useState<FallbackCarriers>(initial.carriers)
  const [tls, setTls] = React.useState<FallbackTls>(initial.tls)
  const [listenPort, setListenPort] = React.useState(String(initial.listenPort))
  const [domain, setDomain] = React.useState(initial.domain ?? "")
  const [path, setPath] = React.useState(initial.path)
  const [error, setError] = React.useState("")
  const [problemField, setProblemField] = React.useState<string | null>(null)
  const update = useSetNodeFallback()

  const clearError = () => {
    setError("")
    setProblemField(null)
  }

  async function save() {
    const problem = fallbackProblem({ carriers, listenPort, tls, domain, path })
    if (problem) {
      setProblemField(problem.field)
      return setError(problem.message)
    }
    const next = toFallbackPayload({ carriers, listenPort, tls, domain, path })
    try {
      await update.mutateAsync({ node: n, fallback: next })
      g.flash(`Stream fallback on ${n.name} updated (${describeFallback(next)}).`)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const baseId = `fb-${n.id}`

  return (
    <EditForm
      label="stream fallback"
      onSubmit={save}
      onCancel={onDone}
      pending={update.isPending}
      error={error}
      saveLabel="Save"
      pendingLabel="Saving…"
    >
      <div className="flex flex-col gap-2.5">
        <FormField id={`${baseId}-carriers`} label="Stream-fallback carriers">
          {(aria) => (
            <NativeSelect
              {...aria}
              className="w-full"
              value={carriers}
              autoFocus
              onChange={(e) => {
                setCarriers(e.target.value as FallbackCarriers)
                clearError()
              }}
            >
              {(["both", "tls", "https", "none"] as const).map((c) => (
                <NativeSelectOption key={c} value={c}>
                  {CARRIER_LABEL[c]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {carriers !== "none" && (
          <>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <FormField id={`${baseId}-tls`} label="Outer TLS">
                {(aria) => (
                  <NativeSelect
                    {...aria}
                    className="w-full"
                    value={tls}
                    onChange={(e) => {
                      const nextTls = e.target.value as FallbackTls
                      setTls(nextTls)
                      if (nextTls === "acme") setListenPort("443")
                      else setDomain("")
                      clearError()
                    }}
                  >
                    {(["self-signed", "acme"] as const).map((t) => (
                      <NativeSelectOption key={t} value={t}>
                        {TLS_LABEL[t]}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
              <FormField
                id={`${baseId}-port`}
                label="TCP port"
                hint={tls === "acme" ? "Locked to 443 for ACME TLS-ALPN-01." : undefined}
                problem={problemField === "c-fb-port" ? error : undefined}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    inputMode="numeric"
                    value={listenPort}
                    disabled={tls === "acme"}
                    onChange={(e) => {
                      setListenPort(e.target.value)
                      clearError()
                    }}
                    placeholder="443"
                  />
                )}
              </FormField>
            </div>
            {tls === "acme" && (
              <FormField
                id={`${baseId}-domain`}
                label="ACME domain"
                problem={problemField === "c-fb-domain" ? error : undefined}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={domain}
                    onChange={(e) => {
                      setDomain(e.target.value)
                      clearError()
                    }}
                    placeholder="genesis-1.example.gov"
                    autoComplete="off"
                  />
                )}
              </FormField>
            )}
            {(carriers === "https" || carriers === "both") && (
              <FormField
                id={`${baseId}-path`}
                label="HTTPS path"
                problem={problemField === "c-fb-path" ? error : undefined}
              >
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={path}
                    onChange={(e) => {
                      setPath(e.target.value)
                      clearError()
                    }}
                    placeholder="/anchor"
                    autoComplete="off"
                  />
                )}
              </FormField>
            )}
          </>
        )}
      </div>
    </EditForm>
  )
}

/** Whether its realm lets it in, as the dot and the word, and the one button that changes that. */
function AccessRow({ n }: { n: NodeView }) {
  const g = useConsole()
  const canBlock = g.can.realm && !g.cliControl
  return (
    <ControlRow label="Access" info="A blocked node is rejected by every member of its realm at once, without waiting for its credential to expire.">
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <StateMark state={n.block ? { tone: "bad", word: "Blocked" } : { tone: "ok", word: "Not blocked" }} className="text-sm" />
          {n.block && (
            <span className="wrap-anywhere text-muted-foreground">
              Since {ftime(n.block.since)} · {n.block.until ? `until ${ftime(n.block.until)}` : "until unblocked"} · “{n.block.reason}”
            </span>
          )}
        </span>
        {canBlock &&
          (n.block ? (
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "unblock", nodeId: n.id })}>
              Unblock
            </Button>
          ) : (
            <Button size="sm" variant="destructive" onClick={() => g.openModal({ kind: "block", nodeId: n.id })}>
              <BanIcon data-icon="inline-start" />
              Block node
            </Button>
          ))}
      </div>
    </ControlRow>
  )
}

/** Whether the node is soft-quarantined, and for an admin with console control the button to change it. */
function QuarantineRow({ n }: { n: NodeView }) {
  const g = useConsole()
  const canQuarantine = g.can.incidentOrder && !g.cliControl
  const q = n.quarantine
  return (
    <ControlRow
      label="Quarantine"
      info="Soft quarantine cuts off overlay data traffic except allowlisted remediation peers, prefixes, and compartments while keeping policy and order sync alive."
    >
      <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <StateMark
            state={q ? { tone: "warn", word: "Quarantined" } : { tone: "ok", word: "Not quarantined" }}
            className="text-sm"
          />
          {q && (
            <span className="wrap-anywhere text-muted-foreground">
              Since {ftime(q.since)} · {q.until ? `until ${ftime(q.until)}` : "until lifted"} · “{q.reason}”
              {q.allowPeers.length || q.allowPrefixes.length || q.allowTaintCount
                ? ` · allows ${q.allowPeers.length} peer${q.allowPeers.length === 1 ? "" : "s"}, ${q.allowPrefixes.length} prefix${q.allowPrefixes.length === 1 ? "" : "es"}, ${q.allowTaintCount} compartment${q.allowTaintCount === 1 ? "" : "s"}`
                : ""}
            </span>
          )}
        </span>
        {canQuarantine &&
          (q ? (
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "unquarantine", nodeId: n.id })}>
              Unquarantine
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "quarantine", nodeId: n.id })}>
              Quarantine
            </Button>
          ))}
      </div>
    </ControlRow>
  )
}

/** One-time incident-response orders (admin + console control) and standing-telemetry snapshot (auditor+). */
function IncidentResponseRow({ n }: { n: NodeView }) {
  const g = useConsole()
  const canOrder = g.can.incidentOrder && !g.cliControl && !n.revoked
  const canSnapshot = g.can.snapshot && !n.revoked
  if (!canOrder && !canSnapshot) return null
  return (
    <ControlRow
      label="Incident response"
      info="Kill active flows or rekey ML-KEM sessions via console policy orders. Forensic snapshots use standing telemetry and work even when console control is off."
    >
      <div className="flex flex-wrap items-center gap-2">
        {canOrder && (
          <>
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "kill-flows", nodeId: n.id })}>
              Kill flows
            </Button>
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "rekey", nodeId: n.id })}>
              Rekey
            </Button>
          </>
        )}
        {canSnapshot && (
          <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "snapshot", nodeId: n.id })}>
            Snapshot
          </Button>
        )}
      </div>
    </ControlRow>
  )
}
