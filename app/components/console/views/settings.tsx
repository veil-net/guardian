"use client"

import { ExternalLinkIcon, InfoIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoTip } from "@/components/console/info-tip"
import { Note, Page, PageHeader } from "@/components/console/primitives"
import { ftime, tierLabel } from "@/lib/guardian/format"
import { useConsole } from "@/hooks/use-console"
import { toneText, type Tone } from "@/lib/guardian/tone"
import type { Power } from "@/lib/guardian/types"

interface Row {
  k: string
  d: string
  v: string
  /** Where on the host the value is set. */
  src: string
  tone?: Tone
}

const SECTIONS = [
  { value: "general", label: "General" },
  { value: "credentials", label: "Node credentials" },
  { value: "delegation", label: "Realm credential" },
  { value: "identity", label: "Identity" },
  { value: "telemetry", label: "Telemetry" },
  { value: "control", label: "Realm control" },
]

const GROUP_MAP = [
  { group: "GUARDIAN-ADMINS", role: "guardian-admin" },
  { group: "GUARDIAN-MANAGERS", role: "guardian-manager" },
  { group: "GUARDIAN-AUDITORS", role: "guardian-auditor" },
  { group: "GUARDIAN-USERS", role: "guardian-user" },
]

/**
 * How this stack is configured. Read-only: the API has no settings routes, so
 * every row names where on the host its value is set.
 */
