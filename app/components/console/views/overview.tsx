"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronRightIcon, DownloadIcon, PlusIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { RequireCredential } from "@/components/console/first-run"
import { cryptographicPairs, inventoryHref, RISK_SHORT } from "@/components/console/inventory/vocabulary"
import { stagger, staggerItem } from "@/components/console/motion"
import {
  FigureList,
  KeyFigure,
  linkText,
  Loading,
  Meter,
  MixBar,
  Page,
  PageHeader,
  PanelHeader,
  StatusDot,
  type Figure,
} from "@/components/console/primitives"
import { testsHref } from "@/components/console/audit/vocabulary"
import { peopleHref, pendingWord, personHref } from "@/components/console/manage/vocabulary"
import { useNavPages, type NavProduct, type ProductId } from "@/components/nav-pages"
import { useAccounts } from "@/hooks/use-accounts"
import { useAuditCatalogue, useAuditTests } from "@/hooks/use-audit"
import { useAuthorities, useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { allRealmsCbomHref, useRealmInventories, type InventoryFilters } from "@/hooks/use-inventory"
import type { InventoryRisk } from "@/lib/guardian/api-types"
import { daysLeft, fdate, plural } from "@/lib/guardian/format"
import { riskTone, type Tone } from "@/lib/guardian/tone"

/**
 * The inventory the Overview sums: the inventory page's own defaults, so both
 * read one cache entry per realm.
 */
const INVENTORY: InventoryFilters = { window: "7d", source: "all", policy: "nist" }

/** More of one kind than this and Needs attention says them as one line. */
const LISTED = 3


/**
 * The suite's home: each product's state in a few figures, what needs someone
 * first, and the main action. Every figure is a read the console already
 * makes; a product the role may not use is absent.
 */
export function OverviewView() {
  return (
    <RequireCredential>
      <Overview />
    </RequireCredential>
  )
}

function Overview() {
  const g = useConsole()
  const { areas, attention } = useOverview()
  const realms = g.realms.length

  const openCommission = () =>
    g.openModal({ kind: "commission", realmId: (g.realms.find((r) => r.depth > 0) ?? g.realms[0]).id })

  return (
    <Page>
      <PageHeader
        title="Overview"
        description={`Security posture across ${realms === 1 ? "1 realm" : `all ${realms} realms`}.`}
      >
        {g.can.audit && (
          // The whole fleet's CBOM: a link, the browser saves what the API names. The phone keeps the one main action.
          <a href={allRealmsCbomHref(INVENTORY)} download className={cn(buttonVariants({ variant: "outline" }), "max-md:hidden")}>
            <DownloadIcon data-icon="inline-start" />
            Export CBOM
          </a>
        )}
        {g.can.commission && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            Commission node
          </Button>
        )}
      </PageHeader>

      <AreaGrid areas={areas} />
      <AreaList areas={areas} />
      <NeedsAttention items={attention} />
    </Page>
  )
}

interface Area {
  product: NavProduct
  /** "ready", "loading", or why it could not be read. */
  state: "ready" | "loading" | { error: string }
  label: string
  value: React.ReactNode
  note?: React.ReactNode
  tone?: Tone
  /** The phone's row: its name and its note, shorter than the card's. */
  short: { label: string; note: React.ReactNode }
  /** Between the headline and the figures: a mix or a meter. */
  detail?: React.ReactNode
  /** What the phone's row keeps of the detail. */
  shortDetail?: React.ReactNode
  figures: Figure[]
}

interface Attention {
  key: string
  tone: Tone
  product: string
  title: React.ReactNode
  sub?: React.ReactNode
  /** What the row does, in a word or two: "Open node", "Review". */
  action: string
  href?: string
  onOpen?: () => void
}

const SEVERITY: Record<Tone, number> = { bad: 0, warn: 1, default: 2, ok: 3, muted: 4 }
/** Within a severity, the fleet first: a node is what an operator acts on soonest. */
const PRODUCT_ORDER: Record<string, number> = { Protect: 0, Discover: 1, Manage: 2, Audit: 3 }

