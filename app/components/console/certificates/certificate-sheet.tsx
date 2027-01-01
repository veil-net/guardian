"use client"

import * as React from "react"
import Link from "next/link"
import { ChevronDownIcon, DownloadIcon, EyeIcon, RefreshCwIcon, RotateCwIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { TabsContent } from "@/components/ui/tabs"
import { endpointsHref } from "@/components/console/certificates/certificates-tab"
import {
  CertStatusMark,
  cnOf,
  endpointName,
  eventText,
  FROM_REQUEST,
  GENERATED_KEY,
  isPqcKey,
  PROFILE_KIND,
  PROFILE_LABEL,
  PROBE_RESULT,
  REASON_LABEL,
} from "@/components/console/certificates/vocabulary"
import { Algorithm, ClassMark } from "@/components/console/class-mark"
import { CopyButton } from "@/components/console/copy-button"
import { endpointStatus } from "@/components/console/discover/endpoints"
import { InfoTip } from "@/components/console/info-tip"
import { PendingButton } from "@/components/console/pending-button"
import {
  Eyebrow,
  FactList,
  linkText,
  Loading,
  Meter,
  Note,
  SheetSection,
  StatusDot,
  UnderlineTabs,
  type Fact,
} from "@/components/console/primitives"
import { TrustChain, type ChainLink } from "@/components/console/trust-chain"
import { certificateFileHref, useCertificate, useProbeEndpoint } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiCertificateDetail, ApiEndpoint, ApiPkiEvent } from "@/lib/guardian/api-types"
import { ago, DAY, daysLeft, fdate, ftime, getNow, ms, plural } from "@/lib/guardian/format"
import { timeLeftTone, type Tone } from "@/lib/guardian/tone"
import { ReadError } from "@/components/console/states"

type Tab = "overview" | "chain" | "endpoints" | "history"

/**
 * One certificate: its state, time left and key always in view with the chain
 * checked now as a callout under them; then its underline tabs, each scrolling
 * on its own: what it certifies and for how long, its chain of trust and how it
 * verified, where it is served, and its record. Revoke, Download and Renew in
 * its footer. 672 wide, from the right; from the bottom on a phone.
 */
