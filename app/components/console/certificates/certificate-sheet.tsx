"use client"

import * as React from "react"
import { cn } from "cn"
import { ChevronDownIcon, DownloadIcon, RefreshCwIcon, RotateCwIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import {
  ClassTag,
  CertStatusMark,
  cnOf,
  endpointName,
  eventText,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  PROFILE_KIND,
  PROFILE_LABEL,
  REASON_LABEL,
  requirementText,
} from "@/components/console/certificates/vocabulary"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { FactGrid, Loading, Meter, Note, Segmented, StatusDot, type Fact } from "@/components/console/primitives"
import { certificateFileHref, useCertificate, useProbeEndpoint } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { useIsMobile } from "@/hooks/use-mobile"
import type { ApiCertificateDetail, ApiEndpoint } from "@/lib/guardian/api-types"
import { ago, DAY, daysLeft, fdate, ftime, ms } from "@/lib/guardian/format"
import { toneText } from "@/lib/guardian/tone"

type Tab = "overview" | "chain" | "endpoints" | "history"

/**
 * One certificate: what it certifies and for what, its chain checked now
 * against its authority's lists, where it is served, and its record. 672 wide,
 * from the right; from the bottom on a phone.
 */
export function CertificateSheet() {
  const g = useConsole()
  const open = g.state.certificate
  // Kept while the sheet animates closed, forgotten once it has.
  const [shown, forget] = useLatest(open)
  const q = useCertificate(shown)
  const phone = useIsMobile()
  const body = React.useRef<HTMLDivElement>(null)

  return (
    <Sheet open={open !== null} onOpenChange={(o) => !o && g.closeCertificate()} onOpenChangeComplete={(o) => !o && forget()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className="gap-0 data-[side=bottom]:top-10 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
        initialFocus={body}
      >
        {phone && <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 bg-border" />}
        <div ref={body} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          {q.data ? (
            <CertificateBody key={q.data.serial} c={q.data} />
          ) : (
            <>
              <SheetHeader className="border-b pr-12">
                <SheetTitle className="text-lg font-semibold">Certificate</SheetTitle>
                <SheetDescription>{q.error ? "It could not be read." : "Checking its chain…"}</SheetDescription>
              </SheetHeader>
              <div className="p-4">
                {q.error ? <Note>{q.error.message}</Note> : <Loading label="Checking its chain…" lines={6} />}
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function CertificateBody({ c }: { c: ApiCertificateDetail }) {
  const g = useConsole()
  const [tab, setTab] = React.useState<Tab>("overview")
  const d = daysLeft(c.notAfter)
  const revoked = c.status === "revoked"

  return (
    <>
      <SheetHeader className="gap-2 border-b pr-12">
        <SheetDescription className="text-xs">
          {PROFILE_KIND[c.profile]} · {c.issuer}
        </SheetDescription>
        <SheetTitle className="font-mono text-lg font-semibold wrap-anywhere">{c.commonName}</SheetTitle>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <CertStatusMark c={c} />
          <span className="text-muted-foreground">
            {revoked
              ? `revoked ${fdate(c.revokedAt!)}, ${REASON_LABEL[c.revocationReason ?? ""] ?? c.revocationReason}`
              : d < 0
                ? `expired ${fdate(c.notAfter)}`
                : `expires ${fdate(c.notAfter)}, in ${d} day${d === 1 ? "" : "s"}`}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="font-mono">{c.keyAlgorithm}</span>
            <ClassTag cls={c.keyClass} />
          </span>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <DownloadMenu serial={c.serial} />
          {g.can.commission && !revoked && (
            <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "renew-certificate", serial: c.serial })}>
              <RotateCwIcon data-icon="inline-start" />
              Renew
            </Button>
          )}
          {g.can.realm && !revoked && (
            <Button
              size="sm"
              variant="destructive"
              className="ml-auto"
              onClick={() => g.openModal({ kind: "revoke-certificate", serial: c.serial })}
            >
              Revoke
            </Button>
          )}
        </div>
      </SheetHeader>

      <div className="border-b px-4 py-2">
        <Segmented
          label="Certificate"
          listClassName="max-sm:w-full"
          value={tab}
          onValueChange={setTab}
          items={[
            { value: "overview", label: "Overview" },
            { value: "chain", label: "Chain" },
            { value: "endpoints", label: "Endpoints", count: c.endpoints.length },
            { value: "history", label: "History" },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "overview" && <Overview c={c} />}
        {tab === "chain" && <Chain c={c} />}
        {tab === "endpoints" && <Endpoints c={c} />}
        {tab === "history" && <History c={c} />}
      </div>
    </>
  )
}

function DownloadMenu({ serial }: { serial: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
        <DownloadIcon data-icon="inline-start" />
        Download
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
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

function Copyable({ value, label, shorten = false }: { value: string; label: string; shorten?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <span className="min-w-0 wrap-anywhere">{shorten ? short(value) : value}</span>
      <CopyButton value={value} label={label} />
    </span>
  )
}

function Overview({ c }: { c: ApiCertificateDetail }) {
  const total = Math.max(1, Math.round((ms(c.notAfter) - ms(c.notBefore)) / DAY))
  const left = Math.max(0, daysLeft(c.notAfter))
  const renewFrom = fdate(new Date(ms(c.notAfter) - 30 * DAY).toISOString())
  const usage = [
    ...c.extKeyUsage,
    ...c.keyUsage,
    "not a CA",
  ].join(" · ")

  const facts: (Fact & { wide?: boolean; two?: boolean })[] = [
    { k: "Subject", v: c.subject, two: true },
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
        "none"
      ),
      wide: true,
    },
    {
      k: "Used by",
      v: (
        <span>
          <span className="font-sans">{PROFILE_LABEL[c.profile]}</span>
          <span className="block text-muted-foreground">{usage}</span>
        </span>
      ),
      two: true,
    },
    {
      k: "Key",
      v: (
        <span>
          {c.keyAlgorithm}
          {c.keyClass === "pqc" ? " · FIPS 204" : ""}
          <span className="block font-sans text-muted-foreground">
            {c.keyOrigin === "request" ? "made where it is used; guardian never held it" : "made here, handed over once; guardian keeps no copy"}
          </span>
        </span>
      ),
    },
    { k: "Signed by", v: `${c.issuer} · ${c.signature}`, two: true },
    {
      k: "Validity",
      v: (
        <span className="flex flex-col gap-1.5">
          <span>
            {ftime(c.notBefore)} → {ftime(c.notAfter)} UTC
          </span>
          <Meter value={(left / total) * 100} tone={c.status === "valid" ? "ok" : "warn"} label="Validity remaining" />
          <span className="font-sans text-muted-foreground">
            {total} days, {left} left.{c.status === "revoked" ? "" : ` Renew from ${renewFrom}, 30 days before.`}
          </span>
        </span>
      ),
      wide: true,
    },
    { k: "Serial", v: <Copyable value={c.serial} label="Copy the serial" />, wide: true },
    { k: "SHA-256", v: <Copyable value={c.sha256} label="Copy the SHA-256 fingerprint" shorten />, two: true },
    {
      k: (
        <span className="inline-flex items-center gap-1">
          Public key pin
          <InfoTip label="About the public key pin">SHA-256 of its public key, the form a pin takes. A renewal for the same key keeps it.</InfoTip>
        </span>
      ),
      v: <Copyable value={c.spkiSha256} label="Copy the public key pin" shorten />,
    },
    { k: "Revocation list", v: c.crlUrls[0] ?? "none", wide: true },
    {
      k: "Issued",
      v: (
        <span className="font-sans">
          {fdate(c.issuedAt)} by <span className="font-mono">{c.issuedBy}</span>,{" "}
          {c.keyOrigin === "request" ? "from a signing request" : "with a key made here"}
          {c.sourceAddr && <span className="font-mono text-muted-foreground"> · {c.sourceAddr}</span>}
        </span>
      ),
      wide: true,
    },
  ]
  if (c.replaces) facts.push({ k: "Renews", v: c.replaces, wide: true })
  if (c.replacedBy) facts.push({ k: "Renewed by", v: c.replacedBy, wide: true })

  return <FactGrid facts={facts} className="lg:grid-cols-3" />
}

function Chain({ c }: { c: ApiCertificateDetail }) {
  const v = c.verification
  if (!v) return <Note>The chain could not be checked: this guardian&apos;s conflux did not answer.</Note>
  const links = [...v.chain].reverse()
  const crl = v.revocation.find((r) => r.subject === c.subject)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-2 bg-muted p-3 text-xs/relaxed">
        <ClassTag cls={c.authentication} />
        <span className="text-foreground/60">
          {c.authentication === "pqc"
            ? "ML-DSA from the root to the leaf. Nothing in this chain could be forged by a quantum computer."
            : "A link in this chain is classical: a quantum computer could forge it."}
        </span>
      </div>
      {links.length > 0 && (
        <ol aria-label="Chain" className="flex flex-col">
          {links.map((l, i) => {
            const leaf = i === links.length - 1
            const role = l.root ? "root" : leaf ? "this certificate" : "issuing"
            return (
              <li key={l.serial} className="flex gap-3">
                <span aria-hidden className="flex w-3 flex-col items-center">
                  <span className={cn("mt-1.5 size-2.5 shrink-0", leaf ? "bg-foreground" : "bg-sidebar-primary")} />
                  {!leaf && <span className="w-px flex-1 bg-border" />}
                </span>
                <div className="min-w-0 pb-4 text-xs">
                  <div className="font-mono text-sm font-medium wrap-anywhere">{cnOf(l.subject)}</div>
                  <div className="text-muted-foreground">
                    {role} · expires {fdate(l.notAfter)}
                  </div>
                  <div className="font-mono">
                    {l.algorithm} key, signed {l.signature}
                    {l.root ? " by itself" : ""}
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      <p className={cn("text-xs/relaxed", v.valid ? "text-muted-foreground" : toneText.bad)}>
        {v.valid
          ? `Verified at ${ftime(v.at)}${v.name ? ` for ${v.name}` : ""} as ${v.purpose === "any" ? "a server and a client" : `a ${v.purpose}`}, against CRL ${crl?.crlNumber ?? "—"}: not revoked.`
          : `Does not verify: ${v.problem ?? "no reason given"}.`}
      </p>
    </div>
  )
}

function Endpoints({ c }: { c: ApiCertificateDetail }) {
  const g = useConsole()
  return (
    <div className="flex flex-col gap-3">
      {c.endpoints.length === 0 && (
        <Note>No endpoint this guardian probes serves it{c.profile === "client" ? ": a client certificate is presented, not served" : " yet"}.</Note>
      )}
      {c.endpoints.map((e) => (
        <EndpointCard key={e.id} e={e} />
      ))}
      {g.can.commission && (
        <div>
          <Button size="sm" variant="outline" onClick={() => g.openModal({ kind: "watch-endpoint" })}>
            Watch another endpoint
          </Button>
        </div>
      )}
    </div>
  )
}

function EndpointCard({ e }: { e: ApiEndpoint }) {
  const g = useConsole()
  const probe = useProbeEndpoint()
  const r = e.report
  return (
    <section aria-label={endpointName(e)} className="border">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <span className="font-mono text-sm font-medium">{endpointName(e)}</span>
        <span className="text-xs text-muted-foreground">probed {ago(e.probedAt)} · every 6 hours</span>
        {g.can.commission && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto data-disabled:opacity-50"
            disabled={probe.isPending}
            focusableWhenDisabled
            onClick={() =>
              probe.mutate(e.id, {
                onSuccess: (x) => g.flash(`${endpointName(x)} probed: ${x.outcome ? OUTCOME_LABEL[x.outcome].toLowerCase() : "no answer"}.`),
                onError: (err) => g.flash(err.message),
              })
            }
          >
            {probe.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
            {probe.isPending ? "Probing…" : "Probe now"}
          </Button>
        )}
      </div>
      <FactGrid
        className="p-3 lg:grid-cols-2"
        facts={[
          { k: "TLS", v: r?.version ? `${r.version} · ${r.cipher}` : "—" },
          { k: "Key exchange", v: r?.group ? <span className="inline-flex items-center gap-1.5">{r.group} <ClassTag cls={r.groupClass} /></span> : "—" },
          { k: "Signature", v: r?.signature ? <span className="inline-flex items-center gap-1.5">{r.signature} <ClassTag cls={r.signatureClass} /></span> : "—" },
          {
            k: "Requirement",
            v: (
              <span className={cn("inline-flex items-center gap-1.5 font-sans", e.outcome && toneText[OUTCOME_TONE[e.outcome]])}>
                {e.outcome && <StatusDot tone={OUTCOME_TONE[e.outcome]} />}
                {requirementText(e)}
              </span>
            ),
          },
        ]}
      />
    </section>
  )
}

function History({ c }: { c: ApiCertificateDetail }) {
  if (c.events.length === 0) return <Note>Nothing recorded yet.</Note>
  return (
    <ol aria-label="History" className="flex flex-col divide-y text-xs">
      {c.events.map((e) => (
        <li key={e.id} className="flex gap-3 py-2">
          <span className="w-36 shrink-0 font-mono text-muted-foreground">{ftime(e.at)}</span>
          <span className={cn("min-w-0", e.outcome === "failed" && toneText.bad)}>{eventText(e)}</span>
        </li>
      ))}
    </ol>
  )
}