/** Each product's summary and what needs attention, from the reads the role may make. */
function useOverview(): { areas: Area[]; attention: Attention[] } {
  const g = useConsole()
  const { products } = useNavPages()
  const product = (id: ProductId) => products.find((p) => p.id === id)
  const realmIds = g.realms.map((r) => r.id)

  const inventory = useRealmInventories(realmIds, INVENTORY, { enabled: g.can.audit })
  const accounts = useAccounts(g.can.audit)
  const certificates = useCertificates({ enabled: g.can.audit, poll: false })
  const authorities = useAuthorities({ enabled: g.can.audit, poll: false })
  const catalogue = useAuditCatalogue(g.can.audit)
  const tests = useAuditTests(g.can.audit)

  const state = (pending: boolean, error: Error | null): Area["state"] =>
    error ? { error: error.message } : pending ? "loading" : "ready"

  const areas: Area[] = []
  const attention: Attention[] = []

  // Discover: every realm's inventory, summed.
  const discover = product("discover")
  if (discover) {
    const s = { pairs: 0, safe: 0, critical: 0, high: 0, medium: 0, unassessed: 0, none: 0, server: 0, client: 0, machines: 0, reporting: 0 }
    inventory.reports.forEach((r, i) => {
      if (!r) return
      s.pairs += r.summary.pairs
      s.safe += r.summary.safe
      s.critical += r.summary.critical
      s.high += r.summary.high
      s.medium += r.summary.medium
      s.unassessed += r.summary.unassessed
      s.none += r.summary.none
      s.server += r.summary.blockedByServer
      s.client += r.summary.blockedByClient
      s.machines += r.coverage.machines
      s.reporting += r.coverage.reporting
      const realm = g.realms[i]
      if (r.summary.critical && realm)
        attention.push({
          key: `critical:${realm.id}`,
          tone: "bad",
          product: "Discover",
          title: `${plural(r.summary.critical, "service pair")} at critical risk in ${g.realmLabel(realm)}`,
          sub: "TLS 1.1 or earlier, or RSA key transport.",
          action: "Review",
          href: inventoryHref({ realm: realm.id, risk: ["critical"] }),
        })
      // The quickest fixes: only the client must change, and the server already takes post-quantum.
      const ready = r.summary.serverReady
      if (ready && realm)
        attention.push({
          key: `ready:${realm.id}`,
          tone: "default",
          product: "Discover",
          title: `${plural(ready, "service pair")} in ${g.realmLabel(realm)} ${ready === 1 ? "requires" : "require"} only a client update`,
          sub: "Server ready: it already supports post-quantum key exchange.",
          action: "View pairs",
          href: inventoryHref({ realm: realm.id, blocker: ["ready"] }),
        })
    })
    const cryptographic = cryptographicPairs(s)
    const pct = cryptographic ? Math.round((s.safe / cryptographic) * 100) : null
    const mix: { risk: InventoryRisk; n: number }[] = [
      { risk: "safe", n: s.safe },
      { risk: "medium", n: s.medium },
      { risk: "high", n: s.high },
      { risk: "critical", n: s.critical },
      { risk: "unassessed", n: s.unassessed },
      { risk: "none", n: s.none },
    ]
    const bar = (
      <MixBar
        label={`Risk mix: ${mix.map((m) => `${m.n} ${RISK_SHORT[m.risk].toLowerCase()}`).join(", ")}`}
        parts={mix.map((m) => ({ key: m.risk, value: m.n, tone: riskTone[m.risk] }))}
      />
    )
    areas.push({
      product: discover,
      state: state(inventory.pending, inventory.error),
      label: "Quantum-safe service pairs · NIST, 7 days",
      value: pct === null ? "—" : `${pct}%`,
      tone: pct === null ? "default" : "ok",
      note: s.pairs ? `${s.safe} of ${cryptographic}` : "No traffic observed",
      short: {
        label: "Discover · quantum-safe pairs",
        note: s.pairs ? (
          <>
            {s.safe} of {cryptographic}
            {s.critical > 0 && <span className="text-destructive"> · {s.critical} critical</span>}
          </>
        ) : (
          "No traffic observed"
        ),
      },
      detail: s.pairs ? (
        <div className="flex flex-col gap-2">
          {bar}
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {mix.map((m) => (
              <li key={m.risk} className="flex items-center gap-1.5">
                <StatusDot tone={riskTone[m.risk]} />
                {RISK_SHORT[m.risk]} <b className="font-mono font-medium">{m.n}</b>
              </li>
            ))}
          </ul>
        </div>
      ) : undefined,
      shortDetail: s.pairs ? bar : undefined,
      figures: [
        { label: "Server remediation", value: s.server },
        { label: "Client remediation", value: s.client },
        { label: "Flow coverage", value: s.reporting, note: `of ${s.machines}` },
      ],
    })
  }

  // Protect: the fleet the console already holds, and what each node reports.
  const protect = product("protect")!
  const reporting = g.active.filter((n) => !g.telemetryOf(n).silent)
  const connections = reporting.reduce((sum, n) => {
    const t = g.telemetryOf(n)
    return t.silent ? sum : sum + t.conn
  }, 0)
  const views = g.active.map(g.nodeView).sort((a, b) => a.days - b.days)
  const expired = views.filter((n) => n.days < 0)
  const expiring = views.filter((n) => n.days >= 0 && n.days <= 7)
  const blocks = g.realms.reduce((sum, r) => sum + g.blocksOf(r.id).blocks.length, 0)
  areas.push({
    product: protect,
    state: "ready",
    label: `Nodes reporting · ${plural(g.realms.length, "realm")}`,
    value: reporting.length,
    note: `of ${g.active.length} active`,
    short: {
      label: "Protect · nodes reporting",
      note: (
        <>
          of {g.active.length}
          {expired.length + expiring.length > 0 && (
            <span className="text-destructive"> · {plural(expired.length + expiring.length, "credential")} need attention</span>
          )}
        </>
      ),
    },
    detail:
      reporting.length > 0 ? (
        <div className="flex items-baseline justify-between text-xs text-muted-foreground">
          <span>Active connections</span>
          <span className="font-mono text-foreground">{connections}</span>
        </div>
      ) : undefined,
    figures: [
      { label: "Expiring in 7 days", value: expiring.length, tone: expiring.length ? "warn" : "default" },
      { label: "Expired", value: expired.length, tone: expired.length ? "bad" : "default" },
      { label: "Blocks in force", value: blocks },
    ],
  })

  const nodeRows = (list: typeof views, tone: Tone, one: (n: (typeof views)[number]) => Attention, many: string) => {
    if (list.length > LISTED)
      attention.push({
        key: `machines:${tone}`,
        tone,
        product: "Protect",
        title: many,
        action: "View nodes",
        href: "/protect/nodes?filter=expiring",
      })
    else list.forEach((n) => attention.push(one(n)))
  }
  nodeRows(
    expired,
    "bad",
    (n) => ({
      key: `node:${n.id}`,
      tone: "bad",
      product: "Protect",
      title: (
        <>
          <b className="font-mono font-medium">{n.name}</b>: credential expired {plural(-n.days, "day")} ago
        </>
      ),
      sub: "Renews automatically on next start; the node keeps its address.",
      action: "Open node",
      onOpen: () => g.openNode(n.id),
    }),
    `${plural(expired.length, "node")} with expired credentials`
  )
  nodeRows(
    expiring,
    "warn",
    (n) => ({
      key: `node:${n.id}`,
      tone: "warn",
      product: "Protect",
      title: (
        <>
          <b className="font-mono font-medium">{n.name}</b>: credential expires in {plural(n.days, "day")}
        </>
      ),
      sub: `Last renewed ${n.renewedAgo}.`,
      action: "Open node",
      onOpen: () => g.openNode(n.id),
    }),
    `${plural(expiring.length, "node")} with credentials expiring within 7 days`
  )

  // A realm credential running out cuts a whole realm off.
  if (g.adopted && g.credential.tone !== "default")
    attention.push({
      key: "credential",
      tone: g.credential.days < 0 ? "bad" : "warn",
      product: "Protect",
      title:
        g.credential.days < 0
          ? `Guardian realm credential expired ${plural(-g.credential.days, "day")} ago`
          : `Guardian realm credential expires in ${plural(g.credential.days, "day")}`,
      sub: "Renews automatically with Traveller.",
      action: "Open Protect",
      href: "/protect",
    })
  for (const r of g.realms) {
    if (r.depth === 0) continue
    const v = g.realmView(r)
    if (v.tone === "default") continue
    attention.push({
      key: `realm:${r.id}`,
      tone: v.tone,
      product: "Protect",
      title:
        v.days < 0
          ? `${r.name}: realm credential expired ${plural(-v.days, "day")} ago`
          : `${r.name}: realm credential expires in ${plural(v.days, "day")}`,
      action: "Open realm",
      href: `/protect/realms/${encodeURIComponent(r.id)}`,
    })
  }

  if (g.can.audit && g.refused24)
    attention.push({
      key: "refused",
      tone: "warn",
      product: "Protect",
      title: `${plural(g.refused24, "renewal")} refused in the last 24 h`,
      action: "View renewals",
      href: "/protect/renewals",
    })

  // Manage: the people who may sign in, and what this guardian certified.
  const manage = product("manage")
  if (manage) {
    const people = Object.values(accounts.data ?? {})
    const pending = people.filter((a) => a.enabled && a.pending.length > 0)
    const disabled = people.filter((a) => !a.enabled)
    const certs = Object.values(certificates.data ?? {})
    const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
    const safe = live.filter((c) => c.keyClass === "pqc").length
    const soon = certs.filter((c) => c.status === "expiring").sort((a, b) => a.notAfter.localeCompare(b.notAfter))
    const authorityCount = Object.keys(authorities.data ?? {}).length
    const peopleNote = [pending.length && `${pending.length} pending setup`, disabled.length && `${disabled.length} disabled`]
      .filter(Boolean)
      .join(" · ")
    areas.push({
      product: manage,
      state: state(
        accounts.isPending || certificates.isPending || authorities.isPending,
        accounts.error ?? certificates.error ?? authorities.error
      ),
      label: "People",
      value: people.length,
      note: peopleNote || "All active",
      short: {
        label: "Manage · people and certificates",
        note: (
          <>
            people · {plural(certs.length, "certificate")}
            {soon.length > 0 && <span className="text-destructive"> · {soon.length} expiring</span>}
          </>
        ),
      },
      detail: (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
            <span>Certificate keys</span>
            <span>{live.length ? <><span className="font-mono text-foreground">{safe}</span> of {live.length} quantum-safe</> : "No valid certificates"}</span>
          </div>
          <Meter value={live.length ? (safe / live.length) * 100 : 0} tone="ok" label="Valid certificates with quantum-safe keys" className="h-2" />
        </div>
      ),
      figures: [
        { label: "Certificates", value: certs.length },
        { label: "Expiring in 30 days", value: soon.length, tone: soon.length ? "warn" : "default" },
        { label: "Authorities", value: authorityCount },
      ],
    })

    if (soon.length > LISTED)
      attention.push({
        key: "certificates",
        tone: "warn",
        product: "Manage",
        title: `${soon.length} certificates expire within 30 days`,
        action: "View certificates",
        href: "/manage/certificates",
      })
    else
      for (const c of soon)
        attention.push({
          key: `certificate:${c.serial}`,
          tone: "warn",
          product: "Manage",
          title: (
            <>
              <b className="font-mono font-medium">{c.commonName}</b> expires in {plural(Math.max(0, daysLeft(c.notAfter)), "day")}
            </>
          ),
          action: "Open certificate",
          onOpen: () => g.openCertificate(c.serial),
        })

    if (pending.length > LISTED)
      attention.push({
        key: "people",
        tone: "warn",
        product: "Manage",
        title: `${pending.length} accounts pending setup`,
        action: "View people",
        href: peopleHref({ filter: "pending" }),
      })
    else
      for (const a of pending)
        attention.push({
          key: `account:${a.id}`,
          tone: "warn",
          product: "Manage",
          title: `${`${a.firstName} ${a.lastName}`.trim() || a.username}: pending setup`,
          sub: `Required at first sign-in: ${a.pending.map(pendingWord).join(", ")}.`,
          action: "Open account",
          href: personHref(a.id),
        })
  }

  // Audit: what guardian evidences, and how its own tests stand.
  const audit = product("audit")
  if (audit) {
    const frameworks = catalogue.data?.frameworks ?? []
    const soc2 = frameworks.find((f) => f.id === "soc2") ?? frameworks[0]
    const ran = Object.values(tests.data ?? {}).filter((t) => t.status !== null)
    const passing = ran.filter((t) => t.status === "passing").length
    const exceptions = ran.length - passing
    const gaps = (catalogue.data?.gaps ?? []).filter((x) => x.status === "open").length
    areas.push({
      product: audit,
      state: state(catalogue.isPending || tests.isPending, catalogue.error ?? tests.error),
      label: soc2 ? soc2.name : "Frameworks",
      value: soc2 ? soc2.controls.length : 0,
      note: "criteria with guardian evidence",
      short: {
        label: `Audit · ${soc2?.name ?? "Evidence"}`,
        note: (
          <>
            criteria with guardian evidence
            {exceptions > 0 && <span className="text-destructive"> · {plural(exceptions, "exception")}</span>}
          </>
        ),
      },
      detail: (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
            <span>Tests passing</span>
            <span>
              <span className="font-mono text-foreground">{passing}</span> of {ran.length}
            </span>
          </div>
          <Meter value={ran.length ? (passing / ran.length) * 100 : 0} tone="ok" label="Audit tests passing" className="h-2" />
        </div>
      ),
      figures: [
        { label: "Exceptions", value: exceptions, tone: exceptions ? "bad" : "default" },
        { label: "Frameworks", value: frameworks.length },
        { label: "Known gaps", value: gaps },
      ],
    })

    // A test wrong for longer than its owner's deadline allows: each leads to the test.
    for (const t of ran.filter((x) => x.overdue))
      attention.push({
        key: `test:${t.id}`,
        tone: "bad",
        product: "Audit",
        title: `“${t.title}” is overdue`,
        sub: `${t.status === "failing" ? "Failing" : "Needs attention"}${t.since ? ` since ${fdate(t.since)}` : ""}; ${t.deadlineDays}-day deadline exceeded.${t.owner ? ` Owner: ${t.owner}.` : ""}`,
        action: "Open test",
        href: testsHref({ test: t.id }),
      })
  }

  attention.sort((a, b) => SEVERITY[a.tone] - SEVERITY[b.tone] || PRODUCT_ORDER[a.product] - PRODUCT_ORDER[b.product])
  return { areas, attention }
}

