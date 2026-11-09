"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { DownloadIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ClassTag } from "@/components/console/certificates/vocabulary"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { NodeAccess, NodeControls } from "@/components/console/node-controls"
import {
  ActiveThumb,
  Eyebrow,
  FactGrid,
  FigureList,
  Loading,
  Meter,
  StatusDot,
  tableCell,
  tableHead,
  tableHeadRow,
  thumbTrigger,
} from "@/components/console/primitives"
import { FlowsTab } from "@/components/console/node-telemetry/flows-tab"
import { Note } from "@/components/console/node-telemetry/note"
import { OwnerEdit } from "@/components/console/protect/owner"
import { machineState, REACH_SAID, StateMark } from "@/components/console/protect/vocabulary"
import { ACTION, detailOf, OUTCOME } from "@/components/console/realm-control"
import { useCertificates } from "@/hooks/use-certificates"
import { useControlEvents } from "@/hooks/use-control"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import { useNode } from "@/hooks/use-nodes"
import { useRenewalHistory } from "@/hooks/use-renewals"
import { daysLeft, fdate, ftime } from "@/lib/guardian/format"
import { meterTone, toneBadge, toneText } from "@/lib/guardian/tone"
import { useConsole, type NodeView } from "@/hooks/use-console"
import type { RenewalRecord } from "@/lib/guardian/types"
import type { NodeTab } from "@/stores/ui"
import { cn } from "cn"

/**
 * Its history is charted with recharts, which nothing else on most pages
 * needs: loaded when the Telemetry tab first opens, not with every page.
 */
const MetricsTab = dynamic(() => import("@/components/console/node-telemetry/metrics-tab").then((m) => m.MetricsTab), {
  loading: () => <Loading label="Loading telemetry…" lines={4} />,
})

