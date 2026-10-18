"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  ActivityIcon,
  LayersIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  RefreshCwIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  UsersIcon,
} from "lucide-react"

import { NavMain, type NavItem } from "@/components/nav-main"
import { NavRealms } from "@/components/nav-realms"
import { NavUser } from "@/components/nav-user"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"
import { useConsole } from "@/hooks/use-console"
import { tierLabel } from "@/lib/guardian/format"

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const g = useConsole()
  const pathname = usePathname()
  const { setOpenMobile } = useSidebar()

  const platform: NavItem[] = [
    { title: "Dashboard", href: "/dashboard", icon: <LayoutDashboardIcon /> },
    { title: "Realms", href: "/realms", icon: <NetworkIcon /> },
    {
      title: "Nodes",
      href: "/nodes",
      icon: <ServerIcon />,
      badge: g.expiring.length ? { text: String(g.expiring.length), tone: "warn", label: "expiring" } : undefined,
    },
    {
      title: "Renewals",
      href: "/renewals",
      icon: <RefreshCwIcon />,
      badge: g.can.audit && g.refused24 ? { text: String(g.refused24), tone: "bad", label: "refused" } : undefined,
    },
    { title: "Telemetry", href: "/telemetry", icon: <ActivityIcon /> },
  ]
  const deployment: NavItem[] = [
    // The access review: auditors and up. A user's own account is Keycloak's page.
    ...(g.can.audit ? [{ title: "Accounts", href: "/accounts", icon: <UsersIcon /> }] : []),
    { title: "Stack & compliance", href: "/deployment", icon: <LayersIcon /> },
    { title: "Settings", href: "/settings", icon: <SettingsIcon /> },
  ]

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<Link href="/dashboard" />}
              tooltip={g.deployment.name}
              onClick={() => setOpenMobile(false)}
            >
              {/* White on the accent in both themes: the dark theme's sidebar-primary is too bright to carry it. */}
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-primary-foreground dark:bg-primary">
                <ShieldIcon />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{g.deployment.name}</span>
                <span className="truncate text-xs">
                  {tierLabel(g.deployment.tier)} · {g.deployment.profile}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain label="Platform" items={platform} pathname={pathname} />
        {g.adopted && <NavRealms pathname={pathname} />}
        <NavMain label="Deployment" items={deployment} pathname={pathname} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
