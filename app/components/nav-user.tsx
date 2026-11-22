"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { IdCardIcon, LogOutIcon, MoonIcon, SunIcon, UserIcon } from "lucide-react"
import { cn } from "cn"

import { personHref } from "@/components/console/manage/vocabulary"
import { useNavPages } from "@/components/nav-pages"
import { useTheme } from "@/components/theme"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { roleWord } from "@/components/console/manage/vocabulary"
import { useConsole } from "@/hooks/use-console"

/** Someone's initials on a square, as the rail and the phone's header show them. */
function Initials({ text, className }: { text: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("flex size-8 shrink-0 items-center justify-center bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground", className)}
    >
      {text}
    </span>
  )
}

/**
 * Who is signed in, their Keycloak realm role, when the session ends, their
 * own page in Manage (for a role that reads people), the theme, and the way out. On the rail's foot on a wide screen; in a phone's
 * header, where it also holds Stack & compliance and Settings, which the rail
 * holds on a wide screen.
 */
export function AccountMenu({ place }: { place: "rail" | "header" }) {
  const g = useConsole()
  const { theme, toggle } = useTheme()
  const { deployment: pages } = useNavPages()
  const router = useRouter()
  const { session, deployment } = g
  // Their own page, where the people are theirs to read: an auditor and up. It
  // is under the id the session carries, so no page reads the people for it.
  const self = g.can.audit && session.subject ? personHref(session.subject) : null
  // Signing out is a POST, so a link on another site cannot do it; it ends the
  // Keycloak session too. It only leaves: the sign-in page forgets the session.
  const logout = React.useRef<HTMLFormElement>(null)
  const signOut = () => {
    if (g.live) logout.current?.requestSubmit()
    else router.push("/login")
  }

  return (
    <>
      <DropdownMenu>
        {place === "rail" ? (
          <DropdownMenuTrigger className="mt-1 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-expanded:ring-1 aria-expanded:ring-sidebar-border">
            <Initials text={session.initials} />
            <span className="sr-only">
              Account menu, {session.name} ({roleWord(g.noRole ? null : g.roleId)})
            </span>
          </DropdownMenuTrigger>
        ) : (
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-lg" />}>
            <Initials text={session.initials} className="size-7" />
            <span className="sr-only">Account menu, {session.name}</span>
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent
          className="w-60"
          side={place === "rail" ? "right" : "bottom"}
          align="end"
          sideOffset={4}
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <Initials text={session.initials} />
                <div className="grid min-w-0 flex-1 leading-tight">
                  <span className="truncate font-medium text-foreground">{session.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {session.username} · {roleWord(g.noRole ? null : g.roleId)}
                  </span>
                </div>
              </div>
              <p className="px-1.5 pb-1.5 text-xs text-muted-foreground">
                Idle timeout {Math.round(session.idleSeconds / 60)} min ·{" "}
                {deployment.identityMode === "brokered" ? "Agency IdP" : "Keycloak"}
              </p>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {place === "header" && (
            <>
              <DropdownMenuGroup>
                {pages.pages.map((p) => (
                  <DropdownMenuItem key={p.href} render={<Link href={p.href} />}>
                    {p.icon}
                    {p.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup>
            {self && (
              <DropdownMenuItem render={<Link href={self} />}>
                <IdCardIcon />
                Your profile
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              render={<a href={`${deployment.keycloakUrl}/realms/guardian/account`} target="_blank" rel="noreferrer" />}
            >
              <UserIcon />
              Keycloak account
            </DropdownMenuItem>
            <DropdownMenuItem onClick={toggle}>
              {theme === "dark" ? <SunIcon /> : <MoonIcon />}
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={signOut}>
            <LogOutIcon />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <form ref={logout} action="/api/auth/logout" method="post" hidden />
    </>
  )
}