export function CertificateSheet() {
  const g = useConsole()
  const open = g.state.certificate
  // Kept while the sheet animates closed, forgotten once it has.
  const [shown, forget] = useLatest(open)
  const q = useCertificate(shown)
  const phone = useIsMobile()
  const tabRef = React.useRef<HTMLButtonElement>(null)
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet open={open !== null} onOpenChange={(o) => !o && g.closeCertificate()} onOpenChangeComplete={(o) => !o && forget()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={q.data ? tabRef : body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        {q.data ? (
          <CertificateBody key={q.data.serial} c={q.data} tabRef={tabRef} />
        ) : (
          <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
            <SheetHeader className="border-b pr-12">
              <SheetTitle className="text-lg font-semibold">Certificate</SheetTitle>
              <SheetDescription>{q.error ? "The certificate could not be loaded." : "Verifying the chain…"}</SheetDescription>
            </SheetHeader>
            {q.error ? (
              <ReadError title="The certificate could not be loaded" error={q.error} retry={q} />
            ) : (
              <Loading label="Verifying the chain…" shape="facts" lines={6} className="p-4" />
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** Its status line's words: when it ends, how far off, or when and why it was revoked. */
function whenItEnds(c: ApiCertificateDetail) {
  if (c.status === "revoked") return `Revoked ${fdate(c.revokedAt!)} · ${REASON_LABEL[c.revocationReason ?? ""] ?? c.revocationReason}`
  const d = daysLeft(c.notAfter)
  if (d < 0) return `Expired ${fdate(c.notAfter)}, ${plural(-d, "day")} ago`
  return `Expires ${fdate(c.notAfter)}, in ${plural(d, "day")}`
}

/** A purpose as a sentence says it: "a server certificate". */
const purposeSaid = (purpose: string) => (purpose === "any" ? "a server and client certificate" : `a ${purpose} certificate`)

function CertificateBody({ c, tabRef }: { c: ApiCertificateDetail; tabRef: React.Ref<HTMLButtonElement> }) {
  const g = useConsole()
  const [tab, setTab] = React.useState<Tab>("overview")
  const revoked = c.status === "revoked"
  const tabs: { value: Tab; label: string; count?: number; body: React.ReactNode }[] = [
    { value: "overview", label: "Overview", body: <Overview c={c} /> },
    { value: "chain", label: "Chain", body: <Chain c={c} /> },
    { value: "endpoints", label: "Endpoints", count: c.endpoints.length, body: <Endpoints c={c} /> },
    { value: "history", label: "History", body: <History c={c} /> },
  ]

  return (
    <>
      <SheetHeader className="gap-1.5 px-4 pt-3.5 pb-3 pr-12 sm:pl-5 sm:pr-12">
        <Eyebrow className="text-foreground/60">
          {PROFILE_KIND[c.profile]} · {c.issuer}
        </Eyebrow>
        <SheetTitle className="font-mono text-xl font-semibold wrap-anywhere">{c.commonName}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          <CertStatusMark c={c} className="text-sm" />
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span className="text-foreground/60 tabular-nums">{whenItEnds(c)}</span>
          <span aria-hidden className="text-muted-foreground max-sm:hidden">
            ·
          </span>
          <Algorithm name={c.keyAlgorithm} cls={c.keyClass} />
        </div>
        <SheetDescription className="sr-only">
          {PROFILE_KIND[c.profile]} issued by {c.issuer}, {revoked ? "revoked" : whenItEnds(c).toLowerCase()}
        </SheetDescription>
        <Verified c={c} />
      </SheetHeader>

      <UnderlineTabs
        label="Certificate"
        value={tab}
        onValueChange={setTab}
        items={tabs.map((x) => ({ value: x.value, label: x.label, count: x.count }))}
        activeRef={tabRef}
        className="px-4 sm:px-5"
        panels={tabs.map((x) => (
          <TabsContent
            key={x.value}
            value={x.value}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-6 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5"
          >
            {x.body}
          </TabsContent>
        ))}
      />

      <SheetFooter className="mt-0 flex-row flex-wrap border-t bg-muted/50 px-4 py-3 sm:px-5">
        {g.can.pkiManage && !revoked && c.mayChange && (
          <Button variant="destructive" onClick={() => g.openModal({ kind: "revoke-certificate", serial: c.serial })}>
            Revoke certificate
          </Button>
        )}
        <span className="ml-auto flex flex-wrap gap-2">
          <DownloadMenu serial={c.serial} />
          {g.can.pkiManage && !revoked && c.mayChange && (
            <Button onClick={() => g.openModal({ kind: "renew-certificate", serial: c.serial })}>
              <RotateCwIcon data-icon="inline-start" />
              Renew
            </Button>
          )}
        </span>
      </SheetFooter>
    </>
  )
}

/** The chain as conflux cert checked it when the sheet opened: verified on the accent's tint, a failure on the critical one. */
function Verified({ c }: { c: ApiCertificateDetail }) {
  const v = c.verification
  const crl = v?.revocation.find((r) => r.subject === c.subject)
  const tint = !v ? "bg-muted" : v.valid ? "bg-sidebar-primary/12" : "bg-destructive/12 dark:bg-destructive/26"
  return (
    <div role="status" className={cn("mt-1.5 flex items-start gap-2.5 px-3 py-2 text-xs", tint)}>
      {v?.valid ? (
        <ShieldCheckIcon aria-hidden className="mt-px size-4 shrink-0" />
      ) : (
        <ShieldAlertIcon aria-hidden className="mt-px size-4 shrink-0" />
      )}
      <span className="min-w-0 flex-1">
        {!v ? (
          <>
            <b className="font-semibold">Chain not verified.</b> conflux did not respond.
          </>
        ) : v.valid ? (
          <>
            <b className="font-semibold">Chain verified</b>
            {v.name ? ` for ${v.name}` : ""} as {purposeSaid(v.purpose)}, against CRL {crl?.crlNumber ?? "—"}: not revoked.
            {c.authentication === "pqc" ? " ML-DSA from root to leaf." : " The chain includes a classical signature."}
          </>
        ) : (
          <>
            <b className="font-semibold">Verification failed:</b> {v.problem ?? "no reason given"}.
          </>
        )}
      </span>
      {v && <span className="shrink-0 font-mono text-foreground/60 tabular-nums">{ftime(v.at)} UTC</span>}
    </div>
  )
}

function DownloadMenu({ serial }: { serial: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <DownloadIcon data-icon="inline-start" />
        Download
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        <DropdownMenuItem render={<a href={certificateFileHref(serial, "pem")} download />}>Certificate PEM</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(serial, "chain")} download />}>
          Certificate and chain PEM
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(serial, "der")} download />}>Certificate DER</DropdownMenuItem>
        <DropdownMenuItem render={<a href={certificateFileHref(serial, "ca")} download />}>
          Root and issuing CA PEM
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const short = (hex: string) => (hex.length > 24 ? `${hex.slice(0, 11)}…${hex.slice(-11)}` : hex)

/** A value with its copy beside it: the whole value copied, shortened on screen where it is long. */
function Copyable({ value, label, shorten = false }: { value: string; label: string; shorten?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <span className="min-w-0 font-mono wrap-anywhere tabular-nums">{shorten ? short(value) : value}</span>
      <CopyButton value={value} label={label} />
    </span>
  )
}

/** A section's facts: the name in a column, the value beside it. */
function Facts({ facts }: { facts: Fact[] }) {
  return <FactList sans wrap keyClassName="w-32" className="gap-2.5 [&_dd]:text-xs" facts={facts} />
}

function Overview({ c }: { c: ApiCertificateDetail }) {
  const total = Math.max(1, Math.round((ms(c.notAfter) - ms(c.notBefore)) / DAY))
  const d = daysLeft(c.notAfter)
  const left = Math.max(0, d)
  const revoked = c.status === "revoked"
  const window = new Date(ms(c.notAfter) - 30 * DAY).toISOString()
  const usage = [...c.extKeyUsage, ...c.keyUsage, "not a CA"].join(" · ")
  const id = React.useId()

  return (
    <div className="flex flex-col gap-7">
      <SheetSection id={`${id}-validity`} title="Validity" meta={`${total}-day lifetime`}>
        {revoked ? (
          <p className="text-sm">
            Revoked {fdate(c.revokedAt!)}
            {c.revocationReason ? `, ${REASON_LABEL[c.revocationReason] ?? c.revocationReason}` : ""}. Clients that check the
            revocation list reject it.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-3xl font-semibold tracking-tight tabular-nums">{Math.abs(d)}</span>
              <span className="text-sm text-muted-foreground">
                {d < 0 ? `days since it expired, on ${fdate(c.notAfter)}` : `days left, until ${fdate(c.notAfter)}`}
              </span>
            </div>
            <Meter value={Math.max(3, (left / total) * 100)} tone={timeLeftTone(d)} label={`Validity remaining: ${left} of ${total} days`} />
          </>
        )}
        <Facts
          facts={[
            { k: "Valid from", v: <span className="font-mono tabular-nums">{ftime(c.notBefore)} UTC</span> },
            { k: "Valid to", v: <span className="font-mono tabular-nums">{ftime(c.notAfter)} UTC</span> },
            ...(revoked
              ? []
              : [{ k: "Renewal window", v: `${ms(window) <= getNow() ? "Opened" : "Opens"} ${fdate(window)}, 30 days before expiry` }]),
          ]}
        />
      </SheetSection>

      <SheetSection id={`${id}-subject`} title="Subject">
        <Facts
          facts={[
            { k: "Subject", v: <span className="font-mono">{c.subject}</span> },
            {
              k: "Alternative names",
              v: c.names.length ? (
                <span className="flex flex-wrap gap-1">
                  {c.names.map((n) => (
                    <Badge key={n} variant="outline" className="font-mono font-normal">
                      {n}
                    </Badge>
                  ))}
                </span>
              ) : (
                "None"
              ),
            },
            {
              k: "Profile",
              v: (
                <>
                  {PROFILE_LABEL[c.profile]} <span className="font-mono text-foreground/60">· {usage}</span>
                </>
              ),
            },
          ]}
        />
      </SheetSection>

      <SheetSection id={`${id}-key`} title="Key and signature">
        <Facts
          facts={[
            {
              k: "Key",
              v: (
                <span className="flex flex-col gap-0.5">
                  <Algorithm name={`${c.keyAlgorithm}${c.keyClass === "pqc" ? " · FIPS 204" : ""}`} cls={c.keyClass} />
                  <span className="text-foreground/60">
                    {c.keyOrigin === "request" ? "Generated by the requester; never held by guardian" : "Generated by guardian and delivered once; no copy kept"}
                  </span>
                </span>
              ),
            },
            {
              k: "Signed by",
              v: (
                <>
                  {c.issuer} <span className="font-mono text-foreground/60">· {c.signature}</span>
                </>
              ),
            },
          ]}
        />
      </SheetSection>

      <SheetSection id={`${id}-prints`} title="Fingerprints" meta="SHA-256">
        <Facts
          facts={[
            { k: "Serial", v: <Copyable value={c.serial} label="Copy serial" /> },
            { k: "SHA-256", v: <Copyable value={c.sha256} label="Copy SHA-256 fingerprint" shorten /> },
            {
              k: (
                <span className="inline-flex items-center gap-1">
                  Public key pin
                  <InfoTip label="About the public key pin">
                    SHA-256 of the subject public key info (SPKI), as used for key pinning. Renewing with the same key keeps the pin.
                  </InfoTip>
                </span>
              ),
              v: <Copyable value={c.spkiSha256} label="Copy public key pin" shorten />,
            },
          ]}
        />
      </SheetSection>

      <SheetSection id={`${id}-issued`} title="Issuance">
        <Facts
          facts={[
            {
              k: "Issued",
              v: (
                <>
                  {fdate(c.issuedAt)} by <span className="font-mono">{c.issuedBy}</span>, {c.keyOrigin === "request" ? FROM_REQUEST : GENERATED_KEY}
                  {c.sourceAddr && <span className="font-mono text-foreground/60"> · {c.sourceAddr}</span>}
                </>
              ),
            },
            { k: "CRL distribution point", v: <span className="font-mono">{c.crlUrls[0] ?? "None"}</span> },
            ...(c.replaces ? [{ k: "Renews", v: <span className="font-mono">{c.replaces}</span> }] : []),
            ...(c.replacedBy ? [{ k: "Renewed by", v: <span className="font-mono">{c.replacedBy}</span> }] : []),
          ]}
        />
      </SheetSection>
    </div>
  )
}

/** A revocation check that found nothing against it. */
const good = (status: string) => status === "good" || status === "valid"

function Chain({ c }: { c: ApiCertificateDetail }) {
  const id = React.useId()
  const v = c.verification
  if (!v) return <Note>The chain could not be verified: conflux did not respond.</Note>
  const crl = v.revocation.find((r) => r.subject === c.subject)
  const listed = (subject: string) => v.revocation.find((r) => r.subject === subject)
  const links: ChainLink[] = [...v.chain].reverse().map((l, i, all) => {
    const leaf = i === all.length - 1
    const r = listed(l.subject)
    return {
      key: l.serial,
      role: l.root ? "Root CA" : leaf ? "This certificate" : "Issuing CA",
      name: cnOf(l.subject),
      algorithm: `${l.algorithm} key`,
      cls: isPqcKey(l.algorithm) ? "pqc" : "classical",
      signed: `signed with ${l.signature}${l.root ? " (self-signed)" : ""}`,
      detail: `Expires ${fdate(l.notAfter)}`,
      current: leaf,
      note: l.root ? (
        <>
          <StatusDot tone="muted" className="size-2" />
          Trust anchor
        </>
      ) : r ? (
        <>
          <StatusDot tone={good(r.status) ? "ok" : "bad"} className="size-2" />
          {good(r.status) ? "Not revoked" : r.status.charAt(0).toUpperCase() + r.status.slice(1)}
          {r.crlNumber ? ` · CRL ${r.crlNumber}` : ""}
        </>
      ) : undefined,
    }
  })
  return (
    <div className="flex flex-col gap-7">
      {links.length > 0 && (
        <SheetSection id={`${id}-chain`} title="Chain of trust" meta="Root CA first">
          <TrustChain links={links} label="Chain" />
        </SheetSection>
      )}
      <SheetSection id={`${id}-verified`} title="Verification" meta="Checked by conflux cert when this sheet opened">
        <p className="text-xs/relaxed">
          {v.valid
            ? `Verified at ${ftime(v.at)} UTC${v.name ? ` for ${v.name}` : ""} as ${purposeSaid(v.purpose)}, against CRL ${crl?.crlNumber ?? "—"}: not revoked.`
            : `Verification failed: ${v.problem ?? "no reason given"}.`}
        </p>
        <Facts
          facts={[
            {
              k: "Result",
              v: (
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={v.valid ? "ok" : "bad"} className="size-2" />
                  {v.valid ? "Valid" : "Failed"}
                </span>
              ),
            },
            { k: "Verified at", v: <span className="font-mono tabular-nums">{ftime(v.at)} UTC</span> },
            ...(v.name ? [{ k: "Name", v: <span className="font-mono">{v.name}</span> }] : []),
            { k: "Purpose", v: purposeSaid(v.purpose).replace(/^an? /, "").replace(/^./, (x) => x.toUpperCase()) },
            { k: "Revocation", v: crl?.crlNumber ? <>Not revoked, against CRL <span className="font-mono">{crl.crlNumber}</span></> : "Not checked" },
            {
              k: "Authentication",
              v: (
                <span className="flex flex-col gap-0.5">
                  <ClassMark cls={c.authentication} className="text-xs text-foreground" />
                  <span className="text-foreground/60">
                    {c.authentication === "pqc"
                      ? "ML-DSA from root to leaf. No certificate in this chain can be forged by a quantum computer."
                      : "This chain includes a classical signature, which a quantum computer could forge."}
                  </span>
                </span>
              ),
            },
          ]}
        />
      </SheetSection>
    </div>
  )
}

function Endpoints({ c }: { c: ApiCertificateDetail }) {
  const g = useConsole()
  const id = React.useId()
  return (
    <SheetSection
      id={`${id}-served`}
      title="Served on"
      meta={c.endpoints.length ? `${plural(c.endpoints.length, "endpoint")} · probed every 6 h` : undefined}
    >
      <div className="flex flex-col gap-3">
        {c.endpoints.length === 0 && (
          <Note>
            {c.profile === "client"
              ? "Not served by any probed endpoint. A client certificate is presented by the client, not served."
              : "Not yet served by any probed endpoint."}
          </Note>
        )}
        {c.endpoints.map((e) => (
          <EndpointCard key={e.id} e={e} />
        ))}
        {g.can.pkiManage && (
          <div>
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "watch-endpoint" })}>
              <EyeIcon data-icon="inline-start" />
              Watch endpoint
            </Button>
          </div>
        )}
      </div>
    </SheetSection>
  )
}

/** A status's soft tint as a band: the level's colour behind words in the page's own. */
const BAND: Record<Tone, string> = {
  ok: "bg-sidebar-primary/12",
  warn: "bg-destructive/10 dark:bg-destructive/13",
  bad: "bg-destructive/12 dark:bg-destructive/26",
  muted: "bg-muted",
  default: "bg-foreground/12",
}

function EndpointCard({ e }: { e: ApiEndpoint }) {
  const g = useConsole()
  const probe = useProbeEndpoint()
  const probeInFlightRef = React.useRef(false)
  const r = e.report
  const st = endpointStatus(e)
  return (
    <section aria-label={endpointName(e)} className="border">
      <div className="flex flex-wrap items-center gap-2 border-b py-1.5 pr-1.5 pl-3">
        <span className="font-mono text-sm font-medium">{endpointName(e)}</span>
        <span className="text-xs text-muted-foreground">{e.probedAt ? `Probed ${ago(e.probedAt)}` : "Not probed yet"}</span>
        <Link href={endpointsHref(e)} onClick={() => g.closeCertificate()} className={cn(linkText, "text-xs font-medium")}>
          TLS endpoints
        </Link>
        {g.can.pkiManage && (
          <PendingButton
            size="sm"
            variant="ghost"
            className="ml-auto data-disabled:opacity-50"
            pending={probe.isPending}
            pendingLabel="Probing…"
            focusableWhenDisabled
            onClick={() => {
              if (probe.isPending || probeInFlightRef.current) return
              probeInFlightRef.current = true
              probe.mutate(e.id, {
                onSuccess: (x) => g.flash(`${endpointName(x)} probed: ${PROBE_RESULT[x.outcome ?? "unreachable"]}.`),
                onError: (err) => g.flash(err.message),
                onSettled: () => {
                  probeInFlightRef.current = false
                },
              })
            }}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Probe now
          </PendingButton>
        )}
      </div>
      <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-xs", BAND[st.tone])}>
        <StatusDot tone={st.tone} className="size-2" />
        <b className="font-semibold">{st.word}</b>
        <span className="text-foreground/70">{st.why}</span>
      </div>
      <div className="p-3">
        <Facts
          facts={[
            ...(r?.peer ? [{ k: "Peer", v: <span className="font-mono">{r.peer}</span> }] : []),
            { k: "TLS", v: r?.version ? <span className="font-mono">{`${r.version} · ${r.cipher}`}</span> : "—" },
            { k: "Key exchange", v: r?.group ? <Algorithm name={r.group} cls={r.groupClass} /> : "—" },
            { k: "Signature", v: r?.signature ? <Algorithm name={r.signature} cls={r.signatureClass} /> : "—" },
            ...(r ? [{ k: "Chain", v: r.chainValid ? "Valid" : "Not valid" }] : []),
            { k: "Watched since", v: <>{fdate(e.addedAt)} by <span className="font-mono">{e.addedBy}</span></> },
          ]}
        />
      </div>
    </section>
  )
}

/** A line of the record's mark: a failure Critical, a failed probe High, the rest neutral. */
const eventTone = (e: ApiPkiEvent): Tone => (e.outcome === "failed" ? "bad" : e.action === "probe-failed" ? "warn" : e.action === "probe-held" ? "ok" : "muted")

function History({ c }: { c: ApiCertificateDetail }) {
  const g = useConsole()
  const id = React.useId()
  return (
    <SheetSection
      id={`${id}-history`}
      title="History"
      meta="Newest first"
      action={
        g.can.manage ? (
          <Link href="/manage/activity?record=certificates" onClick={() => g.closeCertificate()} className={cn(linkText, "text-xs font-medium")}>
            All activity
          </Link>
        ) : undefined
      }
    >
      {c.events.length === 0 ? (
        <Note>No events recorded.</Note>
      ) : (
        <ol aria-label="History" className="flex flex-col text-xs">
          {c.events.map((e) => (
            <li key={e.id} className="grid grid-cols-[7rem_0.5rem_minmax(0,1fr)] items-baseline gap-3 border-b py-2.5">
              <span className="font-mono text-muted-foreground tabular-nums">{ftime(e.at)}</span>
              <StatusDot tone={eventTone(e)} className="size-2" />
              <span className="min-w-0 wrap-anywhere">{eventText(e)}</span>
            </li>
          ))}
        </ol>
      )}
    </SheetSection>
  )
}
