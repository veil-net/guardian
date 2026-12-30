"use client"

/**
 * Jump anywhere: a page, a realm, a node, a person, an audit, or an action the
 * operator's role may take, by name, from ⌘K or Ctrl+K anywhere in the console,
 * or the box in the header. It only moves the operator: a node opens its sheet
 * where they are, a person their page, an action the flow its page opens, and
 * nothing here calls a route the pages do not.
 */
import * as React from "react"
import { useRouter } from "next/navigation"
import { ClipboardCheckIcon, CornerDownRightIcon, NetworkIcon, PlusIcon, SearchIcon, ServerIcon, UserIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { useNavPages } from "@/components/nav-pages"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { auditHref } from "@/components/console/audit/vocabulary"
import { discoverHref } from "@/components/console/inventory/vocabulary"
import { personHref, personName, roleWord } from "@/components/console/manage/vocabulary"
import { slide } from "@/components/console/motion"
import { StatusDot } from "@/components/console/primitives"
import { useAccounts } from "@/hooks/use-accounts"
import { useAudits } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import { plural } from "@/lib/guardian/format"
import { useScopeStore } from "@/stores/scope"

interface Entry {
  id: string
  title: string
  /** Where it belongs: a page's product, a realm's nodes, a node's realm, a person's role. */
  meta?: string
  /** What tells it apart, in mono at the end: an address, a range, a username. */
  sub?: string
  /** A state worth saying before it is opened: Revoked, Disabled. */
  status?: string
  /** An identifier, in mono: a node's name. */
  mono?: boolean
  group: "Pages" | "Realms" | "Nodes" | "People" | "Audits" | "Actions"
  run: () => void
}

/** Nodes or people listed for a search: enough to find one, few enough to read. */
const NODES_SHOWN = 8

export function CommandPalette() {
  const [open, setOpen] = React.useState(false)
  const input = React.useRef<HTMLInputElement>(null)

  // ⌘K on a Mac, Ctrl+K elsewhere, from anywhere in the console: it opens, and closes again.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      setOpen((o) => !o)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <>
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        aria-keyshortcuts="Control+K Meta+K"
        className="max-md:size-9 max-md:border-transparent max-md:bg-transparent max-md:dark:border-transparent max-md:dark:bg-transparent md:w-64 md:justify-start md:bg-muted/50 md:text-foreground/60"
      >
        <SearchIcon />
        {/* Its name is what it says; a phone shows the mark alone and reads the words. */}
        <span className="max-md:sr-only">Search or jump to…</span>
        <kbd aria-hidden className="ml-auto border bg-background px-1.5 font-mono text-xs text-muted-foreground max-md:hidden">
          ⌘K
        </kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          initialFocus={input}
          showCloseButton={false}
          className="top-4 translate-y-0 gap-0 overflow-hidden p-0 sm:top-24 sm:max-w-160"
        >
          {open && <Palette input={input} close={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

function Palette({ input, close }: { input: React.Ref<HTMLInputElement>; close: () => void }) {
  const g = useConsole()
  const router = useRouter()
  const { products, deployment } = useNavPages()
  // People are readable by roles with Manage access; Audits by roles with Audit access.
  const accounts = useAccounts(g.can.manage)
  const audits = useAudits(g.can.audit)
  const [query, setQuery] = React.useState("")
  const [active, setActive] = React.useState(0)
  const id = React.useId()

  const go = (href: string) => () => {
    close()
    router.push(href)
  }
  const then = (fn: () => void) => () => {
    close()
    fn()
  }
  // With Network disabled, a machine joins as an observer, in a sub-realm, from Discover's dialog.
  const observing = !g.caps.network
  const commissionRealm = (
    observing
      ? g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id))
      : (g.realms.find((r) => r.depth > 0 && g.canOperateRealm(r.id)) ?? g.realms.find((r) => g.canOperateRealm(r.id)))
  )?.id
  const scope = useScopeStore((s) => s.realm)

  const all: Entry[] = [
    // Each product's pages, its overview by the product's name and the rest under it; then deployment's (Admin-only).
    ...[...products, ...(deployment ? [deployment] : [])].flatMap((product) =>
      product.pages.map((p) => {
        const overview = p.href === product.href && product.id !== "deployment"
        return {
          id: p.href,
          title: overview ? product.title : p.title,
          meta: overview ? undefined : product.title,
          group: "Pages" as const,
          run: go(p.href),
        }
      })
    ),
    // The readiness report over the realm in scope: Discover's page that no list names.
    ...(g.can.discover && (g.can.discoverGlobal || g.realms.length > 0)
      ? [
          {
            id: "readiness-report",
            title: "Readiness report",
            meta: "Discover",
            group: "Pages" as const,
            run: go(discoverHref("/discover/reports/readiness", { realm: scope })),
          },
        ]
      : []),
    ...(g.can.realmPages && g.adopted
      ? g.realms.map((r) => ({
          id: `realm:${r.id}`,
          title: g.realmLabel(r),
          meta: plural(g.realmView(r).nodeCount, "node"),
          sub: r.cidr,
          group: "Realms" as const,
          run: go(`/network/realms/${encodeURIComponent(r.id)}`),
        }))
      : []),
    ...(g.can.protect
      ? g.nodes.map(g.nodeView).map((n) => ({
          id: `node:${n.id}`,
          title: n.name,
          meta: n.realmName,
          sub: n.addrShown ?? undefined,
          status: n.revoked ? "Revoked" : undefined,
          mono: true,
          group: "Nodes" as const,
          run: then(() => g.openNode(n.id)),
        }))
      : []),
    ...Object.values(accounts.data ?? {}).map((a) => ({
      id: `person:${a.id}`,
      title: personName(a),
      meta: roleWord(a.role),
      sub: a.username,
      status: a.enabled ? undefined : "Disabled",
      group: "People" as const,
      run: go(personHref(a.id)),
    })),
    ...Object.values(audits.data ?? {}).map((a) => ({
      id: `audit:${a.id}`,
      title: a.name,
      sub: a.status === "open" ? "Open" : "Closed",
      group: "Audits" as const,
      run: go(auditHref(a.id)),
    })),
    ...(g.can.commission && commissionRealm
      ? [
          {
            id: "commission",
            title: observing ? "Commission observer" : "Commission node",
            group: "Actions" as const,
            run: then(() => g.openModal({ kind: observing ? "commission-observer" : "commission", realmId: commissionRealm })),
          },
        ]
      : []),
    ...(g.can.commission && commissionRealm && g.caps.data
      ? [
          {
            id: "commission-data",
            title: "Commission storage node",
            group: "Actions" as const,
            run: then(() => g.openModal({ kind: "commission-data", realmId: commissionRealm })),
          },
        ]
      : []),
    ...(g.can.realm && g.adopted && g.pathLen > 0
      ? [{ id: "new-realm", title: "New sub-realm", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-realm" })) }]
      : []),
    ...(g.can.pkiManage
      ? [{ id: "issue-certificate", title: "Issue certificate", group: "Actions" as const, run: then(() => g.openModal({ kind: "issue-certificate" })) }]
      : []),
    ...(g.can.pkiManage
      ? [{ id: "new-authority", title: "New authority", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-authority" })) }]
      : []),
    ...(g.can.pkiManage
      ? [{ id: "watch-endpoint", title: "Watch endpoint", group: "Actions" as const, run: then(() => g.openModal({ kind: "watch-endpoint" })) }]
      : []),
    // A manager makes users, with a node in a realm they operate, and service accounts within their reach.
    ...(g.can.people && g.deployment.identityMode !== "brokered"
      ? [
          {
            id: "new-account",
            title: g.isAdmin ? "Create account" : "Create user",
            group: "Actions" as const,
            run: then(() => g.openModal({ kind: "new-account" })),
          },
        ]
      : []),
    ...(g.can.people
      ? [{ id: "new-service-account", title: "Create service account", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-service-account" })) }]
      : []),
    ...(g.can.audit
      ? [{ id: "evidence-pack", title: "Build evidence pack", group: "Actions" as const, run: then(() => g.openModal({ kind: "evidence-pack" })) }]
      : []),
    ...(g.can.realm && g.can.audit
      ? [
          { id: "start-review", title: "Start access review", group: "Actions" as const, run: then(() => g.openModal({ kind: "start-review" })) },
          { id: "new-audit", title: "Create audit", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-audit" })) },
        ]
      : []),
  ]

  // With nothing typed: the pages and the actions. Typed: whatever matches by its name, where it belongs or
  // what tells it apart, nodes and people included.
  const q = query.trim().toLowerCase()
  const matches = (e: Entry) => `${e.title} ${e.meta ?? ""} ${e.sub ?? ""}`.toLowerCase().includes(q)
  const nodes = q ? all.filter((e) => e.group === "Nodes" && matches(e)).slice(0, NODES_SHOWN) : []
  const people = q ? all.filter((e) => e.group === "People" && matches(e)).slice(0, NODES_SHOWN) : []
  const auditsShown = q ? all.filter((e) => e.group === "Audits" && matches(e)).slice(0, NODES_SHOWN) : []
  const shown = [
    ...all.filter((e) => e.group === "Pages" && (!q || matches(e))),
    ...(q ? all.filter((e) => e.group === "Realms" && matches(e)) : []),
    ...nodes,
    ...people,
    ...auditsShown,
    ...all.filter((e) => e.group === "Actions" && (!q || matches(e))),
  ]
  const at = Math.min(active, Math.max(0, shown.length - 1))
  const optionId = (i: number) => `${id}-option-${i}`

  // The active option stays in view as the arrows move it. A block body: scrollIntoView may return a Promise.
  React.useEffect(() => {
    document.getElementById(`${id}-option-${at}`)?.scrollIntoView({ block: "nearest" })
  }, [at, id])

  const onKeyDown = (e: React.KeyboardEvent) => {
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: shown.length - 1 }[e.key]
    if (move !== undefined) {
      e.preventDefault()
      setActive(Math.max(0, Math.min(shown.length - 1, move)))
    } else if (e.key === "Enter") {
      e.preventDefault()
      shown[at]?.run()
    }
  }

  const groups = (["Pages", "Realms", "Nodes", "People", "Audits", "Actions"] as const)
    .map((name) => ({ name, entries: shown.flatMap((e, i) => (e.group === name ? [{ e, i }] : [])) }))
    .filter((x) => x.entries.length)

  return (
    <>
      <DialogTitle className="sr-only">Search or jump to</DialogTitle>
      <DialogDescription className="sr-only">Find a page, realm, node, person, audit or action by name.</DialogDescription>
      <div className="flex items-center gap-2.5 border-b px-4">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          role="combobox"
          aria-label="Search or jump to"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={shown.length ? optionId(at) : undefined}
          placeholder={
            g.isAuditorOnly ? "Search pages, people, audits and actions" : "Search pages, realms, nodes and actions"
          }
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
          className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        <kbd className="border px-1.5 font-mono text-xs text-muted-foreground max-sm:hidden">esc</kbd>
      </div>
      <div id={`${id}-list`} role="listbox" aria-label="Results" className="max-h-[min(31.5rem,60svh)] overflow-y-auto p-1.5">
        {groups.map(({ name, entries }) => (
          <div key={name} role="group" aria-labelledby={`${id}-${name}`}>
            <div id={`${id}-${name}`} className="flex items-center gap-1.5 px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
              {name}
              <span className="font-normal tabular-nums">{entries.length}</span>
            </div>
            {entries.map(({ e, i }) => {
              const about = [e.meta && `${optionId(i)}-meta`, e.status && `${optionId(i)}-status`, e.sub && `${optionId(i)}-sub`].filter(Boolean).join(" ")
              return (
                <div
                  key={e.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === at}
                  aria-describedby={about || undefined}
                  onClick={e.run}
                  onPointerMove={() => i !== at && setActive(i)}
                  className="relative flex h-10 cursor-pointer items-center gap-2.5 px-2.5 text-sm"
                >
                  {i === at && (
                    <motion.span
                      aria-hidden
                      layoutId={`${id}-active`}
                      transition={slide}
                      className="absolute inset-0 bg-sidebar-accent shadow-[inset_2px_0_0_var(--sidebar-primary)]"
                    />
                  )}
                  <span aria-hidden className="relative text-muted-foreground [&_svg]:size-4">
                    {GROUP_ICON[e.group]}
                  </span>
                  <span className={cn("relative min-w-0 truncate", e.mono && "font-mono")}>
                    <Matched text={e.title} q={q} />
                  </span>
                  {e.meta && (
                    <span id={`${optionId(i)}-meta`} aria-hidden className="relative shrink-0 truncate text-xs text-muted-foreground max-sm:hidden">
                      <Matched text={e.meta} q={q} />
                    </span>
                  )}
                  {e.status && (
                    <span id={`${optionId(i)}-status`} aria-hidden className="relative inline-flex shrink-0 items-center gap-1.5 text-xs text-foreground/60">
                      <StatusDot tone="muted" />
                      {e.status}
                    </span>
                  )}
                  {e.sub && (
                    <span id={`${optionId(i)}-sub`} aria-hidden className="relative ml-auto truncate pl-3 font-mono text-xs text-muted-foreground">
                      <Matched text={e.sub} q={q} />
                    </span>
                  )}
                  <kbd
                    aria-hidden
                    className={cn(
                      "relative shrink-0 border bg-card px-1.5 font-mono text-xs text-muted-foreground",
                      !e.sub && "ml-auto",
                      i !== at && "invisible"
                    )}
                  >
                    ↵
                  </kbd>
                </div>
              )
            })}
          </div>
        ))}
        {!shown.length && (
          <div role="status" className="flex flex-col items-center gap-1 px-4 py-8 text-center">
            <span className="text-sm font-medium">No results for “{query.trim()}”</span>
            <span className="text-xs text-muted-foreground">Search by name, address, range or realm.</span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-4 border-t px-4 py-2 text-xs text-muted-foreground max-sm:hidden" aria-hidden>
        <span className="inline-flex items-center gap-1">
          <kbd className="border px-1 font-mono">↑</kbd>
          <kbd className="border px-1 font-mono">↓</kbd>
          Navigate
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="border px-1 font-mono">↵</kbd>
          Open
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className="border px-1 font-mono">esc</kbd>
          Close
        </span>
        <span className="ml-auto tabular-nums">{plural(shown.length, "result")}</span>
      </div>
    </>
  )
}

const GROUP_ICON: Record<Entry["group"], React.ReactNode> = {
  Pages: <CornerDownRightIcon />,
  Realms: <NetworkIcon />,
  Nodes: <ServerIcon />,
  People: <UserIcon />,
  Audits: <ClipboardCheckIcon />,
  Actions: <PlusIcon />,
}

/** A name with what was typed marked in it, bold and underlined in the accent. */
function Matched({ text, q }: { text: string; q: string }) {
  const at = q ? text.toLowerCase().indexOf(q) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <b className="font-bold text-foreground underline decoration-sidebar-primary underline-offset-3">{text.slice(at, at + q.length)}</b>
      {text.slice(at + q.length)}
    </>
  )
}
