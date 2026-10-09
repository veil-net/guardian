"use client"

import * as React from "react"
import { CircleAlertIcon } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { ApiError } from "@/lib/query"
import { useConsole, useRetryConsole } from "@/hooks/use-console"
import { NoRole } from "@/components/console/no-role"

/**
 * Holds the console back until the first read of the fleet is in, so no page
 * renders half a picture. A session that ended leads back to sign-in; any other
 * failure says what the API said and offers to try again.
 */
export function ConsoleGate({ children }: { children: React.ReactNode }) {
  const g = useConsole()
  const retry = useRetryConsole()
  const { pending, error } = g.status

  if (error) {
    const ended = error instanceof ApiError && error.status === 401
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

  // An admin took this account's role away while it was signed in.
  if (g.noRole) return <NoRole username={g.session.username} />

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
