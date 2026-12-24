"use client"

import Link from "next/link"
import { ArrowRightIcon, ServerIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { TabsContent } from "@/components/ui/tabs"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { useAddressParams } from "@/components/console/discover/scope"
import { InfoTip } from "@/components/console/info-tip"
import {
  HeaderFold,
  Meter,
  Page,
  PageHeader,
  PanelHeader,
  StatusDot,
  StickyHeader,
  UnderlineTabs,
  type SegmentItem,
} from "@/components/console/primitives"
import { RoleRequired } from "@/components/console/states"
import { useStackChecklist } from "@/hooks/use-checklist"
import { useConsole } from "@/hooks/use-console"
import { ftime, plural } from "@/lib/guardian/format"
import { timeLeftTone, timeLeftWord, toneBadge, type Tone } from "@/lib/guardian/tone"
import type { Power } from "@/lib/guardian/types"

/**
 * How this stack is configured. Read-only: the API has no settings routes, so
 * every row names where on the host its value is set. Its sections are tabs in
 * the pinned header, the chosen one in the address (`?section=`); the realm
 * credential comes first, with its time left, its renewal, and how a new one
 * is put in place on the host.
 */

export type SettingsSection = "delegation" | "general" | "identity" | "credentials" | "control" | "telemetry"

const SECTIONS: { value: SettingsSection; label: string }[] = [
  { value: "delegation", label: "Realm credential" },
  { value: "general", label: "General" },
  { value: "identity", label: "Identity" },
  { value: "credentials", label: "Node credentials" },
  { value: "control", label: "Realm control" },
  { value: "telemetry", label: "Telemetry" },
]

/** Settings, open on a section: the realm credential unless another is named. */
export function settingsHref(section?: SettingsSection) {
  return section && section !== "delegation" ? `/settings?section=${section}` : "/settings"
}

const parse = (sp: URLSearchParams): { section: SettingsSection } => {
  const s = sp.get("section")
  return { section: SECTIONS.some((x) => x.value === s) ? (s as SettingsSection) : "delegation" }
}

/** One setting: what it is (its why in the tip), its value and its state, and where on the host it is set. */
interface Row {
  k: string
  d: string
  src: string
  v?: string
  st?: { tone: Tone; word: string }
  note?: string
}

const GROUP_MAP = [
  { group: "GUARDIAN-ADMINS", role: "guardian-admin" },
  { group: "GUARDIAN-MANAGERS", role: "guardian-manager" },
  { group: "GUARDIAN-AUDITORS", role: "guardian-auditor" },
  { group: "GUARDIAN-USERS", role: "guardian-user" },
]

/** The commands that put a new realm credential in place, run in the guardian checkout on the host. */
const REPLACE = [
  { t: "Copy the new credential into place", cmd: "cp ~/guardian_credential secrets/", d: "It replaces secrets/guardian_credential." },
  { t: "Validate it", cmd: "./setup.sh", d: "Checks the credential as it checked the first one, and refuses one for another realm." },
  { t: "Restart the API to adopt it", cmd: "docker compose restart api", d: "The API reads the credential at start." },
]

export function SettingsView() {
  const g = useConsole()
  if (!g.can.realm) {
    return (
      <Page>
        <PageHeader title="Settings" description="How this stack is configured." />
        <RoleRequired title="Admin role required">
          Deployment and compliance settings are restricted to Admins.
        </RoleRequired>
      </Page>
    )
  }
  return <SettingsAdminView />
}

function SettingsAdminView() {
  const g = useConsole()
  const { deployment, store, credential } = g
  const checklist = useStackChecklist(g.can.realm)
  const bootstrapRec = checklist.data?.["bootstrap-admin"]
  const [params, set] = useAddressParams(parse, (p) => settingsHref(p.section))
  const mode = deployment.identityMode
  const otlp = deployment.otlpEndpoint
  const fips = /node-fips/.test(deployment.nodeBase)
  const days = credential.days
  const level = timeLeftTone(days)

  const general: Row[] = [
    { k: "Deployment name", d: "Set from the realm credential. Shown in the sidebar and on every manifest.", v: deployment.name, src: "guardian.guardian_name" },
    { k: "App URL", d: "The console’s address. Keycloak redirect URIs are derived from it, so browsers must use exactly this address.", v: deployment.appUrl, src: "GUARDIAN_HOST · secrets/.env" },
    deployment.apiUrl
      ? { k: "API URL", d: "The renewal endpoint written into each manifest’s renewalUrl. Changing it breaks renewal for every node already commissioned.", v: deployment.apiUrl, src: "GUARDIAN_HOST · secrets/.env" }
      : { k: "API URL", d: "The renewal endpoint written into each manifest’s renewalUrl. Without it, nodes cannot be commissioned.", st: { tone: "warn", word: "Not set" }, note: "nodes cannot be commissioned", src: "GUARDIAN_HOST · secrets/.env" },
    { k: "Jurisdiction profile", d: "Password policy, session lifetimes and audit settings applied to the Keycloak realm.", v: deployment.profile, src: "GUARDIAN_PROFILE · secrets/.env" },
    { k: "Published port", d: "caddy on port 443 is the only published port; the console, Keycloak, node renewal and OTLP are served behind it. Exposure is controlled by the host firewall.", v: `${deployment.bindAddr}:443`, src: "GUARDIAN_BIND_ADDR · secrets/.env" },
    { k: "TLS certificate", d: "Source of caddy’s TLS certificate. With the internal CA, browsers and nodes must trust secrets/tls/ca-public/ca.crt.", v: deployment.tls, src: "GUARDIAN_TLS · secrets/.env" },
    {
      k: "Ingress",
      d: "How browsers and nodes reach caddy: directly on the published port, or through a Cloudflare Tunnel.",
      v: deployment.ingress === "cloudflare" ? "Cloudflare Tunnel" : "Direct",
      src: "GUARDIAN_INGRESS · secrets/.env",
    },
    {
      k: "Protect",
      d: "The overlay: nodes that carry traffic, realms, access and renewals. Off, machines are commissioned as observers only, from Discover.",
      v: g.products.protect ? "On" : "Off",
      src: "GUARDIAN_PROTECT · secrets/.env",
    },
    {
      k: "Audit",
      d: "Compliance tests, controls, evidence packs and audits for outside auditors.",
      v: g.products.audit ? "On" : "Off",
      src: "GUARDIAN_AUDIT · secrets/.env",
    },
    {
      k: "Data",
      d: "Encrypted object storage: cluster health, buckets, ACL policies, WORM locks and operation audit.",
      v: g.products.data ? "On" : "Off",
      src: "GUARDIAN_DATA · secrets/.env",
    },
    {
      k: "Node.js base image",
      d: "The Node.js runtime image. A FIPS-validated build is optional and takes 30–60 minutes to compile.",
      v: deployment.nodeBase,
      st: fips ? { tone: "ok", word: "FIPS-validated" } : { tone: "default", word: "Not FIPS-validated" },
      src: "NODE_BASE · secrets/.env",
    },
  ]
  const generalNeeds = (deployment.apiUrl ? 0 : 1) + (fips ? 0 : 1)

  const credentials: Row[] = [
    { k: "Credential lifetime", d: "Bounds revocation latency: a revoked node can operate until its credential expires. Maximum 90 days.", v: `${g.credDays} days`, src: "GUARDIAN_NODE_CREDENTIAL_DAYS" },
    { k: "Maximum expiry", d: "A node credential never outlasts its sub-realm’s delegation.", v: "sub-realm notAfter", src: "conflux-node.credential.ts" },
    otlp
      ? { k: "Telemetry export", d: "Included in every manifest with a dedicated collector credential. Flow records are enabled unless disabled at commissioning.", st: { tone: "ok", word: "Configured" }, v: otlp, src: "GUARDIAN_HOST · secrets/.env" }
      : { k: "Telemetry export", d: "Without an OTLP endpoint, manifests carry no export block.", st: { tone: "muted", word: "Not configured" }, src: "GUARDIAN_HOST · secrets/.env" },
    { k: "Compartments", d: "Set per node at commissioning and bound into its credential. With none set, a node is in the realm’s default compartment.", v: "per node", src: "POST /realms/:id/nodes" },
    { k: "Renewal endpoint", d: "The only route nodes call. Accepts expired credentials; every refusal returns the same response.", v: "POST /nodes/:id/credential", src: "@Public() · bearer per node" },
  ]

  const last = g.renewal.last
  const lastRenewal = {
    k: "Last renewal",
    d: g.upstreamOffline
      ? "This credential has no renewal endpoint, so this guardian makes no outbound calls. Replacement credentials are installed manually."
      : g.upstreamFailing
        ? "Renewal is failing. Realms and nodes in this tree are unaffected."
        : "Renewal is automatic.",
    st: { tone: last.tone, word: last.word },
    // Failing, why too: the banners that say so lead here.
    note: g.upstreamFailing && credential.error ? `${last.detail} · ${credential.error}` : last.detail,
    src: g.upstreamOffline ? "credential" : "guardian.last_renewal_at",
  } satisfies Row

  const delegation: Row[] = [
    g.adopted
      ? { k: "Status", d: "Whether a realm credential has been ingested.", st: { tone: "ok", word: "Adopted" }, src: "GET /guardian" }
      : { k: "Status", d: "Whether a realm credential has been ingested.", st: { tone: "warn", word: "Not adopted" }, note: "commissioning unavailable", src: "GET /guardian" },
    ...(deployment.credentialRefused
      ? [
          {
            k: "Mounted credential",
            d: g.adopted
              ? "Refused at the API’s last start. The realm already adopted keeps running."
              : "Refused at the API’s last start. Nothing is adopted until a valid credential is mounted.",
            st: { tone: "bad" as const, word: "Refused" },
            note: `${deployment.credentialRefused.message} · ${ftime(deployment.credentialRefused.at)}`,
            src: "secrets/guardian_credential",
          },
        ]
      : []),
    ...(deployment.credentialUnchecked
      ? [
          {
            k: "Mounted credential",
            d: "The signer has not answered for it since the API started. The API asks again until it does, then adopts or refuses it.",
            st: { tone: "warn" as const, word: "Not checked" },
            note: `${deployment.credentialUnchecked.message} · since ${ftime(deployment.credentialUnchecked.at)}`,
            src: "secrets/guardian_credential",
          },
        ]
      : []),
    { k: "Guardian ID", d: "This deployment’s identity in the realm tree.", v: deployment.guardianId, src: "credential" },
    { k: "Delegation depth", d: "How many sub-realm levels this guardian can delegate, read from the verified chain.", v: `pathLen ${g.pathLen}`, src: "chain" },
    {
      k: "Not after",
      d: `${g.renewal.said} If it lapses, existing nodes keep running while commissioning, sub-realm minting, and renewals pause until a fresh delegation is adopted.`,
      v: credential.notAfterLabel,
      // In the dashboard's words: a lapsed delegation is days since, never "-7 days".
      note: `${days < 0 ? `expired ${plural(-days, "day")} ago` : `${plural(days, "day")} remaining`}${g.cut ? " · disconnected from the genesis tree" : ""}`,
      src: "chain",
    },
    lastRenewal,
    { k: "Renews with", d: "The only outbound connection this guardian makes. Air-gapped deployments make none.", v: g.renewal.source, src: "credential · renewalUrl" },
    { k: "Root key", d: "The realm root private key. No route returns it.", st: { tone: "ok", word: "Sealed" }, note: "AES-256-GCM", src: "guardian_seal_key" },
  ]

  const identity: Row[] = [
    { k: "Mode", d: mode === "brokered" ? "Keycloak brokers to the agency IdP, which is authoritative." : "Keycloak is the user store and enforces TOTP.", v: mode, src: "GUARDIAN_MODE · secrets/.env" },
    { k: "Keycloak realm", d: "Holds the accounts and the four guardian roles. Unrelated to overlay realms.", v: "guardian", src: `keycloak/realms/${mode}.json` },
    { k: "Clients", d: "The console (BFF) uses the authorization code flow with PKCE; the API only validates tokens.", v: "guardian-app · guardian-api", src: "realm import" },
    {
      k: "Idle sign-out",
      d: "The console signs out after this period with no key, click, scroll or touch, and warns a minute before.",
      v: `${Math.round(g.session.idleSeconds / 60)} min`,
      src: `KC_SSO_IDLE_TIMEOUT · profiles/${deployment.profile}.env`,
    },
    {
      k: "Break-glass account",
      d: "A permanent local admin account for IdP outages (PBKDF2-HMAC-SHA512, 210,000 iterations, TOTP required). Replace bootstrap-admin directly from Stack & compliance.",
      st:
        checklist.isPending || checklist.isError
          ? { tone: "muted", word: "Unknown" }
          : bootstrapRec
            ? { tone: "ok", word: "Configured" }
            : { tone: "warn", word: "Pending" },
      note:
        checklist.isPending || checklist.isError
          ? "Checklist status could not be read"
          : bootstrapRec
            ? bootstrapRec.note || "Bootstrap admin disabled"
            : "Replace bootstrap-admin on Stack & compliance",
      src: "Stack & compliance",
    },
  ]

  const telemetry: Row[] = [
    otlp
      ? { k: "OTLP endpoint", d: "Written into each manifest’s export block: this stack’s address on port 443, forwarded by caddy to the collector.", v: otlp, src: "GUARDIAN_HOST · secrets/.env" }
      : { k: "OTLP endpoint", d: "Written into each manifest’s export block when set.", st: { tone: "muted", word: "Not configured" }, src: "GUARDIAN_HOST · secrets/.env" },
    store === "none"
      ? { k: "Metrics store", d: "None is configured: in-band telemetry only.", st: { tone: "muted", word: "None" }, src: "guardian-internal" }
      : {
          k: "Metrics store",
          d: "Internal network only, with no authentication of its own. Only the API queries it.",
          v: "prometheus:9090",
          st: store === "ok" ? { tone: "ok", word: "Up" } : { tone: "bad", word: "Unreachable" },
          src: "guardian-internal",
        },
    { k: "Retention", d: "Default value. Size the volume for the fleet, on encrypted storage.", v: "90 days", src: "--storage.tsdb.retention.time" },
    {
      k: "Flow records",
      d: "Every observed flow record, kept whole for an AI agent to query and then deleted. Each record is a row, so this sizes the database.",
      v: `${deployment.recordRetentionDays} days`,
      src: "GUARDIAN_RECORD_RETENTION_DAYS · secrets/.env",
    },
    { k: "Scrape interval", d: "How often Prometheus scrapes the collector.", v: "30 s", src: "prometheus.yml" },
    { k: "Collector credentials", d: "One per node, separate from its renewal bearer token. A revoked node’s entry is removed immediately; the collector reloads the file on change.", v: `${g.active.length} entries · nodes.tokens · 0600`, src: "bearertokenauth/nodes" },
  ]

  const consoleControl = deployment.control === "console"
  const granted = (power: Power, who: string): Pick<Row, "st" | "note"> =>
    !deployment.powers
      ? { st: { tone: "muted", word: "Unknown" }, note: "signer unavailable" }
      : deployment.powers[power]
        ? { st: { tone: "ok", word: "Granted" }, note: who }
        : { st: { tone: "warn", word: "Not granted" }, note: "by this guardian’s delegation" }
  const acting = (power: Power, who: string) => granted(power, consoleControl ? who : "CLI only")

  const control: Row[] = [
    {
      k: "Console control",
      d: consoleControl
        ? "Operators block nodes, move compartments, change served networks, and manage overlay or data policies from this console, through each realm’s admin node."
        : "No admin node holds a power over members. Operators perform these actions from conflux with a control credential.",
      ...(consoleControl ? { st: { tone: "ok" as const, word: "On" } } : { st: { tone: "muted" as const, word: "Off" }, note: "CLI" }),
      src: "GUARDIAN_CONSOLE_CONTROL · secrets/.env",
    },
    {
      k: "Admin nodes",
      d: "One per realm, created with the realm and started with this stack. Each collects its realm’s telemetry and holds a power over members for one action at a time.",
      v: "one per realm · in the API container",
      src: "/var/lib/anchor/o · one daemon each",
    },
    { k: "Telemetry", d: "Read each member’s telemetry report. Held continuously, on a 7-day credential renewed daily.", ...granted("telemetry", "held continuously"), src: "credential · chain" },
    { k: "Block", d: "Exclude a node from every member of its realm, or restore it. Held for at most 10 minutes, for a single action.", ...acting("block", "Admin"), src: "credential · chain" },
    { k: "Compartments", d: "Move a running node to other compartments. Its credential retains the compartments it was commissioned with.", ...acting("taint", "Admin"), src: "credential · chain" },
    { k: "Networks served", d: "Change which networks a node routes for its realm. Running conflux up --subnet on the node resets them.", ...acting("subnets", "Manager and Admin"), src: "credential · chain" },
    { k: "Policy", d: "Publish replicated overlay rules, quarantine, JIT grants, active defense, and incident-response orders. Held for at most 10 minutes, for a single action. CLI credentials remain Admin-only.", ...acting("policy", "Manager and Admin"), src: "credential · chain" },
    { k: "Data", d: "Publish PQC data-bucket access policies and anti-ransomware write freezes. Held for at most 10 minutes, for a single action. CLI credentials remain Admin-only.", ...acting("data", "Manager and Admin"), src: "credential · chain" },
  ]

  const tabs: SegmentItem<SettingsSection>[] = SECTIONS.map((s) => ({
    ...s,
    mark:
      s.value === "delegation" && g.adopted && (level !== "ok" || g.upstreamFailing)
        ? { tone: g.upstreamFailing && level === "ok" ? "warn" : level, label: g.upstreamFailing ? "renewal failing" : days < 0 ? "expired" : `expires within ${days <= 7 ? 7 : 30} days` }
        : s.value === "general" && generalNeeds
          ? { tone: "default", label: `${plural(generalNeeds, "item")} ${generalNeeds === 1 ? "needs" : "need"} attention` }
          : undefined,
  }))

  return (
    <Page>
      <UnderlineTabs
        label="Settings sections"
        value={params.section}
        onValueChange={(section) => set({ section })}
        items={tabs}
        rootClassName="flex flex-col gap-4"
        frame={(row) => (
          <StickyHeader className="flex flex-col gap-3 pb-0 data-stuck:border-transparent">
            <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
              <div className="min-w-0 max-w-3xl">
                <h1 className="text-2xl font-semibold tracking-tight max-md:group-data-stuck/head:text-xl/8">Settings</h1>
                <HeaderFold>
                  <p className="mt-0.5 text-sm text-muted-foreground">How this stack is configured. Read-only: each value is set on the host.</p>
                </HeaderFold>
              </div>
              <span className="ml-auto inline-flex items-center gap-1.5 pb-1 text-xs text-muted-foreground max-lg:hidden">
                <ServerIcon aria-hidden className="size-3.5" />
                Read from <span className="font-mono">GET /guardian</span> and the deployment environment
              </span>
            </div>
            {row}
          </StickyHeader>
        )}
        panels={
          <>
            <TabsContent value="delegation" className="flex flex-col gap-4">
              <SettingsCard
                title="Realm credential"
                meta={`This guardian’s delegation and its renewal with ${g.renewal.with}`}
                action={
                  <span className="inline-flex items-center gap-2 text-xs">
                    <StatusDot tone={g.adopted ? "ok" : "warn"} className="size-2" />
                    {g.adopted ? "Adopted" : "Not adopted"}
                  </span>
                }
                rows={delegation}
                foot="Read once, at first boot, from secrets/guardian_credential on the host. The root key never passes through a browser."
              >
                {g.adopted && (
                  <div className="grid border-b md:grid-cols-2">
                    <div className="flex flex-col gap-2.5 px-5 py-4 max-md:border-b md:border-r">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(days)}</span>
                        <span className="text-sm text-muted-foreground">
                          {days < 0 ? `days since it expired on ${credential.notAfterLabel}` : `days until ${credential.notAfterLabel}`}
                        </span>
                        <Badge variant="outline" className={cn(toneBadge[level], "ml-auto self-center")}>
                          {timeLeftWord(days)}
                        </Badge>
                      </div>
                      <Meter value={credential.pct} tone={level} label="Realm credential remaining" />
                      <span className="text-xs text-muted-foreground">
                        {g.renewal.said}
                      </span>
                    </div>
                    <div className="flex flex-col gap-2.5 px-5 py-4">
                      <span className="text-xs font-medium text-muted-foreground">Last renewal</span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-medium">
                        <StatusDot tone={last.tone} className="size-2" />
                        {last.word}
                        <span className="font-mono text-sm font-normal text-foreground/60 wrap-anywhere">· {lastRenewal.note}</span>
                      </span>
                      <span className="text-xs text-muted-foreground">
                        If the credential lapses, existing nodes keep running while commissioning, sub-realm minting, and renewals
                        pause until a fresh delegation is adopted.
                      </span>
                    </div>
                  </div>
                )}
              </SettingsCard>
              <ReplaceCredential />
            </TabsContent>

            <TabsContent value="general">
              <SettingsCard title="General" meta="Deployment identity, addresses and TLS" rows={general} foot="Change a value in secrets/.env and run ./setup.sh again." />
            </TabsContent>

            <TabsContent value="identity">
              <SettingsCard
                title="Identity"
                meta="Accounts, roles, and service accounts are managed directly in Guardian"
                action={
                  <Link href="/manage/people" className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Manage people
                    <ArrowRightIcon data-icon="inline-end" aria-hidden />
                  </Link>
                }
                rows={identity}
                foot={
                  mode === "brokered"
                    ? "Accounts come from the agency’s identity provider; break-glass setup and service accounts are managed directly in Guardian."
                    : "Accounts, roles, and sub-realm scopes are managed on Manage / People; break-glass replacement is on Stack & compliance."
                }
              >
                {mode === "brokered" && <GroupMapping />}
              </SettingsCard>
            </TabsContent>

            <TabsContent value="credentials">
              <SettingsCard
                title="Node credentials"
                meta="Credential policy for commissioned nodes"
                rows={credentials}
                foot="A node renews its own credential before it expires; an expired one renews on the node’s next start."
              />
            </TabsContent>

            <TabsContent value="control">
              <SettingsCard
                title="Realm control"
                meta="Operator actions on running nodes, and the powers that permit them"
                rows={control}
                foot="Nodes hold no powers. Every action, including refusals, is recorded for audit."
              />
            </TabsContent>

            <TabsContent value="telemetry">
              <SettingsCard
                title="Telemetry"
                meta="Ingest through the OpenTelemetry Collector, storage in Prometheus"
                rows={telemetry}
                foot="nodes.tokens is regenerated from the database on every commissioning and revocation."
              />
            </TabsContent>
          </>
        }
      />
    </Page>
  )
}

