"use client"

import * as React from "react"
import Link from "next/link"
import { redirect, usePathname, useRouter } from "next/navigation"
import { CircleAlertIcon, LogOutIcon, MoonIcon, ShieldIcon, SunIcon, UserIcon } from "lucide-react"
import { cn } from "cn"

import { NoRole } from "@/components/console/no-role"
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
import { useAudit, useAudits } from "@/hooks/use-audit"
import { useOperator } from "@/hooks/use-console"
import { useMe } from "@/hooks/use-me"
import { EXTERNAL_AUDITOR } from "@/lib/guardian/types"
import { ApiError } from "@/lib/query"
import { useSessionStore } from "@/stores/session"

/** The paths an outside auditor's console holds: its audits, and each one. */
const OWN = /^\/audit\/audits(\/[^/]+)?$/

/**
 * The console as an outside auditor has it: an account holding
 * guardian-external-auditor and no role of the ladder. Its audits, at
 * `/audit/audits` and each one's page, and nothing else -- no rail, no
 * products, no palette, nothing that reads the fleet, which it may not read.
 * Any other address in the console leads to its audits.
 *
 * Live, who it is is asked again as the console asks it: granted a role of
 * the ladder, the whole console is drawn instead; the outside role taken
 * away, it is told it has no role.
 */
export function OutsideShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const op = useOperator()
  // The one reader that polls who this is: no fleet poller runs here.
  useMe(op.live, { poll: op.live })
  // Its first read, which the console waits for as it waits for the fleet: the
  // server renders the wait, so the browser's first render agrees with it.
  const first = useAudits(true)
  const auditId = pathname.match(/^\/audit\/audits\/([^/]+)$/)?.[1]
  const audit = useAudit(auditId ?? "", !!auditId)
  const granted = op.live && !!op.me.data && op.role !== null
  React.useEffect(() => {
    // The layout decides which console to draw: ask it again, now with the role.
    if (granted) router.refresh()
  }, [granted, router])

  if (!OWN.test(pathname)) redirect("/audit/audits")
  const ended = [op.me.error, first.error].some((e) => e instanceof ApiError && e.status === 401)
  if (ended) return <Ended />
  if (op.live && op.me.data && !op.role && !op.externalAuditor) return <NoRole username={op.session.username} />
  if (first.isPending) return <OutsideSkeleton />

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-md print:hidden">
        {/* White on the accent in both themes. */}
        <Link
          href="/audit/audits"
          className="flex size-7 shrink-0 items-center justify-center bg-sidebar-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-primary"
        >
          <ShieldIcon className="size-4" />
          <span className="sr-only">Your audits</span>
        </Link>
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap">
            {auditId ? (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink render={<Link href="/audit/audits" />}>Audits</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="truncate">{audit.data?.name ?? "Audit"}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            ) : (
              <BreadcrumbItem>
                <BreadcrumbPage>Audits</BreadcrumbPage>
              </BreadcrumbItem>
            )}
          </BreadcrumbList>
        </Breadcrumb>
        <OutsideAccountMenu />
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 pb-8">{children}</main>
    </div>
  )
}

/** Who is signed in, as an outside auditor, the theme, and the way out. */
function OutsideAccountMenu() {
  const op = useOperator()
  const keycloakUrl = useSessionStore((s) => s.settings.keycloakUrl)
  const { theme, toggle } = useTheme()
  const router = useRouter()
  const logout = React.useRef<HTMLFormElement>(null)
  const signOut = () => {
    if (op.live) logout.current?.requestSubmit()
    else router.push("/login")
  }
  const initials = op.session.initials
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-lg" />}>
          <span aria-hidden className="flex size-7 items-center justify-center bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground">
            {initials}
          </span>
          <span className="sr-only">{op.session.name}: account</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-60" align="end" sideOffset={4}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="grid px-1.5 py-1.5 text-left text-sm leading-tight">
                <span className="truncate font-medium text-foreground">{op.session.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {op.session.username} · {EXTERNAL_AUDITOR}
                </span>
              </div>
              <p className="px-1.5 pb-1.5 text-xs text-muted-foreground">Signs out after {Math.round(op.session.idleSeconds / 60)} min idle</p>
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
            Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <form ref={logout} action="/api/auth/logout" method="post" hidden />
    </>
  )
}

/** The shape of the outside auditor's console while its first read is in. */
function OutsideSkeleton() {
  return (
    <div role="status" className="flex min-h-svh flex-col bg-background">
      <span className="sr-only">Reading your audits…</span>
      <div aria-hidden className="flex h-14 items-center gap-3 border-b px-4">
        <Skeleton className="size-7" />
        <Skeleton className="h-4 w-24" />
      </div>
      <div aria-hidden className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <Skeleton className="h-64" />
      </div>
    </div>
  )
}

/** The session ended under an open page: back to sign in. */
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
        <EmptyDescription>Sign in again to carry on.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <a href="/api/auth/login" className={cn(buttonVariants())}>
          Sign in
        </a>
      </EmptyContent>
    </Empty>
  )
}
