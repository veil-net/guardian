"use client"

import Link from "next/link"
import { BoxIcon, KeyRoundIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ControlCredentialCard } from "@/components/console/control-credential"
import { useFallbackRealm } from "@/components/console/discover/scope"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { RequireCapability } from "@/components/console/section-disabled"
import { InfoTip } from "@/components/console/info-tip"
import { ALL_REALMS } from "@/components/console/inventory/vocabulary"
import { currentTaints } from "@/components/console/node-controls"
import { linkText, Loading, LoadOlder, Note, Page, PageHeader, PanelHeader, StatusDot } from "@/components/console/primitives"
import { exchange, ReachGrid } from "@/components/console/reach-grid"
import { BlocksCard, ControlActivity, QuarantinesCard } from "@/components/console/realm-control"
import { RealmScope, useScopedParams } from "@/components/console/realm-scope"
import { useControlEvents, useRealmCompartments } from "@/hooks/use-control"
import { useConsole, type RealmView } from "@/hooks/use-console"
import type { ApiRealmCompartments } from "@/lib/guardian/api-types"
import { ago, plural } from "@/lib/guardian/format"
import { emptyCard, EmptyState, ReadError, RoleRequired } from "@/components/console/states"

/**
 * Access, one realm at a time: where each node sits and so which nodes can
 * reach each other (an admin's), the nodes blocked, the networks last set from
 * here, and every order an operator gave (an auditor's and up) — with, where
 * console control is off, the credential to act from the CLI.
 */
export function AccessView() {
  const g = useConsole()
  return (
    <RequireCapability capability="network">
      {!g.can.protect ? (
        <Page>
          <PageHeader title="Access" description="Compartments, blocks and control orders." />
          <RoleRequired title="Manager or User role required">
            Network fleet operations are not part of the Auditor role.
          </RoleRequired>
        </Page>
      ) : g.isUserOnly ? (
        <Page>
          <PageHeader title="Access" description="Compartments, blocks and control orders." />
          <RoleRequired title="Manager role required">Your nodes are under Nodes.</RoleRequired>
        </Page>
      ) : (
        <RequireCredential>
          <Access />
        </RequireCredential>
      )}
    </RequireCapability>
  )
}

function Access() {
  const g = useConsole()
  // One realm at a time: the scope's, or the first sub-realm while the scope is every realm.
  const fallback = useFallbackRealm()
  const [params] = useScopedParams(
    (_, realm) => ({ realm: realm === ALL_REALMS ? "" : realm }),
    (p) => `/network/access${p.realm ? `?realm=${encodeURIComponent(p.realm)}` : ""}`
  )
  const realmId = params.realm || fallback
  const realm = g.realms.find((r) => r.id === realmId)
  // Sealed, and an admin's to read: where each node sits says which nodes can reach which.
  const compartments = useRealmCompartments(realmId, g.can.realm && !!realm)
  if (!realm)
    return (
      <Page>
        <PageHeader title="Access" description="Compartments, blocks and control orders." />
        <EmptyState icon={<BoxIcon />} title="No realms available" className={emptyCard}>
          {g.isUserOnly
            ? "You do not own any active nodes yet. Once a manager assigns a node to you, its realm access rules appear here."
            : "No active sub-realms are currently allocated to your account."}
        </EmptyState>
      </Page>
    )
  const r = g.realmView(realm)
  const rows = Object.values(compartments.data ?? {}).sort((a, b) => a.name.localeCompare(b.name))

  return (
    <Page>
      <PageHeader
        title="Access"
        scope={<RealmScope place="page" />}
        description={`Compartments, blocks, quarantines and control orders for nodes in ${r.label}.`}
        info={{
          label: "About access",
          text: "Each realm's admin node issues every control order: it signs node compartments, holds blocks and soft quarantines in force, and sets the networks a node serves. Every member enforces them.",
        }}
      >
        <span className="flex items-center gap-2 text-xs text-foreground/60">
          <StatusDot tone={g.cliControl ? "muted" : "ok"} className="size-2" />
          {g.cliControl ? "Control from the CLI" : "Control from this console"}
        </span>
        {g.cliControl && g.canOperateRealm(r.id) && (
          <Button onClick={() => g.openModal({ kind: "control-credential", realmId: r.id })}>
            <KeyRoundIcon data-icon="inline-start" />
            Issue control credential
          </Button>
        )}
      </PageHeader>

      <AccessTiles
        r={r}
        rows={g.can.realm ? rows : null}
        compartmentsPending={g.can.realm && compartments.isPending}
      />

      {g.can.realm &&
        (compartments.isPending ? (
          <Card className="gap-0 py-0">
            <Loading label="Loading compartments…" lines={4} className="p-4" />
          </Card>
        ) : compartments.error ? (
          <Card className="gap-0 py-0">
            <ReadError title="Compartments could not be loaded" error={compartments.error} retry={compartments} />
          </Card>
        ) : rows.length === 0 ? (
          <Note>No active nodes in {r.label}.</Note>
        ) : (
          <ReachGrid r={r} rows={rows} />
        ))}

      <div className="flex flex-wrap items-start gap-4">
        <BlocksCard r={r} title="Blocks in force" className="min-w-0 grow basis-105" />
        <QuarantinesCard r={r} title="Quarantines in force" className="min-w-0 grow basis-105" />
        {g.can.realmAudit && <NetworksServed r={r} className="min-w-0 grow basis-105" />}
        {g.cliControl && g.canOperateRealm(r.id) && <ControlCredentialCard r={r} issue={false} className="min-w-0 grow basis-105" />}
      </div>

      {g.can.realmAudit && <ControlActivity r={r} />}
    </Page>
  )
}

