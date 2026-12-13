"use client"

import * as React from "react"
import { BotIcon, CircleAlertIcon, LockIcon } from "lucide-react"
import { cn } from "cn"

import { AuthMarkPanel } from "@/components/login-form"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useAnswerLink, useLinkPreview } from "@/hooks/use-agent"
import { listed, mayDo, mayNotDo } from "@/lib/guardian/agent-link"
import type { ApiAuthorizeRequest, ApiLinkPreview, ApiLinkRefusal } from "@/lib/guardian/api-types"
import { ApiError } from "@/lib/query"

/** Who is signed in, as the page's first line says. */
export interface LinkSigner {
  username: string
  role: string | null
}

/**
 * The page an AI client sends a person to when they link it to their agent:
 * the sign-in page's card, the globe beside it, and in place of the form the
 * question -- which client, where it returns, which account it acts as, what
 * it may and may not do -- with Deny and Approve link.
 */
function LinkCard({ signer, children }: { signer?: LinkSigner; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-6">
      <Card className="overflow-hidden p-0">
        <CardContent className="grid p-0 md:min-h-150 md:grid-cols-[minmax(0,1fr)_25rem]">
          <div className="flex min-w-0 flex-col gap-6 p-6 md:px-12 md:py-10">
            <span className="text-xs font-medium text-muted-foreground">
              VeilNet Guardian
              {signer && (
                <>
                  {" · signed in as "}
                  <span className="font-mono">{signer.username}</span>
                  {signer.role && ` (${signer.role})`}
                </>
              )}
            </span>
            {children}
          </div>
          <AuthMarkPanel nodeCount={80} innerCount={22} speed={0.18} glow={1} />
        </CardContent>
      </Card>
    </div>
  )
}

function Problem({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <div
        role="alert"
        className="flex items-start gap-2.5 bg-destructive/12 px-3 py-2.5 text-sm dark:bg-destructive/26"
      >
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <span>{children}</span>
      </div>
    </>
  )
}

/** Signed out: the client's request waits while the person signs in, and comes back here. */
export function LinkSignIn({ next, host }: { next: string; host: string | null }) {
  return (
    <LinkCard>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to link an AI client</h1>
        <p className="text-sm text-muted-foreground">
          {host ? (
            <>
              An AI client at <span className="font-mono text-foreground">{host}</span> asks to act as your agent.
            </>
          ) : (
            "An AI client asks to act as your agent."
          )}{" "}
          Sign in, and you will be asked to approve it.
        </p>
      </div>
      <div className="mt-auto flex flex-col gap-3">
        <a
          href={`/api/auth/login?next=${encodeURIComponent(next)}`}
          className={cn(buttonVariants({ size: "lg" }), "h-10 w-full")}
        >
          Sign in
        </a>
        <p className="inline-flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <LockIcon aria-hidden className="size-3 shrink-0" />
          The client never receives your password.
        </p>
      </div>
    </LinkCard>
  )
}

/** The request had no client id or no return address: nothing can be sent back. */
export function LinkIncomplete({ signer }: { signer?: LinkSigner }) {
  return (
    <LinkCard signer={signer}>
      <Problem title="This link request is incomplete">
        It names no client id or no return address, so nothing can be sent back. Start the link again from the AI
        client.
      </Problem>
    </LinkCard>
  )
}

function Row({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0", mono && "font-mono break-all")}>{children}</dd>
    </>
  )
}

