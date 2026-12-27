"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import Link from "next/link"
import { DownloadIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { TabsContent } from "@/components/ui/tabs"
import { Algorithm } from "@/components/console/class-mark"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { MECH_LABEL } from "@/components/console/defence-vocabulary"
import { confluxVerb } from "@/components/console/inventory/vocabulary"
import { NodeAccess, PlacementRows } from "@/components/console/node-controls"
import {
  Eyebrow,
  FactGrid,
  FactList,
  linkText,
  Loading,
  LoadOlder,
  Meter,
  SheetSection,
  softBadge,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  UnderlineTabs,
} from "@/components/console/primitives"
import { FlowsTab } from "@/components/console/node-telemetry/flows-tab"
import { machineState, REACH_SAID, realmHref, StateMark } from "@/components/console/protect/vocabulary"
import { ACTION, ControlOutcome, detailOf } from "@/components/console/realm-control"
import { useCertificates } from "@/hooks/use-certificates"
import { useNodeControlEvents } from "@/hooks/use-control"
import { useDefenceCatches, useDefenceOverview } from "@/hooks/use-defence"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import { useNode } from "@/hooks/use-nodes"
import { RENEWAL_COUNT_CAP, renewalsCsvHref, useRenewalHistory } from "@/hooks/use-renewals"
import { daysLeft, fdate, ftime, plural } from "@/lib/guardian/format"
import { meterTone, riskTone, toneBadge } from "@/lib/guardian/tone"
import { useConsole, type NodeView } from "@/hooks/use-console"
import type { NodeTelemetry, RenewalRecord } from "@/lib/guardian/types"
import type { NodeTab } from "@/stores/ui"
import { EmptyState, ReadError } from "@/components/console/states"

/**
 * Its history is charted with recharts, which nothing else on most pages
 * needs: loaded when the Telemetry tab first opens, not with every page.
 */
const MetricsTab = dynamic(() => import("@/components/console/node-telemetry/metrics-tab").then((m) => m.MetricsTab), {
  loading: () => <Loading label="Loading telemetry…" lines={4} />,
})

/**
 * One node: its name, its state and its credential's level always in view,
 * then its tabs under an underline, each scrolling on its own — its credential,
 * owner and placement and what it was commissioned as, its telemetry, its
 * flows, its access and the record of it, and its renewals — and, for a
 * manager, Revoke node and its manifest in the footer.
 */
export function NodeSheet() {
  const g = useConsole()
  // Kept while the sheet animates closed, and let go of once it has: its read goes with it.
  const [shownId, forget] = useLatest(g.state.drawer)
  const listed = shownId ? g.nodeById(shownId) : undefined
  // Its own key, seeded from its overlay realm's map, so the sheet never opens empty.
  const node = useNode(listed?.realm, listed?.id).data ?? listed
  // Focus opens on the tab shown, above the part that scrolls.
  const tabRef = React.useRef<HTMLButtonElement>(null)
  // A phone gets it from the bottom, where the thumb is, up to just under the top.
  const phone = useIsMobile()

  return (
    <Sheet
      open={g.state.drawer !== null}
      onOpenChange={(open) => !open && g.closeNode()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        initialFocus={tabRef}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        {/* Keyed, so another node chosen while the sheet is open starts afresh:
            an open edit, a typed set or networks shown are never carried over. */}
        {node && <NodeSheetBody key={node.id} n={g.nodeView(node)} tabRef={tabRef} />}
      </SheetContent>
    </Sheet>
  )
}

/** Why a node says nothing, in a few words after its state. */
function silentWhy(t: Extract<NodeTelemetry, { silent: true }>) {
  if (t.detail) return t.detail
  if (t.why === "never reported") return "no telemetry received yet"
  if (t.why === "export off") return "no in-band response, and no OTLP export"
  return ""
}

/** A node's renewals as its tab counts them: at the API's cap, "999+", since the count stops there. */
function renewalsCounted(n: number | undefined) {
  if (n === undefined) return undefined
  return n >= RENEWAL_COUNT_CAP ? `${RENEWAL_COUNT_CAP - 1}+` : n
}

/** Its credential in words, where it needs someone: "Credential expires in 3 days". */
function credentialSaid(n: NodeView) {
  if (n.revoked || n.credTone === "default") return null
  return n.days < 0 ? `Credential expired ${plural(-n.days, "day")} ago` : `Credential expires in ${plural(n.days, "day")}`
}

function NodeSheetBody({ n, tabRef }: { n: NodeView; tabRef: React.Ref<HTMLButtonElement> }) {
  const g = useConsole()
  const t = g.telemetryOf(n)
  const state = machineState(n, t)
  const cred = credentialSaid(n)

  const tabs: { value: NodeTab; label: string; count?: number | string; body: React.ReactNode }[] = [
    { value: "overview", label: "Overview", body: <OverviewTab n={n} /> },
    ...(g.can.defenseRead && g.hasCap("defense") && n.defense
      ? [{ value: "defence" as const, label: "Defence", body: <DefenceTab n={n} /> }]
      : []),
    { value: "telemetry", label: "Telemetry", body: <MetricsTab n={n} /> },
    // Who it talks to, what was done to it, and its renewal record: managers (for their realms) and admins.
    ...(g.can.realmAudit
      ? [
          { value: "flows" as const, label: "Flows", body: <FlowsTab n={n} /> },
          { value: "access" as const, label: "Access", body: <AccessTab n={n} /> },
          {
            value: "renewals" as const,
            label: "Renewals",
            count: renewalsCounted(g.renewalCountOf(n.id)),
            body: <RenewalsTab n={n} />,
          },
        ]
      : []),
  ]
  const tab = tabs.some((x) => x.value === g.state.drawerTab) ? g.state.drawerTab : "overview"

  return (
    <>
      <SheetHeader className="gap-1 border-b px-4 py-3.5 pr-12 sm:px-5">
        <Eyebrow className="text-foreground/60">
          {n.genesis ? "Genesis node" : "Node"} ·{" "}
          {g.can.realmPages ? (
            <Link href={realmHref(n.realm)} onClick={() => g.closeNode()} className={cn(linkText, "text-xs font-medium underline")}>
              {n.realmName}
            </Link>
          ) : (
            <span className="text-xs font-medium">{n.realmName}</span>
          )}
        </Eyebrow>
        <SheetTitle className="font-mono text-xl font-semibold">{n.name}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <StateMark state={state} className="font-medium" />
          {n.genesis && (
            <Badge variant="secondary" className={softBadge}>
              Seed · Relay
            </Badge>
          )}
          {n.gateway && (
            <Badge variant="secondary" className={softBadge}>
              {n.exit ? "Gateway · Internet exit" : "Gateway"}
            </Badge>
          )}
          {n.observer && (
            <Badge variant="secondary" className={softBadge}>
              Observer only
            </Badge>
          )}
          {n.defense && (
            <Badge variant="secondary" className={softBadge}>
              Defence
            </Badge>
          )}
          {n.dataNode && (
            <Badge variant="secondary" className={softBadge}>
              Storage node
            </Badge>
          )}
          {/* Revoked outranks blocked in the word; a block still in force is said beside it. */}
          {n.revoked && n.block && (
            <Badge variant="outline" className={toneBadge.bad}>
              Blocked
            </Badge>
          )}
          {n.revoked ? (
            <span className="text-muted-foreground">
              {n.revokedAt ? `${ftime(n.revokedAt)} · ` : ""}by {n.revokedBy}
            </span>
          ) : t.silent ? (
            silentWhy(t) && <span className="text-muted-foreground">{silentWhy(t)}</span>
          ) : (
            <span className="text-muted-foreground">
              {REACH_SAID[t.reach]} · last seen {t.last}
            </span>
          )}
          {cred && (
            <>
              <span aria-hidden className="text-muted-foreground max-sm:hidden">
                ·
              </span>
              <StateMark state={{ tone: n.credTone, word: cred }} className="font-medium" />
            </>
          )}
        </div>
        {n.desc && <SheetDescription>{n.desc}</SheetDescription>}
      </SheetHeader>

      <UnderlineTabs
        label={n.name}
        value={tab}
        onValueChange={(v) => g.setDrawerTab(v)}
        items={tabs.map((x) => ({ value: x.value, label: x.label, count: x.count }))}
        activeRef={tabRef}
        className="px-4 sm:px-5"
        panels={tabs.map((x) => (
          <TabsContent
            key={x.value}
            value={x.value}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-6 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5"
          >
            {x.body}
          </TabsContent>
        ))}
      />

      {(g.canOperateRealm(n.realm) || (g.isUserOnly && !n.revoked)) && (
        <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3 sm:px-5">
          {g.canOperateRealm(n.realm) ? (
            n.revoked ? (
              <Button variant="destructive" onClick={() => g.openModal({ kind: "delete-node", nodeId: n.id })}>
                Delete node
              </Button>
            ) : (
              <>
                <Button variant="destructive" onClick={() => g.openModal({ kind: "revoke", nodeId: n.id })}>
                  Revoke node
                </Button>
                <Button variant="outline" className="ml-auto" onClick={() => g.openModal({ kind: "manifest", nodeId: n.id, reissue: true })}>
                  <DownloadIcon data-icon="inline-start" />
                  Download manifest again
                </Button>
              </>
            )
          ) : (
            <Button variant="outline" className="ml-auto" onClick={() => g.openModal({ kind: "manifest", nodeId: n.id, reissue: true })}>
              <DownloadIcon data-icon="inline-start" />
              Download manifest
            </Button>
          )}
        </SheetFooter>
      )}
    </>
  )
}

/** Its credential's level, in the words of its badge; none once it is revoked, which its state already says. */
function credentialBadge(n: NodeView) {
  if (n.revoked) return null
  if (n.days < 0) return { tone: "bad" as const, word: "Expired" }
  if (n.days <= 7) return { tone: "warn" as const, word: "Within 7 days" }
  return { tone: "ok" as const, word: "Valid" }
}

/** Its credential first, then who answers for it and where it sits, what it was commissioned as, and its client certificate. */
function OverviewTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const d = n.days
  const level = credentialBadge(n)
  const credNote = n.revoked
    ? `Revoked ${n.revokedAt ? ftime(n.revokedAt) : ""} by ${n.revokedBy}. Its next renewal will be refused; it stops working when its current credential expires.`
    : n.genesis
      ? "Renewed by this guardian with the guardian realm's root key. Its public address is in the bootstrap list of every manifest."
      : "Renews automatically against this guardian. Its validity is capped by its sub-realm's delegation, not by this guardian's credential."

  return (
    <div aria-label={`${n.name} details`} role="region" className="flex flex-col gap-7">
      <SheetSection
        id={`${n.id}-credential`}
        title="Credential"
        meta={`Node credential · ${plural(g.credDays, "day")} from each renewal`}
        info={{ label: "About this credential", text: credNote }}
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(d)}</span>
          <span className="text-sm text-muted-foreground">
            {d < 0 ? "days since it expired" : "days left"} · not after {fdate(n.notAfter)}
          </span>
          {level && (
            <Badge variant="outline" className={cn(toneBadge[level.tone], "ml-auto self-center")}>
              {level.word}
            </Badge>
          )}
        </div>
        <Meter value={n.pct} tone={meterTone(n.credTone)} label={`Credential remaining: ${Math.max(0, d)} of ${g.credDays} days`} />
        <FactList
          className="mt-1"
          keyClassName="w-28"
          wrap
          facts={[
            { k: "Last renewed", v: n.lastRenewed ? `${ftime(n.lastRenewed)} · ${n.renewedAgo}` : "Not yet" },
            {
              k: "Renews",
              v: n.revoked
                ? "Not any more: its next renewal is refused"
                : n.genesis
                  ? "Automatically against this guardian, with the guardian realm's root key"
                  : `Automatically against this guardian; validity capped by the ${n.realmName} delegation`,
            },
            {
              k: n.revoked ? "Until" : "After expiry",
              v: n.revoked ? `It works until ${fdate(n.notAfter)}, when its current credential expires` : "It can still renew, and keeps its AnchorID and address",
            },
          ].map((f) => ({ ...f, v: <span className="font-sans">{f.v}</span> }))}
        />
      </SheetSection>

      <SheetSection id={`${n.id}-placement`} title="Owner and placement">
        <PlacementRows n={n} />
      </SheetSection>

      <SheetSection id={`${n.id}-details`} title="Details" meta="Set at commissioning">
        <FactGrid
          className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-2"
          facts={[
            {
              k: "Overlay address",
              v: n.address ? (
                <span className="flex items-center gap-1 text-sm">
                  {n.address}
                  <CopyButton value={n.address} label="Copy overlay address" />
                </span>
              ) : n.genesis ? (
                <span className="font-sans text-muted-foreground">None · seed mode</span>
              ) : n.gateway ? (
                <span className="font-sans text-muted-foreground">None · gateway mode</span>
              ) : n.observer ? (
                <span className="font-sans text-muted-foreground">None · observer only</span>
              ) : (
                "Allocated on first renewal"
              ),
            },
            {
              k: "Public address",
              v: n.publicAddr ?? <span className="font-sans text-muted-foreground">Not used by members</span>,
            },
            { k: "Commissioned", v: `${ftime(n.issuedAt)} · ${n.issuedBy}` },
            {
              k: "Telemetry export",
              v: <span className="font-sans">{n.exports ? (n.flows ? "OTLP · flow records" : "OTLP · no flow records") : "None (no OTLP export)"}</span>,
            },
            {
              k: "AnchorID",
              wide: true,
              v: (
                <span className="flex items-start gap-1">
                  <span className="min-w-0 wrap-anywhere">{n.anchor}</span>
                  <CopyButton value={n.anchor} label="Copy AnchorID" />
                </span>
              ),
            },
          ]}
        />
      </SheetSection>

      {g.can.manage && <ClientCertificate n={n} />}
    </div>
  )
}

