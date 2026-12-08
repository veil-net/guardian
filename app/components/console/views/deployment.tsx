"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowRightIcon, CheckIcon, SettingsIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button, buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ConfluxPanel } from "@/components/console/conflux"
import { TileStrip, type Tile } from "@/components/console/figure-tiles"
import { FormField, ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { linkText, Page, PageHeader, PanelHeader, Segmented, StatusDot, tableCell, tableHead, tableHeadRow } from "@/components/console/primitives"
import { useHealthServices } from "@/components/console/protect/overview-panels"
import { RoleRequired } from "@/components/console/states"
import { settingsHref } from "@/components/console/views/settings"
import { useAccounts } from "@/hooks/use-accounts"
import {
  useAttestChecklist,
  useClearChecklist,
  useReplaceBootstrapAdmin,
  useStackChecklist,
} from "@/hooks/use-checklist"
import { useConflux } from "@/hooks/use-conflux"
import { useConsole } from "@/hooks/use-console"
import { ftime, plural } from "@/lib/guardian/format"
import type { Tone } from "@/lib/guardian/tone"

interface Check {
  title: string
  note: string
  done: boolean
  /** Whether the API detects the step automatically, or an admin completes/attests it in Guardian. */
  by: "api" | "you"
  completedMeta?: string
  link?: { label: string; href: string }
  action?: { label: string; onClick: () => void }
}

const PORTS = [
  { svc: "caddy", port: "443", who: "Only published port: console, sign-in (/auth), MCP (/mcp), node renewal, OTLP", net: "host" },
  { svc: "Console, API, MCP, Keycloak, collector", port: "—", who: "Reachable through caddy only", net: "guardian-edge" },
  { svc: "Postgres, Prometheus", port: "—", who: "Not reachable from outside the stack", net: "guardian-internal" },
  { svc: "Admin nodes (API container)", port: "UDP out", who: "Outbound to this guardian’s genesis nodes only; no inbound connections", net: "guardian-edge" },
]

const panelLink = cn(linkText, "text-xs font-medium")

/**
 * Stack & compliance (Admin-only). Every post-install step that an admin can
 * act on is completed directly inside Guardian without leaving for Keycloak's
 * admin console.
 */
export function DeploymentView() {
  const g = useConsole()
  if (!g.can.realm) {
    return (
      <Page>
        <PageHeader
          title="Stack & compliance"
          description="Service health, the conflux release served, telemetry and post-install steps."
        />
        <RoleRequired title="Admin role required">
          Stack health, compliance controls, and post-install configuration are restricted to Admins.
        </RoleRequired>
      </Page>
    )
  }
  return <DeploymentAdminView />
}

function DeploymentAdminView() {
  const g = useConsole()
  const { deployment } = g
  const conflux = useConflux()
  const accounts = useAccounts(g.can.realm)
  const checklistQ = useStackChecklist(g.can.realm)
  const c = conflux.data
  const { services, answered } = useHealthServices()
  const [bootstrapOpen, setBootstrapOpen] = React.useState(false)
  const [outageOpen, setOutageOpen] = React.useState(false)

  const genesisUp = g.active.some(g.isGenesis)
  const fips = /node-fips/.test(deployment.nodeBase)
  const exporting = g.active.filter((n) => n.exports)
  const exportOff = g.active.filter((n) => !n.exports)
  const realmsAnswering = g.realms.filter((r) => g.inBandOf(r.id).state === "running").length
  const accountCount = Object.keys(accounts.data ?? {}).length
  const records = checklistQ.data ?? ({} as Partial<NonNullable<typeof checklistQ.data>>)
  const bootstrapRec = records["bootstrap-admin"]
  const outageRec = records["idp-outage"]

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
      ...(g.rootRealm ? { link: { label: "Open guardian realm", href: `/protect/realms/${g.rootRealm.id}` } } : {}),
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
            note: "setup.sh --first-admin creates the first admin; create and manage all operator accounts on the People page.",
            done: accountCount > 1,
            by: "api" as const,
            link: { label: "Open People", href: "/manage/people" },
          },
        ]),
    {
      title: "Replace the bootstrap admin",
      note: bootstrapRec
        ? bootstrapRec.note || "Bootstrap admin replaced and disabled."
        : "Create a permanent break-glass administrator (with TOTP required) and disable bootstrap-admin directly from Guardian.",
      done: !!bootstrapRec,
      by: "you",
      completedMeta: bootstrapRec
        ? `Completed ${ftime(bootstrapRec.completedAt)}${bootstrapRec.completedByUsername ? ` by ${bootstrapRec.completedByUsername}` : ""}`
        : undefined,
      action: {
        label: bootstrapRec ? "Manage" : "Replace bootstrap admin",
        onClick: () => setBootstrapOpen(true),
      },
    },
    // Brokered only: standalone has no upstream IdP to lose.
    ...(deployment.identityMode === "brokered"
      ? [
          {
            title: "Test the IdP outage procedure",
            note: outageRec
              ? outageRec.note || "Break-glass sign-in drill recorded."
              : "Confirm the break-glass account signs in to Guardian while the upstream IdP is unreachable, then record the drill here.",
            done: !!outageRec,
            by: "you" as const,
            completedMeta: outageRec
              ? `Recorded ${ftime(outageRec.completedAt)}${outageRec.completedByUsername ? ` by ${outageRec.completedByUsername}` : ""}`
              : undefined,
            action: {
              label: outageRec ? "Update drill" : "Record outage drill",
              onClick: () => setOutageOpen(true),
            },
          },
        ]
      : []),
    {
      title: "Build the FIPS Node.js base image",
      note: "build-node-fips.sh · NODE_BASE=guardian/node-fips:24.23.0 · 30–60 min build.",
      done: fips,
      by: "api",
    },
  ]
  const completed = checklist.filter((x) => x.done).length
  const remaining = checklist.length - completed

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
        .map((s) => ({
          key: s.name,
          tone: s.tone,
          n: s.latency ?? s.status,
          word: s.name === "postgres" ? "database" : s.name === "keycloak" ? "Keycloak keys" : "signer",
        })),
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
      figure: completed,
      context: `of ${checklist.length} steps complete`,
      bar: {
        label: `${completed} complete, ${remaining} remaining`,
        parts: [
          { key: "completed", value: completed, tone: "ok" },
          { key: "remaining", value: remaining, tone: "muted" },
        ],
      },
      counts: [
        { key: "completed", tone: "ok", n: completed, word: "complete" },
        { key: "remaining", tone: remaining ? "warn" : "muted", n: remaining, word: "remaining" },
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
          <PanelHeader title="Post-install checklist" meta={`${completed} of ${checklist.length} complete`} />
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
                  Traffic from caddy to the console, API, MCP server and collector, and from the console to the API, uses HTTP on the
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

      <ReplaceBootstrapAdminDialog
        open={bootstrapOpen}
        onOpenChange={setBootstrapOpen}
        existingNote={bootstrapRec?.note}
        isDone={!!bootstrapRec}
      />

      <RecordOutageDrillDialog
        open={outageOpen}
        onOpenChange={setOutageOpen}
        existingNote={outageRec?.note}
        isDone={!!outageRec}
      />
    </Page>
  )
}

