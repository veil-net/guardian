"use client"

import * as React from "react"
import Link from "next/link"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { changeWords, PHASES } from "@/components/console/discover/plan"
import { useScopeRealms } from "@/components/console/discover/scope"
import { FindingCallout } from "@/components/console/finding-callout"
import { InfoTip } from "@/components/console/info-tip"
import { KeyExchange } from "@/components/console/inventory/connections"
import {
  appProtocolLabel,
  discoverHref,
  inventoryHref,
  POLICY_LABEL,
  protocolLabel,
  RISK_LABEL,
  serviceName,
  SOURCE_LABEL,
  tlsVersionNumber,
  WHO_LABEL,
  WINDOW_WORDS,
} from "@/components/console/inventory/vocabulary"
import { Loading, StatusDot, tableCell, tableHead, tableHeadRow, UnderlineTabs } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { useInventoryService, useScopedPlan, type ScopedPlan } from "@/hooks/use-inventory"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiInventoryServiceDetail, InventoryBlocker, InventoryPolicy, InventoryRisk, InventoryWindow } from "@/lib/guardian/api-types"
import { ago, fdate, plural } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"
import { riskTone, toneBadge } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"

/** The pair a finding sheet shows: its realm and its id. */
export interface OpenPair {
  realmId: string
  id: string
}

/**
 * One service pair, as a finding: its risk in a line under its name, then two
 * tabs. Finding: what the risk means (`FindingCallout`), which side must
 * change and why, the change and its step in the plan, the nodes that
 * observed it, what the handshake agreed and its traffic. Evidence: every
 * attribute the observer recorded, by its own name. Its foot leads to the
 * server's pairs and the plan's step. 672 wide, from the right; from the
 * bottom on a phone.
 */