function Question({
  preview,
  onAnswer,
  busy,
}: {
  preview: ApiLinkPreview
  onAnswer: (approve: boolean) => void
  busy: boolean
}) {
  const { client, agent } = preview
  const may = mayDo(agent.scopes)
  const mayNot = mayNotDo(agent.scopes)
  const realms =
    agent.realmScope === "all"
      ? "All realms"
      : `${agent.realmIds.length} ${agent.realmIds.length === 1 ? "realm" : "realms"} you chose for it`
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Link {client} to your agent?</h1>
        <p className="text-sm text-muted-foreground">{client} will act as your agent’s account until you unlink it.</p>
      </div>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-sm">
        <Row label="Client">{client}</Row>
        <Row label="Returns to" mono>
          {preview.redirectUri}
        </Row>
        <Row label="Acts as" mono>
          {agent.name}
        </Row>
        <Row label="Realms">{realms}</Row>
        <Row label="It may">
          {[
            may.read.length > 0 && `read ${listed(may.read)}`,
            may.write.length > 0 && `read and write ${listed(may.write)}`,
          ]
            .filter(Boolean)
            .join("; ")
            .replace(/^./, (c) => c.toUpperCase())}
        </Row>
        <Row label="It may not">{listed(mayNot).replace(/^./, (c) => c.toUpperCase())}</Row>
      </dl>
      <div className="mt-auto flex flex-col gap-3">
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="lg" disabled={busy} onClick={() => onAnswer(false)}>
            Deny
          </Button>
          <Button size="lg" disabled={busy} onClick={() => onAnswer(true)}>
            {busy && <Spinner />}
            Approve link
          </Button>
        </div>
        <p className="inline-flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <BotIcon aria-hidden className="size-3 shrink-0" />
          Unlink it any time on Protect, Agent.
        </p>
      </div>
    </>
  )
}

/** Signed in: the question, then the answer sent back to the client. */
export function LinkApproval({ request, signer }: { request: ApiAuthorizeRequest; signer: LinkSigner }) {
  const preview = useLinkPreview(request)
  const answer = useAnswerLink()
  const [answered, setAnswered] = React.useState<boolean | null>(null)
  const client = preview.data && "client" in preview.data ? preview.data.client : "The client"

  function onAnswer(approve: boolean) {
    setAnswered(approve)
    answer.mutate(
      { ...request, approve },
      {
        onSuccess: ({ redirectTo }) => window.location.assign(redirectTo),
        onError: () => setAnswered(null),
      }
    )
  }

  let body: React.ReactNode
  if (preview.isPending) {
    body = (
      <div aria-busy className="flex flex-col gap-4">
        <Skeleton className="h-8 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  } else if (preview.isError) {
    const e = preview.error
    body =
      e instanceof ApiError && e.status === 403 ? (
        <Problem title="Only the agent’s owner can link it">{e.message}</Problem>
      ) : e instanceof ApiError && e.status === 400 ? (
        <Problem title="This client can’t be linked">{e.message}</Problem>
      ) : (
        <Problem title="The request couldn’t be checked">
          Guardian could not check this request just now. Try again in a moment.
        </Problem>
      )
  } else if ("error" in preview.data) {
    const refused: ApiLinkRefusal = preview.data
    body = (
      <>
        <Problem title="The client’s request isn’t valid">{refused.errorDescription}</Problem>
        <div className="mt-auto flex justify-end">
          <a href={refused.redirectTo} className={buttonVariants({ variant: "outline", size: "lg" })}>
            Return to the client
          </a>
        </div>
      </>
    )
  } else if (answered === true) {
    body = (
      <div className="flex flex-col gap-2" role="status">
        <h1 className="text-2xl font-semibold tracking-tight">{client} is linked</h1>
        <p className="flex items-center gap-2 text-sm">
          <Spinner />
          Returning you to {client}.
        </p>
        <p className="text-sm text-muted-foreground">Unlink it any time on Protect, Agent.</p>
      </div>
    )
  } else if (answered === false) {
    body = (
      <div className="flex flex-col gap-2" role="status">
        <h1 className="text-2xl font-semibold tracking-tight">Link denied</h1>
        <p className="text-sm text-muted-foreground">{client} is being told no. Nothing changed.</p>
      </div>
    )
  } else {
    body = (
      <>
        {answer.isError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 bg-destructive/12 px-3 py-2.5 text-sm dark:bg-destructive/26"
          >
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span>
              Your answer wasn’t sent.{" "}
              {answer.error instanceof ApiError ? answer.error.message : "Try again in a moment."}
            </span>
          </div>
        )}
        <Question preview={preview.data} onAnswer={onAnswer} busy={answer.isPending} />
      </>
    )
  }
  return <LinkCard signer={signer}>{body}</LinkCard>
}