/** A step after setup: its mark, what it is, its note, who verified it, and its in-Guardian action or link. */
function ChecklistItem({ c }: { c: Check }) {
  const who: { tone: Tone; word: string } =
    c.by === "api"
      ? c.done
        ? { tone: "ok", word: "Verified by the API" }
        : { tone: "warn", word: "Not yet detected by the API" }
      : c.done
        ? { tone: "ok", word: c.completedMeta ?? "Completed in Guardian" }
        : { tone: "warn", word: "Action required · complete directly in Guardian" }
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
      {(link || c.action) && (
        <span className="max-sm:col-start-2">
          {c.action ? (
            <Button variant="outline" size="sm" onClick={c.action.onClick}>
              <ShieldCheckIcon data-icon="inline-start" aria-hidden />
              {c.action.label}
            </Button>
          ) : (
            link && (
              <Link href={link.href} className={linkClass}>
                {link.label}
                <ArrowRightIcon data-icon="inline-end" aria-hidden />
              </Link>
            )
          )}
        </span>
      )}
    </li>
  )
}

/**
 * Completes bootstrap-admin replacement directly inside Guardian: either creates
 * a permanent break-glass administrator (with TOTP required) and disables
 * `bootstrap-admin` via a one-time API call, or records an admin attestation
 * when `bootstrap-admin` was already disabled.
 */
