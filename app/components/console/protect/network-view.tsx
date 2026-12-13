"use client"

/**
 * Protect's network map: the realms as lit zones on a grid floor, each node a
 * block on its cell in its state's light, the delegations between them and,
 * for an auditor and up, the flows observed in the last hour. The realm list,
 * behind List view, names every node and is the way in by keyboard or screen
 * reader; a row under the pointer or in focus shows its node's tooltip here.
 *
 * The scene (`network-scene.tsx`, and three with it) loads only once a probe
 * has found WebGL2, and the probe's context is let go at once. Without WebGL,
 * or once the browser takes the scene's context away, the map is the list
 * alone. The view's state, what it drew and where its camera is are on the
 * map's card (`overview-panels.tsx`, `NetworkMap`): `data-state` (`loading`,
 * `ready`, `fallback`), `data-nodes`, `data-flows` and the rest.
 */
import * as React from "react"
import dynamic from "next/dynamic"
import { ListIcon, LocateFixedIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { cn } from "cn"

import { findingTag, findingWords, SEVERITY_TONE, type FindingMark } from "@/components/console/agent/vocabulary"
import { Segmented } from "@/components/console/primitives"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { networkLayout, nodeLight, type LayoutInput } from "@/components/console/protect/network-layout"
import type { NodeFacts, SceneControls, SceneReport, SceneView } from "@/components/console/protect/network-scene"
import { credShort, heard, machineState, reachedText } from "@/components/console/protect/vocabulary"
import { useConsole, type NodeView } from "@/hooks/use-console"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAllRealmFlows, type FlowsRead } from "@/hooks/use-telemetry"
import { fday, plural } from "@/lib/guardian/format"
import { meterTone } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

/** A node as the overview reads it: its view and its telemetry. */
export type Reading = { n: NodeView; t: NodeTelemetry }

const NetworkScene = dynamic(() => import("@/components/console/protect/network-scene").then((m) => m.NetworkScene), {
  ssr: false,
})

let webgl2: boolean | undefined

/** Whether this browser draws WebGL2, asked once a page load; the probe's context is released at once. */
function canDraw() {
  if (webgl2 === undefined) {
    try {
      const gl = document.createElement("canvas").getContext("webgl2")
      webgl2 = !!gl
      gl?.getExtension("WEBGL_lose_context")?.loseContext()
    } catch {
      webgl2 = false
    }
  }
  return webgl2
}

const never = () => () => {}

type MapState = "loading" | "ready" | "fallback"
/** How the map shows its realms: each as its nodes, or each folded into one tower. */
export type FoldMode = "nodes" | "realms"

/**
 * The view's state for the map that holds it: WebGL2 or not (unknown until
 * the browser is asked), and what the scene last said of itself.
 */
export function useNetworkView() {
  const webgl = React.useSyncExternalStore(never, canDraw, () => null)
  const [report, setReport] = React.useState<SceneReport | null>(null)
  const [where, setWhere] = React.useState<SceneView>({ camera: null, flight: false, motion: "off-screen", focus: null, lit: 0, selected: null })
  // Every realm shown as its nodes or folded into one tower, and the realms set apart from that.
  const [mode, setMode] = React.useState<FoldMode>("nodes")
  const [fold, setFold] = React.useState<Record<string, boolean>>({})
  const folded = (realm: string) => fold[realm] ?? mode === "realms"
  const show = (next: FoldMode) => {
    setMode(next)
    setFold({})
  }
  const onFold = (realm: string, f: boolean) => setFold((was) => ({ ...was, [realm]: f }))
  const state: MapState =
    webgl === false || report?.state === "fallback" ? "fallback" : report?.state === "ready" ? "ready" : "loading"
  return { webgl, state, report, onReport: setReport, where, onView: setWhere, mode, show, folded, onFold }
}

export type NetworkViewState = ReturnType<typeof useNetworkView>

