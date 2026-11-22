"use client"

import Link from "next/link"
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon, SettingsIcon } from "lucide-react"
import { cn } from "cn"

import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ConfluxPanel } from "@/components/console/conflux"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { InfoTip } from "@/components/console/info-tip"
import { linkText, Page, PageHeader, PanelHeader, StatusDot, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { useHealthServices } from "@/components/console/protect/overview-panels"
import { settingsHref } from "@/components/console/views/settings"
import { useConflux } from "@/hooks/use-conflux"
import { useConsole } from "@/hooks/use-console"
import { plural } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

interface Check {
  title: string
  note: string
  done: boolean
  /** Whether the API can see the step, or only the operator can confirm it. */
  by: "api" | "you"
  link?: { label: string; href: string; external: boolean }
}

const PORTS = [
  { svc: "caddy", port: "443", who: "Only published port: console, sign-in (/auth), node renewal, OTLP", net: "host" },
  { svc: "Console, API, Keycloak, collector", port: "—", who: "Reachable through caddy only", net: "guardian-edge" },
  { svc: "Postgres, Prometheus", port: "—", who: "Not reachable from outside the stack", net: "guardian-internal" },
  { svc: "Admin nodes (API container)", port: "UDP out", who: "Outbound to this guardian’s genesis nodes only; no inbound connections", net: "guardian-edge" },
]

const panelLink = cn(linkText, "text-xs font-medium")

/**
 * What this stack can check about itself after setup, and what it runs: its
 * figures (services, the conflux release served, telemetry export, the
 * post-install steps), the checklist beside the services and the compliance
 * profile, the conflux it serves, the telemetry pipeline and what is exposed.
 * Host prerequisites are the operator's, and the page says so.
 */
export function DeploymentView() {
  const g = useConsole()
  const { deployment } = g
  const conflux = useConflux()
  const c = conflux.data
  const { services, answered } = useHealthServices()
  const genesisUp = g.active.some(g.isGenesis)
  const admin = `${g.deployment.keycloakUrl}/admin/`
  const fips = /node-fips/.test(deployment.nodeBase)
  const exporting = g.active.filter((n) => n.exports)
  const exportOff = g.active.filter((n) => !n.exports)
  const realmsAnswering = g.realms.filter((r) => g.inBandOf(r.id).state === "running").length

  const checklist: Check[] = [
    {
      title: "Ingest the realm credential",
      note: "secrets/guardian_credential · root seed sealed into Postgres.",
      done: g.adopted,
      by: "api",
    },
    {
      title: "Commission the genesis tier",
      note: "Publicly reachable nodes in the guardian realm, listed as bootstrap peers in every manifest.",
      done: g.adopted && genesisUp,
      by: "api",
      link: { label: "Open guardian realm", href: `/protect/realms/${g.rootRealm?.id ?? ""}`, external: false },
    },
    {
      title: "Collect telemetry",
      note: "Every manifest includes an export block for this stack’s collector. Flow records are enabled unless disabled per node.",
      done: g.store !== "none",
      by: "api",
    },
    ...(deployment.identityMode === "brokered"
      ? []
      : [
          {
            title: "Create user accounts",
            note: "setup.sh --first-admin creates the first admin; create every other account on the People page.",
            done: false,
            by: "you" as const,
            link: { label: "Open People", href: "/manage/people", external: false },
          },
        ]),
    {
      title: "Replace the bootstrap admin",
      note: "Create a permanent break-glass admin in Keycloak’s master realm, verify that it can sign in, then disable bootstrap-admin.",
      done: false,
      by: "you",
      link: { label: "Open Keycloak users", href: `${admin}master/console/#/master/users`, external: true },
    },
    // Brokered only: standalone has no upstream IdP to lose, and Keycloak's own
    // users are the ones that sign in.
    ...(deployment.identityMode === "brokered"
      ? [
          {
            title: "Test the IdP outage procedure",
            note: "Make the upstream IdP unreachable and confirm the break-glass account can still sign in to the console.",
            done: false,
            by: "you" as const,
            link: { label: "Open Keycloak identity providers", href: `${admin}master/console/#/guardian/identity-providers`, external: true },
          },
        ]
      : []),
    {
      title: "Build the FIPS Node.js base image",
      note: "build-node-fips.sh · NODE_BASE=guardian/node-fips:24.22.2 · 30–60 min build.",
      done: false,
      by: "you",
    },
  ]
  const verified = checklist.filter((x) => x.by === "api" && x.done).length
  const manual = checklist.filter((x) => x.by === "you").length

  const up = services.filter((s) => s.tone === "ok").length
  const down = services.filter((s) => s.tone === "bad").length
  const tiles: Tile[] = [
    {
      key: "services",
      area: "Stack",
      label: "Services",
      figure: up,
      context: `of ${services.length} up`,
      bar: {
        label: `${up} up, ${down} down, ${services.length - up - down} not reported`,
        parts: [
          { key: "down", value: down, tone: "bad" },
          { key: "up", value: up, tone: "ok" },
          { key: "none", value: services.length - up - down, tone: "muted" },
        ],
      },
      counts: services
        .filter((s) => s.name !== "metrics")
        .map((s) => ({ key: s.name, tone: s.tone, n: s.latency ?? s.status, word: s.name === "postgres" ? "database" : s.name === "keycloak" ? "Keycloak keys" : "signer" })),
    },
    {
      key: "conflux",
      area: "conflux",
      label: "Release served",
      state: conflux.isPending ? "loading" : conflux.error ? { error: conflux.error.message } : "ready",
      figure: c?.binaries.length ?? 0,
      context: c?.commit ? `builds of ${c.commit.slice(0, 7)}` : "builds",
      bar: {
        label: c?.status.lastError ? "Last check failed" : c?.binaries.length ? "Served" : "None served",
        parts: [{ key: "served", value: 1, tone: c?.status.lastError ? "bad" : c?.binaries.length ? "ok" : "muted" }],
      },
      counts: [
        { key: "channel", tone: c?.channel ? "ok" : "muted", n: c?.channel ?? "local", word: "channel" },
        ...(c?.status.refused ? [{ key: "refused", tone: "default" as Tone, n: 1, word: "release refused" }] : []),
        ...(c?.status.lastError ? [{ key: "failed", tone: "bad" as Tone, n: 1, word: "check failed" }] : []),
      ],
    },
    {
      key: "telemetry",
      area: "Telemetry",
      label: "Export",
      figure: exporting.length,
      context: `of ${plural(g.active.length, "node")} exporting`,
      bar: {
        label: `${exporting.length} exporting, ${exportOff.length} with export off`,
        parts: [
          { key: "exporting", value: exporting.length, tone: "ok" },
          { key: "off", value: exportOff.length, tone: "muted" },
        ],
      },
      counts: [
        { key: "exporting", tone: "ok", n: exporting.length, word: "exporting" },
        { key: "off", tone: "muted", n: exportOff.length, word: "export off" },
      ],
    },
    {
      key: "setup",
      area: "Setup",
      label: "Post-install",
      figure: verified,
      context: `of ${checklist.length} steps verified`,
      bar: {
        label: `${verified} verified by the API, ${checklist.length - verified} not verified`,
        parts: [
          { key: "verified", value: verified, tone: "ok" },
          { key: "rest", value: checklist.length - verified, tone: "muted" },
        ],
      },
      counts: [
        { key: "verified", tone: "ok", n: verified, word: "verified by the API" },
        { key: "manual", tone: "muted", n: manual, word: manual === 1 ? "manual check" : "manual checks" },
      ],
    },
  ]

  /** The pipeline from each node to the store, each stage how it stands. */
  const stages: { step: string; name: React.ReactNode; state?: { tone: Tone; word: string }; a: string; b: string }[] = [
    {
      step: "1 · Nodes",
      name: `${exporting.length} of ${g.active.length} exporting`,
      state: deployment.otlpEndpoint ? { tone: exporting.length ? "ok" : "muted", word: "Exporting" } : { tone: "muted", word: "Not configured" },
      a: exportOff.length ? `${exportOff.map((n) => n.name).join(", ")}: export off at commissioning` : "Every node exports",
      b: "OTLP export block in each manifest",
    },
    {
      step: "2 · Ingress",
      name: <span className="font-mono">caddy</span>,
      a: "OTLP over TLS on the one published port",
      b: deployment.otlpEndpoint || "Not configured",
    },
    { step: "3 · Collector", name: "OpenTelemetry Collector", a: "One bearer token per node", b: `${g.active.length} entries · nodes.tokens · 0600` },
    {
      step: "4 · Metrics store",
      name: <span className="font-mono">prometheus:9090</span>,
      state: g.store === "ok" ? { tone: "ok", word: "Up" } : g.store === "down" ? { tone: "bad", word: "Unreachable" } : { tone: "muted", word: "None configured" },
      a: "Retention 90 days · scrape 30 s",
      b: "guardian-internal",
    },
    { step: "5 · Reader", name: "guardian API", a: "The only client of the store", b: "Node state and telemetry" },
  ]

  return (
    <Page>
      <PageHeader
        title="Stack & compliance"
        description="Service health, the conflux release served, telemetry and post-install steps."
        info={{
          label: "About these checks",
          text: "Host prerequisites (FIPS kernel, encrypted volumes, time synchronization, PKI, log shipping) are the operator’s responsibility and are not verified here.",
        }}
      >
        <Link href={settingsHref()} className={buttonVariants({ variant: "outline" })}>
          <SettingsIcon data-icon="inline-start" />
          Settings
        </Link>
      </PageHeader>

      <TileStrip label="Stack status" tiles={tiles} />

      <div className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 grow-999 basis-140 gap-0 py-0">
          <PanelHeader title="Post-install checklist" meta={`${verified} verified by the API · ${plural(manual, "manual check")}`} />
          <ol>
            {checklist.map((x) => (
              <ChecklistItem key={x.title} c={x} />
            ))}
          </ol>
        </Card>

        <div className="flex min-w-0 grow basis-105 flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader
              title="Platform services"
              meta={<span className="font-mono">GET /health/ready · {answered}</span>}
              action={g.live && <span className="text-xs text-muted-foreground">Polled every 30 s</span>}
            />
            <Table aria-label="Platform services">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Service</TableHead>
                  <TableHead className={cn(tableHead, "w-24")}>Status</TableHead>
                  <TableHead className={cn(tableHead, "w-18 text-right")}>Latency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {services.map((s) => (
                  <TableRow key={s.name} className="hover:bg-transparent">
                    <TableCell className={cn(tableCell, "whitespace-normal")}>
                      <span className="block font-mono text-xs font-medium">{s.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {s.note} · <span className="font-mono">{s.check}</span>
                      </span>
                    </TableCell>
                    <TableCell className={tableCell}>
                      <span className="inline-flex items-center gap-2">
                        <StatusDot tone={s.tone} className="size-2" />
                        {s.status}
                      </span>
                    </TableCell>
                    <TableCell className={cn(tableCell, "text-right font-mono text-xs tabular-nums")}>{s.latency ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>

          <Card className="gap-0 py-0">
            <PanelHeader
              title="Compliance"
              meta={
                <>
                  Profile <span className="font-mono">{deployment.profile}</span>
                </>
              }
              action={
                <Link href={settingsHref("general")} className={panelLink}>
                  All settings
                </Link>
              }
            />
            <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 px-4 py-3.5 text-xs">
              <dt className="text-muted-foreground">Profile</dt>
              <dd>
                <span className="font-mono">{deployment.profile}</span> · <span className="font-mono text-foreground/60">GUARDIAN_PROFILE</span>
              </dd>
              <dt className="text-muted-foreground">Idle sign-out</dt>
              <dd>{Math.round(g.session.idleSeconds / 60)} min · warns 1 min before</dd>
              <dt className="text-muted-foreground">Node.js runtime</dt>
              <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-mono wrap-anywhere">{deployment.nodeBase}</span>
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={fips ? "ok" : "default"} />
                  {fips ? "FIPS-validated" : "Not FIPS-validated"}
                </span>
              </dd>
              <dt className="text-muted-foreground">Known gap</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                <StatusDot tone="default" />
                <b className="font-semibold">SC-8</b>
                TLS terminates at caddy
                <InfoTip label="About the SC-8 gap">
                  Traffic from caddy to the console, API and collector, and from the console to the API, uses HTTP on the
                  internal Docker network. Service-to-service mTLS is not implemented.
                </InfoTip>
              </dd>
              <dt className="text-muted-foreground">Host</dt>
              <dd className="text-foreground/60">FIPS kernel, encrypted volumes, time sync, PKI and log shipping are the operator’s; not verified here.</dd>
            </dl>
          </Card>
        </div>
      </div>

      <ConfluxPanel />

      <Card className="gap-0 py-0">
        <PanelHeader
          title="Telemetry pipeline"
          meta="From each node to the metrics store"
          action={
            <Link href={settingsHref("telemetry")} className={panelLink}>
              Telemetry settings
            </Link>
          }
        />
        <ol aria-label="Telemetry stages" className="grid gap-2 p-4 md:grid-cols-2 xl:grid-cols-5 xl:gap-0">
          {stages.map((s, i) => (
            <li key={s.step} className="flex min-w-0 items-stretch">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 border px-3.5 py-3">
                <span className="text-xs font-medium text-muted-foreground">{s.step}</span>
                <span className="font-semibold wrap-anywhere">{s.name}</span>
                {s.state && (
                  <span className="inline-flex items-center gap-1.5 text-xs">
                    <StatusDot tone={s.state.tone} />
                    {s.state.word}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">{s.a}</span>
                <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{s.b}</span>
              </div>
              {i < stages.length - 1 && (
                <span aria-hidden className="hidden w-6 shrink-0 items-center justify-center text-muted-foreground xl:flex">
                  <ArrowRightIcon className="size-4" />
                </span>
              )}
            </li>
          ))}
        </ol>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-3.5 text-xs text-muted-foreground">
          Flow records are enabled unless disabled per node. Each manifest carries its own collector credential, separate
          from the node’s renewal token. In-band telemetry: the admin node answers in {realmsAnswering} of{" "}
          {plural(g.realms.length, "realm")}.
        </p>
      </Card>

      <Card className="gap-0 py-0">
        <PanelHeader title="Network exposure" meta="One published port; everything else stays on the Docker networks" />
        <Table className="text-xs">
          <TableHeader>
            <TableRow className={tableHeadRow}>
              <TableHead className={tableHead}>Service</TableHead>
              <TableHead className={tableHead}>Port</TableHead>
              <TableHead className={cn(tableHead, "hidden sm:table-cell")}>Network</TableHead>
              <TableHead className={cn(tableHead, "max-sm:pr-4")}>Exposure</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {PORTS.map((p) => (
              <TableRow key={p.svc} className="hover:bg-transparent [&>td]:align-top">
                {/* The service names wrap, leaving the exposure column the room to read in a line or two. */}
                <TableCell className="w-28 pl-4 font-medium whitespace-normal sm:w-60">{p.svc}</TableCell>
                <TableCell className="w-16 font-mono">{p.port}</TableCell>
                <TableCell className="hidden w-36 font-mono text-muted-foreground sm:table-cell">{p.net}</TableCell>
                <TableCell className="pr-4 whitespace-normal text-foreground/60">
                  {p.who}
                  <span className="block font-mono text-muted-foreground sm:hidden">{p.net}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </Page>
  )
}

/** A step after setup: its mark, what it is, its note, who verifies it, and the link to where it is done. */
function ChecklistItem({ c }: { c: Check }) {
  const who: { tone: Tone; word: string } =
    c.by === "api"
      ? c.done
        ? { tone: "ok", word: "Verified by the API" }
        : { tone: "warn", word: "Not yet detected by the API" }
      : { tone: "muted", word: "Manual check · the stack cannot verify this step" }
  const link = c.done ? undefined : c.link
  const linkClass = buttonVariants({ variant: "outline", size: "sm" })

  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-3 border-b px-4 py-3.5 last:border-b-0 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto]">
      <span
        role="img"
        aria-label={c.done ? "Complete" : "Not verified"}
        className={cn(
          "mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center border text-primary-foreground",
          c.done ? "border-primary bg-primary" : "border-muted-foreground"
        )}
      >
        {c.done && <CheckIcon aria-hidden className="size-3" strokeWidth={3} />}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium">{c.title}</span>
        <span className="text-xs text-muted-foreground">{c.note}</span>
        <span className="inline-flex items-center gap-1.5 text-xs text-foreground/60">
          <StatusDot tone={who.tone} />
          {who.word}
        </span>
      </div>
      {link && (
        <span className="max-sm:col-start-2">
          {link.external ? (
            <a href={link.href} target="_blank" rel="noreferrer" className={linkClass}>
              {link.label}
              <ExternalLinkIcon data-icon="inline-end" aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <Link href={link.href} className={linkClass}>
              {link.label}
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </Link>
          )}
        </span>
      )}
    </li>
  )
}
