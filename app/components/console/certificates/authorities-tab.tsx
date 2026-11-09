"use client"

import * as React from "react"
import { AnimatePresence } from "motion/react"
import { ChevronDownIcon, DownloadIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { ClassMark } from "@/components/console/class-mark"
import { cnOf } from "@/components/console/certificates/vocabulary"
import { CopyButton } from "@/components/console/copy-button"
import { EditButton, EditForm, InlineEdit, useEditing } from "@/components/console/inline-edit"
import { Eyebrow, Note, softBadge } from "@/components/console/primitives"
import { authorityFileHref, usePublishCrl, useUpdateAuthority } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuthority } from "@/lib/guardian/api-types"
import { daysLeft, fdate, ftime } from "@/lib/guardian/format"

export const LEAF_DAYS = [30, 90, 180, 365] as const
export const CRL_DAYS = [1, 3, 7, 14] as const

/** Every authority this guardian keeps, a card each. */
export function AuthorityCards({ authorities }: { authorities: ApiAuthority[] }) {
  return (
    <div className="flex flex-col gap-4">
      {authorities.map((a) => (
        <AuthorityCard key={a.id} a={a} />
      ))}
      <Note>
        CA private keys are sealed in guardian&apos;s database, like a realm&apos;s root key, and are never exported. Keys are
        generated, and certificates signed and verified, by conflux cert in FIPS 140-3 mode.
      </Note>
    </div>
  )
}