/** A label mid-sentence: "App URL" reads "app URL", while "API URL" and "Node.js" keep their capitals. */
function lowerFirst(label: string) {
  const first = label.split(" ")[0]
  return /^[A-Z][a-z]+$/.test(first) ? label.charAt(0).toLowerCase() + label.slice(1) : label
}

const columns = "md:grid-cols-[13rem_minmax(0,1fr)_15rem] xl:grid-cols-[15.5rem_minmax(0,1fr)_20rem]"

/**
 * One section: its header, what sits above its rows (the realm credential's
 * time left), then each setting as a row of the table (what it is, its value
 * and state, where on the host it is set) and the line under them. On a phone
 * a row stacks its three cells.
 */
function SettingsCard({
  title,
  meta,
  action,
  rows,
  foot,
  children,
}: {
  title: string
  meta: string
  action?: React.ReactNode
  rows: Row[]
  foot?: string
  children?: React.ReactNode
}) {
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title={title} meta={meta} action={action} />
      {children}
      <div role="table" aria-label={`${title} settings`}>
        <div role="row" className={cn("grid h-9 items-center gap-4 border-b px-4 max-md:hidden", columns)}>
          <span role="columnheader" className="text-xs font-medium text-muted-foreground">
            Setting
          </span>
          <span role="columnheader" className="text-xs font-medium text-muted-foreground">
            Value
          </span>
          <span role="columnheader" className="text-xs font-medium text-muted-foreground">
            Source on the host
          </span>
        </div>
        {rows.map((r) => (
          <div key={r.k} role="row" className={cn("grid gap-x-4 gap-y-1 border-b px-4 py-2.5 md:min-h-13 md:items-center", columns)}>
            <span role="rowheader" className="flex min-w-0 items-center gap-1.5 font-medium">
              {r.k}
              <InfoTip label={`About ${lowerFirst(r.k)}`}>{r.d}</InfoTip>
            </span>
            <span role="cell" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {/* One space between the parts, so the cell reads as the line it shows: "19 Oct 2026 · 25 days remaining". */}
              {[
                r.v && (
                  <span key="v" className="font-mono text-xs wrap-anywhere">
                    {r.v}
                  </span>
                ),
                r.st && (
                  <span key="st" className="inline-flex items-center gap-2">
                    <StatusDot tone={r.st.tone} className="size-2" />
                    {r.st.word}
                  </span>
                ),
                r.note && (
                  <span key="note" className="text-foreground/60 wrap-anywhere">
                    {r.v || r.st ? `· ${r.note}` : r.note}
                  </span>
                ),
              ]
                .filter(Boolean)
                .flatMap((part, i) => (i ? [" ", part] : [part]))}
            </span>
            <span role="cell" className="font-mono text-xs text-muted-foreground wrap-anywhere">
              {r.src}
            </span>
          </div>
        ))}
      </div>
      {foot && <p className="px-4 py-3 text-xs text-muted-foreground">{foot}</p>}
    </Card>
  )
}