export function ServiceSheet({
  open,
  window,
  policy,
  scope,
  onClose,
}: {
  open: OpenPair | null
  window: InventoryWindow
  policy: InventoryPolicy
  /** The page's realm, or every realm: the plan the finding names its step in, and where its links lead. */
  scope: string
  onClose: () => void
}) {
  // Kept while the sheet animates closed, so it closes on what it showed, and
  // forgotten once it has: a closed sheet asks nothing, and never asks another
  // realm for this pair.
  const [shown, forget] = useLatest(open)
  const q = useInventoryService(shown?.realmId ?? "", shown?.id ?? null, { window, policy })
  // The plan its foot leads to, every source's as the plan page reads it, so
  // the step it names is the step that page shows.
  const plan = useScopedPlan(useScopeRealms(scope), { window, source: "all", policy }, { enabled: shown !== null })
  const phone = useIsMobile()
  // Focus opens on the sheet's own column, not its first control: that is an
  // info mark, whose tip would open with the sheet.
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet
      open={open !== null}
      onOpenChange={(open) => !open && onClose()}
      onOpenChangeComplete={(open) => !open && forget()}
    >
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {q.data && shown ? (
            <ServiceBody s={q.data} realmId={shown.realmId} window={window} policy={policy} scope={scope} plan={plan.data} onClose={onClose} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Service pair</SheetTitle>
                <SheetDescription>{q.error ? "The service pair could not be loaded." : "Loading evidence…"}</SheetDescription>
              </SheetHeader>
              {q.error ? (
                <ReadError title="The service pair could not be loaded" error={q.error} retry={q} />
              ) : (
                <Loading label="Loading evidence…" shape="facts" lines={6} className="p-4" />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** What each tier means, after the API's own reason for it. */
const MEANS: Record<InventoryRisk, (policy: InventoryPolicy) => string> = {
  critical: () => "Exposed now, without a quantum computer.",
  high: () => "Traffic recorded today can be decrypted once a cryptographically relevant quantum computer exists.",
  medium: (p) => `Post-quantum, but does not meet ${POLICY_LABEL[p]}.`,
  safe: () => "Negotiated with ML-KEM (FIPS 203): protected against harvest now, decrypt later.",
  unassessed: () => "The key exchange could not be assessed, so it is not counted as quantum-safe.",
  none: () => "No cryptographic protocol: neither at risk nor quantum-safe.",
}

/** The handshake's facts as the sheet names them, in its order; anything else follows by its own name. */
const EVIDENCE: { keys: string[]; label: string; span?: "full" | "two" }[] = [
  { keys: ["supportedgroups", "offeredgroups"], label: "Offered groups", span: "full" },
  { keys: ["keysharegroups", "keyshares"], label: "Key shares" },
  { keys: ["curve", "chosengroup"], label: "Negotiated group" },
  { keys: ["helloretry", "helloretryrequest", "hrr"], label: "HelloRetryRequest" },
  { keys: ["protocolversion", "tlsversion"], label: "TLS version" },
  { keys: ["cipher", "ciphersuite"], label: "Cipher suite" },
  { keys: ["alpn"], label: "ALPN" },
  { keys: ["ech"], label: "ECH" },
  { keys: ["signatureschemes"], label: "Signature schemes", span: "two" },
  { keys: ["clientservername", "servername", "sni"], label: "Server name" },
  { keys: ["resumed"], label: "Session resumed" },
  { keys: ["version", "quicversion"], label: "QUIC version" },
  { keys: ["kex"], label: "Negotiated method" },
  { keys: ["clientkex"], label: "Client methods", span: "full" },
  { keys: ["serverkex"], label: "Server methods", span: "full" },
  { keys: ["hostkey"], label: "Host key" },
  { keys: ["clientsoftware"], label: "Client software" },
  { keys: ["serversoftware"], label: "Server software" },
  { keys: ["certificatepublickey"], label: "Certificate key" },
  { keys: ["certificatekeybits"], label: "Key bits" },
  { keys: ["certificatesignature"], label: "Certificate signature" },
  { keys: ["payload"], label: "Payload" },
  { keys: ["joined"], label: "Started before capture" },
  { keys: ["incomplete"], label: "Incomplete handshake" },
]

/** What to do where the observer cannot read the encryption: the API's sentence ends with it (`inventory.why.ts`). */
const UNREADABLE_CHANGE = "Check the server's encryption settings by hand"

/** A sentence less its last one, where that is the change the sheet shows on its own line. */
const without = (text: string, change: string) => (text.endsWith(`${change}.`) ? text.slice(0, -change.length - 1).trimEnd() : text)

/** A protocol whose handshake hides how each end proved itself, in its own words (TLS 1.3 and QUIC are read off the version: `encrypted`). */
const SEALED: Record<string, string> = { wireguard: "WireGuard seals both ends' keys" }

/** Facts the sheet says elsewhere, or that only restate the verdict. */
const ELSEWHERE = new Set([
  "authentication",
  "networkprotocolname",
  "lagging",
  "standing",
  "clientofferedpq",
  "keyexchange",
  "group",
  "id",
])

/** A fact's name with the observer's prefixes and punctuation gone: `anchor.observed_flow.tls.key_share_groups` → `keysharegroups`. */
const canonical = (key: string) =>
  key
    .replace(/^anchor\.observed_flow\./, "")
    .replace(/^(tls|ssh|quic|ike|dtls)\./, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()

/** A fact as the sheet shows it: lists joined, flags as words. */
function shown(key: string, v: string | number | boolean | string[]) {
  if (Array.isArray(v)) return v.length ? v.join(", ") : "None"
  if (typeof v === "boolean") {
    if (key === "ech") return v ? "Offered" : "Not offered"
    if (key.startsWith("helloretry") || key === "hrr") return v ? "Sent" : "None"
    return v ? "Yes" : "No"
  }
  return String(v)
}

/** `client_offered_pq` → `Client offered pq`, for a fact the sheet has no name for. */
const humane = (key: string) => {
  const last = key.split(".").at(-1)!.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
  return last.charAt(0).toUpperCase() + last.slice(1)
}

const PQ = /mlkem|kyber|sntrup/i

/**
 * How sure the blocker is: certain for a protocol that must be replaced, its
 * key exchange fixed by the protocol itself; for a server that refused,
 * certain for SSH (both sides' lists are unencrypted) or a post-quantum key
 * share it was handed, likely when the client only listed a post-quantum group.
 */
function grade(s: ApiInventoryServiceDetail, facts: Map<string, string | number | boolean | string[]>) {
  if (s.blocker === "replace") return "certain"
  if (s.blocker !== "server") return null
  if (s.protocol === "ssh") return "certain"
  const list = (k: string) => {
    const v = facts.get(k)
    return Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\s]+/) : []
  }
  if ([...list("keysharegroups"), ...list("keyshares")].some((g) => PQ.test(g))) return "certain"
  if (facts.get("helloretry") === true || facts.get("helloretryrequest") === true) return "certain"
  if ([...list("supportedgroups"), ...list("offeredgroups")].some((g) => PQ.test(g))) return "likely"
  return null
}

/**
 * The API's sentence split where it says who must change: what the handshake
 * showed ("The client offered ML-KEM-768, but the server chose x25519, …"), the
 * clause itself ("The server must change."), and anything it adds after it
 * ("the server already negotiates post-quantum key exchange with other
 * clients.").
 */
function splitWhy(text: string, blocker: InventoryBlocker | null) {
  const m = text.match(/^(.*?)\s*((?:Likely the|The) (?:server|client) must change)(?:[.;]\s*(.*))?$/)
  // The verdict as a label where the API's sentence explains it in full: never the same sentence twice.
  if (!m) return { said: text, who: blocker === "unclear" || !blocker ? "Remediation: undetermined." : `The ${WHO_LABEL[blocker].toLowerCase()} must change.`, more: "" }
  const more = (m[3] ?? "").trim()
  return { said: m[1], who: `${m[2]}.`, more: more && `${more.charAt(0).toUpperCase()}${more.slice(1)}` }
}

const ACCEPTS: Record<string, { tone: "muted" | "warn" | "ok"; word: string; note: string }> = {
  unknown: { tone: "muted", word: "Unknown", note: "Not determinable from these flows" },
  yes: { tone: "warn", word: "Observed", note: "Classical key exchange in the window" },
  no: { tone: "ok", word: "Not observed", note: "Only post-quantum key exchange in the window" },
}

/** The facts of the handshake the sheet's Negotiated section reads by name, where the observer gave them. */
const pick = (facts: Map<string, string | number | boolean | string[]>, ...keys: string[]) => {
  const k = keys.find((x) => facts.has(x))
  return k ? shown(k, facts.get(k)!) : null
}

/** The observer's own name for a fact, without the prefix every one carries: `tls.key_share_groups`. */
const attribute = (key: string) => key.replace(/^anchor\.observed_flow\./, "")

function Section({ title, meta, children }: { title: string; meta?: React.ReactNode; children: React.ReactNode }) {
  const id = React.useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-2 border-b pb-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
      </div>
      {children}
    </section>
  )
}

/** A section's facts: names over values, three across where there is room. */
function Facts({ facts }: { facts: { k: React.ReactNode; v: React.ReactNode; span?: 2 | 3; key?: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 text-sm sm:grid-cols-3">
      {facts.map((f, i) => (
        <div key={f.key ?? i} className={cn("min-w-0", f.span === 2 && "sm:col-span-2", f.span === 3 && "col-span-full")}>
          <dt className="text-xs text-muted-foreground">{f.k}</dt>
          <dd className="mt-0.5 wrap-anywhere">{f.v}</dd>
        </div>
      ))}
    </dl>
  )
}

const mono = (v: React.ReactNode) => <span className="font-mono text-xs">{v}</span>

function ServiceBody({
  s,
  realmId,
  window,
  policy,
  scope,
  plan,
  onClose,
}: {
  s: ApiInventoryServiceDetail
  realmId: string
  window: InventoryWindow
  policy: InventoryPolicy
  scope: string
  /** Undefined until it is read: the plan's rows wait for it. */
  plan: ScopedPlan | undefined
  onClose: () => void
}) {
  const g = useConsole()
  const [tab, setTab] = React.useState<"finding" | "evidence">("finding")
  const facts = new Map(Object.entries(s.evidence).map(([k, v]) => [canonical(k), v] as const))
  const certainty = grade(s, facts)
  // How the server proved itself, where the flow shows it: a certificate's key
  // is among the facts when it was sent unencrypted; TLS 1.3 and QUIC encrypt it.
  // anchor names the version as crypto/tls does ("TLS 1.3").
  const version = facts.get("protocolversion")
  const encrypted =
    (s.protocol === "quic" || (typeof version === "string" && tlsVersionNumber(version) === "1.3")) &&
    !facts.has("certificatepublickey")
  const sealed = (s.protocol && SEALED[s.protocol]) || (encrypted ? "TLS 1.3 encrypts the certificate" : null)
  const authentication = facts.get("authentication") ?? (sealed ? "unobservable" : undefined)
  const app = appProtocolLabel(s)
  // Encryption the observer cannot read: the API's sentence explains it, and ends with what to do.
  const unreadable = s.riskCode === "unreadable"
  const machineCount = s.machines.length
  const peer = s.machines.find((m) => m.peer)?.peer ?? null
  const realm = g.realmById(realmId)
  const realmName = realm ? g.realmLabel(realm) : realmId
  const accepts = ACCEPTS[s.acceptsClassical === null ? "unknown" : s.acceptsClassical ? "yes" : "no"]
  const why = splitWhy(s.why, s.blocker)
  const tone = riskTone[s.risk]

  // Its step in the plan, numbered as the plan page numbers it.
  const step = plan?.stepByPair[`${realmId}:${s.id}`]
  const planned = plan && step ? { change: plan.steps[step - 1], step } : null
  const steps = plan?.steps.length ?? 0
  const phase = planned ? PHASES.find((p) => p.key === planned.change.phase)! : null
  // What the handshake showed, less the change where the Change line says it.
  const said = planned ? without(why.said, changeWords(planned.change)) : why.said

  // The handshake's facts, each by its name and the observer's, in the sheet's order and then the rest.
  const known = new Set(EVIDENCE.flatMap((e) => e.keys))
  const order = (raw: string) => {
    const i = EVIDENCE.findIndex((e) => e.keys.includes(canonical(raw)))
    return i < 0 ? EVIDENCE.length : i
  }
  const evidence = Object.entries(s.evidence)
    .filter(([k]) => !ELSEWHERE.has(canonical(k)))
    .sort((a, b) => order(a[0]) - order(b[0]))
    .map(([k, v]) => {
      const c = canonical(k)
      const label = known.has(c)
        ? c === "version" && s.protocol !== "quic"
          ? "Version"
          : EVIDENCE.find((e) => e.keys.includes(c))!.label
        : humane(k)
      return { key: k, label, attribute: attribute(k), value: shown(c, v) }
    })

  const certKey = [pick(facts, "certificatepublickey"), pick(facts, "certificatekeybits")].filter(Boolean).join(" ").toUpperCase()

  return (
    <>
      <SheetHeader className="gap-2 border-b px-5 pt-4 pb-0 pr-12">
        <span className="text-xs font-medium text-foreground/60">Service pair · {realmName}</span>
        <SheetTitle className="-mt-1 font-mono text-xl font-semibold wrap-anywhere">{serviceName(s)}</SheetTitle>
        <SheetDescription render={<div />} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-foreground/60">
          <span className="inline-flex items-center gap-2 font-medium text-foreground">
            <StatusDot tone={tone} className="size-2" />
            {RISK_LABEL[s.risk]}
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span>
            {s.application ?? "An unidentified application"} on {plural(machineCount, "node")}
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span>
            {protocolLabel(s)}
            {app ? ` · ${app}` : ""} · {SOURCE_LABEL[s.source]}
            {peer ? `, with ${peer}` : ""}
          </span>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span className="tabular-nums">Last seen {ago(s.lastSeen)}</span>
        </SheetDescription>
        <UnderlineTabs
          label="Service pair"
          className="mt-1 border-b-0"
          value={tab}
          onValueChange={setTab}
          items={[
            { value: "finding", label: "Finding" },
            { value: "evidence", label: "Evidence", count: evidence.length },
          ]}
        />
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pt-5 pb-6">
        {tab === "finding" ? (
          <>
            <FindingCallout tone={tone} verdict={`${s.riskReason}.`}>
              {unreadable ? without(s.why, UNREADABLE_CHANGE) : MEANS[s.risk](policy)}
            </FindingCallout>

            {(s.blocker || unreadable) && (
              <Section title="Remediation" meta={unreadable ? "From the application protocol" : "From the observed handshake"}>
                <dl className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2.5 text-sm max-sm:grid-cols-1 max-sm:gap-y-1">
                  {unreadable && (
                    <>
                      <dt className="text-xs text-muted-foreground">Change</dt>
                      <dd>{UNREADABLE_CHANGE}</dd>
                    </>
                  )}
                  {s.blocker && (
                    <>
                      <dt className="text-xs text-muted-foreground">Must change</dt>
                      <dd className="flex flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <b className="font-semibold">{WHO_LABEL[s.blocker]}</b>
                          {certainty && (
                            <Badge variant="outline" className={toneBadge.muted}>
                              {certainty === "certain" ? "Certain" : "Likely"}
                            </Badge>
                          )}
                        </span>
                        {(said || why.more) && <span className="text-foreground/60">{[said, why.more].filter(Boolean).join(" ")}</span>}
                      </dd>
                      {planned && (
                        <>
                          <dt className="text-xs text-muted-foreground max-sm:mt-1.5">Change</dt>
                          <dd>{changeWords(planned.change)}</dd>
                        </>
                      )}
                    </>
                  )}
                  {s.blocker === "client" && (
                    <>
                      <dt className="text-xs text-muted-foreground max-sm:mt-1.5">Server ready</dt>
                      <dd>
                        {s.serverReady ? "Yes" : "No"}
                        <span className="text-foreground/60">
                          {s.serverReady ? " · it already negotiates post-quantum with other clients" : " · not seen negotiating post-quantum"}
                        </span>
                      </dd>
                    </>
                  )}
                  {planned && phase && (
                    <>
                      <dt className="text-xs text-muted-foreground max-sm:mt-1.5">Plan</dt>
                      <dd className="flex flex-wrap items-center gap-x-2">
                        Step {planned.step} of {steps}
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-foreground/60">
                          <StatusDot tone={phase.tone} className="size-2" />
                          {phase.name}
                        </span>
                      </dd>
                    </>
                  )}
                </dl>
              </Section>
            )}

            <Section title="Observed by" meta={`${plural(machineCount, "node")} in ${realmName}`}>
              <div className="border">
                <Table className="text-xs">
                  <TableHeader>
                    <TableRow className={tableHeadRow}>
                      <TableHead className={tableHead}>Node</TableHead>
                      <TableHead className={cn(tableHead, "text-right")}>Flows</TableHead>
                      <TableHead className={tableHead}>Last seen</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {s.machines.map((m) => (
                      <TableRow key={m.nodeId} className="hover:bg-transparent">
                        <TableCell className={tableCell}>
                          <button
                            type="button"
                            onClick={() => {
                              onClose()
                              g.openNode(m.nodeId)
                            }}
                            className="font-mono font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                          >
                            {m.name}
                          </button>
                          {m.peer && <span className="ml-2 text-muted-foreground">with {m.peer}</span>}
                        </TableCell>
                        <TableCell className={cn(tableCell, "text-right font-mono")}>{m.flows}</TableCell>
                        <TableCell className={cn(tableCell, "text-muted-foreground")}>{ago(m.lastSeen)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Section>

            <Section title="Negotiated" meta="Agreed in the handshake">
              <Facts
                facts={[
                  { k: "Protocol", v: protocolLabel(s) },
                  ...(app ? [{ k: "Application protocol", v: app }] : []),
                  { k: "Key exchange", v: <KeyExchange s={s} stack /> },
                  ...(unreadable
                    ? []
                    : [
                      {
                        k: (
                          <span className="flex items-center gap-1.5">
                            Accepts classical
                            <InfoTip label="About accepts classical">
                              A single hybrid flow does not show that the server requires post-quantum. This shows whether it also
                              accepted a classical key exchange.
                            </InfoTip>
                          </span>
                        ),
                        v: (
                          <span className="flex flex-col">
                            <span className="flex items-center gap-2">
                              <StatusDot tone={accepts.tone} className="size-2" />
                              {accepts.word}
                            </span>
                            <span className="text-xs text-muted-foreground">{accepts.note}</span>
                          </span>
                        ),
                      },
                      ]),
                  ...(pick(facts, "cipher", "ciphersuite") ? [{ k: "Cipher suite", v: mono(pick(facts, "cipher", "ciphersuite")), span: 2 as const }] : []),
                  ...(certKey ? [{ k: "Certificate key", v: mono(certKey) }] : []),
                  ...(pick(facts, "certificatesignature") ? [{ k: "Certificate signature", v: mono(pick(facts, "certificatesignature")), span: 2 as const }] : []),
                  ...(authentication !== undefined
                    ? [
                        {
                          k: (
                            <span className="flex items-center gap-1.5">
                              Authentication
                              <InfoTip label="About authentication">
                                {s.protocol && SEALED[s.protocol]
                                  ? `${SEALED[s.protocol]}, so the observer cannot classify them.`
                                  : "TLS 1.3 encrypts the certificate, so the observer cannot classify it."}
                              </InfoTip>
                            </span>
                          ),
                          v:
                            authentication === "unobservable" ? (
                              <span className="text-muted-foreground">Not observable: {sealed ?? "the handshake hides it"}</span>
                            ) : (
                              String(authentication)
                            ),
                          span: 2 as const,
                        },
                      ]
                    : []),
                  { k: "Policy", v: POLICY_LABEL[policy] },
                ]}
              />
            </Section>

            <Section title="Traffic" meta={WINDOW_WORDS[window]}>
              <Facts
                facts={[
                  { k: "Flows", v: mono(s.flows) },
                  { k: "Bytes to server", v: mono(bytes(s.bytesToServer)) },
                  { k: "Bytes to client", v: mono(bytes(s.bytesToClient)) },
                  { k: "First seen", v: fdate(s.firstSeen) },
                  { k: "Last seen", v: ago(s.lastSeen) },
                ]}
              />
            </Section>
          </>
        ) : evidence.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {s.keyExchange === "unknown" || s.keyExchange === "resumed"
              ? "No handshake was observed on these flows."
              : "The observer records no further handshake details for this protocol."}
          </p>
        ) : (
          <section aria-labelledby="pair-evidence" className="flex flex-col gap-3">
            <p id="pair-evidence" className="text-xs text-muted-foreground">
              Handshake attributes the observer recorded for this pair, with their attribute names.
            </p>
            <dl className="divide-y border text-xs">
              {evidence.map((e) => (
                <div key={e.key} className="grid grid-cols-[11.5rem_minmax(0,1fr)] gap-4 px-3 py-2.5 max-sm:grid-cols-1 max-sm:gap-1">
                  <dt className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-foreground/60">{e.label}</span>
                    <span className="font-mono text-muted-foreground wrap-anywhere">{e.attribute}</span>
                  </dt>
                  <dd className="font-mono wrap-anywhere">{e.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t bg-muted/60 px-5 py-3">
        <span className="text-xs text-muted-foreground">
          {WINDOW_WORDS[window]} · {POLICY_LABEL[policy]}
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Link
            href={inventoryHref({ realm: scope, window, policy, q: s.server })}
            onClick={onClose}
            className={buttonVariants({ variant: "outline" })}
          >
            Pairs on <span className="font-mono">{s.server}</span>
          </Link>
          {planned && (
            <Link
              href={`${discoverHref("/discover/plan", { realm: scope, window, policy })}#step-${planned.step}`}
              onClick={onClose}
              className={buttonVariants({ variant: "outline" })}
            >
              Open plan step {planned.step}
            </Link>
          )}
        </span>
      </div>
    </>
  )
}