/**
 * Access at a glance: where the nodes sit and who reaches whom (an admin's,
 * from the compartments), the blocks in force, and where control is given from.
 */
function AccessTiles({
  r,
  rows,
  compartmentsPending,
}: {
  r: RealmView
  rows: ApiRealmCompartments[] | null
  compartmentsPending: boolean
}) {
  const g = useConsole()
  const blocks = g.blocksOf(r.id).blocks.length
  const active = g.active.filter((n) => n.realm === r.id).length
  const tiles: Tile[] = []
  if (compartmentsPending) {
    tiles.push(
      { key: "compartments", label: "Compartments", state: "loading", figure: 0, context: "" },
      { key: "reach", label: "Reachability", state: "loading", figure: 0, context: "" }
    )
  } else if (rows?.length) {
    const sets = rows.map(currentTaints)
    const groups = new Set(sets.flat()).size + (sets.some((x) => !x.length) ? 1 : 0)
    const moved = rows.filter((c) => c.moved).length
    let pairs = 0
    let apart = 0
    for (let i = 0; i < sets.length; i++)
      for (let j = i + 1; j < sets.length; j++) {
        pairs++
        if (!exchange(sets[i], sets[j])) apart++
      }
    tiles.push(
      {
        key: "compartments",
        label: "Compartments",
        figure: groups,
        context: `${groups === 1 ? "compartment" : "compartments"} · ${plural(rows.length, "node")}`,
        bar: {
          label: `${rows.length - moved} as commissioned, ${moved} moved`,
          parts: [
            { key: "commissioned", value: rows.length - moved, tone: "ok" },
            { key: "moved", value: moved, tone: "default" },
          ],
        },
        counts: [
          { key: "commissioned", n: rows.length - moved, word: "as commissioned" },
          { key: "moved", n: moved, word: "moved" },
        ],
      },
      rows.length < 2
        ? {
            key: "reach",
            label: "Reachability",
            figure: "—",
            context: "Only 1 active node",
          }
        : {
            key: "reach",
            label: "Reachability",
            figure: pairs - apart,
            context: `of ${plural(pairs, "pair")} can exchange data`,
            bar: {
              label: `${pairs - apart} pairs can exchange data, ${apart} cannot`,
              parts: [
                { key: "yes", value: pairs - apart, tone: "ok" },
                { key: "no", value: apart, tone: "muted" },
              ],
            },
            counts: [
              { key: "yes", tone: "ok", n: pairs - apart, word: "can exchange" },
              { key: "no", tone: "muted", n: apart, word: "isolated" },
            ],
          }
    )
  }
  tiles.push(
    {
      key: "blocks",
      label: "Blocks in force",
      figure: blocks,
      context: blocks === 1 ? "node blocked" : "nodes blocked",
      bar: {
        label: `${blocks} blocked, ${active - blocks} not blocked`,
        parts: [
          { key: "blocked", value: blocks, tone: "bad" },
          { key: "clear", value: Math.max(0, active - blocks), tone: "ok" },
        ],
      },
      counts: [
        ...(blocks ? [{ key: "blocked", tone: "bad" as const, n: blocks, word: "blocked" }] : []),
        { key: "clear", tone: "ok", n: Math.max(0, active - blocks), word: "not blocked" },
      ],
    },
    {
      key: "control",
      label: "Control",
      figure: g.cliControl ? "CLI" : "Console",
      context: g.cliControl ? "console control is off" : "orders sent from here",
      bar: { label: g.cliControl ? "Control from the CLI" : "Control from this console", parts: [{ key: "c", value: 1, tone: g.cliControl ? "muted" : "ok" }] },
      counts: [{ key: "what", n: "", word: g.cliControl ? "Act from conflux with a control credential" : "Block, compartments and networks" }],
    }
  )
  return <TileStrip label={`Access in ${r.label} at a glance`} tiles={tiles} />
}

