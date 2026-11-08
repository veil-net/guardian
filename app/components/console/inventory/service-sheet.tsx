"use client"

import * as React from "react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { InfoTip } from "@/components/console/info-tip"
import { KeyExchange } from "@/components/console/inventory/connections"
import {
  POLICY_LABEL,
  protocolLabel,
  RiskBadge,
  serviceName,
  SOURCE_WORDS,
  tlsVersionNumber,
  WHO_LABEL,
} from "@/components/console/inventory/vocabulary"
import { FactGrid, FactList, Loading, Note, StatusDot, tableCell, tableHead, tableHeadRow, type Fact } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { useInventoryService } from "@/hooks/use-inventory"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiInventoryServiceDetail, InventoryBlocker, InventoryPolicy, InventoryRisk, InventoryWindow } from "@/lib/guardian/api-types"
import { ago, fdate } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"

/** The pair a finding sheet shows: its realm and its id. */
export interface OpenPair {
  realmId: string
  id: string
}

/**
 * One service pair, as a finding: which side must change and why, its key
 * facts, the handshake that showed it, and the nodes that observed it. 672
 * wide, from the right; from the bottom on a phone.
 */
export function ServiceSheet({
  open,
  window,
  policy,
  onClose,
}: {
  open: OpenPair | null
  window: InventoryWindow
  policy: InventoryPolicy
  onClose: () => void
}) {
  // Kept while the sheet animates closed, so it closes on what it showed, and
  // forgotten once it has: a closed sheet asks nothing, and never asks another
  // realm for this pair.
  const [shown, forget] = useLatest(open)
  const q = useInventoryService(shown?.realmId ?? "", shown?.id ?? null, { window, policy })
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
            <ServiceBody s={q.data} realmId={shown.realmId} policy={policy} onClose={onClose} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Service pair</SheetTitle>
                <SheetDescription>{q.error ? "The service pair could not be loaded." : "Loading evidence…"}</SheetDescription>
              </SheetHeader>
              <div className="p-4">
                {q.error ? <Note>{q.error.message}</Note> : <Loading label="Loading evidence…" lines={6} />}
              </div>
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
 * How sure the blocker is, for a server that refused: certain for SSH (both
 * sides' lists are unencrypted) or a post-quantum key share it was handed;
 * likely when the client only listed a post-quantum group.
 */
function grade(s: ApiInventoryServiceDetail, facts: Map<string, string | number | boolean | string[]>) {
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
 * showed ("The client offered ML-KEM-768; the server chose x25519."), the
 * clause itself ("The server must change."), and anything it adds after it
 * ("The server already agrees ML-KEM with curl.").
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

function ServiceBody({
  s,
  realmId,
  policy,
  onClose,
}: {
  s: ApiInventoryServiceDetail
  realmId: string
  policy: InventoryPolicy
  onClose: () => void
}) {
  const g = useConsole()
  const facts = new Map(Object.entries(s.evidence).map(([k, v]) => [canonical(k), v] as const))
  const certainty = grade(s, facts)
  // How the server proved itself, where the flow shows it: a certificate's key
  // is among the facts when it was sent unencrypted; TLS 1.3 and QUIC encrypt it.
  // anchor names the version as crypto/tls does ("TLS 1.3").
  const version = facts.get("protocolversion")
  const encrypted =
    (s.protocol === "quic" || (typeof version === "string" && tlsVersionNumber(version) === "1.3")) &&
    !facts.has("certificatepublickey")
  const authentication = facts.get("authentication") ?? (encrypted ? "unobservable" : undefined)
  const machineCount = s.machines.length
  const peer = s.machines.find((m) => m.peer)?.peer ?? null
  const realm = g.realmById(realmId)
  const accepts = ACCEPTS[s.acceptsClassical === null ? "unknown" : s.acceptsClassical ? "yes" : "no"]

  const known = new Set(EVIDENCE.flatMap((e) => e.keys))
  const evidence: Fact[] = [
    ...EVIDENCE.flatMap((e) => {
      const key = e.keys.find((k) => facts.has(k))
      if (!key) return []
      const label = key === "version" && s.protocol !== "quic" ? "Version" : e.label
      return [{ k: label, v: shown(key, facts.get(key)!) }]
    }),
    ...Object.entries(s.evidence)
      .filter(([k]) => !known.has(canonical(k)) && !ELSEWHERE.has(canonical(k)))
      .map(([k, v]) => ({ k: humane(k), v: shown(canonical(k), v) })),
    ...(authentication !== undefined
      ? [
          {
            k: (
              <span className="flex items-center gap-1.5">
                Authentication
                <InfoTip label="About authentication">TLS 1.3 encrypts the certificate, so the observer cannot classify it.</InfoTip>
              </span>
            ),
            v:
              authentication === "unobservable" ? (
                <span className="text-muted-foreground">Not observable: TLS 1.3 encrypts the certificate</span>
              ) : (
                String(authentication)
              ),
          },
        ]
      : []),
  ]

  const subtitle = [
    `${s.application ?? "An unidentified application"} on ${machineCount} ${machineCount === 1 ? "node" : "nodes"}`,
    protocolLabel(s),
    `observed on ${SOURCE_WORDS[s.source]}${peer ? `, with ${peer}` : ""}`,
  ].join(" · ")
  const why = splitWhy(s.why, s.blocker)

  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <span className="text-xs font-medium text-muted-foreground">Service pair · {realm ? g.realmLabel(realm) : realmId}</span>
        <SheetTitle className="font-mono text-xl font-semibold wrap-anywhere">{serviceName(s)}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <RiskBadge risk={s.risk} />
          <SheetDescription>{subtitle}</SheetDescription>
        </div>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        {/* The finding: which side must change, what the handshake said, and what the risk means. */}
        <section aria-label="Finding" className="flex flex-col gap-1.5 bg-muted px-4 py-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <b className="font-semibold">{s.blocker ? why.who : `${s.riskReason}.`}</b>
            {certainty && (
              <Badge variant="secondary" className="bg-background">
                {certainty === "certain" ? "Certain" : "Likely"}
              </Badge>
            )}
          </div>
          <p>{s.blocker ? [why.said, why.more].filter(Boolean).join(" ") : s.why}</p>
          <p className="text-foreground/60">{s.blocker ? `${s.riskReason}. ${MEANS[s.risk](policy)}` : MEANS[s.risk](policy)}</p>
        </section>

        <FactGrid
          className="text-sm sm:grid-cols-3"
          facts={[
            { k: "Key exchange", v: <KeyExchange s={s} /> },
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
                <span className="flex flex-col font-sans">
                  <span className="flex items-center gap-2">
                    <StatusDot tone={accepts.tone} />
                    {accepts.word}
                  </span>
                  <span className="text-xs text-muted-foreground">{accepts.note}</span>
                </span>
              ),
            },
            { k: "Protocol", v: <span className="font-sans">{protocolLabel(s)}</span> },
            { k: "Flows", v: s.flows },
            { k: "Bytes to server", v: bytes(s.bytesToServer) },
            { k: "Bytes to client", v: bytes(s.bytesToClient) },
            { k: "First seen", v: fdate(s.firstSeen) },
            { k: "Last seen", v: ago(s.lastSeen) },
            { k: "Policy", v: <span className="font-sans">{POLICY_LABEL[policy]}</span> },
          ]}
        />

        <section aria-labelledby="pair-evidence" className="flex flex-col gap-2">
          <h3 id="pair-evidence" className="text-sm font-semibold">
            Evidence
          </h3>
          {evidence.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {s.keyExchange === "unknown" || s.keyExchange === "resumed"
                ? "No handshake was observed on these flows."
                : "The observer records no further handshake details for this protocol."}
            </p>
          ) : (
            <FactList ruled wrap keyClassName="w-40" facts={evidence} />
          )}
        </section>

        <section aria-labelledby="pair-seen-by" className="flex flex-col gap-2">
          <h3 id="pair-seen-by" className="text-sm font-semibold">
            Observed by
          </h3>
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
        </section>
      </div>
    </>
  )
}