/**
 * Realms or Nodes: every realm folded into one tower, or every realm's nodes.
 * With some realms folded and some not, neither is chosen.
 */
export function FoldSwitch({ view, phone = false }: { view: NetworkViewState; phone?: boolean }) {
  const g = useConsole()
  const folded = g.realms.filter((r) => view.folded(r.id)).length
  const value: FoldMode | "" = folded === g.realms.length ? "realms" : folded === 0 ? "nodes" : ""
  return (
    <Segmented<FoldMode | "">
      label="Show"
      value={value}
      onValueChange={(v) => v && view.show(v)}
      listClassName={phone ? "h-9" : undefined}
      items={[
        { value: "realms", label: "Realms" },
        { value: "nodes", label: "Nodes" },
      ]}
    />
  )
}

/**
 * List view, which lays the realm list over the map (the way in by keyboard
 * and screen reader, there while the scene loads), then zoom and back to the
 * start once the scene is drawn: ghost buttons, a finger's size on a phone.
 */
export function ViewButtons({
  controls,
  list,
  onList,
  drawn,
  phone = false,
}: {
  controls: React.RefObject<SceneControls | null>
  list: boolean
  onList: () => void
  drawn: boolean
  phone?: boolean
}) {
  const size = phone ? "icon-lg" : "icon-sm"
  const steps: [string, React.ReactNode, () => void][] = [
    ["Zoom in", <ZoomInIcon key="i" />, () => controls.current?.zoom(1)],
    ["Zoom out", <ZoomOutIcon key="o" />, () => controls.current?.zoom(-1)],
    ["Reset view", <LocateFixedIcon key="x" />, () => controls.current?.reset()],
  ]
  return (
    <div className="flex items-center gap-0.5">
      <Tooltip>
        <TooltipTrigger render={<Button variant={list ? "secondary" : "ghost"} size={size} aria-label="List view" aria-pressed={list} onClick={onList} />}>
          <ListIcon />
        </TooltipTrigger>
        <TooltipContent>List view</TooltipContent>
      </Tooltip>
      {drawn && (
        <div role="group" aria-label="View" className="flex items-center gap-0.5">
          {steps.map(([label, icon, act]) => (
            <Tooltip key={label}>
              <TooltipTrigger render={<Button variant="ghost" size={size} aria-label={label} onClick={act} />}>{icon}</TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The scene's panel: its picture, or placeholders while three loads, with
 * how to move it. The fleet comes from the console's reads and the flows from
 * one read per realm (`useAllRealmFlows`), never polled.
 */
export function NetworkView({
  view,
  readings,
  controls,
  focus,
  marks,
  className,
}: {
  view: NetworkViewState
  /** Every node with its telemetry, as the map's list reads them. */
  readings: Reading[]
  /** What the map's buttons turn and zoom. */
  controls: React.Ref<SceneControls>
  focus: string | null
  /** Each node's worst open finding, where the role reads findings: its tag over its block and its panel say it. */
  marks?: ReadonlyMap<string, FindingMark>
  className?: string
}) {
  const g = useConsole()
  const phone = useIsMobile()
  const flows = useAllRealmFlows(
    g.realms.map((r) => r.id),
    { enabled: g.can.realmAudit && view.webgl === true }
  )
  const readKey = g.can.realmAudit ? JSON.stringify(g.realms.map((r, i) => [r.id, flows.read[i] ?? "loading"])) : null
  const read = React.useMemo(() => (readKey === null ? null : new Map(JSON.parse(readKey) as [string, FlowsRead][])), [readKey])

  const revoked = new Map<string, number>()
  for (const { n } of readings) if (n.revoked) revoked.set(n.realm, (revoked.get(n.realm) ?? 0) + 1)
  const input: LayoutInput = {
    realms: g.realms.map(g.realmView).map((r) => {
      const tone = meterTone(r.tone)
      return {
        id: r.id,
        parent: r.parent,
        depth: r.depth,
        name: r.isRoot ? "guardian" : r.name,
        cidr: r.cidr,
        createdAt: r.createdAt,
        tone,
        delegation: r.isRoot
          ? ""
          : `delegation ${r.days < 0 ? "expired" : `${r.days} d`}${tone === "ok" ? "" : ` · ${fday(r.notAfter)}`}`,
        revoked: revoked.get(r.id) ?? 0,
      }
    }),
    nodes: readings
      .filter(({ n }) => !n.revoked)
      .map(({ n, t }) => {
        const light = nodeLight(n, t)
        const m = marks?.get(n.id)
        return {
        id: n.id,
        realm: n.realm,
        name: n.name,
        anchor: n.anchor,
        genesis: n.genesis,
        ...light,
        // A node with an open finding needs someone: its tag says so beside what its light says.
        tag: [light.tag, m ? findingTag(m) : ""].filter(Boolean).join(" · "),
        finding: m ? SEVERITY_TONE[m.severity] : null,
        live: !t.silent,
        cred: credShort(n),
        credTone: n.credTone,
        word: machineState(n, t).word,
        meta: [t.silent ? "" : t.reach === "symmetric NAT" ? "relayed" : reachedText(t), credShort(n)].filter(Boolean).join(" · "),
        relayed: !t.silent && t.reach === "symmetric NAT",
        relay: t.silent ? 0 : t.relay,
        }
      }),
    flows: flows.flows.map((f) => ({ node: f.node, peer: f.peer, bytes: f.bytes, client: f.client })),
    folded: g.realms.filter((r) => view.folded(r.id)).map((r) => r.id),
    gone: g.archived.map((r) => ({ id: r.id, createdAt: r.createdAt })),
  }
  // The model is made again only when what it is made of changes: a poll
  // that changes nothing, or the list's focus moving, draws nothing new.
  const key = JSON.stringify(input)
  const model = React.useMemo(() => networkLayout(JSON.parse(key) as LayoutInput), [key])

  // What each node's panel says beyond the model, made again only when its words change.
  const factsKey = JSON.stringify(
    readings
      .filter(({ n }) => !n.revoked)
      .map(({ n, t }): [string, NodeFacts] => [
        n.id,
        {
          address: n.addrShown,
          anchor: n.anchorShort,
          until: fday(n.notAfter),
          renewed: n.renewedAgo,
          owner: n.owner.username,
          desc: n.desc,
          reported: heard(t),
          uptime: t.silent ? null : t.uptime,
          conn: t.silent ? null : t.conn,
          peers: t.silent ? null : t.peers,
          finding: findingWords(marks?.get(n.id)),
        },
      ])
  )
  const facts = React.useMemo(() => new Map(JSON.parse(factsKey) as [string, NodeFacts][]), [factsKey])

  const genesis = model.members.filter((n) => n.genesis).length
  const subs = model.zones.filter((z) => !z.root).length
  const summary =
    `The network in three dimensions: the guardian realm with ${plural(genesis, "genesis node")}, ` +
    `and ${plural(subs, "sub-realm")} with ${plural(model.members.length - genesis, "member")}` +
    (model.flows.length ? `, and the last hour's flows between ${plural(model.flows.length, "pair")} of nodes` : "") +
    ". List view names every node."

  return (
    // Dark in either theme: the scene reads its colours in here.
    <div className={cn("dark relative min-w-0 overflow-hidden bg-background text-foreground", className)}>
      {view.state === "loading" && (
        <div role="status" className="absolute inset-0">
          <span className="sr-only">Loading the network map</span>
          <Skeleton aria-hidden className="size-full bg-muted/60" />
        </div>
      )}
      {view.webgl && (
        <NetworkScene
          ref={controls}
          model={model}
          focus={focus}
          summary={summary}
          read={read}
          facts={facts}
          phone={phone}
          onOpen={g.openNode}
          onFold={view.onFold}
          onReport={view.onReport}
          onView={view.onView}
        />
      )}
    </div>
  )
}