export function SettingsView() {
  const g = useConsole()
  const { deployment, store, credential } = g
  const mode = deployment.identityMode
  const otlp = deployment.otlpEndpoint
  const fips = /node-fips/.test(deployment.nodeBase)

  const general: Row[] = [
    { k: "Deployment name", d: "Taken from the realm credential; shown in the sidebar and on every manifest.", v: deployment.name, src: "guardian.guardian_name" },
    { k: "App URL", d: "Where an operator’s browser reaches this console. Keycloak’s redirect URIs are built from it, so the browser has to use exactly this address.", v: deployment.appUrl, src: "GUARDIAN_HOST · secrets/.env" },
    { k: "API URL", d: "Where a node renews: written into the renewalUrl of every manifest issued. Changing it strands every node already out there.", v: deployment.apiUrl || "not set — nodes cannot be commissioned", src: "GUARDIAN_HOST · secrets/.env", tone: deployment.apiUrl ? undefined : "warn" },
    { k: "Jurisdiction profile", d: "Password policy, session lengths and audit settings rendered into the Keycloak realm.", v: deployment.profile, src: "GUARDIAN_PROFILE · secrets/.env" },
    { k: "Published", d: "caddy on 443 is the only port this stack publishes; the console, Keycloak, the renewal route and OTLP are all behind it. Where it is published is the host firewall owner’s call.", v: `${deployment.bindAddr}:443`, src: "GUARDIAN_BIND_ADDR · secrets/.env" },
    { k: "Certificate", d: "Where caddy’s certificate comes from. With the stack’s own CA, browsers and nodes must trust secrets/tls/ca-public/ca.crt.", v: deployment.tls, src: "GUARDIAN_TLS · secrets/.env" },
    { k: "Node base image", d: "FIPS in the Node layer is opt-in: a 30–60 minute build, named here.", v: deployment.nodeBase, src: "NODE_BASE · secrets/.env", tone: fips ? "ok" : "warn" },
  ]

  const credentials: Row[] = [
    { k: "Credential lifetime", d: "The only dial on revocation latency — a revoked node keeps working for up to this long. This guardian allows 90 days at most; anchor no longer caps it.", v: `${g.credDays} days`, src: "GUARDIAN_NODE_CREDENTIAL_DAYS" },
    { k: "Clamp", d: "Each node credential is clamped to its sub-realm’s delegation.", v: "sub-realm notAfter", src: "conflux-node.credential.ts" },
    { k: "Export block", d: "Seeded into every manifest, with a collector credential of its own. Flow records are on unless turned off when the node is commissioned.", v: otlp ? `seeded · ${otlp}` : "not seeded", src: "GUARDIAN_HOST · secrets/.env" },
    { k: "Taints", d: "Chosen per node at commissioning, and committed to by its credential. None is the realm’s default compartment.", v: "per node", src: "POST /realms/:id/nodes" },
    { k: "Renewal route", d: "The one machine route. Works after expiry; refusals all look the same to the caller.", v: "POST /nodes/:id/credential", src: "@Public() · bearer per node" },
  ]

  const delegation: Row[] = [
    { k: "Status", d: "Whether a realm credential has been ingested.", v: g.adopted ? "adopted" : "not adopted — nothing to mint with yet", src: "GET /guardian", tone: g.adopted ? "ok" : "warn" },
    { k: "Guardian ID", d: "This deployment’s identity in the realm tree.", v: deployment.guardianId, src: "credential" },
    { k: "Tier", d: "Display only. The budget is read from the verified chain.", v: `${tierLabel(deployment.tier)} · pathLen ${g.pathLen}`, src: "credential · chain" },
    {
      k: "Not after",
      d: "Moves forward at each renewal with Traveller. A lapse cuts this tree from the one above and stops nothing inside it.",
      // In the dashboard's words: a lapsed delegation is days since, never "-7 days".
      v: `${credential.notAfterLabel} · ${credential.days < 0 ? `${-credential.days} days since it lapsed` : `${credential.days} days`}${g.cut ? " · cut from the genesis tree" : ""}`,
      src: "chain",
      tone: g.cut ? "warn" : undefined,
    },
    g.upstreamOffline
      ? { k: "Last renewal", d: "This credential carries no renewal pair, so this guardian never calls out. A fresh one is handed over instead.", v: "offline", src: "credential" }
      : g.upstreamFailing
        ? { k: "Last renewal", d: "Renewal is failing. It is allowed to — nothing inside this tree stops.", v: `failing · ${credential.error}`, src: "guardian.last_renewal_at", tone: "bad" }
        : { k: "Last renewal", d: "Automatic and unattended.", v: g.deployment.lastRenewalAt ? `${ftime(g.deployment.lastRenewalAt)} · ok` : "not yet due", src: "guardian.last_renewal_at", tone: "ok" },
    { k: "Renews with", d: "The one outbound call this guardian makes. Air-gapped deployments never make it.", v: g.upstreamOffline ? "nothing — offline" : "Traveller", src: "credential · renewalUrl" },
    { k: "Root key", d: "The private half of this realm’s root. Never returned by any route.", v: "sealed · AES-256-GCM", src: "guardian_seal_key" },
  ]

  const identity: Row[] = [
    { k: "Mode", d: mode === "brokered" ? "Keycloak brokers to the agency IdP, which is authoritative." : "Keycloak holds the user store and enforces TOTP itself.", v: mode, src: "GUARDIAN_MODE · secrets/.env" },
    { k: "Keycloak realm", d: "Where people sign in and the four roles live. Not an overlay realm.", v: "guardian", src: `keycloak/realms/${mode}.json` },
    { k: "Clients", d: "The BFF uses authorization code + PKCE; the API only validates tokens.", v: "guardian-app · guardian-api", src: "realm import" },
    { k: "Break-glass", d: "One local admin for IdP outages. PBKDF2-HMAC-SHA512 at 210,000 iterations. Not visible to this stack — confirm in Keycloak.", v: "held in Keycloak", src: "Keycloak · master realm" },
  ]

  const telemetry: Row[] = [
    { k: "OTLP endpoint", d: "Written into each manifest’s export block: this stack's address on 443, which caddy forwards to the collector.", v: otlp || "not configured", src: "GUARDIAN_HOST · secrets/.env", tone: otlp ? "default" : "muted" },
    { k: "Metrics store", d: "Internal only, no authentication of its own. Only the API queries it.", v: store === "ok" ? "prometheus:9090 · up" : store === "down" ? "prometheus:9090 · unreachable" : "none", src: "guardian-internal", tone: store === "down" ? "bad" : "default" },
    { k: "Retention", d: "A starting point. Size the volume against the fleet, on encrypted storage.", v: "90 days", src: "--storage.tsdb.retention.time" },
    { k: "Scrape interval", d: "Prometheus reads what the collector has accumulated.", v: "30s", src: "prometheus.yml" },
    { k: "Collector credentials", d: "One per node, separate from its renewal bearer. A revoked node’s line disappears at once, and the collector re-reads the file as it changes.", v: `${g.active.length} lines · nodes.tokens · 0600`, src: "bearertokenauth/nodes" },
  ]

  const consoleControl = deployment.control === "console"
  const granted = (power: Power): { v: string; tone: Tone } =>
    !deployment.powers
      ? { v: "not known — the signer did not answer", tone: "muted" }
      : deployment.powers[power]
        ? { v: "granted", tone: "ok" }
        : { v: "withheld by this guardian's delegation", tone: "warn" }
  const acting = (power: Power, who: string): { v: string; tone: Tone } => {
    const g = granted(power)
    return g.tone === "ok" ? { v: consoleControl ? `granted · ${who}` : "granted · CLI only", tone: "ok" } : g
  }

  const control: Row[] = [
    {
      k: "Console control",
      d: consoleControl
        ? "Operators block, move and route nodes here, through each realm's admin node."
        : "Off: no admin node is given a power that acts on members. Operators do the same from conflux, with a control credential.",
      v: consoleControl ? "on" : "off — CLI",
      src: "GUARDIAN_CONSOLE_CONTROL · secrets/.env",
      tone: consoleControl ? "ok" : "muted",
    },
    {
      k: "Admin nodes",
      d: "One per realm, made with the realm and started with this stack. Each orders its realm's telemetry, and is given a power that acts on members for one action at a time.",
      v: "one per realm · in the API container",
      src: "/var/lib/anchor/o · one daemon each",
    },
    {
      k: "Telemetry",
      d: "Read a member's own report. Held between actions, on a week-long credential renewed daily.",
      ...granted("telemetry"),
      src: "credential · chain",
    },
    {
      k: "Block",
      d: "Make a node an outsider to every member of its realm, or let it back in. Held for ten minutes at most, for one action.",
      ...acting("block", "guardian-admin"),
      src: "credential · chain",
    },
    {
      k: "Compartments",
      d: "Move a node to other compartments while it runs. Its credential keeps the ones it was commissioned with.",
      ...acting("taint", "guardian-admin"),
      src: "credential · chain",
    },
    {
      k: "Networks served",
      d: "Change which networks a node forwards for its realm. conflux up --subnet on the machine sets them again.",
      ...acting("subnets", "guardian-manager"),
      src: "credential · chain",
    },
  ]

  return (
    <Page>
      <PageHeader
        title="Settings"
        description="How this guardian stack is configured, read back from GET /guardian and the deployment."
      />

      <Tabs defaultValue="general" orientation="vertical" className="flex-col gap-4 lg:flex-row lg:items-start">
        <TabsList variant="line" aria-label="Settings sections" className="w-full shrink-0 items-stretch lg:w-50">
          {SECTIONS.map((s) => (
            <TabsTrigger key={s.value} value={s.value} className="h-8 px-2 font-normal data-active:font-medium">
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Note className="flex gap-2.5 px-3.5 py-2.5 text-sm/normal">
            <InfoIcon aria-hidden className="mt-1 size-3.5 shrink-0" />
            <p>Read-only: each value is set on the host, and names where.</p>
          </Note>

          <TabsContent value="general">
            <Section title="General" description="Where this stack lives and what it answers to." rows={general} />
          </TabsContent>

          <TabsContent value="credentials">
            <Section title="Node credentials" description="What every commissioned machine is issued." rows={credentials} />
          </TabsContent>

          <TabsContent value="delegation">
            <Section
              title="Realm credential"
              description="The one artifact this guardian was given, and the one outbound call."
              rows={delegation}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                Renewal with Traveller is automatic and unattended. The credential itself is{" "}
                <span className="font-mono">secrets/guardian_credential</span> on the host, read once at first boot —
                the root key never passes through a browser.
              </p>
            </Section>
          </TabsContent>

          <TabsContent value="identity">
            <Section title="Identity" description="Keycloak owns every credential. This stack stores none." rows={identity}>
              {mode === "brokered" && (
                <div className="border-t px-4 py-3.5">
                  <div className="font-medium">Group mapping</div>
                  <p className="mt-0.5 mb-2.5 text-xs text-muted-foreground">
                    syncMode FORCE — upstream group changes apply on every login.
                  </p>
                  <ul>
                    {GROUP_MAP.map((m) => (
                      <li key={m.group} className="flex gap-3 py-1.5 font-mono text-xs">
                        <span className="w-36 shrink-0 @md:w-45">{m.group}</span>
                        <span aria-hidden className="text-muted-foreground">
                          →
                        </span>
                        <span className="sr-only">maps to</span>
                        <span>{m.role}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2 border-t px-4 py-3">
                <a
                  href={`${g.deployment.keycloakUrl}/admin/guardian/console`}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ variant: "outline" })}
                >
                  Open Keycloak admin console
                  <ExternalLinkIcon data-icon="inline-end" aria-hidden />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            </Section>
          </TabsContent>

          <TabsContent value="telemetry">
            <Section
              title="Telemetry"
              description="OpenTelemetry Collector in, Prometheus out. Nothing is renamed."
              rows={telemetry}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                nodes.tokens is rewritten from the database at every commission and revocation.
              </p>
            </Section>
          </TabsContent>

          <TabsContent value="control">
            <Section
              title="Realm control"
              description="What operators may do to a running node, and through what."
              rows={control}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                Nodes themselves are issued no power. Every action is recorded, refusals included, for auditors.
              </p>
            </Section>
          </TabsContent>
        </div>
      </Tabs>
    </Page>
  )
}

/** One settings section: what each value does on the left, the value and where it is set on the right. */
function Section({
  title,
  description,
  rows,
  children,
}: {
  title: string
  description: string
  rows: Row[]
  children?: React.ReactNode
}) {
  return (
    <Card className="@container gap-0 py-0">
      <CardHeader className="border-b pt-4">
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <dl>
        {rows.map((x) => (
          <div key={x.k} className="grid gap-x-4 gap-y-2 border-b px-4 py-3.5 last:border-b-0 @lg:grid-cols-2">
            <dt className="flex min-w-0 items-start gap-1.5">
              <span className="font-medium">{x.k}</span>
              <InfoTip label={`About ${x.k.toLowerCase()}`} className="mt-0.5">
                {x.d}
              </InfoTip>
            </dt>
            <dd className="flex min-w-0 flex-col items-start gap-1.5">
              <span className={cn("max-w-full font-mono text-xs wrap-anywhere", toneText[x.tone ?? "default"])}>{x.v}</span>
              <Badge variant="outline" className="max-w-full px-1.5 font-mono font-normal text-muted-foreground">
                {x.src}
              </Badge>
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </Card>
  )
}