function ReplaceBootstrapAdminDialog({
  open,
  onOpenChange,
  existingNote,
  isDone,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  existingNote?: string
  isDone: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open && (
          <ReplaceBootstrapAdminForm
            existingNote={existingNote}
            isDone={isDone}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function ReplaceBootstrapAdminForm({
  existingNote,
  isDone,
  onClose,
}: {
  existingNote?: string
  isDone: boolean
  onClose: () => void
}) {
  const g = useConsole()
  const replace = useReplaceBootstrapAdmin()
  const attest = useAttestChecklist()
  const clear = useClearChecklist()
  const [mode, setMode] = React.useState<"replace" | "attest">(isDone ? "attest" : "replace")
  const [bootstrapUsername, setBootstrapUsername] = React.useState("bootstrap-admin")
  const [bootstrapPassword, setBootstrapPassword] = React.useState("")
  const [username, setUsername] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [firstName, setFirstName] = React.useState("")
  const [lastName, setLastName] = React.useState("")
  const [email, setEmail] = React.useState("")
  const [note, setNote] = React.useState(existingNote ?? "")
  const [error, setError] = React.useState("")

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      if (mode === "replace") {
        if (!bootstrapPassword) return setError("Enter the current bootstrap-admin password.")
        if (username.trim().length < 3) return setError("Enter a break-glass username (at least 3 characters).")
        if (password.length < 15) return setError("Break-glass password must be at least 15 characters.")
        const res = await replace.mutateAsync({
          bootstrapUsername: bootstrapUsername.trim() || "bootstrap-admin",
          bootstrapPassword,
          username: username.trim(),
          password,
          ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
          ...(lastName.trim() ? { lastName: lastName.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
        })
        g.flash(`Break-glass admin ${res.breakGlassUsername} created and bootstrap-admin disabled.`)
        onClose()
      } else {
        await attest.mutateAsync({
          key: "bootstrap-admin",
          note: note.trim() || "Confirmed bootstrap-admin is disabled and replaced by a permanent break-glass administrator.",
        })
        g.flash("Bootstrap admin replacement recorded.")
        onClose()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const pending = replace.isPending || attest.isPending || clear.isPending

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Replace bootstrap admin</DialogTitle>
            <DialogDescription>
              Create a permanent break-glass administrator (with TOTP required) and disable{" "}
              <span className="font-mono">bootstrap-admin</span> without leaving Guardian. Passwords are used once and never stored.
            </DialogDescription>
          </DialogHeader>

          <Segmented
            label="Completion method"
            value={mode}
            onValueChange={(v) => {
              setMode(v)
              setError("")
            }}
            items={[
              { value: "replace", label: "Replace now" },
              { value: "attest", label: "Record already disabled" },
            ]}
          />

          {mode === "replace" ? (
            <FieldGroup>
              <FormField id="ba-boot-user" label="Bootstrap username">
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    value={bootstrapUsername}
                    onChange={(e) => setBootstrapUsername(e.target.value)}
                    autoComplete="off"
                  />
                )}
              </FormField>
              <FormField
                id="ba-boot-pw"
                label="Current bootstrap password"
                hint="From secrets/keycloak_bootstrap_password on the stack host."
              >
                {(aria) => (
                  <Input
                    {...aria}
                    type="password"
                    value={bootstrapPassword}
                    onChange={(e) => setBootstrapPassword(e.target.value)}
                    autoComplete="off"
                  />
                )}
              </FormField>
              <FormField id="ba-new-user" label="Permanent break-glass username">
                {(aria) => (
                  <Input
                    {...aria}
                    className="font-mono"
                    placeholder="secops-break-glass"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="off"
                  />
                )}
              </FormField>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField id="ba-first" label="First name (optional)">
                  {(aria) => <Input {...aria} value={firstName} onChange={(e) => setFirstName(e.target.value)} />}
                </FormField>
                <FormField id="ba-last" label="Last name (optional)">
                  {(aria) => <Input {...aria} value={lastName} onChange={(e) => setLastName(e.target.value)} />}
                </FormField>
              </div>
              <FormField id="ba-email" label="Email (optional)">
                {(aria) => <Input {...aria} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
              </FormField>
              <FormField
                id="ba-new-pw"
                label="Permanent break-glass password"
                hint="Minimum 15 characters. TOTP will be required on first sign-in."
              >
                {(aria) => (
                  <Input
                    {...aria}
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                )}
              </FormField>
            </FieldGroup>
          ) : (
            <FieldGroup>
              <FormField
                id="ba-note"
                label="Verification note"
                hint="Record the permanent break-glass username or change ticket for audit."
              >
                {(aria) => (
                  <Input
                    {...aria}
                    placeholder="Replaced bootstrap-admin with secops-break-glass and verified sign-in"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                )}
              </FormField>
            </FieldGroup>
          )}

          {error && <ProblemText>{error}</ProblemText>}

          <DialogFooter>
            {isDone && (
              <Button
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={pending}
                onClick={async () => {
                  setError("")
                  try {
                    await clear.mutateAsync("bootstrap-admin")
                    g.flash("Bootstrap admin verification cleared.")
                    onClose()
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err))
                  }
                }}
              >
                Clear record
              </Button>
            )}
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : mode === "replace" ? "Create break-glass & disable bootstrap" : "Save confirmation"}
            </Button>
          </DialogFooter>
        </form>
  )
}

function RecordOutageDrillDialog({
  open,
  onOpenChange,
  existingNote,
  isDone,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  existingNote?: string
  isDone: boolean
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open && (
          <RecordOutageDrillForm
            existingNote={existingNote}
            isDone={isDone}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function RecordOutageDrillForm({
  existingNote,
  isDone,
  onClose,
}: {
  existingNote?: string
  isDone: boolean
  onClose: () => void
}) {
  const g = useConsole()
  const attest = useAttestChecklist()
  const clear = useClearChecklist()
  const [note, setNote] = React.useState(existingNote ?? "")
  const [error, setError] = React.useState("")

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    try {
      await attest.mutateAsync({
        key: "idp-outage",
        note: note.trim() || "Verified break-glass sign-in to Guardian while upstream IdP was unreachable.",
      })
      g.flash("IdP outage drill recorded.")
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Record IdP outage drill</DialogTitle>
        <DialogDescription>
          Confirm the local break-glass admin account signs in to Guardian while the upstream IdP is unreachable, and record the drill result here.
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <FormField id="outage-note" label="Drill notes" hint="Date, operator, and observed result.">
          {(aria) => (
            <Input
              {...aria}
              placeholder="Simulated IdP outage; break-glass sign-in with TOTP succeeded"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </FormField>
      </FieldGroup>
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        {isDone && (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-destructive"
            disabled={attest.isPending || clear.isPending}
            onClick={async () => {
              setError("")
              try {
                await clear.mutateAsync("idp-outage")
                g.flash("IdP outage drill record cleared.")
                onClose()
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err))
              }
            }}
          >
            Clear record
          </Button>
        )}
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={attest.isPending || clear.isPending}>
          {attest.isPending ? "Saving…" : "Record drill"}
        </Button>
      </DialogFooter>
    </form>
  )
}
