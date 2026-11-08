"use client"

import { ExternalLinkIcon, InfoIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoTip } from "@/components/console/info-tip"
import { Note, Page, PageHeader, PanelHeader } from "@/components/console/primitives"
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
    { k: "Deployment name", d: "Set from the realm credential. Shown in the sidebar and on every manifest.", v: deployment.name, src: "guardian.guardian_name" },
    { k: "App URL", d: "The console’s address. Keycloak redirect URIs are derived from it, so browsers must use exactly this address.", v: deployment.appUrl, src: "GUARDIAN_HOST · secrets/.env" },
    { k: "API URL", d: "The renewal endpoint written into each manifest’s renewalUrl. Changing it breaks renewal for every node already commissioned.", v: deployment.apiUrl || "not set · nodes cannot be commissioned", src: "GUARDIAN_HOST · secrets/.env", tone: deployment.apiUrl ? undefined : "warn" },
    { k: "Jurisdiction profile", d: "Password policy, session lifetimes and audit settings applied to the Keycloak realm.", v: deployment.profile, src: "GUARDIAN_PROFILE · secrets/.env" },
    { k: "Published port", d: "caddy on port 443 is the only published port; the console, Keycloak, node renewal and OTLP are served behind it. Exposure is controlled by the host firewall.", v: `${deployment.bindAddr}:443`, src: "GUARDIAN_BIND_ADDR · secrets/.env" },
    { k: "TLS certificate", d: "Source of caddy’s TLS certificate. With the internal CA, browsers and nodes must trust secrets/tls/ca-public/ca.crt.", v: deployment.tls, src: "GUARDIAN_TLS · secrets/.env" },
    { k: "Node.js base image", d: "The Node.js runtime image. A FIPS-validated build is optional and takes 30–60 minutes to compile.", v: deployment.nodeBase, src: "NODE_BASE · secrets/.env", tone: fips ? "ok" : "warn" },
  ]

  const credentials: Row[] = [
    { k: "Credential lifetime", d: "Bounds revocation latency: a revoked node can operate until its credential expires. Maximum 90 days.", v: `${g.credDays} days`, src: "GUARDIAN_NODE_CREDENTIAL_DAYS" },
    { k: "Maximum expiry", d: "A node credential never outlasts its sub-realm’s delegation.", v: "sub-realm notAfter", src: "conflux-node.credential.ts" },
    { k: "Telemetry export", d: "Included in every manifest with a dedicated collector credential. Flow records are enabled unless disabled at commissioning.", v: otlp ? `configured · ${otlp}` : "not configured", src: "GUARDIAN_HOST · secrets/.env" },
    { k: "Compartments", d: "Set per node at commissioning and bound into its credential. With none set, a node is in the realm’s default compartment.", v: "per node", src: "POST /realms/:id/nodes" },
    { k: "Renewal endpoint", d: "The only route nodes call. Accepts expired credentials; every refusal returns the same response.", v: "POST /nodes/:id/credential", src: "@Public() · bearer per node" },
  ]

  const delegation: Row[] = [
    { k: "Status", d: "Whether a realm credential has been ingested.", v: g.adopted ? "adopted" : "not adopted · commissioning unavailable", src: "GET /guardian", tone: g.adopted ? "ok" : "warn" },
    { k: "Guardian ID", d: "This deployment’s identity in the realm tree.", v: deployment.guardianId, src: "credential" },
    { k: "Tier", d: "For display only. The delegation depth (pathLen) is read from the verified chain.", v: `${tierLabel(deployment.tier)} · pathLen ${g.pathLen}`, src: "credential · chain" },
    {
      k: "Not after",
      d: "Extended at each renewal with Traveller. If it lapses, this tree is disconnected from its parent; realms and nodes within it are unaffected.",
      // In the dashboard's words: a lapsed delegation is days since, never "-7 days".
      v: `${credential.notAfterLabel} · ${credential.days < 0 ? `expired ${-credential.days} days ago` : `${credential.days} days remaining`}${g.cut ? " · disconnected from the genesis tree" : ""}`,
      src: "chain",
      tone: g.cut ? "warn" : undefined,
    },
    g.upstreamOffline
      ? { k: "Last renewal", d: "This credential has no renewal endpoint, so this guardian makes no outbound calls. Replacement credentials are installed manually.", v: "offline", src: "credential" }
      : g.upstreamFailing
        ? { k: "Last renewal", d: "Renewal is failing. Realms and nodes in this tree are unaffected.", v: `failing · ${credential.error}`, src: "guardian.last_renewal_at", tone: "bad" }
        : { k: "Last renewal", d: "Renewal is automatic.", v: g.deployment.lastRenewalAt ? `${ftime(g.deployment.lastRenewalAt)} · ok` : "not yet due", src: "guardian.last_renewal_at", tone: "ok" },
    { k: "Renews with", d: "The only outbound connection this guardian makes. Air-gapped deployments make none.", v: g.upstreamOffline ? "none · offline" : "Traveller", src: "credential · renewalUrl" },
    { k: "Root key", d: "The realm root private key. No route returns it.", v: "sealed · AES-256-GCM", src: "guardian_seal_key" },
  ]

  const identity: Row[] = [
    { k: "Mode", d: mode === "brokered" ? "Keycloak brokers to the agency IdP, which is authoritative." : "Keycloak is the user store and enforces TOTP.", v: mode, src: "GUARDIAN_MODE · secrets/.env" },
    { k: "Keycloak realm", d: "Holds the accounts and the four guardian roles. Unrelated to overlay realms.", v: "guardian", src: `keycloak/realms/${mode}.json` },
    { k: "Clients", d: "The console (BFF) uses the authorization code flow with PKCE; the API only validates tokens.", v: "guardian-app · guardian-api", src: "realm import" },
    { k: "Break-glass account", d: "A local admin account for IdP outages, hashed with PBKDF2-HMAC-SHA512 (210,000 iterations). This stack cannot read it; verify in Keycloak.", v: "in Keycloak", src: "Keycloak · master realm" },
  ]

  const telemetry: Row[] = [
    { k: "OTLP endpoint", d: "Written into each manifest’s export block: this stack’s address on port 443, forwarded by caddy to the collector.", v: otlp || "not configured", src: "GUARDIAN_HOST · secrets/.env", tone: otlp ? "default" : "muted" },
    { k: "Metrics store", d: "Internal network only, with no authentication of its own. Only the API queries it.", v: store === "ok" ? "prometheus:9090 · up" : store === "down" ? "prometheus:9090 · unreachable" : "none", src: "guardian-internal", tone: store === "down" ? "bad" : "default" },
    { k: "Retention", d: "Default value. Size the volume for the fleet, on encrypted storage.", v: "90 days", src: "--storage.tsdb.retention.time" },
    { k: "Scrape interval", d: "How often Prometheus scrapes the collector.", v: "30s", src: "prometheus.yml" },
    { k: "Collector credentials", d: "One per node, separate from its renewal bearer token. A revoked node’s entry is removed immediately; the collector reloads the file on change.", v: `${g.active.length} entries · nodes.tokens · 0600`, src: "bearertokenauth/nodes" },
  ]

  const consoleControl = deployment.control === "console"
  const granted = (power: Power): { v: string; tone: Tone } =>
    !deployment.powers
      ? { v: "unknown · signer unavailable", tone: "muted" }
      : deployment.powers[power]
        ? { v: "granted", tone: "ok" }
        : { v: "not granted by this guardian’s delegation", tone: "warn" }
  const acting = (power: Power, who: string): { v: string; tone: Tone } => {
    const g = granted(power)
    return g.tone === "ok" ? { v: consoleControl ? `granted · ${who}` : "granted · CLI only", tone: "ok" } : g
  }

  const control: Row[] = [
    {
      k: "Console control",
      d: consoleControl
        ? "Operators block nodes, move compartments and change served networks from this console, through each realm’s admin node."
        : "No admin node holds a power over members. Operators perform these actions from conflux with a control credential.",
      v: consoleControl ? "on" : "off · CLI",
      src: "GUARDIAN_CONSOLE_CONTROL · secrets/.env",
      tone: consoleControl ? "ok" : "muted",
    },
    {
      k: "Admin nodes",
      d: "One per realm, created with the realm and started with this stack. Each collects its realm’s telemetry and holds a power over members for one action at a time.",
      v: "one per realm · in the API container",
      src: "/var/lib/anchor/o · one daemon each",
    },
    {
      k: "Telemetry",
      d: "Read each member’s telemetry report. Held continuously, on a 7-day credential renewed daily.",
      ...granted("telemetry"),
      src: "credential · chain",
    },
    {
      k: "Block",
      d: "Exclude a node from every member of its realm, or restore it. Held for at most 10 minutes, for a single action.",
      ...acting("block", "guardian-admin"),
      src: "credential · chain",
    },
    {
      k: "Compartments",
      d: "Move a running node to other compartments. Its credential retains the compartments it was commissioned with.",
      ...acting("taint", "guardian-admin"),
      src: "credential · chain",
    },
    {
      k: "Networks served",
      d: "Change which networks a node routes for its realm. Running conflux up --subnet on the node resets them.",
      ...acting("subnets", "guardian-manager"),
      src: "credential · chain",
    },
  ]

  return (
    <Page>
      <PageHeader
        title="Settings"
        description="Stack configuration, read from GET /guardian and the deployment environment."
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
            <p>Read-only. Each value is configured on the host; its source is shown beside it.</p>
          </Note>

          <TabsContent value="general">
            <Section title="General" description="Deployment identity, addresses and TLS." rows={general} />
          </TabsContent>

          <TabsContent value="credentials">
            <Section title="Node credentials" description="Credential policy for commissioned nodes." rows={credentials} />
          </TabsContent>

          <TabsContent value="delegation">
            <Section
              title="Realm credential"
              description="This guardian’s delegation and its upstream renewal."
              rows={delegation}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                Renewal with Traveller is automatic. The credential is read once, at first boot, from{" "}
                <span className="font-mono">secrets/guardian_credential</span> on the host; the root key never passes
                through a browser.
              </p>
            </Section>
          </TabsContent>

          <TabsContent value="identity">
            <Section title="Identity" description="Keycloak stores all user credentials; this stack stores none." rows={identity}>
              {mode === "brokered" && (
                <div className="border-t px-4 py-3.5">
                  <div className="font-medium">Group mapping</div>
                  <p className="mt-0.5 mb-2.5 text-xs text-muted-foreground">
                    syncMode FORCE: upstream group changes apply at every sign-in.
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
              description="Ingest through the OpenTelemetry Collector, storage in Prometheus. Metric names are unchanged."
              rows={telemetry}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                nodes.tokens is regenerated from the database on every commissioning and revocation.
              </p>
            </Section>
          </TabsContent>

          <TabsContent value="control">
            <Section
              title="Realm control"
              description="Operator actions on running nodes, and the powers that permit them."
              rows={control}
            >
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">
                Nodes hold no powers. Every action, including refusals, is recorded for audit.
              </p>
            </Section>
          </TabsContent>
        </div>
      </Tabs>
    </Page>
  )
}

/** A label mid-sentence: "App URL" reads "app URL", while "API URL" and "Node.js" keep their capitals. */
function lowerFirst(label: string) {
  const first = label.split(" ")[0]
  return /^[A-Z][a-z]+$/.test(first) ? label.charAt(0).toLowerCase() + label.slice(1) : label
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
      {/* The same header as every other panel: its title, and what it holds beside it. */}
      <PanelHeader title={title} meta={description} />
      <dl>
        {rows.map((x) => (
          <div key={x.k} className="grid gap-x-4 gap-y-2 border-b px-4 py-3.5 last:border-b-0 @lg:grid-cols-2">
            <dt className="flex min-w-0 items-start gap-1.5">
              <span className="font-medium">{x.k}</span>
              <InfoTip label={`About ${lowerFirst(x.k)}`} className="mt-0.5">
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
