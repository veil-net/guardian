"use client"

import * as React from "react"
import Link from "next/link"
import { LockIcon } from "lucide-react"
import { motion } from "motion/react"
import { cn } from "cn"

import {
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { slide } from "@/components/console/motion"
import { StatusDot } from "@/components/console/primitives"
import type { NavItem, NavProduct } from "@/components/nav-pages"

/**
 * The current page's mark, sliding from the page left to the one opened: in
 * the sidebar, and with its own `layoutId` on the rail. It sits in the item,
 * behind its button: the button clips, and a mark inside it could not travel.
 */
export function NavMark({ layoutId = "nav-current", className }: { layoutId?: string; className?: string }) {
  return (
    <motion.span
      aria-hidden
      layoutId={layoutId}
      transition={slide}
      className={cn(
        "absolute inset-0 rounded-md bg-background shadow-xs ring-1 ring-sidebar-border dark:bg-sidebar-accent dark:shadow-none dark:ring-0",
        className
      )}
    />
  )
}

/** A sidebar button whose active look is the sliding `NavMark`, with its icon in the accent. */
export const navButton =
  "relative data-active:bg-transparent data-active:hover:bg-transparent data-active:[&_svg]:text-primary dark:data-active:[&_svg]:text-sidebar-primary"

/** A page's count: its level's mark and the number in the item's own colour, its word for a screen reader. */
function NavBadge({ badge }: { badge: NonNullable<NavItem["badge"]> }) {
  return (
    <SidebarMenuBadge className="gap-1.5 text-foreground/60 tabular-nums">
      <StatusDot tone={badge.tone} />
      {badge.text}
      <span className="sr-only"> {badge.label}</span>
    </SidebarMenuBadge>
  )
}

/** The current product's pages, its overview first; `current` is the page open, or the one it sits under. */
export function ProductNav({ product, current }: { product: NavProduct; current: NavItem | undefined }) {
  const { setOpenMobile } = useSidebar()
  if (product.locked) {
    return (
      <div className="mx-2 flex items-start gap-2 border border-sidebar-border bg-sidebar-accent/40 p-2.5 text-xs text-sidebar-foreground/75">
        <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>Not included in this guardian&apos;s current plan. Update your subscription and refresh credentials from Overview.</span>
      </div>
    )
  }
  return (
    <nav aria-label={product.title}>
      <SidebarMenu className="gap-0.5">
        {product.pages.map((item) => {
          const active = item.href === current?.href
          return (
            <SidebarMenuItem key={item.href}>
              {active && <NavMark />}
              <SidebarMenuButton
                render={<Link href={item.href} />}
                isActive={active}
                onClick={() => setOpenMobile(false)}
                className={navButton}
              >
                <span>{item.title}</span>
              </SidebarMenuButton>
              {item.badge && <NavBadge badge={item.badge} />}
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </nav>
  )
}

/** The suite's home: the Overview, and each product the role may use with what it is for. */
export function HomeNav({ products, current }: { products: NavProduct[]; current: boolean }) {
  const { setOpenMobile } = useSidebar()
  const [home, ...rest] = products
  return (
    <nav aria-label="Overview">
      <SidebarMenu className="gap-0.5">
        <SidebarMenuItem>
          {current && <NavMark />}
          <SidebarMenuButton
            render={<Link href={home.href} />}
            isActive={current}
            onClick={() => setOpenMobile(false)}
            className={navButton}
          >
            <span>{home.title}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {rest.map((p) => (
          <SidebarMenuItem key={p.id}>
            <SidebarMenuButton
              size="lg"
              render={<Link href={p.href} />}
              onClick={() => setOpenMobile(false)}
              className="h-auto flex-col items-start gap-0 py-2"
            >
              <span className="flex w-full items-center justify-between gap-2 font-medium">
                <span>{p.title}</span>
                {p.locked && <LockIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-foreground/60" />}
              </span>
              <span className="text-xs text-sidebar-foreground/70">
                {p.locked ? "Not enabled" : p.tagline}
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </nav>
  )
}
