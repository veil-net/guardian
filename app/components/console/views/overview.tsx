"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { DownloadIcon, PlusIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { AttentionList, type AttentionItem, type AttentionLevel } from "@/components/console/attention-list"
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import { cnOf, PROFILE_KIND } from "@/components/console/certificates/vocabulary"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { RequireCredential } from "@/components/console/first-run"
import { CRITICAL_WHY, cryptographicPairs, inventoryHref } from "@/components/console/inventory/vocabulary"
import { testsHref } from "@/components/console/audit/vocabulary"
import { accountNeed, peopleHref, personHref, personName } from "@/components/console/manage/vocabulary"
import { Page, PageHeader } from "@/components/console/primitives"
import { CredentialCard, PlatformCard } from "@/components/console/platform-cards"
import { useNavPages, type ProductId } from "@/components/nav-pages"
import { useAccounts } from "@/hooks/use-accounts"
import { useAuditTests } from "@/hooks/use-audit"
import { useCertificates } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useDataCluster } from "@/hooks/use-data"
import { useDefenceOverview } from "@/hooks/use-defence"
import { allRealmsCbomHref, useRealmInventories, type InventoryFilters } from "@/hooks/use-inventory"
import { daysLeft, fdate, pct, plural } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

/**
 * The inventory the Overview sums: the inventory page's own defaults, so both
 * read one cache entry per realm.
 */
const INVENTORY: InventoryFilters = { window: "7d", source: "all", policy: "nist" }

/** More of one kind than this and Needs attention says them as one line. */
const LISTED = 3

/**
 * The suite's home: each product's posture in one figure tile, what needs
 * someone grouped by severity, and the realm credential and the platform
 * services beside them. Every figure is a read the console already makes; a
 * product the role may not use is absent.
 */
export function OverviewView() {
  const g = useConsole()
  const router = useRouter()
  // An auditor's home is Audit, or Discover where this console shows no Audit.
  const home = g.can.audit ? "/audit" : "/discover"
  React.useEffect(() => {
    if (g.isAuditorOnly) router.replace(home)
  }, [g.isAuditorOnly, home, router])
  if (g.isAuditorOnly) return null
  return (
    <RequireCredential>
      <Overview />
    </RequireCredential>
  )
}

function Overview() {
  const g = useConsole()
  const { tiles, attention } = useOverview()
  const realms = g.realms.length

  // With Network disabled, fall back to the next held section's commissioning action.
  const observing = !g.caps.network && g.caps.discovery
  const defenceFallback = !g.caps.network && !g.caps.discovery && g.caps.defense
  const dataFallback = !g.caps.network && !g.caps.discovery && !g.caps.defense && g.caps.data
  const commissionKind = g.caps.network
    ? ("commission" as const)
    : observing
      ? ("commission-observer" as const)
      : defenceFallback
        ? ("commission-defence" as const)
        : dataFallback
          ? ("commission-data" as const)
          : null
  const commissionLabel = g.caps.network
    ? "Commission node"
    : observing
      ? "Commission observer"
      : defenceFallback
        ? "Commission defence node"
        : "Commission storage node"
  const subRealm = g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))
  const commissionRealm = observing
    ? subRealm
    : (subRealm ?? g.realms.find((r) => g.canOperateRealm(r.id)))
  const openCommission = () =>
    commissionRealm && commissionKind && g.openModal({ kind: commissionKind, realmId: commissionRealm.id })

  return (
    <Page>
      <PageHeader
        title="Overview"
        description={
          g.isUserOnly
            ? "Your nodes, and what needs your attention."
            : realms === 0
              ? "Security posture for your account."
              : `Security posture across ${realms === 1 ? "1 realm" : `all ${realms} realms`}.`
        }
      >
        {g.can.discoverGlobal && g.caps.discovery && (
          // The whole fleet's CBOM: a link, the browser saves what the API names. The phone keeps the one main action.
          <a href={allRealmsCbomHref(INVENTORY)} download className={cn(buttonVariants({ variant: "outline" }), "max-md:hidden")}>
            <DownloadIcon data-icon="inline-start" />
            Export CBOM
          </a>
        )}
        {g.can.commission && commissionRealm && commissionKind && (
          <Button onClick={openCommission}>
            <PlusIcon data-icon="inline-start" />
            {commissionLabel}
          </Button>
        )}
      </PageHeader>

      <TileStrip label="Posture" tiles={tiles} />

      {!g.isUserOnly && g.can.readsEveryone && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <CredentialCard />
          <PlatformCard />
        </div>
      )}

      <div className="flex flex-wrap items-start gap-4">
        <AttentionList items={attention} className="min-w-0 grow-999 basis-140" />
        {!g.isUserOnly && !g.can.readsEveryone && (
          <div className="flex min-w-0 grow basis-80 flex-col gap-4">
            <PlatformCard />
          </div>
        )}
      </div>
    </Page>
  )
}

