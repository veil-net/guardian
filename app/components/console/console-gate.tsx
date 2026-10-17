"use client"

import * as React from "react"
import { CircleAlertIcon } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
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
 * would turn a blip into an outage.
 */
export function ConsoleGate({ children }: { children: React.ReactNode }) {
  const g = useConsole()
  const retry = useRetryConsole()
  const { pending, error } = g.status
  // Whether it has shown yet: state adjusted during render, React's pattern for
  // remembering something about earlier renders.
  const [shown, setShown] = React.useState(false)
  if (!shown && !pending && !error) setShown(true)
  const ended = error instanceof ApiError && error.status === 401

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
  // is still asked, so the console comes back if an admin gives it a role again.
  if (g.noRole)
    return (
      <>
        <FleetPoller fleet={false} />
        <NoRole username={g.session.username} />
      </>
    )

  if (pending) {
    return (
      <div role="status" className="flex min-h-svh flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Reading the fleet…
      </div>
    )
  }

  return children
}