/** The networks last set for each node from here, from the record: the node's own configuration takes precedence. */
function NetworksServed({ r, className }: { r: RealmView; className?: string }) {
  const g = useConsole()
  const events = useControlEvents(r.id, g.can.realmAudit)
  // The newest order to each node that went through, newest first.
  const latest = new Map<string, NonNullable<typeof events.data>[number]>()
  for (const e of events.data ?? []) if (e.action === "subnets-set" && e.outcome === "done" && e.nodeId && !latest.has(e.nodeId)) latest.set(e.nodeId, e)
  const rows = [...latest.values()]

  return (
    <Card className={cn("min-w-0 gap-0 py-0", className)}>
      <PanelHeader
        title={
          <span className="flex items-center gap-1.5">
            Networks served
            <InfoTip label="About networks served">
              As last set from this guardian. Querying a node&apos;s current networks sends it an order, so it is queried
              only when its networks are edited in its details. conflux up --subnet on the node takes precedence.
            </InfoTip>
          </span>
        }
        meta="As last set from this guardian"
      />
      {events.isPending ? (
        <Loading label="Loading activity…" shape="rows" lines={2} />
      ) : events.error ? (
        <ReadError title="Activity could not be loaded" error={events.error} retry={events} />
      ) : rows.length === 0 && !events.hasNextPage ? (
        <div className="flex flex-col gap-1 p-4">
          <p className="flex items-center gap-2 text-sm">
            <StatusDot tone="muted" className="size-2" />
            None set from this guardian for nodes in {r.label}.
          </p>
          <p className="pl-4 text-xs text-muted-foreground">
            Nodes report the networks in their own configuration on{" "}
            <Link href={`/network/telemetry?realm=${encodeURIComponent(r.id)}`} className={cn(linkText, "text-xs font-medium")}>
              Telemetry
            </Link>
            .
          </p>
        </div>
      ) : (
        <ul className="divide-y">
          {rows.map((e) => {
            const node = e.nodeId ? g.nodeById(e.nodeId) : undefined
            const offered = (e.details.offered as string[] | undefined) ?? []
            return (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-xs">
                {node ? (
                  <button
                    type="button"
                    onClick={() => g.openNode(node.id)}
                    className={cn(linkText, "w-28 shrink-0 truncate text-left font-mono font-medium")}
                  >
                    {node.name}
                  </button>
                ) : (
                  <span className="w-28 shrink-0 truncate font-mono font-medium">—</span>
                )}
                <span className="min-w-0 flex-1 font-mono wrap-anywhere">{offered.length ? offered.join(", ") : "None"}</span>
                <span className="text-muted-foreground">
                  {ago(e.at)} · {e.actor}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {/* An older order may be the last one to a node not listed yet. */}
      {!events.isPending && !events.error && events.hasNextPage && (
        <LoadOlder framed reading={events.isFetchingNextPage} onLoad={() => void events.fetchNextPage()} />
      )}
    </Card>
  )
}