/** Within a level, the fleet first: a node is what an operator acts on soonest. */
const PRODUCT_ORDER: Record<string, number> = { Network: 0, Defence: 1, Data: 2, Discover: 3, Manage: 4, Audit: 5 }

/**
 * A fleet item when Network is disabled: when Discovery is accessible, a
 * machine is an observer (opened in place or from Discover's list) and a
 * sub-realm's delegation leads to the observers it carries; otherwise
 * inaccessible `/discover/observers` and `/network/*` links are omitted while
 * in-place node sheets and an admin's Settings link stay usable. Refused
 * renewals, whose record is Network's, are read, not opened.
 */
const observed =
  (admin: boolean, canDiscover: boolean) =>
  (x: AttentionItem): AttentionItem => {
    if (x.area !== "Network") return x
    if (x.onOpen) return canDiscover ? { ...x, area: "Discover", action: "Open observer" } : x
    if (x.key === "credential")
      return admin ? { ...x, area: "Settings", action: "Open settings", href: "/settings" } : { ...x, area: "Settings", action: undefined, href: undefined }
    if (x.key === "refused") return { ...x, area: canDiscover ? "Discover" : "Network", sub: undefined, action: undefined, href: undefined }
    if (!canDiscover) return { ...x, action: undefined, href: undefined }
    if (x.key.startsWith("realm:"))
      return { ...x, area: "Discover", action: "View observers", href: `/discover/observers?realm=${encodeURIComponent(x.key.slice("realm:".length))}` }
    return { ...x, area: "Discover", action: "View observers", href: "/discover/observers" }
  }

/** A clock's level on the severity scale: expired, within 7 days, else Medium. */
const clockLevel = (days: number): AttentionLevel => (days < 0 ? "critical" : days <= 7 ? "high" : "medium")

/** "3 d", or "Expired". */
const dueIn = (days: number) => (days < 0 ? "Expired" : `${days} d`)

