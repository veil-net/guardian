"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CircleAlertIcon } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError } from "@/lib/query"
import { useConsole, useRetryConsole } from "@/hooks/use-console"
import { FleetPoller } from "@/components/console/fleet-poller"
import { NoRole } from "@/components/console/no-role"

/**
 * Holds the console back until the first read of the fleet is in, so no page
 * renders half a picture. A session that ended leads back to sign-in at any
 * time; any other failure of that first read says what the API said and offers
 * to try again.
 *
 * Once the console has shown, a later refresh that fails -- a 503 from a
 * restarting API, a 429 -- leaves it standing on the data it has, which the
 * next refresh replaces. Taking the whole console away for one failed poll
 * would turn a blip into an outage. So does a read that starts later: a
 * sub-realm just minted, a role that now reads more. Each loads in its own
 * place, and nothing open -- a dialog, a sheet -- is taken away.
 */
export function ConsoleGate({ children }: { children: React.ReactNode }) {
  const g = useConsole()
  const retry = useRetryConsole()
  const router = useRouter()
  const { pending, error } = g.status
  // Whether it has shown yet: state adjusted during render, React's pattern for
  // remembering something about earlier renders.
  const [shown, setShown] = React.useState(false)
  if (!shown && !pending && !error) setShown(true)
  const ended = error instanceof ApiError && error.status === 401
  // Its role of the ladder taken away while it holds guardian-external-auditor:
  // its console is now the outside auditor's, which the layout draws. Ask it again.
  const outside = g.noRole && g.externalAuditor
  React.useEffect(() => {
    if (outside) router.refresh()
  }, [outside, router])

  if (error && (ended || !shown)) {
    return (
      <Empty className="min-h-svh">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleAlertIcon />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={1}>
            {ended ? "Your session has ended" : "The console could not read the fleet"}
          </EmptyTitle>
          <EmptyDescription>{ended ? "Sign in again to carry on." : error.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {ended ? (
            <a href="/api/auth/login" className={buttonVariants()}>
              Sign in
            </a>
          ) : (
            <Button variant="outline" onClick={retry}>
              Try again
            </Button>
          )}
        </EmptyContent>
      </Empty>
    )
  }

  // An admin took this account's role away while it was signed in. Who it is
  // is still asked, so the console comes back if an admin gives it a role again;
  // nothing of the fleet is.
  if (g.noRole)
    return (
      <>
        <FleetPoller fleet={false} />
        {outside ? <ConsoleSkeleton label="Opening your audits…" /> : <NoRole username={g.session.username} />}
      </>
    )

  if (pending && !shown) return <ConsoleSkeleton />

  return children
}

/** The console's shape while its first read is in: the sidebar and a page, in placeholders. */
function ConsoleSkeleton({ label = "Reading the fleet…" }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-svh flex-1 bg-sidebar">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="hidden w-64 shrink-0 flex-col gap-2 p-4 md:flex">
        <Skeleton className="mb-4 h-8 w-40" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-6" />
        ))}
      </div>
      <div aria-hidden className="flex flex-1 flex-col gap-4 bg-background p-4 md:m-2 md:ml-0 md:rounded-xl md:shadow-sm">
        <Skeleton className="mt-14 h-8 w-48" />
        <Skeleton className="h-4 w-80 max-w-full" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-26" />
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    </div>
  )
}
