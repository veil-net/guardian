"use client"

import * as React from "react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { InfoTip } from "@/components/console/info-tip"
import {
  BLOCKER_LABEL,
  keyExchangeLabel,
  POLICY_LABEL,
  protocolLabel,
  RiskBadge,
  serviceName,
  SOURCE_LABEL,
} from "@/components/console/inventory/vocabulary"
import { Eyebrow, FactGrid, Loading, Note, StatusDot, tableCell, tableHead, tableHeadRow, type Fact } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"
import { useInventoryService } from "@/hooks/use-inventory"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiInventoryServiceDetail, InventoryPolicy, InventoryRisk, InventoryWindow } from "@/lib/guardian/api-types"
import { ago, ftime } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"

/**
 * One service pair: its risk and why, who must change, the handshake that
 * showed it, whether the server also takes classical, and the machines that saw
 * it. 672 wide, from the right; from the bottom on a phone.
 */
export function ServiceSheet({
  realmId,
  serviceId,
  window,
  policy,
  onClose,
}: {
  realmId: string
  serviceId: string | null
  window: InventoryWindow
  policy: InventoryPolicy
  onClose: () => void
}) {
  // Kept while the sheet animates closed, so it closes on what it showed, and
  // forgotten once it has: a closed sheet asks nothing, and never asks another
  // realm (its own once the realm select moves) for this pair.
  const [shown, forget] = useLatest(serviceId)
  const q = useInventoryService(realmId, shown, { window, policy })
  const phone = useIsMobile()
  // Focus opens on the sheet's own column, not its first control: that is an
  // info mark, whose tip would open with the sheet.
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet
      open={serviceId !== null}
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
          {q.data ? (
            <ServiceBody s={q.data} policy={policy} onClose={onClose} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Service pair</SheetTitle>
                <SheetDescription>{q.error ? "It could not be read." : "Reading its evidence…"}</SheetDescription>
              </SheetHeader>
              <div className="p-4">
                {q.error ? <Note>{q.error.message}</Note> : <Loading label="Reading its evidence…" lines={6} />}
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
  critical: () => "Exposed now, with no quantum computer needed.",
  high: () => "Traffic recorded today can be decrypted later, once a quantum computer exists.",
  medium: (p) => `Post-quantum, but short of what ${POLICY_LABEL[p]} asks for.`,
  safe: () => "Agreed with ML-KEM (FIPS 203): safe from harvest now, decrypt later.",
  unassessed: () => "Never counted as safe: the key exchange could not be judged.",
}

/** The handshake's facts as the sheet names them, in its order; anything else follows by its own name. */
const EVIDENCE: { keys: string[]; label: string; span?: "full" | "two" }[] = [
  { keys: ["supportedgroups", "offeredgroups"], label: "Offered groups", span: "full" },
  { keys: ["keysharegroups", "keyshares"], label: "Key shares" },
  { keys: ["curve", "chosengroup"], label: "Chosen group" },
  { keys: ["helloretry", "helloretryrequest", "hrr"], label: "HelloRetryRequest" },
  { keys: ["protocolversion", "tlsversion"], label: "TLS version" },
  { keys: ["cipher", "ciphersuite"], label: "Cipher" },
  { keys: ["alpn"], label: "ALPN" },
  { keys: ["ech"], label: "ECH" },
  { keys: ["signatureschemes"], label: "Signature schemes", span: "two" },
  { keys: ["clientservername", "servername", "sni"], label: "Server name" },
  { keys: ["resumed"], label: "Resumed" },
  { keys: ["version", "quicversion"], label: "QUIC version" },
  { keys: ["kex"], label: "Chosen method" },
  { keys: ["clientkex"], label: "Client's methods", span: "full" },
  { keys: ["serverkex"], label: "Server's methods", span: "full" },
  { keys: ["hostkey"], label: "Host key" },
  { keys: ["clientsoftware"], label: "Client" },
  { keys: ["serversoftware"], label: "Server" },
  { keys: ["certificatepublickey"], label: "Certificate key" },
  { keys: ["certificatekeybits"], label: "Key bits" },
  { keys: ["certificatesignature"], label: "Certificate signature" },
  { keys: ["payload"], label: "Payload" },
  { keys: ["joined"], label: "Begun before it was seen" },
  { keys: ["incomplete"], label: "Handshake cut short" },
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
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none"
  if (typeof v === "boolean") {
    if (key === "ech") return v ? "offered" : "not offered"
    if (key.startsWith("helloretry") || key === "hrr") return v ? "sent" : "none"
    return v ? "yes" : "no"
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
 * sides' lists are in the clear) or a post-quantum key share it was handed;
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

/** The API's sentence, with its last clause — who must change — in bold. */
function Why({ text }: { text: string }) {
  const m = text.match(/^(.*?)\s*((?:Likely the|The) (?:server|client) must change\.)$/)
  if (!m) return <>{text}</>
  return (
    <>
      {m[1]} <b className="font-semibold">{m[2]}</b>
    </>
  )
}

function ServiceBody({ s, policy, onClose }: { s: ApiInventoryServiceDetail; policy: InventoryPolicy; onClose: () => void }) {
  const g = useConsole()
  const facts = new Map(Object.entries(s.evidence).map(([k, v]) => [canonical(k), v] as const))
  const certainty = grade(s, facts)
  // How the server proved itself, where the flow shows it: a certificate's key
  // is among the facts when it was in the clear; TLS 1.3 and QUIC encrypt it.
  const encrypted =
    (s.protocol === "quic" || facts.get("protocolversion") === "1.3") && !facts.has("certificatepublickey")
  const authentication = facts.get("authentication") ?? (encrypted ? "unobservable" : undefined)
  const machineCount = s.machines.length
  const peer = s.machines.find((m) => m.peer)?.peer ?? null

  const known = new Set(EVIDENCE.flatMap((e) => e.keys))
  const evidence: (Fact & { wide?: boolean; two?: boolean })[] = [
    ...EVIDENCE.flatMap((e) => {
      const key = e.keys.find((k) => facts.has(k))
      if (!key) return []
      const label = key === "version" && s.protocol !== "quic" ? "Version" : e.label
      return [{ k: label, v: shown(key, facts.get(key)!), wide: e.span === "full", two: e.span === "two" }]
    }),
    ...Object.entries(s.evidence)
      .filter(([k]) => !known.has(canonical(k)) && !ELSEWHERE.has(canonical(k)))
      .map(([k, v]) => ({ k: humane(k), v: shown(canonical(k), v) })),
  ]

  const subtitle = [
    `${s.application ?? "An unnamed application"} on ${machineCount} ${machineCount === 1 ? "machine" : "machines"}`,
    SOURCE_LABEL[s.source],
    s.blocker ? `Blocker: ${BLOCKER_LABEL[s.blocker]}` : null,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <>
      <SheetHeader className="gap-1 border-b pr-12">
        <div className="flex flex-wrap items-center gap-2">
          <RiskBadge risk={s.risk} />
          <SheetTitle className="font-mono text-lg font-semibold">{serviceName(s)}</SheetTitle>
          <span className="flex items-center gap-2">
            <Badge variant="outline">{protocolLabel(s)}</Badge>
            <span className="font-mono text-xs text-muted-foreground">{keyExchangeLabel(s)}</span>
          </span>
        </div>
        <SheetDescription>{subtitle}</SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        <section className="flex flex-col gap-2">
          <Eyebrow>Why this risk</Eyebrow>
          <p className="bg-muted px-4 py-3.5 text-sm">
            {s.blocker ? `${s.riskReason}. ${MEANS[s.risk](policy)}` : s.why}
          </p>
        </section>

        {s.blocker && (
          <section className="flex flex-col gap-2">
            <Eyebrow>Blocker</Eyebrow>
            <div className="flex items-start gap-3 bg-muted px-4 py-3.5 max-sm:flex-col">
              <p className="min-w-0 flex-1 text-sm">
                <Why text={s.why} />
              </p>
              {certainty && (
                <Badge variant="secondary" className="bg-background">
                  {certainty}
                </Badge>
              )}
            </div>
          </section>
        )}

        <section className="flex flex-col gap-2">
          <Eyebrow>Evidence</Eyebrow>
          {evidence.length === 0 && authentication === undefined ? (
            <p className="text-xs text-muted-foreground">
              {s.keyExchange === "unknown" || s.keyExchange === "resumed"
                ? "No handshake was seen on these flows."
                : "The observer keeps no more of this protocol's handshake."}
            </p>
          ) : (
            <FactGrid
              facts={[
                ...evidence,
                ...(authentication !== undefined
                  ? [
                      {
                        k: (
                          <span className="flex items-center gap-1.5">
                            Authentication
                            <InfoTip label="About authentication">
                              TLS 1.3 encrypts the certificate, so the observer cannot class it.
                            </InfoTip>
                          </span>
                        ),
                        v:
                          authentication === "unobservable" ? (
                            <span className="text-muted-foreground">Not visible: TLS 1.3 encrypts the certificate</span>
                          ) : (
                            String(authentication)
                          ),
                        wide: true,
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </section>

        <section className="flex flex-col gap-2">
          <span className="flex items-center gap-1.5">
            <Eyebrow>Accepts classical</Eyebrow>
            <InfoTip label="About accepts classical">
              One hybrid flow does not prove the server insists on it. This says whether it also took classical from a
              client.
            </InfoTip>
          </span>
          <p className="flex items-center gap-2 text-sm">
            <StatusDot tone={s.acceptsClassical === null ? "muted" : s.acceptsClassical ? "warn" : "ok"} />
            <span className="font-medium">
              {s.acceptsClassical === null ? "Not known" : s.acceptsClassical ? "Seen" : "Not seen"}
            </span>
            <span className="text-muted-foreground">
              {s.acceptsClassical === null
                ? "nothing on these flows says"
                : s.acceptsClassical
                  ? "the server agreed a classical exchange in the window"
                  : "only post-quantum in the window"}
            </span>
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <Eyebrow>Machines that observed it</Eyebrow>
          <div className="-mx-4">
            <Table className="text-xs">
              <TableHeader>
                <TableRow className={tableHeadRow}>
                  <TableHead className={tableHead}>Machine</TableHead>
                  <TableHead className={tableHead}>Realm</TableHead>
                  <TableHead className={cn(tableHead, "text-right")}>Flows</TableHead>
                  <TableHead className={tableHead}>Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.machines.map((m) => {
                  const realm = g.realmById(m.realmId)
                  return (
                    <TableRow key={m.nodeId} className="hover:bg-transparent">
                      <TableCell className={tableCell}>
                        <button
                          type="button"
                          onClick={() => {
                            onClose()
                            g.openNode(m.nodeId)
                          }}
                          className="font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline dark:text-sidebar-primary"
                        >
                          {m.name}
                        </button>
                      </TableCell>
                      <TableCell className={tableCell}>{realm ? g.realmLabel(realm) : m.realmId}</TableCell>
                      <TableCell className={cn(tableCell, "text-right font-mono")}>{m.flows}</TableCell>
                      <TableCell className={cn(tableCell, "text-muted-foreground")}>{ago(m.lastSeen)}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <Eyebrow>Record</Eyebrow>
          <FactGrid
            facts={[
              { k: "First seen", v: ftime(s.firstSeen) },
              { k: "Last seen", v: ftime(s.lastSeen) },
              { k: "Flows", v: s.flows },
              { k: "Bytes", v: bytes(s.bytesToServer + s.bytesToClient) },
              { k: "Source", v: peer ? `overlay · with ${peer}` : SOURCE_LABEL[s.source] },
              { k: "Application", v: s.application ?? "—" },
            ]}
          />
        </section>
      </div>
    </>
  )
}
