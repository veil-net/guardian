"use client"

import * as React from "react"
import { BotIcon } from "lucide-react"
import { cn } from "cn"

import { AuthAlert, AuthCard, AuthFootnote } from "@/components/login-form"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useAnswerLink, useLinkPreview } from "@/hooks/use-agent"
import { mayDo, mayNotDo, signInHref } from "@/lib/guardian/agent-link"
import type { ApiAuthorizeRequest, ApiLinkPreview, ApiLinkRefusal } from "@/lib/guardian/api-types"
import { listWords } from "@/lib/guardian/format"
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
    <AuthCard>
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
    </AuthCard>
  )
}

function Problem({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <AuthAlert>{children}</AuthAlert>
    </>
  )
}

/**
 * What a refusal from the API says, in the page's own sentences: the API's
 * message for a 400 quotes the request's client id or return address, which
 * whoever wrote the link chose, so it is never shown here.
 */
function refusalWords(e: unknown): { title: string; line: string } {
  if (e instanceof ApiError && e.status === 401)
    return { title: "Your session has ended", line: "Reload this page to sign in again." }
  if (e instanceof ApiError && e.status === 400)
    return {
      title: "This client can’t be linked",
      line: "Its client id or return address isn’t your agent’s, or the agent’s account is disabled or expired. Check them on your Agent page, then start again from the AI client.",
    }
  return {
    title: "The request couldn’t be checked",
    line: "Guardian could not check this request just now. Try again in a moment.",
  }
}

/** Signed out: the client's request waits while the person signs in, and comes back here. */
export function LinkSignIn({ next }: { next: string }) {
  return (
    <LinkCard>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to link an AI client</h1>
        <p className="text-sm text-muted-foreground">
          An AI client asks to act as your agent. Sign in, and you will be asked to approve it.
        </p>
      </div>
      <div className="mt-auto flex flex-col gap-3">
        <a href={signInHref(next)} className={cn(buttonVariants({ size: "lg" }), "h-10 w-full")}>
          Sign in
        </a>
        <AuthFootnote>The client never receives your password.</AuthFootnote>
      </div>
    </LinkCard>
  )
}

/** Keycloak cannot be reached just now: the person is signed in, but cannot be told so yet. */
export function LinkUnavailable() {
  return (
    <LinkCard>
      <Problem title="Sign-in is unavailable for a moment">
        Guardian cannot reach its sign-in service just now. Reload this page in a moment.
      </Problem>
    </LinkCard>
  )
}

/** A role with no agent here: an auditor, or a user while Protect is off. */
export function LinkRoleRefused({ signer }: { signer: LinkSigner }) {
  return (
    <LinkCard signer={signer}>
      <Problem title="Your role can’t link an AI agent">
        Your role has no AI agent of its own on this stack, so there is nothing to link.
      </Problem>
    </LinkCard>
  )
}

/** The request names a parameter more than once (RFC 6749 3.1): it is refused rather than one value chosen. */
export function LinkRepeated({ signer, params }: { signer?: LinkSigner; params: string[] }) {
  return (
    <LinkCard signer={signer}>
      <Problem title="This link request isn’t valid">
        It names <span className="font-mono">{listWords(params)}</span> more than once. Start the link again from the AI
        client.
      </Problem>
    </LinkCard>
  )
}

/**
 * The request's client id or return address fails basic Guardian OAuth syntax
 * (`guardian-sa-*` client id, https or loopback http return address with no
 * fragment or credentials). Refused with static words before sign-in.
 */
export function LinkInvalid({ signer }: { signer?: LinkSigner }) {
  return (
    <LinkCard signer={signer}>
      <Problem title="This client can’t be linked">
        Its client id or return address isn’t valid for a Guardian agent. Check them on your Agent page, then start
        again from the AI client.
      </Problem>
    </LinkCard>
  )
}

/**
 * A request longer than the API takes, or than a sign-in carries back here
 * (`authorizeQuery`): no client sends one, so it is refused before the person
 * signs in or the API is asked.
 */
export function LinkTooLong({ signer }: { signer?: LinkSigner }) {
  return (
    <LinkCard signer={signer}>
      <Problem title="This link request is too long">
        It is longer than an AI client’s request, so it can’t be checked. Start the link again from the AI client.
      </Problem>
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
  /** Which answer is on its way. */
  busy: boolean | null
}) {
  const { client, agent } = preview
  const may = mayDo(agent.scopes)
  const mayNot = mayNotDo(agent.scopes)
  const realms =
    agent.realmScope === "all"
      ? "All realms"
      : agent.realmScope === "owned-nodes"
        ? "Your own nodes"
        : agent.realmScope === "own-created"
          ? "Realms it created"
          : `${agent.realmIds.length} ${agent.realmIds.length === 1 ? "realm" : "realms"}`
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
            may.read.length > 0 && `read ${listWords(may.read)}`,
            may.write.length > 0 && `read and write ${listWords(may.write)}`,
          ]
            .filter(Boolean)
            .join("; ")
            .replace(/^./, (c) => c.toUpperCase())}
        </Row>
        <Row label="It may not">{listWords(mayNot).replace(/^./, (c) => c.toUpperCase())}</Row>
      </dl>
      <div className="mt-auto flex flex-col gap-3">
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="lg" disabled={busy !== null} onClick={() => onAnswer(false)}>
            {busy === false && <Spinner />}
            {busy === false ? "Denying…" : "Deny"}
          </Button>
          <Button size="lg" disabled={busy !== null} onClick={() => onAnswer(true)}>
            {busy === true && <Spinner />}
            {busy === true ? "Approving…" : "Approve link"}
          </Button>
        </div>
        <p className="inline-flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <BotIcon aria-hidden className="size-3 shrink-0" />
          Unlink it any time on your Agent page.
        </p>
      </div>
    </>
  )
}

/** Signed in: the question, then the answer sent back to the client. */
export function LinkApproval({ request, signer }: { request: ApiAuthorizeRequest; signer: LinkSigner }) {
  const preview = useLinkPreview(request)
  const answer = useAnswerLink()
  // The answer the API took: the page says so only once it has.
  const [answered, setAnswered] = React.useState<boolean | null>(null)
  const client = preview.data && "client" in preview.data ? preview.data.client : "The client"

  function onAnswer(approve: boolean) {
    answer.mutate(
      { ...request, approve },
      {
        onSuccess: ({ redirectTo }) => {
          setAnswered(approve)
          window.location.assign(redirectTo)
        },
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
    const words = refusalWords(e)
    // A 403 is the owner check's: the agent is someone else's, whom the API names.
    body =
      e instanceof ApiError && e.status === 403 ? (
        <Problem title="Only the agent’s owner can link it">{e.message}</Problem>
      ) : (
        <Problem title={words.title}>{words.line}</Problem>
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
        <h1 className="text-2xl font-semibold tracking-tight">Link approved</h1>
        <p className="flex items-center gap-2 text-sm">
          <Spinner />
          Returning you to {client}, which finishes the link.
        </p>
        <p className="text-sm text-muted-foreground">Unlink it any time on your Agent page.</p>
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
          <AuthAlert>
            Your answer wasn’t sent.{" "}
            {answer.error instanceof ApiError && answer.error.status === 403
              ? answer.error.message
              : refusalWords(answer.error).line}
          </AuthAlert>
        )}
        <Question
          preview={preview.data}
          onAnswer={onAnswer}
          busy={answer.isPending ? (answer.variables?.approve ?? null) : null}
        />
      </>
    )
  }
  return <LinkCard signer={signer}>{body}</LinkCard>
}
