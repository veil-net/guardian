"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { LockIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { useNavPages } from "@/components/nav-pages"
import { slide } from "@/components/console/motion"

const tab =
  "relative flex h-16 min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium text-muted-foreground outline-none transition-colors focus-visible:bg-muted active:bg-muted"
const current = "text-foreground [&_svg]:text-primary dark:[&_svg]:text-sidebar-primary"

const COLUMNS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-5",
  6: "grid-cols-6",
}

/**
 * A phone's way between sections: shows the six sections (Overview is reachable
 * from the header brand mark) so every destination fits cleanly under the thumb.
 */
export function TabBar() {
  const pathname = usePathname()
  const { products, locate } = useNavPages()
  const on = locate(pathname).product
  const items = products.length > 6 ? products.filter((p) => p.id !== "overview").slice(0, 6) : products

  return (
    <nav
      aria-label="Products"
      data-slot="tab-bar"
      className={cn("fixed inset-x-0 bottom-0 z-40 grid border-t bg-sidebar md:hidden", COLUMNS[items.length] ?? "grid-cols-6")}
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {items.map((p) => {
        const active = p.id === on?.id
        return (
          <Link
            key={p.id}
            href={p.href}
            aria-current={active ? (pathname === p.href ? "page" : "true") : undefined}
            className={cn(tab, p.locked && !active && "opacity-60", active && current)}
          >
            {active && <Mark />}
            <span className="relative [&_svg]:size-5">
              {p.icon}
              {p.locked && <LockIcon aria-hidden className="absolute -top-1 -right-1.5 size-2.5 text-muted-foreground" />}
            </span>
            <span className="max-w-full truncate">{p.title}</span>
          </Link>
        )
      })}
    </nav>
  )
}

function Mark() {
  return (
    <motion.span
      aria-hidden
      layoutId="tab-current"
      transition={slide}
      className="absolute inset-x-3 top-0 h-0.5 bg-primary dark:bg-sidebar-primary"
    />
  )
}