/** Brokered mode's groups, as Keycloak maps them to roles. */
function GroupMapping() {
  return (
    <div className="border-b px-4 py-3.5">
      <div className="font-medium">Group mapping</div>
      <p className="mt-0.5 mb-2.5 text-xs text-muted-foreground">syncMode FORCE: upstream group changes apply at every sign-in.</p>
      <ul>
        {GROUP_MAP.map((m) => (
          <li key={m.group} className="flex gap-3 py-1.5 font-mono text-xs">
            <span className="w-36 shrink-0 md:w-45">{m.group}</span>
            <span aria-hidden className="text-muted-foreground">
              →
            </span>
            <span className="sr-only">maps to</span>
            <span>{m.role}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Putting a new realm credential in place, on the host: the steps and their commands, each with Copy. */
function ReplaceCredential() {
  return (
    <Card className="gap-0 py-0">
      <PanelHeader title="Replace the realm credential" meta="On the host. No console action exists for this." />
      <div className="flex flex-col gap-4 p-4">
        <p className="text-sm text-foreground/60">
          Needed for a re-issued credential or an offline deployment; online, renewal with Traveller is automatic. Transfer
          the file out of band: it contains this deployment&apos;s realm root key.
        </p>
        <ol className="flex flex-col gap-3">
          {REPLACE.map((s, i) => (
            <li key={s.cmd} className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-3">
              <span aria-hidden className="flex size-5 items-center justify-center bg-muted font-mono text-xs font-medium text-foreground/60">
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="font-medium">{s.t}</span>
                <div className="dark flex items-center gap-2 bg-background pr-1.5 text-foreground">
                  <CodeBlock prompt lines={[s.cmd]} className="min-w-0 flex-1" />
                  <CopyButton value={s.cmd} label={`Copy command: ${s.cmd}`} />
                </div>
                <span className="text-xs text-muted-foreground">{s.d}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        Nothing is re-commissioned: sub-realms, nodes and the telemetry secret stay as they are. A credential for another
        realm is refused, and the current one stays in use.
      </p>
    </Card>
  )
}
