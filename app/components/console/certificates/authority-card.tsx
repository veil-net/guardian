"use client"

import * as React from "react"
import Link from "next/link"
import { AnimatePresence } from "motion/react"
import { ChevronDownIcon, DownloadIcon, LockKeyholeIcon, UploadIcon } from "lucide-react"
import { cn } from "cn"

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
import { certificatesHref } from "@/components/console/certificates/certificates-tab"
import { cnOf } from "@/components/console/certificates/vocabulary"
import { CopyButton } from "@/components/console/copy-button"
import { TileCounts } from "@/components/console/figure-tiles"
import { EditButton, EditForm, InlineEdit, useEditing } from "@/components/console/inline-edit"
import { FactList, linkText, MixBar, StatusDot } from "@/components/console/primitives"
import { TrustChain, type ChainLink } from "@/components/console/trust-chain"
import { authorityFileHref, usePublishCrl, useUpdateAuthority } from "@/hooks/use-certificates"
import { useConsole } from "@/hooks/use-console"
import type { ApiAuthority } from "@/lib/guardian/api-types"
import { daysLeft, fday, fdate, ftime, plural } from "@/lib/guardian/format"

export const LEAF_DAYS = [30, 90, 180, 365] as const
export const CRL_DAYS = [1, 3, 7, 14] as const

/** Every authority this guardian keeps, a card each, the oldest first. */
export function AuthorityCards({ authorities }: { authorities: ApiAuthority[] }) {
  return (
    <div className="flex flex-col gap-4">
      {authorities.map((a) => (
        <AuthorityCard key={a.id} a={a} />
      ))}
    </div>
  )
}

/**
 * One certificate authority as a card: its name and whether it is
 * post-quantum from root to leaf, how it was made, its files; what it is for
 * and its default lifetimes, each edited in place by whoever may run it; its hierarchy
 * as a chain of trust, every key sealed here, down to the certificates it
 * issued; and its revocation list, its number and next update as figures, with
 * Publish revocation list for an admin, or for the manager who made it.
 */
export function AuthorityCard({ a }: { a: ApiAuthority }) {
  const g = useConsole()
  const update = useUpdateAuthority()
  const id = React.useId()
  const made = `${a.intermediate ? "Root CA and issuing CA" : "Root CA only, signing certificates directly"} · created ${fdate(a.createdAt)} by ${a.createdBy}`
  const links: ChainLink[] = a.tiers.map((t) => ({
    key: t.serial,
    role: t.role === "root" ? "Root CA" : "Issuing CA",
    name: cnOf(t.subject),
    algorithm: t.algorithm,
    cls: t.keyClass,
    signed: `path length ${t.pathLen ?? 0} · ${t.role === "root" ? "self-signed" : `signed with ${a.tiers[0].algorithm}`}`,
    detail: `${t.role === "root" && a.intermediate ? "Signs the issuing CA and its own CRL" : "Signs end-entity certificates"} · expires ${fdate(t.notAfter)}`,
    note: (
      <>
        <LockKeyholeIcon aria-hidden className="size-3.5" />
        Key sealed
      </>
    ),
  }))
  const c = a.counts

  return (
    <Card role="region" aria-label={a.name} className="gap-0 py-0">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b px-4 py-3">
        <div className="flex min-w-0 grow basis-90 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-sm font-semibold">{a.name}</h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-foreground/60">
              <StatusDot tone={a.pqcThroughout ? "ok" : "warn"} className="size-2" />
              {a.pqcThroughout ? "Post-quantum from root to leaf" : "A classical key in the chain"}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{made}</p>
        </div>
        <AuthorityFiles a={a} />
      </div>

      <dl className="grid border-b lg:grid-cols-2">
        <div className="flex min-h-11 items-center gap-3 border-b px-4 py-1.5 lg:border-r lg:border-b-0">
          <dt className="w-28 shrink-0 text-xs text-muted-foreground">Purpose</dt>
          <dd className="min-w-0 flex-1 text-sm">
            <InlineEdit
              label="purpose"
              value={a.purpose ?? ""}
              canEdit={g.can.pkiManage}
              maxLength={120}
              onSave={(purpose) => update.mutateAsync({ id: a.id, purpose: purpose.trim() || null })}
            >
              <span className={a.purpose ? "" : "text-muted-foreground"}>{a.purpose ?? "No purpose set"}</span>
            </InlineEdit>
          </dd>
        </div>
        <div className="flex min-h-11 items-center gap-3 px-4 py-1.5">
          <dt className="w-28 shrink-0 text-xs text-muted-foreground">Default validity</dt>
          <dd className="min-w-0 flex-1 text-sm">
            <Lifetimes a={a} />
          </dd>
        </div>
      </dl>

      <div className="grid lg:grid-cols-2">
        <section aria-labelledby={`${id}-tiers`} className="flex flex-col gap-3 border-b p-4 lg:border-r lg:border-b-0">
          <h3 id={`${id}-tiers`} className="text-xs font-semibold">
            Hierarchy
          </h3>
          <TrustChain
            links={links}
            label={`${a.name} hierarchy`}
            end={
              <div className="flex flex-col gap-2 bg-muted px-3 py-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-medium text-foreground/60">Certificates issued</span>
                  <Link href={certificatesHref({ authority: a.id })} className={cn(linkText, "ml-auto text-xs font-medium")}>
                    View certificates
                  </Link>
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-xl font-semibold tabular-nums">{c.issued}</span>
                  <span className="text-xs text-foreground/60">issued · {c.valid} valid</span>
                </div>
                <MixBar
                  label={`${c.valid} valid, ${c.expired} expired, ${c.revoked} revoked`}
                  parts={[
                    { key: "valid", value: c.valid, tone: "ok" },
                    { key: "expired", value: c.expired, tone: "bad" },
                    { key: "revoked", value: c.revoked, tone: "muted" },
                  ]}
                />
                <TileCounts
                  className="[&_span]:text-foreground/60"
                  counts={[
                    { key: "valid", tone: "ok", n: c.valid, word: "valid" },
                    { key: "expired", tone: "bad", n: c.expired, word: "expired" },
                    { key: "revoked", tone: "muted", n: c.revoked, word: "revoked" },
                  ]}
                />
              </div>
            }
          />
        </section>
        <RevocationList a={a} />
      </div>
    </Card>
  )
}

