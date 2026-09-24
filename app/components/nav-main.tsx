"use client"

import * as React from "react"
import Link from "next/link"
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
import { toneText, type Tone } from "@/lib/guardian/tone"

export interface NavItem {
  title: string
  href: string
  icon: React.ReactNode
  badge?: { text: string; tone: Tone; label: string }
}

/** A labelled group of top-level pages. An item is active on its own path only. */
export function NavMain({ label, items, pathname }: { label: string; items: NavItem[]; pathname: string }) {
  // On a phone the sidebar is a slide-over; picking a page should reveal it.
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarGroup>
      <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">{label}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => (
          <SidebarMenuItem key={item.href}>
            <SidebarMenuButton
              render={<Link href={item.href} />}
              isActive={pathname === item.href}
              tooltip={item.title}
              onClick={() => setOpenMobile(false)}
            >
              {item.icon}
              <span>{item.title}</span>
            </SidebarMenuButton>
            {item.badge && (
              <SidebarMenuBadge className={cn(toneText[item.badge.tone])}>
                {item.badge.text}
                <span className="sr-only"> {item.badge.label}</span>
              </SidebarMenuBadge>
            )}
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}
