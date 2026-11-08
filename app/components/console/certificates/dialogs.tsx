"use client"

import * as React from "react"
import { DownloadIcon, KeyRoundIcon, PlusIcon, XIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import { CRL_DAYS, LEAF_DAYS } from "@/components/console/certificates/authorities-tab"
import {
  CA_KEY_CHOICES,
  endpointName,
  fileBase,
  isPqcKey,
  KEY_CHOICES,
  PROBE_RESULT,
  PROFILE_LABEL,
  REASON_LABEL,
  REASONS,
} from "@/components/console/certificates/vocabulary"
import { ChoiceList } from "@/components/console/choice-list"
import { LabelWithInfo } from "@/components/console/info-tip"
import { Eyebrow, Note, Segmented } from "@/components/console/primitives"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import {
  certificateFileHref,
  useAuthorities,
  useCertificates,
  useCreateAuthority,
  useInspectRequest,
  useIssueCertificate,
  useRenewCertificate,
  useRevokeCertificate,
  useWatchEndpoint,
} from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import { useLatest, useOnce } from "@/hooks/use-latest"
import type {
  ApiAuthority,
  ApiCertificate,
  ApiCertRequest,
  ApiIssued,
  CertProfile,
  KeyAlgorithm,
  RevocationReason,
} from "@/lib/guardian/api-types"
import { DAY, fdate, ftime, getNow, ms } from "@/lib/guardian/format"

const NAME = /^(?:(?:\*\.)?(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?|[0-9.]{7,15}|[0-9A-Fa-f:.]{2,45})$/
const DAYS_CHOICES = [30, 90, 180, 365]

/** How long an authority's issuing CA has left: the most a certificate from it may last. */
const mostDays = (a: ApiAuthority) => Math.floor((ms(a.tiers.at(-1)!.notAfter) - getNow()) / DAY)

const PASSPHRASE_SHORT = "The passphrase must be at least 8 characters."
const PASSPHRASE_DIFFERS = "The passphrases do not match."
const notAName = (n: string) => `${n} is not a valid DNS name or IP address.`
const outlives = (a: ApiAuthority, most: number) => `${a.issuer} expires in ${most} days; a certificate cannot outlive its issuer.`

// --- issuing ----------------------------------------------------------------

const ISSUE_STEPS: Step[] = [
  { id: "request", label: "Request" },
  { id: "names", label: "Names" },
  { id: "validity", label: "Validity" },
  { id: "review", label: "Review" },
]

/** Issues a certificate in four steps, then hands it over, with a key made here once. */
export function IssueCertificateDialog() {
  const once = useOnce<{ kind: "issue-certificate"; authorityId?: string }, ApiIssued>("issue-certificate")
  const authorities = useAuthorities({ enabled: once.mine !== null, poll: false })
  const list = Object.values(authorities.data ?? {})
  return (
    <Dialog {...once.dialog}>
      <DialogContent className={once.done ? "max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl" : stepsDialog}>
        {once.shown &&
          (once.done ? (
            <Issued issued={once.done} title="Certificate issued" />
          ) : list.length ? (
            <IssueForm authorities={list} preferred={once.shown.authorityId} onIssued={once.hold} />
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Issue certificate</DialogTitle>
                <DialogDescription>
                  {authorities.isPending ? "Loading certificate authorities…" : "No certificate authority exists yet."}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
              </DialogFooter>
            </>
          ))}
      </DialogContent>
    </Dialog>
  )
}

function IssueForm({
  authorities,
  preferred,
  onIssued,
}: {
  authorities: ApiAuthority[]
  preferred?: string
  onIssued: (issued: ApiIssued) => void
}) {
  const steps = useSteps(ISSUE_STEPS.length)
  const issue = useIssueCertificate()
  const inspect = useInspectRequest()
  const [error, setError] = React.useState("")

  const [source, setSource] = React.useState<"request" | "make">("request")
  const [request, setRequest] = React.useState("")
  const [requestFile, setRequestFile] = React.useState<string | null>(null)
  const [inspected, setInspected] = React.useState<ApiCertRequest | null>(null)
  const [inspectError, setInspectError] = React.useState("")
  const [algorithm, setAlgorithm] = React.useState<KeyAlgorithm>("ml-dsa-65")
  const [passphrase, setPassphrase] = React.useState("")
  const [again, setAgain] = React.useState("")

  const [cn, setCn] = React.useState("")
  const [names, setNames] = React.useState<string[]>([])
  const [adding, setAdding] = React.useState("")
  const [profile, setProfile] = React.useState<CertProfile>("server")

  const start = authorities.find((a) => a.id === preferred) ?? authorities[0]
  const [authorityId, setAuthorityId] = React.useState(start.id)
  const authority = authorities.find((a) => a.id === authorityId) ?? start
  const [days, setDays] = React.useState(DAYS_CHOICES.includes(start.leafDays) ? start.leafDays : 90)
  const dayChoices = [...new Set([...DAYS_CHOICES, authority.leafDays])].sort((a, b) => a - b)

  async function read(text: string, file: string | null) {
    setRequest(text)
    setRequestFile(file)
    setInspected(null)
    setInspectError("")
    if (!text.trim()) return
    try {
      const r = await inspect.mutateAsync(text)
      setInspected(r)
      if (r.verifies) {
        setCn(r.commonName)
        setNames(r.names)
      }
    } catch (e) {
      setInspectError(e instanceof Error ? e.message : String(e))
    }
  }

  const keyName = source === "make" ? KEY_CHOICES.find((k) => k.value === algorithm)!.label.split(" · ")[0] : inspected?.key.algorithm ?? ""
  const pqcKey = isPqcKey(keyName)

  function check(at: number): string | null {
    if (at === 0) {
      if (source === "request") {
        if (!inspected) return inspectError || "Upload or paste a certificate signing request."
        if (!inspected.verifies) return `The request signature does not verify${inspected.problem ? `: ${inspected.problem}` : ""}.`
      } else {
        if (passphrase.length < 8) return PASSPHRASE_SHORT
        if (passphrase !== again) return PASSPHRASE_DIFFERS
      }
    }
    if (at === 1) {
      if (!cn.trim() || cn.trim().length > 64) return "Enter a common name of up to 64 characters."
      const bad = names.find((n) => !NAME.test(n))
      if (bad) return notAName(bad)
    }
    if (at === 2) {
      const most = mostDays(authority)
      if (days > most) return outlives(authority, most)
    }
    return null
  }

  async function submit() {
    for (const i of [0, 1, 2]) {
      const problem = check(i)
      if (problem) {
        steps.go(i)
        return setError(problem)
      }
    }
    try {
      onIssued(
        await issue.mutateAsync({
          authorityId: authority.id,
          ...(source === "request" ? { request } : { algorithm, passphrase }),
          commonName: cn.trim(),
          names,
          profile,
          days,
        })
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const addName = () => {
    const n = adding.trim().toLowerCase()
    if (!n) return
    if (!NAME.test(n)) return setError(notAName(n))
    setError("")
    if (!names.includes(n)) setNames([...names, n])
    setAdding("")
  }

  return (
    <StepsForm
      title="Issue certificate"
      description="Signed by a certificate authority on this guardian, using conflux cert in FIPS 140-3 mode."
      steps={ISSUE_STEPS}
      flow={steps}
      check={check}
      onSubmit={() => void submit()}
      submitLabel="Issue certificate"
      pendingLabel="Issuing…"
      pending={issue.isPending}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <div className="flex flex-col gap-4">
          <ChoiceList
            name="issue-source"
            legend="Key source"
            value={source}
            onChange={(v) => {
              setSource(v as "request" | "make")
              setError("")
            }}
            choices={[
              { value: "request", title: "Upload a signing request", detail: "Recommended. The private key never leaves the system that generated it." },
              { value: "make", title: "Generate a key pair", detail: "Delivered once in an encrypted PKCS#12 file. No copy is kept." },
            ]}
          />
          {source === "request" ? (
            <Field>
              <FieldLabel htmlFor="issue-request">Signing request</FieldLabel>
              {requestFile ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono">{requestFile}</span>
                  <Button type="button" size="xs" variant="link" className="px-0 dark:text-sidebar-primary" onClick={() => void read("", null)}>
                    Replace
                  </Button>
                </div>
              ) : (
                <>
                  <Input
                    id="issue-request"
                    type="file"
                    accept=".csr,.pem,.req,.txt"
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      if (f) await read(await f.text(), f.name)
                    }}
                  />
                  <Textarea
                    aria-label="Or paste the request"
                    placeholder="Or paste the request: -----BEGIN CERTIFICATE REQUEST-----"
                    className="font-mono text-xs"
                    rows={3}
                    value={request}
                    onChange={(e) => void read(e.target.value, null)}
                  />
                </>
              )}
              {inspect.isPending && <FieldDescription>Verifying…</FieldDescription>}
              {inspected && (
                <FieldDescription className={inspected.verifies ? "" : "text-destructive"}>
                  {inspected.verifies ? "Signature verified." : "Signature does not verify."}{" "}
                  <span className="font-mono">{inspected.subject}</span> · {inspected.key.algorithm} key · {inspected.names.length} name
                  {inspected.names.length === 1 ? "" : "s"}
                </FieldDescription>
              )}
              {inspectError && <FieldError>{inspectError}</FieldError>}
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="issue-alg">Key algorithm</FieldLabel>
                <NativeSelect id="issue-alg" value={algorithm} onChange={(e) => setAlgorithm(e.target.value as KeyAlgorithm)}>
                  {KEY_CHOICES.map((k) => (
                    <NativeSelectOption key={k.value} value={k.value}>
                      {k.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <LabelWithInfo
                  htmlFor="issue-pass"
                  infoLabel="About the passphrase"
                  info="The private key is returned once, in a PKCS#12 file encrypted with this passphrase. Neither is stored."
                >
                  PKCS#12 passphrase
                </LabelWithInfo>
                <Input id="issue-pass" type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
                <FieldDescription>At least 8 characters</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="issue-pass-again">Confirm passphrase</FieldLabel>
                <Input id="issue-pass-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
              </Field>
            </>
          )}
        </div>
      )}

      {steps.at === 1 && (
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="issue-cn">Common name</FieldLabel>
            <Input id="issue-cn" className="font-mono" value={cn} onChange={(e) => setCn(e.target.value)} maxLength={64} autoFocus />
          </Field>
          <Field>
            <LabelWithInfo
              htmlFor="issue-name"
              infoLabel="About subject alternative names"
              info="The names TLS clients verify. With none, a server certificate uses its common name, if that is a DNS name or IP address."
            >
              Subject alternative names
            </LabelWithInfo>
            {names.length > 0 && (
              <ul aria-label="Subject alternative names" className="flex flex-wrap gap-1.5">
                {names.map((n) => (
                  <li key={n}>
                    <Badge variant="outline" className="gap-1 font-mono font-normal">
                      {n}
                      <button type="button" aria-label={`Remove ${n}`} onClick={() => setNames(names.filter((x) => x !== n))}>
                        <XIcon className="size-3" />
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Input
                id="issue-name"
                className="font-mono"
                placeholder="DNS name or IP address"
                value={adding}
                onChange={(e) => setAdding(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return
                  e.preventDefault()
                  addName()
                }}
              />
              <Button type="button" variant="outline" onClick={addName}>
                <PlusIcon data-icon="inline-start" />
                Add
              </Button>
            </div>
            {source === "request" && <FieldDescription>Prefilled from the request. The names here are what is certified.</FieldDescription>}
          </Field>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Profile</span>
            <Segmented
              label="Profile"
              value={profile}
              onValueChange={setProfile}
              items={(["server", "client", "server+client"] as const).map((p) => ({ value: p, label: PROFILE_LABEL[p] }))}
            />
          </div>
        </div>
      )}

      {steps.at === 2 && (
        <div className="flex flex-col gap-4">
          <ChoiceList
            name="issue-authority"
            legend="Certificate authority"
            value={authorityId}
            onChange={(v) => {
              setAuthorityId(v)
              setError("")
            }}
            choices={authorities.map((a) => ({
              value: a.id,
              title: a.issuer,
              detail: `${a.intermediate ? "Root and issuing CA" : "Root CA only"} · ${a.leafDays}-day default validity`,
              aside: a.pqcThroughout ? <Badge variant="secondary">Fully post-quantum</Badge> : undefined,
            }))}
          />
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Valid for</span>
            <Segmented
              label="Valid for"
              value={String(days)}
              onValueChange={(v) => setDays(Number(v))}
              items={dayChoices.map((d) => ({ value: String(d), label: `${d} days` }))}
            />
            <p className="text-xs text-muted-foreground">
              Expires {fdate(new Date(getNow() + days * DAY).toISOString())}. A certificate cannot outlive its issuer.
            </p>
          </div>
        </div>
      )}

      {steps.at === 3 && (
        <StepsReview
          label="What will be issued"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Key source", source === "request" ? (requestFile ?? "Pasted signing request") : "Generated key pair, delivered once", 0],
            ["Key", keyName, 0],
            ["Common name", cn, 1],
            ["Subject alternative names", names.length ? names.join(", ") : "None", 1],
            ["Profile", PROFILE_LABEL[profile], 1],
            ["Certificate authority", authority.issuer, 2],
            ["Valid until", fdate(new Date(getNow() + days * DAY).toISOString()), 2],
            ["Authentication", pqcKey && authority.pqcThroughout ? "Post-quantum" : "Classical", 2],
          ]}
        >
          {!(pqcKey && authority.pqcThroughout) && (
            <Note className="text-xs">
              The chain includes a classical signature, which a quantum computer could forge. Classical certificates remain widely supported.
            </Note>
          )}
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** A certificate just issued: its files, and a key made here once. */
function Issued({ issued, title }: { issued: ApiIssued; title: string }) {
  const g = useConsole()
  const c = issued.certificate
  const base = fileBase(c.commonName)

  function saveKey() {
    const bytes = Uint8Array.from(atob(issued.pkcs12!), (ch) => ch.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/x-pkcs12" }))
    const a = document.createElement("a")
    a.href = url
    a.download = `${base}.p12`
    a.click()
    URL.revokeObjectURL(url)
    g.flash(`${base}.p12 downloaded.`)
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Serial <span className="font-mono">{c.serial}</span>. Recorded in the certificate log.
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-4 flex min-w-0 flex-col gap-4 overflow-y-auto px-4">
        {issued.pkcs12 && (
          <section className="flex flex-col gap-2">
            <Alert className="bg-muted">
              <KeyRoundIcon className="text-destructive" />
              <AlertDescription className="text-foreground">
                <b className="font-semibold">Shown once. Download it now; it cannot be retrieved later.</b> The private key, as a
                PKCS#12 file in a FIPS 140-3 approved profile, encrypted with your passphrase. No copy is kept.
              </AlertDescription>
            </Alert>
            <div>
              <Button type="button" onClick={saveKey}>
                <DownloadIcon data-icon="inline-start" />
                Download {base}.p12
              </Button>
            </div>
          </section>
        )}
        <section className="flex flex-col gap-2">
          <Eyebrow>Certificate</Eyebrow>
          <div className="flex flex-wrap gap-2">
            <a href={certificateFileHref(c.serial, "chain")} download className={buttonVariants({ variant: "outline", size: "sm" })}>
              <DownloadIcon data-icon="inline-start" />
              Certificate and chain (PEM)
            </a>
            <a href={certificateFileHref(c.serial, "pem")} download className={buttonVariants({ variant: "outline", size: "sm" })}>
              <DownloadIcon data-icon="inline-start" />
              Certificate (PEM)
            </a>
          </div>
        </section>
        {issued.watching && (
          <p className="text-xs text-muted-foreground">
            <span className="font-mono">{endpointName(issued.watching)}</span> is now probed for it every 6 hours.
          </p>
        )}
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{issued.pkcs12 ? "Done" : "Close"}</DialogClose>
        <Button
          type="button"
          onClick={() => {
            g.closeModal()
            g.openCertificate(c.serial)
          }}
        >
          Open certificate
        </Button>
      </DialogFooter>
    </>
  )
}

// --- renewing ----------------------------------------------------------------

export function RenewCertificateDialog() {
  const once = useOnce<{ kind: "renew-certificate"; serial: string }, ApiIssued>("renew-certificate")
  const certs = useCertificates({ enabled: once.mine !== null, poll: false })
  const authorities = useAuthorities({ enabled: once.mine !== null, poll: false })
  const c = once.shown ? certs.data?.[once.shown.serial] : undefined
  const a = c ? authorities.data?.[c.authorityId] : undefined
  return (
    <Dialog {...once.dialog}>
      <DialogContent className="max-h-[calc(100dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-lg">
        {c && a && (once.done ? <Issued issued={once.done} title="Certificate renewed" /> : <RenewForm key={c.serial} c={c} a={a} onRenewed={once.hold} />)}
      </DialogContent>
    </Dialog>
  )
}

function RenewForm({ c, a, onRenewed }: { c: ApiCertificate; a: ApiAuthority; onRenewed: (x: ApiIssued) => void }) {
  const renew = useRenewCertificate()
  const [days, setDays] = React.useState(a.leafDays)
  const [passphrase, setPassphrase] = React.useState("")
  const [again, setAgain] = React.useState("")
  const [error, setError] = React.useState("")
  const generated = c.keyOrigin === "generated"
  const dayChoices = [...new Set([...DAYS_CHOICES, a.leafDays])].sort((x, y) => x - y)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (generated && passphrase.length < 8) return setError(PASSPHRASE_SHORT)
    if (generated && passphrase !== again) return setError(PASSPHRASE_DIFFERS)
    if (days > mostDays(a)) return setError(outlives(a, mostDays(a)))
    try {
      onRenewed(await renew.mutateAsync({ serial: c.serial, days, ...(generated ? { passphrase } : {}) }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>
          Renew <span className="font-mono">{c.commonName}</span>?
        </DialogTitle>
        <DialogDescription>
          Issues a new certificate from {a.issuer} with the same {generated ? "" : "key, "}names and profile. The current certificate
          remains valid until it expires or is revoked.
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-4 flex flex-col gap-4 overflow-y-auto px-4">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Valid for</span>
          <Segmented
            label="Valid for"
            value={String(days)}
            onValueChange={(v) => setDays(Number(v))}
            items={dayChoices.map((d) => ({ value: String(d), label: `${d} days` }))}
          />
        </div>
        {generated && (
          <>
            <p className="text-xs text-muted-foreground">
              The current key was generated by guardian, so renewal generates a new key pair, delivered once.
            </p>
            <Field>
              <FieldLabel htmlFor="renew-pass">PKCS#12 passphrase</FieldLabel>
              <Input id="renew-pass" type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoFocus />
            </Field>
            <Field>
              <FieldLabel htmlFor="renew-pass-again">Confirm passphrase</FieldLabel>
              <Input id="renew-pass-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            </Field>
          </>
        )}
        {error && <FieldError>{error}</FieldError>}
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={renew.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {renew.isPending ? "Renewing…" : "Renew certificate"}
        </Button>
      </DialogFooter>
    </form>
  )
}

// --- revoking ----------------------------------------------------------------

/** Revocation is final; typing the name is the confirmation. */
export function RevokeCertificateDialog() {
  const once = useOnce<{ kind: "revoke-certificate"; serial: string }, ApiCertificate>("revoke-certificate")
  const certs = useCertificates({ enabled: once.mine !== null, poll: false })
  const authorities = useAuthorities({ enabled: once.mine !== null, poll: false })
  const c = once.shown ? certs.data?.[once.shown.serial] : undefined
  const a = c ? authorities.data?.[c.authorityId] : undefined
  return (
    <Dialog {...once.dialog}>
      <DialogContent className="sm:max-w-lg">
        {c && a && (once.done ? <Revoked c={once.done} a={a} /> : <RevokeForm key={c.serial} c={c} onRevoked={once.hold} />)}
      </DialogContent>
    </Dialog>
  )
}

function RevokeForm({ c, onRevoked }: { c: ApiCertificate; onRevoked: (x: ApiCertificate) => void }) {
  const revoke = useRevokeCertificate()
  const [reason, setReason] = React.useState<RevocationReason>("superseded")
  const [typed, setTyped] = React.useState("")
  const [error, setError] = React.useState("")
  const matches = typed.trim() === c.commonName

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!matches) return
    try {
      onRevoked(await revoke.mutateAsync({ serial: c.serial, reason }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>
          Revoke <span className="font-mono">{c.commonName}</span>?
        </DialogTitle>
        <DialogDescription>
          The certificate authority publishes an updated revocation list immediately, and clients that check it reject this
          certificate. Revocation cannot be undone.
        </DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor="revoke-reason">Reason</FieldLabel>
        <NativeSelect id="revoke-reason" value={reason} onChange={(e) => setReason(e.target.value as RevocationReason)}>
          {REASONS.map((r) => (
            <NativeSelectOption key={r.value} value={r.value}>
              {r.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="revoke-cert-confirm">
          Type <span className="font-mono">{c.commonName}</span> to confirm
        </FieldLabel>
        <Input id="revoke-cert-confirm" className="font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />
      </Field>
      {c.servedOn.length > 0 && (
        <p className="bg-destructive/10 p-3 text-xs/relaxed">
          Still served on <span className="font-mono">{c.servedOn.map(endpointName).join(", ")}</span>. Deploy a replacement first,
          or clients that check the revocation list will reject that endpoint.
        </p>
      )}
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" variant="destructive" disabled={!matches || revoke.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {revoke.isPending ? "Revoking…" : "Revoke certificate"}
        </Button>
      </DialogFooter>
    </form>
  )
}

function Revoked({ c, a }: { c: ApiCertificate; a: ApiAuthority }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Certificate revoked</DialogTitle>
        <DialogDescription>
          Serial <span className="font-mono">{c.serial}</span>, {REASON_LABEL[c.revocationReason ?? ""] ?? c.revocationReason}. Revocation
          list {a.crl.number} published {ftime(a.crl.publishedAt)} UTC; next update {fdate(a.crl.nextUpdate)}.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
      </DialogFooter>
    </>
  )
}

// --- a new authority -----------------------------------------------------------

const AUTHORITY_STEPS: Step[] = [
  { id: "name", label: "Name" },
  { id: "hierarchy", label: "Hierarchy" },
  { id: "validity", label: "Validity" },
  { id: "review", label: "Review" },
]

export function NewAuthorityDialog() {
  const g = useConsole()
  const mine = g.state.modal?.kind === "new-authority" ? g.state.modal : null
  const [shown, forget] = useLatest(mine)
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className={stepsDialog}>{shown && <NewAuthorityForm />}</DialogContent>
    </Dialog>
  )
}

function NewAuthorityForm() {
  const g = useConsole()
  const steps = useSteps(AUTHORITY_STEPS.length)
  const create = useCreateAuthority()
  const [error, setError] = React.useState("")
  const [name, setName] = React.useState("")
  const [organization, setOrganization] = React.useState("")
  const [purpose, setPurpose] = React.useState("")
  const [tiers, setTiers] = React.useState<"two" | "one">("two")
  const [rootAlg, setRootAlg] = React.useState<KeyAlgorithm>("ml-dsa-87")
  const [issuingAlg, setIssuingAlg] = React.useState<KeyAlgorithm>("ml-dsa-65")
  const [leafDays, setLeafDays] = React.useState(90)
  const [crlDays, setCrlDays] = React.useState(7)
  const label = (alg: KeyAlgorithm) => CA_KEY_CHOICES.find((k) => k.value === alg)!.label.split(" · ")[0]

  const check = (at: number) => {
    if (at === 0) {
      if (!name.trim() || name.trim().length > 48) return "Enter a name of up to 48 characters."
      if (/[/\\]/.test(name) || /[/\\]/.test(organization)) return "Names cannot contain a slash or backslash."
    }
    return null
  }

  async function submit() {
    const problem = check(0)
    if (problem) {
      steps.go(0)
      return setError(problem)
    }
    try {
      const a = await create.mutateAsync({
        name: name.trim(),
        ...(organization.trim() ? { organization: organization.trim() } : {}),
        ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        intermediate: tiers === "two",
        rootAlgorithm: rootAlg,
        ...(tiers === "two" ? { issuingAlgorithm: issuingAlg } : {}),
        leafDays,
        crlDays,
      })
      g.closeModal()
      g.flash(`${a.name} created. ${a.issuer} can now issue certificates.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <StepsForm
      title="New authority"
      description="A certificate authority generated by conflux cert and held by this guardian."
      steps={AUTHORITY_STEPS}
      flow={steps}
      check={check}
      onSubmit={() => void submit()}
      submitLabel="Create authority"
      pendingLabel="Creating…"
      pending={create.isPending}
      error={error}
      setError={setError}
    >
      {steps.at === 0 && (
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="ca-name">Name</FieldLabel>
            <Input id="ca-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={48} autoFocus />
            <FieldDescription>Root CA name: {name.trim() || "NAME"} Root CA</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ca-org">Organisation</FieldLabel>
            <Input id="ca-org" value={organization} onChange={(e) => setOrganization(e.target.value)} maxLength={64} />
            <FieldDescription>Optional</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ca-purpose">Purpose</FieldLabel>
            <Input id="ca-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={120} />
            <FieldDescription>Optional. Displayed only; not included in certificates</FieldDescription>
          </Field>
        </div>
      )}
      {steps.at === 1 && (
        <div className="flex flex-col gap-4">
          <ChoiceList
            name="ca-tiers"
            legend="Hierarchy"
            value={tiers}
            onChange={(v) => setTiers(v as "two" | "one")}
            choices={[
              { value: "two", title: "Root CA and issuing CA", detail: "Recommended. The root CA signs only the issuing CA and its own CRL." },
              { value: "one", title: "Root CA only", detail: "The root CA signs certificates directly." },
            ]}
          />
          <Field>
            <FieldLabel htmlFor="ca-root-alg">Root CA key</FieldLabel>
            <NativeSelect id="ca-root-alg" value={rootAlg} onChange={(e) => setRootAlg(e.target.value as KeyAlgorithm)}>
              {CA_KEY_CHOICES.map((k) => (
                <NativeSelectOption key={k.value} value={k.value}>
                  {k.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {tiers === "two" && (
            <Field>
              <FieldLabel htmlFor="ca-issuing-alg">Issuing CA key</FieldLabel>
              <NativeSelect id="ca-issuing-alg" value={issuingAlg} onChange={(e) => setIssuingAlg(e.target.value as KeyAlgorithm)}>
                {CA_KEY_CHOICES.map((k) => (
                  <NativeSelectOption key={k.value} value={k.value}>
                    {k.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
        </div>
      )}
      {steps.at === 2 && (
        <div className="flex flex-col gap-4">
          <Field>
            <LabelWithInfo
              htmlFor="ca-leaf"
              infoLabel="About default certificate validity"
              info="Applies when no validity period is chosen at issue."
            >
              Default certificate validity
            </LabelWithInfo>
            <NativeSelect id="ca-leaf" value={leafDays} onChange={(e) => setLeafDays(Number(e.target.value))}>
              {LEAF_DAYS.map((d) => (
                <NativeSelectOption key={d} value={d}>
                  {d} days
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <LabelWithInfo
              htmlFor="ca-crl"
              infoLabel="About CRL validity"
              info="CRLs are reissued daily. A longer validity lets clients keep checking revocation while guardian is unavailable."
            >
              CRL validity
            </LabelWithInfo>
            <NativeSelect id="ca-crl" value={crlDays} onChange={(e) => setCrlDays(Number(e.target.value))}>
              {CRL_DAYS.map((d) => (
                <NativeSelectOption key={d} value={d}>
                  {d} day{d === 1 ? "" : "s"}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {steps.at === 3 && (
        <StepsReview
          label="What will be created"
          onEdit={(i) => {
            setError("")
            steps.go(i)
          }}
          rows={[
            ["Name", name.trim(), 0],
            ["Organisation", organization.trim() || "None", 0],
            ["Hierarchy", tiers === "two" ? `${name.trim()} Root CA, then ${name.trim()} Issuing CA` : `${name.trim()} Root CA only`, 1],
            ["Keys", tiers === "two" ? `${label(rootAlg)}, then ${label(issuingAlg)}` : label(rootAlg), 1],
            ["Default certificate validity", `${leafDays} days`, 2],
            ["CRL validity", `${crlDays} day${crlDays === 1 ? "" : "s"}`, 2],
          ]}
        >
          <Note className="text-xs">
            Keys are generated by conflux cert and sealed in guardian&apos;s database. The root CA is valid for 10 years
            {tiers === "two" ? ", the issuing CA for 5" : ""}.
          </Note>
        </StepsReview>
      )}
    </StepsForm>
  )
}

// --- watching an endpoint ---------------------------------------------------------

export function WatchEndpointDialog() {
  const g = useConsole()
  const mine = g.state.modal?.kind === "watch-endpoint" ? g.state.modal : null
  const [shown, forget] = useLatest(mine)
  return (
    <Dialog open={mine !== null} onOpenChange={(o) => !o && g.closeModal()} onOpenChangeComplete={(o) => !o && forget()}>
      <DialogContent className="sm:max-w-md">{shown && <WatchForm />}</DialogContent>
    </Dialog>
  )
}

function WatchForm() {
  const g = useConsole()
  const watch = useWatchEndpoint()
  const [host, setHost] = React.useState("")
  const [port, setPort] = React.useState("443")
  const [serverName, setServerName] = React.useState("")
  const [error, setError] = React.useState("")

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const h = host.trim()
    const p = Number(port)
    if (!h || h.includes("/")) return setError("Enter a host name or IP address, not a URL.")
    if (!Number.isInteger(p) || p < 1 || p > 65535) return setError("Enter a port from 1 to 65535.")
    try {
      const asked = g.state.modal
      const x = await watch.mutateAsync({ host: h, port: p, ...(serverName.trim() ? { serverName: serverName.trim() } : {}) })
      g.closeModalIf(asked)
      g.flash(x.outcome ? `${endpointName(x)} probed: ${PROBE_RESULT[x.outcome]}.` : `${endpointName(x)} watched. Not probed yet.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Watch endpoint</DialogTitle>
        <DialogDescription>Probed from this guardian now, then every 6 hours.</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor="watch-host">Host</FieldLabel>
        <Input id="watch-host" className="font-mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="nexus.office.example.gov" autoFocus />
      </Field>
      <Field>
        <FieldLabel htmlFor="watch-port">Port</FieldLabel>
        <Input id="watch-port" className="font-mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
      </Field>
      <Field>
        <LabelWithInfo
          htmlFor="watch-sni"
          infoLabel="About the server name"
          info="The SNI name to send and verify when it differs from the host, for example when connecting by IP address."
        >
          Server name
        </LabelWithInfo>
        <Input id="watch-sni" className="font-mono" value={serverName} onChange={(e) => setServerName(e.target.value)} />
        <FieldDescription>Optional</FieldDescription>
      </Field>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={watch.isPending} focusableWhenDisabled className="data-disabled:opacity-50">
          {watch.isPending ? "Probing…" : "Watch and probe"}
        </Button>
      </DialogFooter>
    </form>
  )
}

