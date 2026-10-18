"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ShieldIcon } from "lucide-react"

import { NavMain } from "@/components/nav-main"
import { useNavPages } from "@/components/nav-pages"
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

/** The console's sidebar, inset: the page sits beside it as a raised panel. */
export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const g = useConsole()
  const pathname = usePathname()
  const { setOpenMobile } = useSidebar()
  const { platform, deployment } = useNavPages()

  return (
    <Sidebar collapsible="icon" variant="inset" {...props}>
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