/** md and up: a card per product, side by side. */
function AreaGrid({ areas }: { areas: Area[] }) {
  return (
    <motion.section aria-label="Product summaries" {...stagger} className="grid gap-4 max-md:hidden md:grid-cols-2 xl:grid-cols-4">
      {areas.map((a) => (
        <motion.div key={a.product.id} {...staggerItem} className="flex">
          <Card className="flex-1 gap-0 py-0">
            <PanelHeader
              stacked
              title={
                <span className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:text-muted-foreground">
                  {a.product.icon}
                  {a.product.title}
                </span>
              }
              meta={a.product.tagline}
              action={
                <Link href={a.product.href} className={linkText}>
                  {/* "Open" to the eye, leaving the tagline room; the product's name for a screen reader. */}
                  Open<span className="sr-only"> {a.product.title}</span>
                </Link>
              }
            />
            {a.state === "ready" ? (
              <div className="flex flex-1 flex-col gap-4 p-4">
                <KeyFigure size="lg" label={a.label} value={a.value} note={a.note} tone={a.tone} />
                {a.detail}
                <FigureList figures={a.figures} className="mt-auto" />
              </div>
            ) : a.state === "loading" ? (
              <Loading label={`Loading ${a.product.title}`} lines={4} className="p-4" />
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{a.state.error}</p>
            )}
          </Card>
        </motion.div>
      ))}
    </motion.section>
  )
}