/** Active protections, host-defence CLI metrics, caught probes, and host CLI inspection for a defence node. */
function DefenceTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const enabled = g.can.defenseRead && g.hasCap("defense")
  const overview = useDefenceOverview(enabled)
  const catchesQ = useDefenceCatches({ realm: n.realm, node: n.id }, enabled)

  if (overview.isPending) return <Loading label="Loading defence details…" lines={4} />
  if (overview.error) {
    return <ReadError title="Defence details could not be loaded" error={overview.error} retry={overview} className="p-0" />
  }

  const nodeBindings = (overview.data?.bindings ?? []).filter((b) => b.nodeId === n.id)
  const nodeCatches = catchesQ.data?.catches ?? []
  const hostDefenseMetrics = overview.data?.hostDefenseByNode?.[n.id]
  const cliCmd = "conflux host-defense"

  return (
    <div className="flex flex-col gap-7">
      {hostDefenseMetrics && (
        <SheetSection id={`${n.id}-host-defense`} title="Host defence metrics" meta="Live node CLI counters">
          <FactGrid
            className="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3"
            facts={[
              { k: "Live CLI bindings", v: String(hostDefenseMetrics.bindings) },
              { k: "Active CLI connections", v: String(hostDefenseMetrics.activeConnections) },
              { k: "Host defence hits", v: String(hostDefenseMetrics.hitsTotal) },
            ]}
          />
        </SheetSection>
      )}

      <SheetSection id={`${n.id}-protections`} title="Active protections" meta={plural(nodeBindings.length, "protection")}>
        {nodeBindings.length === 0 ? (
          <p className="border border-dashed px-4 py-5 text-center text-xs text-muted-foreground">
            No protections are currently bound to {n.name}.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {nodeBindings.map((b) => (
              <div key={b.id} className="space-y-2 border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{b.title}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className={toneBadge[b.source === "guardian" ? "ok" : "muted"]}>
                      {b.source === "guardian" ? "Guardian" : "Node CLI"}
                    </Badge>
                    <Badge variant="outline" className={toneBadge.muted}>
                      {MECH_LABEL[b.kind]}
                    </Badge>
                  </div>
                </div>
                <p className="font-mono text-xs text-muted-foreground">{b.target}</p>
                {b.config.length > 0 && (
                  <FactGrid
                    className="grid-cols-1 border-t pt-2 sm:grid-cols-2 lg:grid-cols-2"
                    facts={b.config.map((item) => ({ k: item.k, v: item.v }))}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </SheetSection>

      <SheetSection
        id={`${n.id}-caught`}
        title="Caught"
        meta={catchesQ.isPending || catchesQ.error ? undefined : plural(nodeCatches.length, "catch", "catches")}
      >
        {catchesQ.isPending ? (
          <Loading label="Loading node catches…" lines={3} />
        ) : catchesQ.error ? (
          <ReadError title="Catches could not be loaded" error={catchesQ.error} retry={catchesQ} className="p-0" />
        ) : nodeCatches.length === 0 ? (
          <EmptyState icon={<ShieldCheckIcon />} title="Nothing caught on this node" className="py-8">
            Probes hitting bound decoys, tarpits, or host-defence listeners will appear here.
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-3">
            {nodeCatches.map((c) => (
              <div key={c.id} className="space-y-1.5 border p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className={toneBadge[riskTone[c.severity]]}>
                      <span className="capitalize">{c.severity}</span>
                    </Badge>
                    <Badge variant="outline" className={toneBadge.muted}>
                      {MECH_LABEL[c.mechanism]}
                    </Badge>
                  </div>
                  <span className="text-muted-foreground tabular-nums">{ftime(c.at)}</span>
                </div>
                <p className="text-sm font-medium">{c.summary}</p>
                <p className="text-muted-foreground">{c.detail}</p>
                <p className="font-mono text-muted-foreground">
                  {c.sourceAddr} → {c.dst} ({c.proto}) · {c.actionTaken}
                </p>
                {(c.probeDetail || c.payloadSample) && (
                  <div className="space-y-1 border-t pt-2">
                    {c.probeDetail && (
                      <p className="wrap-anywhere">
                        <span className="font-medium text-muted-foreground">Tried: </span>
                        <span className="font-mono text-foreground">{c.probeDetail}</span>
                      </p>
                    )}
                    {c.payloadSample && (
                      <div className="space-y-0.5">
                        <span className="font-medium text-muted-foreground">Sent:</span>
                        <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all bg-muted/40 px-2 py-1.5 font-mono text-xs text-foreground">
                          {c.payloadSample}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </SheetSection>

      <SheetSection id={`${n.id}-cli`} title="Setup & CLI" meta="Run on the node host">
        <p className="text-xs/relaxed text-muted-foreground">
          Inspect active host-defence listeners and local catch counters directly on the node host.
        </p>
        <div className="relative">
          <CodeBlock lines={[cliCmd]} className="pr-10 text-xs" />
          <CopyButton value={cliCmd} label="Copy status command" className="absolute top-1.5 right-1.5 dark" />
        </div>
      </SheetSection>
    </div>
  )
}

/** The client certificate this guardian issued in its name, if any: the newest one still live. */
function ClientCertificate({ n }: { n: NodeView }) {
  const g = useConsole()
  const certificates = useCertificates({ enabled: g.can.manage, poll: false })
  const cert = Object.values(certificates.data ?? {})
    .filter((c) => c.commonName === n.name && c.profile !== "server" && c.status !== "revoked")
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))[0]
  if (!cert) return null
  const days = daysLeft(cert.notAfter)
  const open = () => {
    g.closeNode()
    g.openCertificate(cert.serial)
  }
  return (
    <SheetSection id={`${n.id}-certificate`} title="Client certificate" meta="Common name matches this node">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 bg-card px-3 py-2.5 ring-1 ring-foreground/10 sm:grid-cols-[minmax(0,1fr)_auto_3rem_auto]">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-mono font-medium">{cert.commonName}</span>
          <span className="truncate text-xs text-muted-foreground">
            {cert.issuer} · issued {fdate(cert.issuedAt)}
          </span>
        </span>
        <Algorithm name={cert.keyAlgorithm} cls={cert.keyClass} className="text-xs max-sm:col-start-1" />
        <span className="text-right font-mono text-xs tabular-nums max-sm:row-start-1 max-sm:col-start-2">{days < 0 ? "Expired" : `${days} d`}</span>
        <Button size="sm" variant="outline" onClick={open} className="max-sm:col-start-2 max-sm:row-start-2">
          Open certificate
        </Button>
      </div>
    </SheetSection>
  )
}

/** Whether its realm lets it in, and every action taken on it there. An auditor's and up. */
function AccessTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const events = useNodeControlEvents(n, g.can.realmAudit)
  const mine = events.data ?? []

  return (
    <div className="flex flex-col gap-7">
      <SheetSection id={`${n.id}-access`} title="Realm access" meta={`Whether members of ${n.realmName} accept it`}>
        <NodeAccess n={n} />
      </SheetSection>
      <SheetSection id={`${n.id}-record`} title="Control activity" meta="Newest first, including refusals">
        {events.isPending ? (
          <Loading label="Loading activity…" lines={3} />
        ) : events.error ? (
          <ReadError title="Control activity could not be loaded" error={events.error} retry={events} className="p-0" />
        ) : mine.length === 0 && !events.hasNextPage ? (
          <p className="border border-dashed px-4 py-5 text-center text-xs text-muted-foreground">No control actions recorded for {n.name}.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <ul className="flex flex-col text-xs">
              {mine.map((e) => (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 border-b py-2">
                  <span className="w-24 shrink-0 font-mono text-muted-foreground">{ftime(e.at)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                    {" · "}
                    <ControlOutcome outcome={e.outcome} className="align-middle" />
                    <span className="block wrap-anywhere text-muted-foreground">{detailOf(e) || "—"}</span>
                  </span>
                  <span className="font-mono text-muted-foreground">{e.sourceAddr ?? "—"}</span>
                </li>
              ))}
            </ul>
            {events.hasNextPage && (
              <LoadOlder what="actions" reading={events.isFetchingNextPage} onLoad={() => void events.fetchNextPage()} />
            )}
          </div>
        )}
      </SheetSection>
    </div>
  )
}

/** Its renewals: an auditor's and up read the record and its CSV, a user when it last renewed. */
function RenewalsTab({ n }: { n: NodeView }) {
  const g = useConsole()
  return (
    <SheetSection
      id={`${n.id}-renewals`}
      title="Renewals"
      meta="Newest first"
      action={
        g.can.realmAudit && (
          <a href={renewalsCsvHref(n.realm, { node: n.id })} download className={cn(linkText, "flex items-center gap-1.5 text-xs font-medium")}>
            <DownloadIcon aria-hidden className="size-3.5" />
            Export CSV
          </a>
        )
      }
    >
      {g.can.realmAudit ? (
        <RenewalRecordOf n={n} />
      ) : (
        <p className="text-sm text-foreground/60">
          Last renewed {n.renewedAgo}. Refusal reasons and source addresses require the Manager or Admin role.
        </p>
      )}
    </SheetSection>
  )
}

/** Its last renewal, and every one before it on its realm's record, newest first, a page at a time. */
function RenewalRecordOf({ n }: { n: NodeView }) {
  const g = useConsole()
  const record = useRenewalHistory(n.realm, { node: n.id }, g.can.realmAudit)
  const renewals = record.data ?? []
  const line = (r: RenewalRecord) => (r.outcome === "renewed" ? `Renewed · ${g.credDays} days` : `Refused · ${r.reason}`)

  if (record.isPending) return <Loading label="Loading renewals…" lines={4} />
  if (record.error) return <ReadError title="Renewals could not be loaded" error={record.error} retry={record} className="p-0" />
  if (!renewals.length) {
    return (
      <p className="text-xs text-muted-foreground">
        No renewals yet. The node renews automatically once {confluxVerb(n)} is running.
      </p>
    )
  }

  const [last] = renewals
  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2.5 text-xs">
        <span className="w-26 shrink-0 text-muted-foreground">Last renewal</span>
        <StatusDot tone={last.outcome === "renewed" ? "ok" : "warn"} label={last.outcome === "renewed" ? "Renewed" : "Refused"} />
        <span className="min-w-0 flex-1">
          {line(last)} · <span className="font-mono text-muted-foreground">{ftime(last.at)}</span>
        </span>
      </div>
      <Table className="text-xs ring-1 ring-foreground/10">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={cn(tableHead, "w-28")}>When (UTC)</TableHead>
            <TableHead className={tableHead}>Outcome</TableHead>
            <TableHead className={cn(tableHead, "w-28")}>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {renewals.map((r, i) => (
            <TableRow
              key={`${r.at}:${r.outcome}:${i}`}
              className={cn("hover:bg-transparent", r.outcome === "refused" && "bg-destructive/4")}
            >
              <TableCell className={cn(tableCell, "font-mono text-muted-foreground")}>{ftime(r.at)}</TableCell>
              <TableCell className={cn(tableCell, "whitespace-normal")}>
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={r.outcome === "renewed" ? "ok" : "warn"} />
                  {line(r)}
                </span>
              </TableCell>
              <TableCell className={cn(tableCell, "font-mono")}>{r.source}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {record.hasNextPage && <LoadOlder what="renewals" reading={record.isFetchingNextPage} onLoad={() => void record.fetchNextPage()} />}
    </div>
  )
}
