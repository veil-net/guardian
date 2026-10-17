"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ChevronsUpDownIcon, LogOutIcon, MoonIcon, SunIcon, UserIcon } from "lucide-react"

import { useTheme } from "@/components/theme"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar"
import { useConsole } from "@/hooks/use-console"

function Initials({ text }: { text: string }) {
  return (
    <Avatar className="rounded-lg after:rounded-lg">
      <AvatarFallback className="rounded-lg text-xs font-medium text-foreground">{text}</AvatarFallback>
    </Avatar>
  )
}

/** Who is signed in, their Keycloak realm role, when the session ends, and the way out. */
export function NavUser() {
  const g = useConsole()
  const { isMobile } = useSidebar()
  const { theme, toggle } = useTheme()
  const router = useRouter()
  const { session, deployment } = g
  // Signing out is a POST, so a link on another site cannot do it; it ends the
  // Keycloak session too. It only leaves: the sign-in page forgets the session.
  const logout = React.useRef<HTMLFormElement>(null)
  const signOut = () => {
    if (g.live) logout.current?.requestSubmit()
    else router.push("/login")
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" className="aria-expanded:bg-sidebar-accent" />}>
            <Initials text={session.initials} />
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{session.name}</span>
              <span className="truncate text-xs">{g.roleId}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                  <Initials text={session.initials} />
                  <div className="grid min-w-0 flex-1 leading-tight">
                    <span className="truncate font-medium text-foreground">{session.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {session.username} · {g.roleId}
                    </span>
                  </div>
                </div>
                <p className="px-1.5 pb-1.5 text-xs text-muted-foreground">
                  Signs out after {Math.round(session.idleSeconds / 60)} min idle ·{" "}
                  {deployment.identityMode === "brokered" ? "agency IdP" : "Keycloak"}
                </p>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                render={<a href={`${deployment.keycloakUrl}/realms/guardian/account`} target="_blank" rel="noreferrer" />}
              >
                <UserIcon />
                Account in Keycloak
              </DropdownMenuItem>
              <DropdownMenuItem onClick={toggle}>
                {theme === "dark" ? <SunIcon /> : <MoonIcon />}
                {theme === "dark" ? "Light mode" : "Dark mode"}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut}>
              <LogOutIcon />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
      <form ref={logout} action="/api/auth/logout" method="post" hidden />
    </SidebarMenu>
  )
}