/** The authority's files, a link each: its chain, its root, its lists. */
function AuthorityFiles({ a }: { a: ApiAuthority }) {
  return (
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
          <DropdownMenuItem render={<a href={authorityFileHref(a.id, "root-crl")} download />}>Root CA revocation list</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Its revocation list: the number and next update as figures, when it was published, where it is served, and Publish for an admin. */
function RevocationList({ a }: { a: ApiAuthority }) {
  const g = useConsole()
  const publish = usePublishCrl()
  const id = React.useId()
  const next = daysLeft(a.crl.nextUpdate)
  return (
    <section aria-labelledby={`${id}-crl`} className="flex flex-col gap-3.5 p-4">
      <div className="flex min-h-7 items-center gap-2">
        <h3 id={`${id}-crl`} className="text-xs font-semibold">
          Revocation list
        </h3>
        {g.can.pkiManage && (
          <Button
            size="sm"
            variant="outline"
            disabled={publish.isPending}
            focusableWhenDisabled
            className="ml-auto data-disabled:opacity-50"
            onClick={() =>
              publish.mutate(a.id, {
                onSuccess: (x) => g.flash(`${x.name}: revocation list ${x.crl.number} published.`),
                onError: (e) => g.flash(e.message),
              })
            }
          >
            {publish.isPending ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
            {publish.isPending ? "Publishing…" : "Publish revocation list"}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 border">
        <div className="flex flex-col gap-0.5 border-r px-3 py-2.5">
          <span className="text-xs text-muted-foreground">CRL number</span>
          <span className="flex items-baseline gap-2">
            <span className="font-mono text-xl font-semibold tabular-nums">{a.crl.number}</span>
            <span className="text-xs text-foreground/60">{a.crl.revoked} revoked</span>
          </span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-xs text-muted-foreground">Next update</span>
          <span className="flex items-baseline gap-2">
            <span className="text-xl font-semibold tabular-nums">{fday(a.crl.nextUpdate)}</span>
            <span className="text-xs text-foreground/60">{next < 1 ? "today" : `in ${plural(next, "day")}`}</span>
          </span>
        </div>
      </div>
      <FactList
        sans
        wrap
        keyClassName="w-32"
        className="gap-2.5 [&_dd]:text-xs"
        facts={[
          { k: "Published", v: <span className="font-mono tabular-nums">{ftime(a.crl.publishedAt)} UTC</span> },
          {
            k: "Next update",
            v: (
              <>
                <span className="font-mono tabular-nums">{ftime(a.crl.nextUpdate)} UTC</span>
                <span className="text-foreground/60"> · reissued daily</span>
              </>
            ),
          },
          {
            k: "Distribution point",
            v: (
              <span className="flex min-w-0 items-start gap-1">
                <span className="min-w-0 font-mono wrap-anywhere">{a.crl.url}</span>
                <CopyButton value={a.crl.url} label={`Copy CRL URL of ${a.name}`} className="-mt-1" />
              </span>
            ),
          },
        ]}
      />
    </section>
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
              g.flash(`${a.name}: certificates valid ${leaf} days by default, revocation lists ${plural(crl, "day")}.`)
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
            }
          }}
        >
          <div className="flex flex-wrap gap-2 text-xs">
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
              Revocation lists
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
          <span className="tabular-nums">
            Certificates {a.leafDays} days · revocation lists {plural(a.crlDays, "day")}
          </span>
          {g.can.pkiManage && (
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