function AuthorityCard({ a }: { a: ApiAuthority }) {
  const g = useConsole()
  const update = useUpdateAuthority()
  const publish = usePublishCrl()
  const made = `${a.intermediate ? "Root CA and issuing CA" : "Root CA only, signing certificates directly"} · created ${fdate(a.createdAt)} by ${a.createdBy}`
  const next = daysLeft(a.crl.nextUpdate)

  return (
    <Card role="region" aria-label={a.name} className="gap-0 py-0">
      {/* The name and its lines keep a width of their own: on a phone the buttons wrap beneath rather than crush them. */}
      <div className="flex flex-wrap items-start gap-3 border-b px-4 py-3">
        <div className="min-w-56 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{a.name}</h2>
            {a.pqcThroughout && (
              <Badge variant="secondary" className={softBadge}>
                Fully post-quantum
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{made}</p>
          {(a.purpose || g.can.realm) && (
          <InlineEdit
            label="purpose"
            value={a.purpose ?? ""}
            canEdit={g.can.realm}
            maxLength={120}
            onSave={(purpose) => update.mutateAsync({ id: a.id, purpose: purpose.trim() || null })}
            className="mt-1 text-xs"
          >
            <span className={a.purpose ? "" : "text-muted-foreground"}>{a.purpose ?? "No purpose set"}</span>
          </InlineEdit>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
              <DownloadIcon data-icon="inline-start" />
              Download
              <ChevronDownIcon data-icon="inline-end" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem render={<a href={authorityFileHref(a.id, "chain")} download />}>CA chain PEM</DropdownMenuItem>
              <DropdownMenuItem render={<a href={authorityFileHref(a.id, "root")} download />}>Root CA PEM</DropdownMenuItem>
              <DropdownMenuItem render={<a href={authorityFileHref(a.id, "crl")} download />}>Revocation list</DropdownMenuItem>
              {a.intermediate && (
                <DropdownMenuItem render={<a href={authorityFileHref(a.id, "root-crl")} download />}>
                  Root CA revocation list
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {g.can.realm && (
            <Button
              size="sm"
              variant="outline"
              disabled={publish.isPending}
              className="data-disabled:opacity-50"
              onClick={() =>
                publish.mutate(a.id, {
                  onSuccess: (x) => g.flash(`${x.name}: revocation list ${x.crl.number} published.`),
                  onError: (e) => g.flash(e.message),
                })
              }
            >
              {publish.isPending && <Spinner data-icon="inline-start" />}
              {publish.isPending ? "Publishing…" : "Publish revocation list"}
            </Button>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-2 border-b sm:grid-cols-4">
        {(
          [
            ["Issued", a.counts.issued],
            ["Valid", a.counts.valid],
            ["Revoked", a.counts.revoked],
            ["Expired", a.counts.expired],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="px-4 py-3 not-last:border-r max-sm:nth-2:border-r-0">
            <dt className="text-xs text-muted-foreground">{k}</dt>
            <dd className="font-mono text-xl font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-6 p-4 lg:grid-cols-2">
        <section className="flex flex-col gap-3">
          <Eyebrow>Hierarchy</Eyebrow>
          <ol className="flex flex-col gap-3">
            {a.tiers.map((t) => (
              <li key={t.serial} className="flex flex-wrap items-start gap-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-sm font-medium">{cnOf(t.subject)}</div>
                  <div className="text-muted-foreground">Expires {fdate(t.notAfter)}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono">{t.algorithm}</span>
                    <ClassMark cls={t.keyClass} />
                    <span className="text-muted-foreground">
                      · path length {t.pathLen ?? 0} ·{" "}
                      {t.role === "root" && a.intermediate ? "signs the issuing CA and its own CRL" : "signs end-entity certificates"}
                    </span>
                  </div>
                </div>
                <Badge variant="outline" className="font-normal">
                  Key sealed
                </Badge>
              </li>
            ))}
          </ol>
        </section>

        <section className="flex flex-col gap-3">
          <Eyebrow>Revocation list</Eyebrow>
          <dl className="flex flex-col gap-2 text-xs">
            <Row k="CRL number">
              <span className="font-mono">{a.crl.number}</span>{" "}
              <span className="text-muted-foreground">· {a.crl.revoked} revoked</span>
            </Row>
            <Row k="Published">
              <span className="font-mono">{ftime(a.crl.publishedAt)} UTC</span>
            </Row>
            <Row k="Next update">
              <span className="font-mono">{ftime(a.crl.nextUpdate)}</span>{" "}
              <span className="text-muted-foreground">
                · in {next} day{next === 1 ? "" : "s"} · reissued daily
              </span>
            </Row>
            <Row k="Distribution point">
              <span className="inline-flex max-w-full items-center gap-1 font-mono">
                <span className="min-w-0 wrap-anywhere">{a.crl.url}</span>
                <CopyButton value={a.crl.url} label="Copy CRL URL" />
              </span>
            </Row>
            <Row k="Validity">
              <Lifetimes a={a} />
            </Row>
          </dl>
        </section>
      </div>
    </Card>
  )
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2.5">
      <dt className="w-32 shrink-0 text-muted-foreground">{k}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  )
}

/** What it issues for by default, and how long each list lasts: an admin's, edited together. */
function Lifetimes({ a }: { a: ApiAuthority }) {
  const g = useConsole()
  const update = useUpdateAuthority()
  const { editing, pencil, open, close } = useEditing()
  const [leaf, setLeaf] = React.useState(a.leafDays)
  const [crl, setCrl] = React.useState(a.crlDays)
  const [error, setError] = React.useState("")
  const leafChoices = [...new Set([...LEAF_DAYS, a.leafDays])].sort((x, y) => x - y)
  const crlChoices = [...new Set([...CRL_DAYS, a.crlDays])].sort((x, y) => x - y)

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm
          key="edit"
          label="validity"
          pending={update.isPending}
          error={error}
          onCancel={close}
          onSubmit={async () => {
            try {
              await update.mutateAsync({ id: a.id, leafDays: leaf, crlDays: crl })
              close()
              g.flash(`${a.name}: certificates valid ${leaf} days by default, CRLs ${crl} day${crl === 1 ? "" : "s"}.`)
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
            }
          }}
        >
          <div className="flex flex-wrap gap-2">
            <label className="flex items-center gap-1.5">
              Certificates
              <NativeSelect size="sm" value={leaf} onChange={(e) => setLeaf(Number(e.target.value))}>
                {leafChoices.map((d) => (
                  <NativeSelectOption key={d} value={d}>
                    {d} days
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label className="flex items-center gap-1.5">
              CRLs
              <NativeSelect size="sm" value={crl} onChange={(e) => setCrl(Number(e.target.value))}>
                {crlChoices.map((d) => (
                  <NativeSelectOption key={d} value={d}>
                    {d} day{d === 1 ? "" : "s"}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          </div>
        </EditForm>
      ) : (
        <span key="view" className="inline-flex items-center gap-1">
          Certificates {a.leafDays} days by default · CRLs {a.crlDays} day{a.crlDays === 1 ? "" : "s"}
          {g.can.realm && (
            <EditButton
              ref={pencil}
              label="validity"
              onClick={() => {
                setLeaf(a.leafDays)
                setCrl(a.crlDays)
                setError("")
                open()
              }}
            />
          )}
        </span>
      )}
    </AnimatePresence>
  )
}
