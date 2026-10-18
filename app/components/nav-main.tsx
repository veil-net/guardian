"use client"

import * as React from "react"
import Link from "next/link"
import { motion } from "motion/react"
import { cn } from "cn"

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { slide } from "@/components/console/motion"
import { toneText, type Tone } from "@/lib/guardian/tone"

export interface NavItem {
  title: string
  href: string
  icon: React.ReactNode
  badge?: { text: string; tone: Tone; label: string }
}

/**
 * The current page's mark in the sidebar, sliding from the page left to the one
 * opened, across groups. It sits in the item, behind its button: the button
 * clips, and a mark inside it could not travel.
 */
export function NavMark() {
  return (
    <motion.span
      aria-hidden
      layoutId="nav-current"
      transition={slide}
      className="absolute inset-0 rounded-md bg-background shadow-xs ring-1 ring-sidebar-border dark:bg-sidebar-accent dark:shadow-none dark:ring-0"
    />
  )
}

/** A sidebar button whose active look is the sliding `NavMark`, with its icon in the accent. */
export const navButton =
  "relative data-active:bg-transparent data-active:hover:bg-transparent data-active:[&_svg]:text-primary dark:data-active:[&_svg]:text-sidebar-primary"

/** A labelled group of top-level pages. An item is active on its own path only. */
export function NavMain({ label, items, pathname }: { label: string; items: NavItem[]; pathname: string }) {
  // On a phone the sidebar is a slide-over; picking a page should reveal it.
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarGroup>
      <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">{label}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const active = pathname === item.href
          return (
            <SidebarMenuItem key={item.href}>
              {active && <NavMark />}
              <SidebarMenuButton
                render={<Link href={item.href} />}
                isActive={active}
                tooltip={item.title}
                onClick={() => setOpenMobile(false)}
                className={navButton}
              >
                {item.icon}
                <span>{item.title}</span>
              </SidebarMenuButton>
              {item.badge && (
                <SidebarMenuBadge
                  className={cn(
                    toneText[item.badge.tone],
                    // The theme turns a badge to the item's text on hover and when current; a count that warns stays red.
                    (item.badge.tone === "warn" || item.badge.tone === "bad") &&
                      "peer-hover/menu-button:text-destructive peer-data-active/menu-button:text-destructive"
                  )}
                >
                  {item.badge.text}
                  <span className="sr-only"> {item.badge.label}</span>
                </SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