/**
 * One node: its name and state always in view, then its tabs, each
 * scrolling on its own — what it is and what it serves, its telemetry, its
 * flows, its access and the record of it, and its renewals — and, for a
 * manager, its manifest and revoking it in the footer.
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

function NodeSheetBody({ n, tabRef }: { n: NodeView; tabRef: React.Ref<HTMLButtonElement> }) {
  const g = useConsole()
  const t = g.telemetryOf(n)
  const state = machineState(n, t)

  const tabs: { value: NodeTab; label: string; body: React.ReactNode }[] = [
    { value: "overview", label: "Overview", body: <OverviewTab n={n} /> },
    { value: "telemetry", label: "Telemetry", body: <MetricsTab n={n} /> },
    // Who it talks to, and the record of what was done to it: an auditor's and up.
    ...(g.can.audit
      ? [
          { value: "flows" as const, label: "Flows", body: <FlowsTab n={n} /> },
          { value: "access" as const, label: "Access", body: <AccessTab n={n} /> },
        ]
      : []),
    { value: "renewals", label: "Renewals", body: <RenewalsTab n={n} /> },
  ]
  const tab = tabs.some((x) => x.value === g.state.drawerTab) ? g.state.drawerTab : "overview"

  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <Eyebrow>
          {n.genesis ? "Genesis node" : "Node"} · {n.realmName}
        </Eyebrow>
        <SheetTitle className="font-mono text-xl font-semibold">{n.name}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          <StateMark state={state} />
          {/* Revoked outranks blocked in the word; a block still in force is said beside it. */}
          {n.revoked && n.block && (
            <Badge variant="outline" className={toneBadge.bad}>
              Blocked
            </Badge>
          )}
          {!t.silent && (
            <span className="text-muted-foreground">
              · {REACH_SAID[t.reach]} · last seen {t.last}
            </span>
          )}
        </div>
        {n.desc && <SheetDescription>{n.desc}</SheetDescription>}
      </SheetHeader>

      <Tabs
        value={tab}
        onValueChange={(v) => g.setDrawerTab(v as NodeTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="border-b px-4 py-2.5">
          <TabsList aria-label={n.name} className="max-w-full justify-start">
            {tabs.map((x) => (
              <TabsTrigger key={x.value} value={x.value} ref={tab === x.value ? tabRef : undefined} className={thumbTrigger}>
                {tab === x.value && <ActiveThumb layoutId={`${n.id}-tab`} />}
                <span className="relative">{x.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {tabs.map((x) => (
          <TabsContent
            key={x.value}
            value={x.value}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {x.body}
          </TabsContent>
        ))}
      </Tabs>

      {g.can.commission && !n.revoked && (
        <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3">
          <Button variant="destructive" onClick={() => g.openModal({ kind: "revoke", nodeId: n.id })}>
            Revoke
          </Button>
          <Button variant="outline" className="ml-auto" onClick={() => g.openModal({ kind: "manifest", nodeId: n.id, reissue: true })}>
            <DownloadIcon data-icon="inline-start" />
            Download manifest again
          </Button>
        </SheetFooter>
      )}
    </>
  )
}

/** What it is, who answers for it, what it reports now, and where it sits and what it serves. */
function OverviewTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const d = n.days
  const credNote = n.revoked
    ? `Revoked ${n.revokedAt ? ftime(n.revokedAt) : ""} by ${n.revokedBy}. Its next renewal will be refused; it stops working when its current credential expires.`
    : d < 0
      ? "It can still renew after expiry, and keeps its AnchorID and address."
      : n.genesis
        ? "Renewed by this guardian with the guardian realm's root key. Its public address is in the bootstrap list of every manifest."
        : "Renews automatically against this guardian. Its validity is capped by its sub-realm's delegation, not by this guardian's credential."

  return (
    <section aria-label={`${n.name} details`} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline gap-2">
          <span className={cn("font-mono text-xl font-semibold", d < 0 && !n.revoked && toneText.bad)}>{Math.abs(d)}</span>
          <span className="text-xs text-muted-foreground">
            {d < 0 ? "days since it expired" : "days left on its credential"} · not after {fdate(n.notAfter)}
          </span>
          <InfoTip label="About this credential" className="self-center">
            {credNote}
          </InfoTip>
        </div>
        <Meter value={n.pct} tone={meterTone(n.credTone)} label="Credential remaining" />
      </div>

      <FactGrid
        className="grid-cols-2 lg:grid-cols-2"
        facts={[
          {
            k: "Overlay address",
            v: n.address ? (
              <span className="flex items-center gap-1">
                {n.address}
                <CopyButton value={n.address} label="Copy overlay address" />
              </span>
            ) : (
              "Allocated on first renewal"
            ),
          },
          { k: "Public address", v: n.publicAddr ?? "— (not used by members)" },
          {
            k: (
              <span className="flex items-center gap-1.5">
                Owner
                <InfoTip label="About the owner">
                  The person responsible for this node: whoever commissioned it, until a manager transfers ownership.
                  Ownership grants no permissions.
                </InfoTip>
              </span>
            ),
            v: <OwnerEdit n={n} className="font-sans" />,
          },
          { k: "Commissioned", v: `${ftime(n.issuedAt)} · ${n.issuedBy}` },
          { k: "Last renewed", v: n.renewedAgo },
          {
            k: "Exports",
            v: n.exports ? (n.flows ? "OTLP · flow records" : "OTLP · no flow records") : "None (no OTLP export)",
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

      <Now n={n} />

      <section aria-labelledby={`${n.id}-controls`} className="flex flex-col gap-1">
        <h3 id={`${n.id}-controls`} className="text-sm font-semibold">
          Compartments and networks
        </h3>
        <NodeControls n={n} />
      </section>

      {g.can.audit && <ClientCertificate n={n} />}
    </section>
  )
}

/** The six figures it reported last, from the admin node in-band or its own export. */
function Now({ n }: { n: NodeView }) {
  const g = useConsole()
  const t = g.telemetryOf(n)
  return (
    <section aria-labelledby={`${n.id}-figures`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 id={`${n.id}-figures`} className="text-sm font-semibold">
          Now
        </h3>
        {!t.silent && (
          <span className="text-xs text-muted-foreground">
            {t.source === "in-band" ? "From the realm's admin node" : "From its OTLP export"} · {t.last}
          </span>
        )}
      </div>
      {t.silent ? (
        <Note>
          {t.why === "revoked"
            ? "Revoked nodes are not queried."
            : t.why === "never reported"
              ? "No telemetry received yet. The node reports once conflux up is running."
              : t.why === "export off"
                ? "No in-band response, and no OTLP export."
                : `Not reporting${t.detail ? `: ${t.detail}` : ""}.`}
        </Note>
      ) : (
        <FigureList
          className="grid-cols-3 gap-y-4 border p-3"
          figures={[
            { label: "Connections", value: t.conn },
            { label: "Peers known", value: t.peers },
            { label: "Neighbours", value: t.neigh },
            { label: "Relay circuits", value: t.relay },
            { label: "Overlay MTU", value: t.mtu ?? "—" },
            { label: "Uptime", value: t.uptime ?? "—" },
          ]}
        />
      )}
    </section>
  )
}

/** The client certificate this guardian issued in its name, if any: the newest one still live. */
function ClientCertificate({ n }: { n: NodeView }) {
  const g = useConsole()
  const certificates = useCertificates({ enabled: g.can.audit, poll: false })
  const cert = Object.values(certificates.data ?? {})
    .filter((c) => c.commonName === n.name && c.profile !== "server" && c.status !== "revoked")
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))[0]
  if (!cert) return null
  const days = daysLeft(cert.notAfter)
  return (
    <section aria-labelledby={`${n.id}-certificate`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 id={`${n.id}-certificate`} className="text-sm font-semibold">
          Client certificate
        </h3>
        <span className="text-xs text-muted-foreground">Common name matches this node</span>
      </div>
      <div className="flex flex-wrap items-center gap-3 border p-3">
        <span className="min-w-0 flex-1">
          <span className="block font-mono text-sm font-medium">{cert.commonName}</span>
          <span className="block text-xs text-muted-foreground">
            {cert.issuer} · {cert.keyAlgorithm} · issued {fdate(cert.issuedAt)}
          </span>
        </span>
        <ClassTag cls={cert.keyClass} />
        <span className={cn("font-mono text-xs", days < 0 && toneText.bad)}>{days < 0 ? "Expired" : `${days} d`}</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            g.closeNode()
            g.openCertificate(cert.serial)
          }}
        >
          Open certificate
        </Button>
      </div>
    </section>
  )
}

/** Whether its realm lets it in, and every action taken on it there. An auditor's and up. */
function AccessTab({ n }: { n: NodeView }) {
  const g = useConsole()
  const events = useControlEvents(n.realm, g.can.audit)
  const mine = (events.data ?? []).filter((e) => e.nodeId === n.id)

  return (
    <div className="flex flex-col gap-6">
      <NodeAccess n={n} />
      <section aria-labelledby={`${n.id}-record`} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 id={`${n.id}-record`} className="text-sm font-semibold">
            Control activity
          </h3>
          <span className="text-xs text-muted-foreground">Newest first, including refusals</span>
        </div>
        {events.isPending ? (
          <Loading label="Loading activity…" lines={3} />
        ) : events.error ? (
          <Note>{events.error.message}</Note>
        ) : mine.length === 0 ? (
          <p className="text-xs text-muted-foreground">No control actions recorded for {n.name}.</p>
        ) : (
          <ul className="flex flex-col border-t text-xs">
            {mine.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 border-b py-2">
                <span className="w-24 shrink-0 font-mono text-muted-foreground">{ftime(e.at)}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-mono">{e.actor}</span> {ACTION[e.action]}
                  {" · "}
                  <span className={cn("font-medium", toneText[OUTCOME[e.outcome]])}>{e.outcome}</span>
                  <span className="block wrap-anywhere text-muted-foreground">{detailOf(e) || "—"}</span>
                </span>
                <span className="font-mono text-muted-foreground">{e.sourceAddr ?? "—"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** Its renewals: an auditor's and up read the record, a user when it last renewed. */
function RenewalsTab({ n }: { n: NodeView }) {
  const g = useConsole()
  if (!g.can.audit) {
    return (
      <p className="text-xs text-muted-foreground">
        Last renewed {n.renewedAgo}. Refusal reasons and source addresses require the Auditor role.
      </p>
    )
  }
  return <RenewalRecordOf n={n} />
}

/** Its last renewal, and every one before it on its realm's record, newest first, a page at a time. */
function RenewalRecordOf({ n }: { n: NodeView }) {
  const g = useConsole()
  const record = useRenewalHistory(n.realm, { node: n.id }, g.can.audit)
  const renewals = record.data ?? []
  const line = (r: RenewalRecord) => (r.outcome === "renewed" ? `Renewed · ${g.credDays} days` : `Refused · ${r.reason}`)

  if (record.isPending) return <Loading label="Loading renewals…" lines={4} />
  if (record.error) return <Note>{record.error.message}</Note>
  if (!renewals.length) {
    return <p className="text-xs text-muted-foreground">No renewals yet. The node renews automatically once conflux up is running.</p>
  }

  const [last] = renewals
  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2.5 text-xs">
        <span className="w-26 shrink-0 text-muted-foreground">Last renewal</span>
        <StatusDot tone={last.outcome === "renewed" ? "ok" : "bad"} label={last.outcome === "renewed" ? "Renewed" : "Refused"} />
        <span className="min-w-0 flex-1">
          {line(last)} · <span className="font-mono text-muted-foreground">{ftime(last.at)}</span>
        </span>
      </div>
      <Table className="text-xs">
        <TableHeader>
          <TableRow className={tableHeadRow}>
            <TableHead className={cn(tableHead, "w-28")}>When (UTC)</TableHead>
            <TableHead className={tableHead}>Outcome</TableHead>
            <TableHead className={cn(tableHead, "w-28")}>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {renewals.map((r) => (
            <TableRow key={r.at + r.outcome} className="hover:bg-transparent">
              <TableCell className={cn(tableCell, "font-mono text-muted-foreground")}>{ftime(r.at)}</TableCell>
              <TableCell className={cn(tableCell, "whitespace-normal")}>
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={r.outcome === "renewed" ? "ok" : "bad"} />
                  {line(r)}
                </span>
              </TableCell>
              <TableCell className={cn(tableCell, "font-mono")}>{r.source}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {record.hasNextPage && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          Older renewals are available.
          <Button
            variant="outline"
            size="sm"
            className="ml-auto data-disabled:opacity-50"
            disabled={record.isFetchingNextPage}
            focusableWhenDisabled
            onClick={() => void record.fetchNextPage()}
          >
            {record.isFetchingNextPage && <Spinner data-icon="inline-start" aria-hidden />}
            {record.isFetchingNextPage ? "Loading…" : "Load older"}
          </Button>
        </div>
      )}
    </div>
  )
}
