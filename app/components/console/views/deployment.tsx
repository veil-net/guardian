"use client"

import Link from "next/link"
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ConfluxPanel } from "@/components/console/conflux"
import { InfoTip } from "@/components/console/info-tip"
import { FactList, Note, Page, PageHeader, PanelHeader, StatusDot, tableHead, tableHeadRow } from "@/components/console/primitives"
import { HealthCard, StackCard } from "@/components/console/protect/overview-panels"
import { useConsole } from "@/hooks/use-console"
import { toneText, type Tone } from "@/lib/guardian/tone"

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

const linkClass =
  "mt-1.5 inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline dark:text-sidebar-primary"

/** What this stack can check about itself after setup, what it publishes, and the conflux it hands out. */
export function DeploymentView() {
  const g = useConsole()
  const { deployment } = g
  const genesisUp = g.active.some(g.isGenesis)
  const admin = `${g.deployment.keycloakUrl}/admin/`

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
            note: "setup.sh --first-admin creates the first admin; create all other accounts on the People page.",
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
      link: { label: "Open Keycloak users (master realm)", href: `${admin}master/console/#/master/users`, external: true },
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

  const config = [
    { k: "Profile", v: deployment.profile },
    { k: "Identity mode", v: deployment.identityMode },
    { k: "App URL", v: deployment.appUrl },
    { k: "API URL", v: deployment.apiUrl || "not set" },
    { k: "TLS certificate", v: deployment.tls },
    { k: "OTLP endpoint", v: deployment.otlpEndpoint || "not configured" },
    { k: "Node credential", v: `${g.credDays} days · maximum 90` },
    { k: "Node.js base image", v: deployment.nodeBase },
    { k: "Keycloak realm", v: "guardian" },
  ]

  return (
    <Page>
      <PageHeader
        title="Stack & compliance"
        description="Fleet services, system health, checklist, configuration and network exposure."
        info={{
          label: "About these checks",
          text: "Host prerequisites (FIPS kernel, encrypted volumes, time synchronization, PKI, log shipping) are the operator’s responsibility and are not verified here.",
        }}
      />

      <ConfluxPanel />

      {/* What runs the fleet and the services behind this guardian: Protect's overview leads here for them. */}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <StackCard />
        <HealthCard />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card className="gap-0 py-0">
          <PanelHeader title="Post-install checklist" />
          <ul>
            {checklist.map((c) => (
              <ChecklistItem key={c.title} c={c} />
            ))}
          </ul>
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="gap-0 py-0">
            <PanelHeader title="Configuration" />
            <FactList className="px-4 py-3.5" keyClassName="w-26 sm:w-37.5" facts={config} />
          </Card>

          <Card className="gap-0 py-0">
            <PanelHeader title="Network exposure" />
            <Table className="text-xs">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Service</TableHead>
                  <TableHead className={tableHead}>Port</TableHead>
                  <TableHead className={cn(tableHead, "max-sm:pr-4")}>Exposure</TableHead>
                  <TableHead className={cn(tableHead, "hidden sm:table-cell")}>Network</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {PORTS.map((p) => (
                  <TableRow key={p.svc} className="hover:bg-transparent [&>td]:align-top">
                    {/* The service names wrap, leaving the exposure column the room to read in a line or two. */}
                    <TableCell className="w-28 pl-4 font-medium whitespace-normal sm:w-36">{p.svc}</TableCell>
                    <TableCell className="w-16 font-mono">{p.port}</TableCell>
                    <TableCell className="whitespace-normal text-muted-foreground max-sm:pr-4">
                      {p.who}
                      <span className="block font-mono sm:hidden">{p.net}</span>
                    </TableCell>
                    <TableCell className="hidden w-30 pr-4 font-mono text-muted-foreground sm:table-cell">
                      {p.net}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>

          <Note className="flex items-center gap-2 text-foreground">
            <StatusDot tone="warn" />
            <b className="font-semibold">Known gap: SC-8.</b>
            <span className="text-foreground/60">TLS terminates at caddy.</span>
            <InfoTip label="About the SC-8 gap">
              Traffic from caddy to the console, API and collector, and from the console to the API, uses HTTP on the
              internal Docker network. Service-to-service mTLS is not implemented.
            </InfoTip>
          </Note>
        </div>
      </div>
    </Page>
  )
}

function ChecklistItem({ c }: { c: Check }) {
  const who =
    c.by === "api"
      ? c.done
        ? "Verified by the API"
        : "Not yet detected by the API"
      : "Manual check: the stack cannot verify this step"
  const whoTone: Tone = c.by === "api" ? (c.done ? "ok" : "warn") : "muted"
  const link = c.done ? undefined : c.link

  return (
    <li className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
      <span
        role="img"
        aria-label={c.done ? "Complete" : "Incomplete"}
        className={cn(
          "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center border text-primary-foreground",
          c.done ? "border-primary bg-primary" : "border-input"
        )}
      >
        {c.done && <CheckIcon aria-hidden className="size-3" strokeWidth={3} />}
      </span>
      <div className="min-w-0">
        <div className="font-medium">{c.title}</div>
        <p className="mt-0.5 text-xs text-muted-foreground">{c.note}</p>
        <p className={cn("mt-1 text-xs", toneText[whoTone])}>{who}</p>
        {link &&
          (link.external ? (
            <a href={link.href} target="_blank" rel="noreferrer" className={linkClass}>
              {link.label}
              <ExternalLinkIcon aria-hidden className="size-3" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <Link href={link.href} className={linkClass}>
              {link.label}
              <ArrowRightIcon aria-hidden className="size-3" />
            </Link>
          ))}
      </div>
    </li>
  )
}
