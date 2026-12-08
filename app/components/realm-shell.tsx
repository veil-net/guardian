"use client"

import * as React from "react"
import Link from "next/link"
import { redirect, usePathname, useRouter } from "next/navigation"
import { CircleAlertIcon, LogOutIcon, MoonIcon, ShieldIcon, SunIcon, UserIcon } from "lucide-react"
import { cn } from "cn"

import { NoRole } from "@/components/console/no-role"
import { ReadError } from "@/components/console/states"
import { useTheme } from "@/components/theme"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { useOperator } from "@/hooks/use-console"
import { useMe } from "@/hooks/use-me"
import { useRealms } from "@/hooks/use-realms"
import { decodeSegment } from "@/lib/guardian/format"
import { ApiError } from "@/lib/query"
import { useSessionStore } from "@/stores/session"

const OWN = /^\/realm(\/[^/]+)?$/

/**
 * Stripped console shell for `guardian-realm-member` accounts (mirrors
 * `OutsideShell`): displays only the user's assigned sub-realm(s), nodes,
 * telemetry, blocks, and Conflux downloads — no global nav rail, no other
 * realms, no People/Service accounts, no PKI, no Audit, no Settings.
 */
export function RealmShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const op = useOperator()
  // Live polling for identity/role changes; initial read already runs via useOperator().
  useMe(op.live, { poll: op.live })
  const realms = useRealms({ enabled: true })
  const rawRealmId = pathname.match(/^\/realm\/([^/]+)$/)?.[1]
  const realmId = rawRealmId ? decodeSegment(rawRealmId) : undefined
  const granted = op.live && !!op.me.data && op.role !== null

  React.useEffect(() => {
    if (granted) router.refresh()
  }, [granted, router])

  if (!OWN.test(pathname)) redirect("/realm")
  const ended = [op.me.error, realms.error].some((e) => e instanceof ApiError && e.status === 401)
  if (ended) return <Ended />
  if (op.live && op.me.data && !op.role && !op.realmMember) return <NoRole username={op.session.username} />
  if (realms.isPending || op.me.isPending) return <RealmShellSkeleton />
  if (op.me.isError) {
    return (
      <div className="mx-auto flex min-h-svh w-full max-w-2xl items-center justify-center p-4">
        <ReadError title="Could not load account permissions" error={op.me.error} retry={op.me} />
      </div>
    )
  }

  const currentRealm = realmId ? realms.data?.[realmId] : undefined

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-md print:hidden">
        <Link
          href="/realm"
          className="flex size-7 shrink-0 items-center justify-center bg-sidebar-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-primary"
        >
          <ShieldIcon className="size-4" />
          <span className="sr-only">My realms</span>
        </Link>
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap">
            {realmId ? (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink render={<Link href="/realm" />}>My realms</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="truncate">{currentRealm?.name ?? "Sub-realm"}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            ) : (
              <BreadcrumbItem>
                <BreadcrumbPage>My realms</BreadcrumbPage>
              </BreadcrumbItem>
            )}
          </BreadcrumbList>
        </Breadcrumb>
        <RealmAccountMenu />
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 pb-8">{children}</main>
    </div>
  )
}

function RealmAccountMenu() {
  const op = useOperator()
  const keycloakUrl = useSessionStore((s) => s.settings.keycloakUrl)
  const { theme, toggle } = useTheme()
  const router = useRouter()
  const logout = React.useRef<HTMLFormElement>(null)
  const signOut = () => {
    if (op.live) logout.current?.requestSubmit()
    else router.push("/login")
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-lg" />}>
          <span
            aria-hidden
            className="flex size-7 items-center justify-center bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground"
          >
            {op.session.initials}
          </span>
          <span className="sr-only">{op.session.name}: account</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-60" align="end" sideOffset={4}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="grid px-1.5 py-1.5 text-left text-sm leading-tight">
                <span className="truncate font-medium text-foreground">{op.session.name}</span>
                <span className="truncate text-xs text-muted-foreground">{op.session.username} · Sub-realm member</span>
              </div>
              <p className="px-1.5 pb-1.5 text-xs text-muted-foreground">
                Automatic sign-out after {Math.round(op.session.idleSeconds / 60)} min idle
              </p>
            </DropdownMenuLabel>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem render={<a href={`${keycloakUrl}/realms/guardian/account`} target="_blank" rel="noreferrer" />}>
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
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <form ref={logout} action="/api/auth/logout" method="post" hidden />
    </>
  )
}

function RealmShellSkeleton() {
  return (
    <div role="status" className="flex min-h-svh flex-col bg-background">
      <span className="sr-only">Loading assigned realms…</span>
      <div aria-hidden className="flex h-14 items-center gap-3 border-b px-4">
        <Skeleton className="size-7" />
        <Skeleton className="h-4 w-28" />
      </div>
      <div aria-hidden className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <Skeleton className="h-64" />
      </div>
    </div>
  )
}

function Ended() {
  return (
    <Empty className="min-h-svh">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlertIcon />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={1}>
          Your session has ended
        </EmptyTitle>
        <EmptyDescription>Sign in again to continue.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <a href="/api/auth/login" className={cn(buttonVariants())}>
          Sign in
        </a>
      </EmptyContent>
    </Empty>
  )
}
