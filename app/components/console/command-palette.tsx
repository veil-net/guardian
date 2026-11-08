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
import { ClipboardCheckIcon, CornerDownLeftIcon, CornerDownRightIcon, NetworkIcon, PlusIcon, SearchIcon, ServerIcon, UserIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { useNavPages } from "@/components/nav-pages"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { auditHref } from "@/components/console/audit/vocabulary"
import { personHref, personName } from "@/components/console/manage/vocabulary"
import { slide } from "@/components/console/motion"
import { useAccounts } from "@/hooks/use-accounts"
import { useAudits } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"

interface Entry {
  id: string
  title: string
  /** What tells it apart: an address, a range. */
  sub?: string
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
        className="max-md:size-9 max-md:border-transparent max-md:bg-transparent max-md:dark:border-transparent max-md:dark:bg-transparent md:w-64 md:justify-start md:bg-muted/50 md:text-muted-foreground"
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
          className="top-4 translate-y-0 gap-0 overflow-hidden p-0 sm:top-24 sm:max-w-xl"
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
  // The people and the audits are an auditor's to read: a user's palette lists none.
  const accounts = useAccounts(g.can.audit)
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
  const commissionRealm = (g.realms.find((r) => r.depth > 0) ?? g.realms[0])?.id

  const all: Entry[] = [
    // Each product's pages, its overview by the product's name; then the deployment's.
    ...[...products, deployment].flatMap((product) =>
      product.pages.map((p) => ({
        id: p.href,
        title: p.href === product.href ? product.title : p.title,
        group: "Pages" as const,
        run: go(p.href),
      }))
    ),
    ...(g.adopted
      ? g.realms.map((r) => ({
          id: `realm:${r.id}`,
          title: g.realmLabel(r),
          sub: r.cidr,
          group: "Realms" as const,
          run: go(`/protect/realms/${encodeURIComponent(r.id)}`),
        }))
      : []),
    ...g.nodes.map(g.nodeView).map((n) => ({
      id: `node:${n.id}`,
      title: n.name,
      sub: n.addrShown ?? n.realmName,
      group: "Nodes" as const,
      run: then(() => g.openNode(n.id)),
    })),
    ...Object.values(accounts.data ?? {}).map((a) => ({
      id: `person:${a.id}`,
      title: personName(a),
      sub: a.username,
      group: "People" as const,
      run: go(personHref(a.id)),
    })),
    ...Object.values(audits.data ?? {}).map((a) => ({
      id: `audit:${a.id}`,
      title: a.name,
      sub: a.status === "open" ? "open" : "closed",
      group: "Audits" as const,
      run: go(auditHref(a.id)),
    })),
    ...(g.can.commission && commissionRealm
      ? [{ id: "commission", title: "Commission node", group: "Actions" as const, run: then(() => g.openModal({ kind: "commission", realmId: commissionRealm })) }]
      : []),
    ...(g.can.realm && g.adopted && g.pathLen > 0
      ? [{ id: "new-realm", title: "New sub-realm", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-realm" })) }]
      : []),
    ...(g.can.commission
      ? [{ id: "issue-certificate", title: "Issue certificate", group: "Actions" as const, run: then(() => g.openModal({ kind: "issue-certificate" })) }]
      : []),
    ...(g.can.realm
      ? [{ id: "new-authority", title: "New authority", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-authority" })) }]
      : []),
    ...(g.can.commission
      ? [{ id: "watch-endpoint", title: "Watch an endpoint", group: "Actions" as const, run: then(() => g.openModal({ kind: "watch-endpoint" })) }]
      : []),
    ...(g.can.realm && g.deployment.identityMode !== "brokered"
      ? [{ id: "new-account", title: "Create account", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-account" })) }]
      : []),
    ...(g.can.audit
      ? [{ id: "evidence-pack", title: "Build evidence pack", group: "Actions" as const, run: then(() => g.openModal({ kind: "evidence-pack" })) }]
      : []),
    ...(g.can.realm
      ? [
          { id: "start-review", title: "Start access review", group: "Actions" as const, run: then(() => g.openModal({ kind: "start-review" })) },
          { id: "new-audit", title: "Open an audit", group: "Actions" as const, run: then(() => g.openModal({ kind: "new-audit" })) },
        ]
      : []),
  ]

  // With nothing typed: the pages and the actions. Typed: whatever matches, nodes and people included.
  const q = query.trim().toLowerCase()
  const matches = (e: Entry) => `${e.title} ${e.sub ?? ""}`.toLowerCase().includes(q)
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
    document.getElementById(optionId(at))?.scrollIntoView({ block: "nearest" })
  })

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
      <DialogDescription className="sr-only">A page, a realm, a node, a person, an audit or an action, by name.</DialogDescription>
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
          placeholder="A page, a realm, a node or an action"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        <kbd className="border px-1.5 font-mono text-xs text-muted-foreground max-sm:hidden">esc</kbd>
      </div>
      <div id={`${id}-list`} role="listbox" aria-label="Results" className="max-h-96 overflow-y-auto p-1.5">
        {groups.map(({ name, entries }) => (
          <div key={name} role="group" aria-labelledby={`${id}-${name}`}>
            <div id={`${id}-${name}`} className="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {name}
            </div>
            {entries.map(({ e, i }) => (
              <div
                key={e.id}
                id={optionId(i)}
                role="option"
                aria-selected={i === at}
                onClick={e.run}
                onPointerMove={() => i !== at && setActive(i)}
                className="relative flex h-9 cursor-pointer items-center gap-2.5 px-2.5 text-sm"
              >
                {i === at && (
                  <motion.span aria-hidden layoutId={`${id}-active`} transition={slide} className="absolute inset-0 bg-muted" />
                )}
                <span aria-hidden className="relative text-muted-foreground [&_svg]:size-4">
                  {e.group === "Pages" ? (
                    <CornerDownRightIcon />
                  ) : e.group === "Realms" ? (
                    <NetworkIcon />
                  ) : e.group === "Nodes" ? (
                    <ServerIcon />
                  ) : e.group === "People" ? (
                    <UserIcon />
                  ) : e.group === "Audits" ? (
                    <ClipboardCheckIcon />
                  ) : (
                    <PlusIcon />
                  )}
                </span>
                <span className="relative min-w-0 truncate">{e.title}</span>
                {e.sub && <span className="relative ml-auto truncate pl-3 font-mono text-xs text-muted-foreground">{e.sub}</span>}
                <CornerDownLeftIcon
                  aria-hidden
                  className={cn("relative size-3.5 shrink-0 text-muted-foreground", !e.sub && "ml-auto", i !== at && "invisible")}
                />
              </div>
            ))}
          </div>
        ))}
        {!shown.length && <p className="px-2.5 py-8 text-center text-sm text-muted-foreground">Nothing matches “{query.trim()}”.</p>}
      </div>
      <div className="flex gap-4 border-t px-4 py-2 text-xs text-muted-foreground max-sm:hidden" aria-hidden>
        <span>↑ ↓ to move</span>
        <span>↵ to open</span>
        <span>esc to close</span>
      </div>
    </>
  )
}
