"use client"

import Link from "next/link"
import { BoxIcon, EllipsisIcon, GlobeIcon } from "lucide-react"

import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { NavMark, navButton } from "@/components/nav-main"
import { useConsole } from "@/hooks/use-console"

const SHOWN = 5

/** The overlay realms, each with its active node count; the rest behind "All n realms". */
export function NavRealms({ pathname }: { pathname: string }) {
  const g = useConsole()
  const shown = g.realms.slice(0, SHOWN)
  const { setOpenMobile } = useSidebar()
  const close = () => setOpenMobile(false)

  return (
    <SidebarGroup>
      <SidebarGroupLabel className="group-data-[collapsible=icon]:pointer-events-none">Realms</SidebarGroupLabel>
      <SidebarMenu>
        {shown.map((r) => {
          const href = `/realms/${r.id}`
          const label = g.realmLabel(r)
          const active = pathname === href
          return (
            <SidebarMenuItem key={r.id}>
              {active && <NavMark />}
              <SidebarMenuButton
                render={<Link href={href} />}
                isActive={active}
                tooltip={label}
                onClick={close}
                className={navButton}
              >
                {r.depth === 0 ? <GlobeIcon /> : <BoxIcon />}
                <span>{label}</span>
              </SidebarMenuButton>
              <SidebarMenuBadge className="text-sidebar-foreground/70">
                {g.nodeCount(r.id)}
                <span className="sr-only"> active nodes</span>
              </SidebarMenuBadge>
            </SidebarMenuItem>
          )
        })}
        {g.realms.length > SHOWN && (
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href="/realms" />} className="text-sidebar-foreground/70" onClick={close}>
              <EllipsisIcon />
              <span>All {g.realms.length} realms</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
    </SidebarGroup>
  )
}
