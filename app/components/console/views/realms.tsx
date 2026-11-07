"use client"

import { PlusIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { RequireCredential } from "@/components/console/first-run"
import { InfoTip } from "@/components/console/info-tip"
import { stagger, staggerItem } from "@/components/console/motion"
import { Eyebrow, FigureStrip, LiftLink, Meter, Note, Page, PageHeader, softBadge, StatusDot } from "@/components/console/primitives"
import { plural } from "@/components/console/protect/vocabulary"
import { fdate, tierLabel } from "@/lib/guardian/format"
import { useConsole, type RealmView } from "@/hooks/use-console"
import { toneText } from "@/lib/guardian/tone"

export function RealmsView() {
  return (
    <RequireCredential>
      <Realms />
    </RequireCredential>
  )
}

function Realms() {
  const g = useConsole()
  const root = g.realms.find((r) => r.depth === 0)
  const subs = g.realms.filter((r) => r.depth > 0).map(g.realmView)
  const levelsUsed = Math.max(0, ...g.realms.map((r) => r.depth))
  const noDelegation = g.pathLen === 0

  return (
    <Page>
      <PageHeader
        title="Realms"
        description="A root key and the credentials it signs."
        info={{
          label: "About realms",
          text: "Overlay realms, not the Keycloak realm people sign in to. Every sub-realm is delegated from the guardian realm, and its nodes exchange data only with each other.",
        }}
      >
        {g.can.realm &&
          (noDelegation ? (
            // A disabled button takes no pointer events, so the reason is its wrapper's tooltip.
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                <Button disabled>
                  <PlusIcon data-icon="inline-start" />
                  New sub-realm
                </Button>
              </TooltipTrigger>
              <TooltipContent>This tier cannot delegate: its pathLen is 0.</TooltipContent>
            </Tooltip>
          ) : (
            <Button onClick={() => g.openModal({ kind: "new-realm" })}>
              <PlusIcon data-icon="inline-start" />
              New sub-realm
            </Button>
          ))}
      </PageHeader>

      <FigureStrip
        label="Delegation"
        className="lg:grid-cols-5"
        figures={[
          {
            key: "realms",
            label: "Realms",
            value: g.realms.length,
            note: g.pathLen || subs.length ? `1 guardian · ${plural(subs.length, "sub-realm")}` : "guardian realm only",
          },
          {
            key: "machines",
            label: "Machines",
            value: g.active.length,
            note: `active in ${plural(g.realms.length, "realm")}`,
            href: "/protect/machines",
          },
          { key: "tier", label: "Tier", value: tierLabel(g.deployment.tier), note: "display only — not enforced" },
          { key: "pathlen", label: "pathLen", value: g.pathLen, note: "read from the verified chain" },
          {
            key: "levels",
            label: "Levels left",
            value: Math.max(0, g.pathLen - levelsUsed),
            note: noDelegation
              ? subs.length > 0
                ? "no new sub-realms"
                : "no sub-realms at all"
              : levelsUsed >= g.pathLen
                ? "more sub-realms, but none beneath them"
                : "sub-realms may have sub-realms",
          },
        ]}
      />

      {/* After a downgrade the sub-realms are still here, and nothing renews them:
          they run cut at their dates (conflux-node.credential.ts, the run cut). */}
      {noDelegation && subs.length > 0 && (
        <Note className="flex items-center gap-2 text-sm/relaxed text-foreground">
          <b className="font-semibold">
            {subs.length === 1 ? "This sub-realm" : `These ${subs.length} sub-realms`} can no longer be renewed.
          </b>
          <InfoTip label="What happens when they lapse">
            This guardian&apos;s delegation now carries pathLen 0, so it cannot re-sign them. Each keeps its delegation
            until the date on its card; past it, the sub-realm is cut from the guardian realm and its nodes go on
            working with each other. A credential that buys a level of delegation again renews them.
          </InfoTip>
        </Note>
      )}

      {noDelegation && subs.length === 0 && (
        <Note className="flex items-center gap-2 text-sm/relaxed text-foreground">
          <b className="font-semibold">Sub-realms are not available on {tierLabel(g.deployment.tier)}.</b>
          <InfoTip label="Why there are no sub-realms">
            The chain this guardian was given has a pathLen of 0, so every node lives in the guardian realm and can
            exchange data with every other. Separating machines is what a level of delegation buys.
          </InfoTip>
        </Note>
      )}

      <div className="flex flex-col">
        {root && <GuardianRealmCard r={g.realmView(root)} />}
        {subs.length > 0 && (
          <>
            <div aria-hidden className="ml-8 h-5 border-l border-dashed border-ring" />
            <motion.ul {...stagger} className="grid gap-4 border-t border-dashed border-ring pt-5 sm:grid-cols-2 xl:grid-cols-3">
              {subs.map((r) => (
                <motion.li key={r.id} {...staggerItem} className="group/sub relative">
                  {/* The drop from the tree line, drawn over the first row only. */}
                  <span
                    aria-hidden
                    className="absolute -top-5 left-8 hidden h-5 w-px bg-ring group-first/sub:block sm:group-nth-2/sub:block xl:group-nth-3/sub:block"
                  />
                  <SubRealmCard r={r} />
                </motion.li>
              ))}
            </motion.ul>
          </>
        )}
      </div>

      {g.archived.length > 0 && (
        <div className="flex flex-col gap-2">
          <Eyebrow>Archived</Eyebrow>
          <ul className="flex flex-wrap gap-2">
            {g.archived.map((r) => (
              <li
                key={`${r.id}:${r.archivedAt}`}
                className="inline-flex h-7 items-center gap-2 border border-dashed px-2.5 text-sm text-muted-foreground"
              >
                {r.name}
                <span className="font-mono text-xs">
                  {r.cidr} · archived {r.archivedAt ? fdate(r.archivedAt) : "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Page>
  )
}

const cardLink = "group/card-link block outline-none"
const cardHover =
  "cursor-pointer transition-shadow group-hover/card-link:shadow-md group-hover/card-link:ring-primary/40 group-focus-visible/card-link:ring-2 group-focus-visible/card-link:ring-ring dark:group-hover/card-link:ring-sidebar-primary/40"

/** How many of a realm's active machines are heard from now, as a dot and words. */
function Connected({ r }: { r: RealmView }) {
  const g = useConsole()
  const active = g.active.filter((n) => n.realm === r.id)
  const heard = active.filter((n) => !g.telemetryOf(n).silent).length
  const tone = !active.length ? "muted" : heard === active.length ? "ok" : heard ? "warn" : "muted"
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <StatusDot tone={tone} className="size-2" />
      {active.length ? `${heard} of ${active.length} connected` : "nothing commissioned"}
    </span>
  )
}

function GuardianRealmCard({ r }: { r: RealmView }) {
  return (
    <LiftLink href={`/protect/realms/${encodeURIComponent(r.id)}`} className={cardLink}>
      <Card className={cn("grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-t-3 border-t-sidebar-primary p-4", cardHover)}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{r.title}</h2>
            <Badge variant="secondary" className={softBadge}>
              root key held here
            </Badge>
            <span className="font-mono text-xs text-muted-foreground">{r.cidr}</span>
          </div>
          <p className="text-sm text-muted-foreground">
            Genesis tier: publicly reachable, relays for everything beneath, carries no user data.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Connected r={r} />
            <span className="font-mono text-xs text-muted-foreground">{r.realmIdShort} · depth 0</span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="font-mono text-2xl font-semibold">{r.nodeCount}</span>
          <span className="text-xs text-muted-foreground">genesis nodes</span>
        </div>
      </Card>
    </LiftLink>
  )
}

function SubRealmCard({ r }: { r: RealmView }) {
  return (
    <LiftLink href={`/protect/realms/${encodeURIComponent(r.id)}`} className={cn(cardLink, "h-full")}>
      <Card className={cn("h-full gap-2.5 p-4", cardHover)}>
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 truncate text-base font-semibold">{r.name}</h2>
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{r.cidr}</span>
        </div>
        <p className="min-h-9 text-sm text-muted-foreground">{r.desc}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Connected r={r} />
          <span className="font-mono text-xs text-muted-foreground">{plural(r.nodeCount, "node")}</span>
          {r.sharesRangeWith.length > 0 && (
            <Badge variant="secondary" className="font-normal">
              range shared with {r.sharesRangeWith.join(", ")}
            </Badge>
          )}
        </div>
        <div className="mt-auto flex flex-col gap-1.5 border-t pt-2.5">
          <div className="flex items-baseline gap-1.5 text-xs">
            <span className="text-muted-foreground">Delegation</span>
            <span className={cn("ml-auto font-medium", toneText[r.tone])}>{plural(r.days, "day")}</span>
            <span className="font-mono text-muted-foreground">{r.notAfterLabel}</span>
          </div>
          <Meter value={r.pct} tone={r.tone} label={`${r.name} delegation remaining`} />
        </div>
      </Card>
    </LiftLink>
  )
}