/** Each product's tile and what needs attention, from the reads the role may make. */
function useOverview(): { tiles: Tile[]; attention: AttentionItem[] } {
  const g = useConsole()
  const { products } = useNavPages()
  const product = (id: ProductId) => products.find((p) => p.id === id)
  const realmIds = g.realms.map((r) => r.id)

  const inventory = useRealmInventories(realmIds, INVENTORY, { enabled: g.can.discover && g.caps.discovery })
  const defence = useDefenceOverview(g.can.defenseRead && g.caps.defense)
  const dataCluster = useDataCluster("all", g.can.dataRead && g.caps.data)
  const accounts = useAccounts(g.can.manage)
  const certificates = useCertificates({ enabled: g.can.manage, poll: false })
  const tests = useAuditTests(g.can.audit)

  const state = (pending: boolean, error: Error | null): Tile["state"] =>
    error ? { error: error.message } : pending ? "loading" : "ready"

  const tiles: Tile[] = []
  const attention: AttentionItem[] = []

  // Discover: every realm's inventory, summed.
  const discover = product("discover")
  if (discover) {
    const s = { pairs: 0, safe: 0, critical: 0, high: 0, medium: 0, unassessed: 0, none: 0 }
    inventory.reports.forEach((r, i) => {
      if (!r) return
      for (const k of Object.keys(s) as (keyof typeof s)[]) s[k] += r.summary[k]
      const realm = g.realms[i]
      if (r.summary.critical && realm)
        attention.push({
          key: `critical:${realm.id}`,
          level: "critical",
          area: "Discover",
          title: `${plural(r.summary.critical, "service pair")} at critical risk in ${g.realmLabel(realm)}`,
          sub: CRITICAL_WHY,
          action: "Review pairs",
          name: `at critical risk in ${g.realmLabel(realm)}`,
          href: inventoryHref({ realm: realm.id, risk: ["critical"] }),
        })
      // The quickest fixes: only the client must change, and the server already takes post-quantum.
      const ready = r.summary.serverReady
      if (ready && realm)
        attention.push({
          key: `ready:${realm.id}`,
          level: "low",
          area: "Discover",
          title: `${plural(ready, "service pair")} in ${g.realmLabel(realm)} ${ready === 1 ? "requires" : "require"} only a client update`,
          sub: "Server ready: it already supports post-quantum key exchange.",
          action: "View pairs",
          name: `in ${g.realmLabel(realm)} that require only a client update`,
          href: inventoryHref({ realm: realm.id, blocker: ["ready"] }),
        })
    })
    const cryptographic = cryptographicPairs(s)
    const mix: { key: keyof typeof s; word: string; tone: Tone }[] = [
      { key: "critical", word: "critical", tone: "bad" },
      { key: "high", word: "high", tone: "warn" },
      { key: "medium", word: "medium", tone: "default" },
      { key: "safe", word: "quantum-safe", tone: "ok" },
      { key: "unassessed", word: "not assessed", tone: "muted" },
      { key: "none", word: "no cryptography", tone: "muted" },
    ]
    tiles.push({
      key: "discover",
      area: discover.title,
      label: "Quantum readiness",
      state: !g.caps.discovery ? "ready" : state(inventory.pending, inventory.error),
      figure: !g.caps.discovery ? "Off" : cryptographic ? `${pct(s.safe, cryptographic)}%` : "—",
      context: !g.caps.discovery ? "Not enabled on credential" : s.pairs ? `${s.safe} of ${cryptographic} cryptographic pairs` : "No traffic observed",
      bar: g.caps.discovery && s.pairs
        ? { label: `Risk mix: ${mix.map((m) => `${s[m.key]} ${m.word}`).join(", ")}`, parts: mix.map((m) => ({ key: m.key, value: s[m.key], tone: m.tone })) }
        : undefined,
      counts: g.caps.discovery ? mix.slice(0, 3).map((m) => ({ key: m.key, tone: m.tone, n: s[m.key], word: m.word })) : [],
      action: { href: discover.href, label: "Open", name: discover.title },
    })
  }

  // Defence: active protections, defence sensors, and recent catches.
  const defenceProduct = product("defence")
  if (defenceProduct) {
    const bindings = defence.data?.bindings ?? []
    const catches = defence.data?.catches ?? []
    const totalCatches = defence.data?.totalCatches24h ?? catches.length
    const sensors = g.active.filter((n) => n.defense).length
    const criticalCatches = catches.filter((c) => c.severity === "critical").length
    tiles.push({
      key: "defence",
      area: defenceProduct.title,
      label: "Active defence",
      state: !g.caps.defense
        ? "ready"
        : !g.can.defenseRead
          ? "ready"
          : state(defence.isPending, defence.error),
      figure: !g.caps.defense ? "Off" : g.can.defenseRead ? sensors : "—",
      context: !g.caps.defense
        ? "Not enabled on credential"
        : g.can.defenseRead
          ? `${plural(bindings.length, "protection")} · ${totalCatches} ${totalCatches === 1 ? "catch" : "catches"} (24 h)`
          : "Intrusion agent available",
      counts: g.caps.defense && g.can.defenseRead
        ? [
            { key: "critical", tone: criticalCatches ? "bad" : "muted", n: criticalCatches, word: "critical" },
            { key: "bindings", tone: bindings.length ? "ok" : "muted", n: bindings.length, word: "active rules" },
          ]
        : [],
      action: { href: defenceProduct.href, label: "Open", name: defenceProduct.title },
    })
  }

  // Network: the fleet the console already holds, and what each node reports.
  const network = product("network")
  const views = g.active.map(g.nodeView).sort((a, b) => a.days - b.days)
  const expired = views.filter((n) => n.days < 0)
  const expiring = views.filter((n) => n.days >= 0 && n.days <= 7)
  if (network) {
    const reporting = g.active.filter((n) => !g.telemetryOf(n).silent).length
    const blocks = g.realms.reduce((sum, r) => sum + g.blocksOf(r.id).blocks.length, 0)
    tiles.push({
      key: "network",
      area: network.title,
      label: "Fleet",
      figure: !g.caps.network ? "Off" : reporting,
      context: !g.caps.network ? "Not enabled on credential" : `of ${plural(g.active.length, "node")} reporting`,
      bar: g.caps.network
        ? {
            label: `${reporting} reporting, ${g.active.length - reporting} not reporting`,
            parts: [
              { key: "reporting", value: reporting, tone: "ok" },
              { key: "silent", value: g.active.length - reporting, tone: "muted" },
            ],
          }
        : undefined,
      counts: g.caps.network
        ? [
            { key: "expired", tone: "bad", n: expired.length, word: "expired" },
            { key: "expiring", tone: "warn", n: expiring.length, word: expiring.length === 1 ? "expires within 7 days" : "expire within 7 days" },
            { key: "blocked", tone: "muted", n: blocks, word: "blocked" },
          ]
        : [],
      action: { href: network.href, label: "Open", name: network.title },
    })
  }

  const nodeRows = (list: typeof views, level: AttentionLevel, one: (n: (typeof views)[number]) => AttentionItem, many: string) => {
    if (list.length > LISTED)
      attention.push({
        key: `machines:${level}`,
        level,
        area: "Network",
        title: many,
        action: "View nodes",
        href: "/network/nodes?filter=expiring",
      })
    else list.forEach((n) => attention.push(one(n)))
  }
  nodeRows(
    expired,
    "critical",
    (n) => ({
      key: `node:${n.id}`,
      level: "critical",
      area: "Network",
      title: (
        <>
          <b className="font-mono font-medium">{n.name}</b>: credential expired {plural(-n.days, "day")} ago
        </>
      ),
      sub: "Renews automatically on next start; the node keeps its address.",
      due: "Expired",
      action: "Open node",
      name: n.name,
      onOpen: () => g.openNode(n.id),
    }),
    `${plural(expired.length, "node")} with expired credentials`
  )
  nodeRows(
    expiring,
    "high",
    (n) => ({
      key: `node:${n.id}`,
      level: "high",
      area: "Network",
      title: (
        <>
          <b className="font-mono font-medium">{n.name}</b>: credential expires in {plural(n.days, "day")}
        </>
      ),
      sub: `Last renewed ${n.renewedAgo}.`,
      due: dueIn(n.days),
      action: "Open node",
      name: n.name,
      onOpen: () => g.openNode(n.id),
    }),
    `${plural(expiring.length, "node")} with credentials expiring within 7 days`
  )

  // A realm credential running out cuts a whole realm off.
  if (g.adopted && !g.scopedManager && !g.isUserOnly && g.credential.notAfter && g.credential.tone !== "default")
    attention.push({
      key: "credential",
      level: clockLevel(g.credential.days),
      area: "Network",
      title:
        g.credential.days < 0
          ? `Guardian realm credential expired ${plural(-g.credential.days, "day")} ago`
          : `Guardian realm credential expires in ${plural(g.credential.days, "day")}`,
      sub: g.renewal.said,
      due: dueIn(g.credential.days),
      action: "Open Network",
      href: "/network",
    })
  // A realm's delegation is its managers' to watch: a user's overview has their nodes alone.
  for (const r of g.isUserOnly ? [] : g.realms) {
    if (r.depth === 0) continue
    const v = g.realmView(r)
    if (v.tone === "default") continue
    attention.push({
      key: `realm:${r.id}`,
      level: clockLevel(v.days),
      area: "Network",
      title: (
        <>
          <b className="font-mono font-medium">{r.name}</b>:{" "}
          {v.days < 0 ? `realm credential expired ${plural(-v.days, "day")} ago` : `realm credential expires in ${plural(v.days, "day")}`}
        </>
      ),
      sub: "Sub-realm delegation.",
      due: dueIn(v.days),
      action: "Open realm",
      name: r.name,
      href: `/network/realms/${encodeURIComponent(r.id)}`,
    })
  }

  if (g.can.realmAudit && g.refused24)
    attention.push({
      key: "refused",
      level: "high",
      area: "Network",
      title: `${plural(g.refused24, "renewal")} refused in the last 24 h`,
      sub: "Reasons are in the renewal record.",
      action: "View renewals",
      href: "/network/renewals?outcome=refused",
    })

  // Manage: what this guardian certified, and the people still to finish setting up.
  const manage = product("manage")
  if (manage) {
    const certs = Object.values(certificates.data ?? {})
    const live = certs.filter((c) => c.status === "valid" || c.status === "expiring")
    const safe = live.filter((c) => c.keyClass === "pqc").length
    const soon = certs.filter((c) => c.status === "expiring").sort((a, b) => a.notAfter.localeCompare(b.notAfter))
    const lapsedCerts = certs.filter((c) => c.status === "expired").sort((a, b) => a.notAfter.localeCompare(b.notAfter))
    const lapsed = lapsedCerts.length
    const revoked = certs.filter((c) => c.status === "revoked").length
    tiles.push({
      key: "manage",
      area: manage.title,
      label: "Certificates",
      state: state(certificates.isPending, certificates.error),
      figure: certs.length,
      context: live.length ? `${safe} of ${live.length} valid on ML-DSA keys` : "No valid certificates",
      bar: {
        label: `${lapsed} expired, ${soon.length} within 30 days, ${live.length - soon.length} valid`,
        parts: [
          { key: "expired", value: lapsed, tone: "bad" },
          { key: "soon", value: soon.length, tone: "default" },
          { key: "valid", value: live.length - soon.length, tone: "ok" },
        ],
      },
      counts: [
        { key: "expired", tone: "bad", n: lapsed, word: "expired" },
        { key: "soon", tone: "default", n: soon.length, word: "within 30 days" },
        { key: "revoked", tone: "muted", n: revoked, word: "revoked" },
      ],
      action: { href: manage.href, label: "Open", name: manage.title },
    })

    if (lapsedCerts.length > LISTED)
      attention.push({
        key: "certificates-expired",
        level: "critical",
        area: "Manage",
        title: `${lapsedCerts.length} expired certificates`,
        due: "Overdue",
        action: "View certificates",
        href: certificatesHref({ status: "expired" }),
      })
    else
      for (const c of lapsedCerts) {
        attention.push({
          key: `certificate:${c.serial}`,
          level: "critical",
          area: "Manage",
          title: (
            <>
              <b className="font-mono font-medium">{c.commonName}</b> expired
            </>
          ),
          sub: `${PROFILE_KIND[c.profile]} · ${cnOf(c.issuer)}`,
          due: "Overdue",
          action: "Open certificate",
          name: c.commonName,
          onOpen: () => g.openCertificate(c.serial),
        })
      }

    if (soon.length > LISTED)
      attention.push({
        key: "certificates",
        level: clockLevel(daysLeft(soon[0].notAfter)),
        area: "Manage",
        title: `${soon.length} certificates expire within 30 days`,
        due: dueIn(daysLeft(soon[0].notAfter)),
        action: "View certificates",
        href: certificatesHref({ status: "expiring" }),
      })
    else
      for (const c of soon) {
        const d = Math.max(0, daysLeft(c.notAfter))
        attention.push({
          key: `certificate:${c.serial}`,
          level: clockLevel(d),
          area: "Manage",
          title: (
            <>
              <b className="font-mono font-medium">{c.commonName}</b> expires in {plural(d, "day")}
            </>
          ),
          sub: `${PROFILE_KIND[c.profile]} · ${cnOf(c.issuer)}`,
          due: dueIn(d),
          action: "Open certificate",
          name: c.commonName,
          onOpen: () => g.openCertificate(c.serial),
        })
      }

    // The accounts that need someone, as Manage says them: locked out High, pending setup Medium, disabled with a role Low.
    const people = Object.values(accounts.data ?? {})
    const needs = people.flatMap((a) => {
      const need = accountNeed(a)
      return need ? [{ a, need }] : []
    })
    const SUMMARY = { high: ["locked out", "locked"], medium: ["pending setup", "pending"], low: ["disabled, still holding a role", "disabled"] } as const
    for (const level of ["high", "medium", "low"] as const) {
      const these = needs.filter((x) => x.need.level === level)
      if (these.length > LISTED)
        attention.push({
          key: `people:${level}`,
          level,
          area: "Manage",
          title: `${these.length} accounts ${SUMMARY[level][0]}`,
          action: "View people",
          href: peopleHref({ filter: SUMMARY[level][1] }),
        })
      else
        for (const { a, need } of these)
          attention.push({
            key: `account:${a.id}`,
            level,
            area: "Manage",
            title: `${personName(a)}: ${need.said}`,
            sub: `${a.username} · ${need.why}`,
            action: "Open account",
            name: personName(a),
            href: personHref(a.id),
          })
    }
  }

  // Data: encrypted object storage cluster health, buckets, WORM locks, and 24h events.
  const data = product("data")
  if (data && g.can.dataRead) {
    const d = dataCluster.data
    const nodeCount = d?.dataNodes ?? 0
    const bucketCount = d?.buckets ?? 0
    const wormCount = d?.wormBuckets ?? 0
    const freezeCount = d?.activeFreezes ?? 0
    const canaryHits = d?.events24h.canaryHits ?? 0
    const bitrot = d?.events24h.bitrot ?? 0
    const refused = d?.events24h.refused ?? 0
    tiles.push({
      key: "data",
      area: data.title,
      label: "Storage",
      state: !g.caps.data ? "ready" : state(dataCluster.isPending, dataCluster.error),
      figure: !g.caps.data ? "Off" : nodeCount,
      context: !g.caps.data ? "Not enabled on credential" : `${plural(bucketCount, "bucket")} · ${plural(freezeCount, "active freeze")}`,
      counts: g.caps.data
        ? [
            { key: "worm", tone: wormCount > 0 ? "ok" : "muted", n: wormCount, word: "WORM locked" },
            { key: "canary", tone: canaryHits > 0 ? "bad" : "muted", n: canaryHits, word: canaryHits === 1 ? "canary hit" : "canary hits" },
            { key: "refused", tone: refused > 0 ? "warn" : "muted", n: refused, word: "refused 24h" },
          ]
        : [],
      action: { href: data.href, label: "Open", name: data.title },
    })
    if (canaryHits > 0) {
      attention.push({
        key: "data:canary",
        level: "critical",
        area: "Data",
        title: `${plural(canaryHits, "canary hit")} in the last 24 h`,
        sub: "A caller touched a decoy bucket or canary key prefix.",
        action: "Review activity",
        name: "canary hits in Data activity",
        href: "/data/audit?op=CANARY_HIT",
      })
    }
    if (bitrot > 0) {
      attention.push({
        key: "data:bitrot",
        level: "high",
        area: "Data",
        title: `${plural(bitrot, "bitrot event")} in the last 24 h`,
        sub: "Run a scrub on affected storage nodes to verify shard integrity.",
        action: "Open Data",
        name: "bitrot events in Data",
        href: "/data",
      })
    }
  }

  // Audit: how guardian's own tests of its records stand.
  const audit = product("audit")
  if (audit) {
    const ran = Object.values(tests.data ?? {}).filter((t) => t.status !== null)
    const passing = ran.filter((t) => t.status === "passing").length
    const failing = ran.filter((t) => t.status === "failing").length
    const attending = ran.filter((t) => t.status === "attention").length
    tiles.push({
      key: "audit",
      area: audit.title,
      label: "Tests",
      state: state(tests.isPending, tests.error),
      figure: passing,
      context: `of ${ran.length} passing`,
      bar: {
        label: `${failing} failing, ${attending} need attention, ${passing} passing`,
        parts: [
          { key: "failing", value: failing, tone: "bad" },
          { key: "attention", value: attending, tone: "warn" },
          { key: "passing", value: passing, tone: "ok" },
        ],
      },
      counts: [
        { key: "failing", tone: "bad", n: failing, word: "failing" },
        { key: "attention", tone: "warn", n: attending, word: attending === 1 ? "needs attention" : "need attention" },
        { key: "passing", tone: "ok", n: passing, word: "passing" },
      ],
      action: { href: audit.href, label: "Open", name: audit.title },
    })

    // A test wrong for longer than its owner's deadline allows: each leads to the test.
    for (const t of ran.filter((x) => x.overdue))
      attention.push({
        key: `test:${t.id}`,
        level: t.status === "failing" ? "critical" : "high",
        area: "Audit",
        title: `“${t.title}” is overdue`,
        sub: `${t.status === "failing" ? "Failing" : "Needs attention"}${t.since ? ` since ${fdate(t.since)}` : ""}; ${t.deadlineDays}-day deadline exceeded.${t.owner ? ` Owner: ${t.owner}.` : ""}`,
        action: "Open test",
        name: t.title,
        href: testsHref({ test: t.id }),
      })
  }

  // Grouped by level in the list; within one, the fleet first. The sort is stable, so each product's own order stays.
  attention.sort((a, b) => (PRODUCT_ORDER[a.area] ?? 99) - (PRODUCT_ORDER[b.area] ?? 99))
  // With Network disabled on credential, the fleet's machines lead to Discover's observers list when Discovery is accessible.
  if (!g.caps.network) return { tiles, attention: attention.map(observed(g.can.realm, g.caps.discovery && g.can.discover)) }
  return { tiles, attention }
}
