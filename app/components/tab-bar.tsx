"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { MenuIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import { useNavPages } from "@/components/nav-pages"
import { useSidebar } from "@/components/ui/sidebar"
import { slide } from "@/components/console/motion"

const tab =
  "relative flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground outline-none transition-colors focus-visible:bg-muted active:bg-muted"
const current = "text-foreground [&_svg]:text-primary dark:[&_svg]:text-sidebar-primary"

/** The four pages a phone opens most; Telemetry, the PQC inventory and the rest are under More. */
const TABS = ["/dashboard", "/realms", "/nodes", "/renewals"]

/**
 * A phone's way between pages, under the thumb: the four opened most, and More,
 * which opens the sidebar with the rest and the account. The current page's
 * mark slides to the one opened.
 */
export function TabBar() {
  const pathname = usePathname()
  const { openMobile, setOpenMobile } = useSidebar()
  const { platform } = useNavPages()
  const tabs = platform.filter((p) => TABS.includes(p.href))
  const on = tabs.find((t) => pathname === t.href || pathname.startsWith(`${t.href}/`))
  const more = openMobile || !on

  return (
    <nav
      aria-label="Main pages"
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-background/90 backdrop-blur-md md:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      {tabs.map((t) => {
        const active = t === on && !openMobile
        return (
          <Link key={t.href} href={t.href} aria-current={t === on ? "page" : undefined} className={cn(tab, active && current)}>
            {active && <Mark />}
            <span className="relative [&_svg]:size-5">
              {t.icon}
              {t.badge && (
                <span
                  aria-hidden
                  className="absolute -top-1.5 left-3.5 bg-background px-1 font-mono text-xs/4 text-destructive ring-1 ring-destructive/40"
                >
                  {t.badge.text}
                </span>
              )}
            </span>
            <span>
              {t.title}
              {t.badge && <span className="sr-only"> {t.badge.text} {t.badge.label}</span>}
            </span>
          </Link>
        )
      })}
      <button type="button" aria-haspopup="dialog" onClick={() => setOpenMobile(true)} className={cn(tab, more && current)}>
        {more && <Mark />}
        <MenuIcon className="size-5" />
        More
      </button>
    </nav>
  )
}

function Mark() {
  return (
    <motion.span
      aria-hidden
      layoutId="tab-current"
      transition={slide}
      className="absolute inset-x-5 top-0 h-0.5 bg-primary dark:bg-sidebar-primary"
    />
  )
}
