"use client"

import Link from "next/link"
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon } from "lucide-react"
import { cn } from "cn"

import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table"
import { ConfluxPanel } from "@/components/console/conflux"
import { InfoTip } from "@/components/console/info-tip"
import { FactList, Note, Page, PageHeader, PanelHeader, StatusDot } from "@/components/console/primitives"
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
  { svc: "caddy", port: "443", who: "the only published port: the console, sign-in at /auth, node renewal, OTLP", net: "host" },
  { svc: "Console, API, Keycloak, collector", port: "—", who: "reached through caddy only", net: "guardian-edge" },
  { svc: "Postgres, Prom.", port: "—", who: "nothing outside the stack", net: "guardian-internal" },
  { svc: "admin nodes (in api)", port: "UDP out", who: "dial this guardian's own genesis nodes; nothing dials in", net: "guardian-edge" },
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
      note: "Publicly reachable nodes in the guardian realm — the bootstrap list in every manifest.",
      done: g.adopted && genesisUp,
      by: "api",
      link: { label: "Go to the guardian realm", href: `/protect/realms/${g.rootRealm?.id ?? ""}`, external: false },
    },
    {
      title: "Collect telemetry",
      note: "Every manifest carries an export block to this stack's collector; flows are on unless turned off per node.",
      done: g.store !== "none",
      by: "api",
    },
    ...(deployment.identityMode === "brokered"
      ? []
      : [
          {
            title: "Make the people who sign in",
            note: "setup.sh --first-admin makes the first guardian admin; everyone after it is made on the People page.",
            done: false,
            by: "you" as const,
            link: { label: "Go to People", href: "/manage/people", external: false },
          },
        ]),
    {
      title: "Replace the bootstrap admin",
      note: "Create the real break-glass admin in Keycloak's master realm, verify you can sign in as it, then disable bootstrap-admin.",
      done: false,
      by: "you",
      link: { label: "Open Keycloak users (master realm)", href: `${admin}master/console/#/master/users`, external: true },
    },
    // Brokered only: standalone has no upstream IdP to lose, and Keycloak's own
    // users are the ones that sign in.
    ...(deployment.identityMode === "brokered"
      ? [
          {
            title: "Exercise the outage path",
            note: "Make the upstream IdP unreachable and confirm break-glass still reaches the console.",
            done: false,
            by: "you" as const,
            link: { label: "Open Keycloak identity providers", href: `${admin}master/console/#/guardian/identity-providers`, external: true },
          },
        ]
      : []),
    {
      title: "Build the FIPS Node base",
      note: "build-node-fips.sh · NODE_BASE=guardian/node-fips:24.22.2 · 30–60 min compile.",
      done: false,
      by: "you",
    },
  ]

  const config = [
    { k: "Profile", v: deployment.profile },
    { k: "Identity mode", v: deployment.identityMode },
    { k: "App URL", v: deployment.appUrl },
    { k: "API URL", v: deployment.apiUrl || "not set" },
    { k: "Certificate", v: deployment.tls },
    { k: "OTLP endpoint", v: deployment.otlpEndpoint || "off" },
    { k: "Node credential", v: `${g.credDays} days · 90 at most` },
    { k: "NODE_BASE", v: deployment.nodeBase },
    { k: "Keycloak realm", v: "guardian" },
  ]

  return (
    <Page>
      <PageHeader
        title="Stack & compliance"
        description="What this stack can check about itself, and what is yours."
        info={{
          label: "About these checks",
          text: "Host prerequisites (FIPS kernel, encrypted volumes, time sync, PKI, log shipping) are yours and are not verified here.",
        }}
      />

      <ConfluxPanel />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card className="gap-0 py-0">
          <PanelHeader title="After first run" />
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
            <PanelHeader title="Published ports" />
            <Table className="text-xs">
              <TableBody>
                {PORTS.map((p) => (
                  <TableRow key={p.svc} className="hover:bg-transparent [&>td]:align-top">
                    <TableCell className="pl-4 font-medium sm:w-27.5">{p.svc}</TableCell>
                    <TableCell className="font-mono sm:w-15">{p.port}</TableCell>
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
            <b className="font-semibold">Known gap, SC-8.</b>
            <span className="text-foreground/60">TLS ends at caddy.</span>
            <InfoTip label="About the SC-8 gap">
              Caddy&apos;s hops to the console, the API and the collector, and the console&apos;s to the API, run over
              HTTP on the internal Docker network. mTLS between the services is not implemented; it is recorded rather
              than papered over.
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
        ? "verified by the API"
        : "not done yet — the API would see it"
      : "yours to confirm — the stack cannot see it"
  const whoTone: Tone = c.by === "api" ? (c.done ? "ok" : "warn") : "muted"
  const link = c.done ? undefined : c.link

  return (
    <li className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
      <span
        role="img"
        aria-label={c.done ? "Done" : "Not done"}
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
        <p className={cn("mt-1 font-mono text-xs", toneText[whoTone])}>{who}</p>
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
