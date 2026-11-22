"use client"

/**
 * The console's shared states, one pattern per job, so every page says the
 * same thing the same way: a list with nothing in it yet and the action that
 * fills it (`EmptyState`); a page a role may not read (`RoleRequired`); a
 * read that failed, in its own panel, with Retry (`ReadError`); a
 * deployment-wide condition under the page's header (`Banner`). What a search
 * or filter leaves empty is `NoMatch` (`data-toolbar.tsx`), and a read in
 * flight is `Loading` (`primitives.tsx`), in the shape of what is coming.
 */
import * as React from "react"
import { CircleAlertIcon, LockIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"
import { cn } from "cn"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { InfoTip } from "@/components/console/info-tip"

/**
 * Nothing here yet: the mark of what is missing on the muted square, what is
 * missing as its title (the why behind it in `info`), one line of what fills
 * it, the action that does, and a note under it. `heading` makes the title a
 * heading of that level, where it stands for a page.
 */
export function EmptyState({
  icon,
  title,
  info,
  children,
  action,
  note,
  heading,
  className,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  info?: { label: string; text: React.ReactNode }
  /** What fills it, in a line. */
  children?: React.ReactNode
  /** The one action that fills it, or what to do instead (a command, a link). */
  action?: React.ReactNode
  /** A muted line under the action. */
  note?: React.ReactNode
  heading?: 1 | 2 | 3
  className?: string
}) {
  return (
    <Empty className={cn("gap-3 p-6", className)}>
      <EmptyHeader className="max-w-sm gap-1">
        {icon && (
          <EmptyMedia variant="icon" className="mb-2 size-10 bg-muted text-muted-foreground [&_svg:not([class*='size-'])]:size-5">
            {icon}
          </EmptyMedia>
        )}
        <EmptyTitle
          role={heading ? "heading" : undefined}
          aria-level={heading}
          className="flex items-center justify-center gap-1 text-base font-semibold"
        >
          {title}
          {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
        </EmptyTitle>
        {children && <EmptyDescription className="text-foreground/60">{children}</EmptyDescription>}
      </EmptyHeader>
      {(action || note) && (
        <EmptyContent className="max-w-md gap-3">
          {action}
          {note && <p className="max-w-80 text-xs text-muted-foreground">{note}</p>}
        </EmptyContent>
      )}
    </Empty>
  )
}

/** The card an empty state stands in for a page's panel. */
export const emptyCard = "flex-none bg-card py-12 ring-1 ring-foreground/10"

/**
 * A page the operator's role may not read: "Auditor role required" and who
 * may, on its card under the page's header.
 */
export function RoleRequired({ title = "Auditor role required", children }: { title?: string; children: React.ReactNode }) {
  return (
    <EmptyState icon={<LockIcon />} title={title} className={emptyCard}>
      {children}
    </EmptyState>
  )
}

/** What a query hook hands back that a failed read needs: its error, and the way to ask again. */
export interface Retryable {
  refetch: () => unknown
  isFetching: boolean
}

/** Several reads asked again as one: Retry on a panel that reads one realm at a time. */
export function retryAll(reads: Retryable[]): Retryable {
  return { refetch: () => Promise.all(reads.map((r) => r.refetch())), isFetching: reads.some((r) => r.isFetching) }
}

/**
 * A read that failed, in the panel it was for: the rest of the page still
 * works. What could not be loaded as its title, the API's own words under it,
 * Retry when the read can be asked again, and the answer's status in mono.
 */
export function ReadError({
  title,
  error,
  retry,
  className,
}: {
  /** What failed, in the page's words: "Node state could not be loaded". */
  title: string
  error: Error | string | null | undefined
  retry?: Retryable
  className?: string
}) {
  const message = typeof error === "string" ? error : error?.message
  const status = typeof error === "object" && error && "status" in error ? (error as { status?: number }).status : undefined
  return (
    <div role="alert" className={cn("flex gap-3 p-4 text-sm", className)}>
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="font-semibold">{title}</span>
        {message && <span className="text-foreground/60 wrap-anywhere">{message}</span>}
        {(retry || status) && (
          <span className="mt-1.5 flex flex-wrap items-center gap-3">
            {retry && (
              <Button variant="outline" size="sm" onClick={() => void retry.refetch()} disabled={retry.isFetching}>
                {retry.isFetching ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
                {retry.isFetching ? "Retrying…" : "Retry"}
              </Button>
            )}
            {status ? <span className="font-mono text-xs text-muted-foreground">HTTP {status}</span> : null}
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * A condition of the whole deployment, under the page's header: its level's
 * tint with a rule down its left, the condition in bold, what it means under
 * it, a detail in mono, and its link or Dismiss. A blocking state (`bad`) is
 * an alert and cannot be dismissed; the rest are a status.
 */
export function Banner({
  tone = "default",
  title,
  children,
  detail,
  action,
  className,
}: {
  tone?: "bad" | "default"
  title: React.ReactNode
  children?: React.ReactNode
  /** The API's own words for it, in mono. */
  detail?: React.ReactNode
  /** Its link, and Dismiss where it may be. */
  action?: React.ReactNode
  className?: string
}) {
  const bad = tone === "bad"
  const Icon = bad ? CircleAlertIcon : TriangleAlertIcon
  return (
    <Alert
      variant={bad ? "destructive" : "default"}
      role={bad ? "alert" : "status"}
      className={cn(
        "gap-y-1 border-0 px-3.5 py-2.5 text-foreground print:hidden *:[svg]:text-foreground/60",
        // The tint is the level's, as a badge's is: the words stay the page's colour, at AA on it.
        "*:data-[slot=alert-description]:text-foreground",
        bad
          ? "bg-destructive/12 shadow-[inset_2px_0_0_var(--destructive)] *:[svg]:text-destructive dark:bg-destructive/26"
          : "bg-foreground/24 shadow-[inset_2px_0_0_var(--foreground)] dark:bg-foreground/16",
        className
      )}
    >
      <Icon aria-hidden />
      <AlertTitle className="font-semibold">{title}</AlertTitle>
      {(children || detail || action) && (
        <AlertDescription className="flex flex-col gap-1">
          {children && <p className="mb-0!">{children}</p>}
          {(detail || action) && (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {detail && <span className="font-mono text-xs text-foreground wrap-anywhere">{detail}</span>}
              {action}
            </span>
          )}
        </AlertDescription>
      )}
    </Alert>
  )
}

/** A banner's link: the page's colour, underlined, as the artboard draws it. */
export const bannerLink = "font-medium text-foreground underline underline-offset-3 hover:no-underline"

/**
 * What the console's layout hands to every page's pinned header: the
 * deployment's banners, drawn under it (`StickyHeader`). An outside auditor's
 * console has none, and its pages draw nothing there.
 */
export const BannerSlot = React.createContext<React.ReactNode>(null)