/** A phone: each product one row, the row leading to the product. */
function AreaList({ areas }: { areas: Area[] }) {
  return (
    <section aria-label="Product summaries" className="md:hidden">
      <Card className="gap-0 py-0">
        <ul>
          {areas.map((a) => (
            <li key={a.product.id} className="border-b last:border-0">
              <Link
                href={a.product.href}
                className="flex items-center gap-3 px-4 py-3 outline-none active:bg-muted focus-visible:bg-muted"
              >
                {a.state === "ready" ? (
                  <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <KeyFigure label={a.short.label} value={a.value} note={a.short.note} tone={a.tone} />
                    {a.shortDetail}
                  </span>
                ) : (
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-xs font-medium text-muted-foreground">{a.short.label}</span>
                    {a.state === "loading" ? (
                      <Loading label={`Loading ${a.product.title}`} lines={1} className="pt-1" />
                    ) : (
                      <span className="text-sm text-muted-foreground">{a.state.error}</span>
                    )}
                  </span>
                )}
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  )
}

/** What needs someone, worst first: each row leads to where it is dealt with. */
function NeedsAttention({ items }: { items: Attention[] }) {
  const row = "flex w-full items-start gap-3 px-4 py-3 text-left outline-none hover:bg-muted/50 focus-visible:bg-muted active:bg-muted"
  const body = (i: Attention) => (
    <>
      <StatusDot tone={i.tone} className="mt-1.5 size-2" />
      {/* One width for every product, so the rows' text starts on one line. */}
      <Badge variant="outline" className="mt-px w-20 shrink-0 max-md:hidden">
        {i.product}
      </Badge>
      <span className="flex min-w-0 flex-1 flex-col text-sm">
        <span>{i.title}</span>
        {i.sub && <span className="text-xs text-muted-foreground">{i.sub}</span>}
        <span className="text-xs text-muted-foreground md:hidden">{i.product}</span>
      </span>
      <span className="shrink-0 self-center text-xs font-medium text-primary max-md:hidden dark:text-sidebar-primary">
        {i.action}
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 self-center text-muted-foreground md:hidden" />
    </>
  )
  return (
    <section aria-labelledby="needs-attention">
      <Card className="gap-0 py-0">
        <PanelHeader
          title={<span id="needs-attention">Needs attention</span>}
          meta={items.length ? `${plural(items.length, "item")}, by severity` : undefined}
        />
        {items.length ? (
          <ul>
            {items.map((i) => (
              <li key={i.key} className="border-b last:border-0">
                {i.href ? (
                  <Link href={i.href} className={row}>
                    {body(i)}
                  </Link>
                ) : (
                  <button type="button" onClick={i.onOpen} className={cn(row, "cursor-pointer")}>
                    {body(i)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2.5 px-4 py-3 text-sm text-muted-foreground">
            <StatusDot tone="ok" />
            No items require attention.
          </p>
        )}
      </Card>
    </section>
  )
}
