"use client"

import * as React from "react"
import Link from "next/link"
import { BotIcon, CheckIcon, MessageSquareIcon, PlugIcon, ShieldIcon, TerminalIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { agentPath } from "@/components/console/agent/params"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { useTurnOnTask } from "@/hooks/use-agent"
import { useOperator } from "@/hooks/use-console"
import { useGuardian } from "@/hooks/use-guardian"
import { useAnswerOnboarding } from "@/hooks/use-me"
import { CLIENTS, type ClientId } from "@/lib/guardian/agent-clients"
import { useSessionStore } from "@/stores/session"

/** The AI clients offered, in the order a person most likely has one. */
const OFFERED: { id: ClientId; name: string; where: string; icon: React.ReactNode }[] = [
  { id: "claude", name: "Claude", where: "Web and desktop", icon: <MessageSquareIcon aria-hidden className="size-4" /> },
  { id: "claude-code", name: "Claude Code", where: "In a terminal", icon: <TerminalIcon aria-hidden className="size-4" /> },
  { id: "chatgpt", name: "ChatGPT", where: "Business plans", icon: <BotIcon aria-hidden className="size-4" /> },
  { id: "other", name: "Other MCP client", where: "Streamable HTTP", icon: <PlugIcon aria-hidden className="size-4" /> },
]

/**
 * The account setup a person has been through by now: Keycloak asked the first two before the console, or, on a
 * brokered stack, the agency's own identity provider signed them in, its steps its own.
 */
const SETUP = {
  standalone: [
    { name: "Password", done: true },
    { name: "Two-factor", done: true },
    { name: "Connect your AI", done: false },
  ],
  brokered: [
    { name: "Signed in", done: true },
    { name: "Connect your AI", done: false },
  ],
}

/**
 * Kept for this browser session, for this account alone, when the answer could not be: the console opens all the
 * same, and the step is offered again at the next sign-in (`ONBOARDING_LATER` in `lib/server/session.ts`).
 */
const laterCookie = (subject: string) =>
  `guardian_onboarding_later=${encodeURIComponent(subject)}; path=/; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`

/** The agent's account, once made: its secret only the time it is made, as the API answers it once. */
interface Made {
  clientId: string
  secret: string | null
}

/**
 * A new account's first sign-in ends here: connect an AI agent, or skip.
 * Choosing an AI makes the person's agent, with the task every role may turn
 * on (hunting their nodes' traffic), its realms what their role gives it; the
 * answer, either way, is kept with the account (`PUT /auth/me/onboarding`), so
 * the step is asked once. Agent keeps its own steps for everything after.
 */
export function WelcomeView() {
  // The store is the browser's alone (`SessionHydrator`): drawn once it holds the session, as the console's pages are.
  const browser = React.useSyncExternalStore(
    noChange,
    () => true,
    () => false
  )
  return browser ? <Welcome /> : null
}

const noChange = () => () => {}

function Welcome() {
  // Who they are, and the guardian's name: none of the fleet, which this step has no use for.
  const { session } = useOperator()
  const guardian = useGuardian({ poll: false })
  const apiUrl = useSessionStore((s) => s.settings.apiUrl)
  const steps = SETUP[useSessionStore((s) => s.settings.identityMode) === "brokered" ? "brokered" : "standalone"]
  const mcpUrl = `${apiUrl.replace(/\/+$/, "")}/mcp`
  const turnOn = useTurnOnTask()
  const answer = useAnswerOnboarding()
  const [client, setClient] = React.useState<ClientId | null>(null)
  const [made, setMade] = React.useState<Made | null>(null)
  const [error, setError] = React.useState("")
  const setup = CLIENTS.find((c) => c.id === client)
  const chosen = OFFERED.find((c) => c.id === client)
  const first = session.name.split(/[\s.]/)[0] ?? ""

  async function choose(id: ClientId) {
    setClient(id)
    if (made || turnOn.isPending) return
    setError("")
    try {
      // Made once: the secret comes in this answer and never again. An agent made before keeps its own.
      const change = await turnOn.mutateAsync({ task: "hunt" })
      if (!change.account) throw new Error("Couldn't make your agent's account. Try again from Agent.")
      setMade({ clientId: change.account.clientId, secret: change.clientSecret ?? null })
      turnOn.reset()
      // The agent is made: that is the answer, kept now, so a tab closed before Finish is not asked again.
      answer.mutate("connected")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  async function done(outcome: "connected" | "skipped") {
    setError("")
    try {
      await answer.mutateAsync(outcome)
    } catch {
      // Not kept: the console opens all the same, and the step comes back at the next sign-in.
      document.cookie = laterCookie(session.subject)
    }
    // A load of its own: the console's layout reads the session afresh, and none of this step stays mounted.
    window.location.replace("/overview")
  }

  const busy = turnOn.isPending || answer.isPending

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex items-center px-6 py-4">
        <span className="inline-flex items-center gap-2.5 text-sm font-medium">
          <span className="flex size-8 items-center justify-center bg-primary text-primary-foreground">
            <ShieldIcon aria-hidden className="size-4" />
          </span>
          {guardian.data?.guardianName ?? "Guardian"}
        </span>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 pt-6 pb-12 sm:pt-12">
        <ol aria-label="Account setup" className={cn("grid gap-2 text-xs", steps.length === 3 ? "grid-cols-3" : "grid-cols-2")}>
          {steps.map((s) => (
            <li key={s.name} className="flex flex-col gap-2" aria-current={s.done ? undefined : "step"}>
              <span
                aria-hidden
                className={cn(
                  "h-1",
                  s.done ? "bg-primary dark:bg-sidebar-primary" : "bg-primary/35 dark:bg-sidebar-primary/35"
                )}
              />
              <span
                className={cn(
                  "inline-flex items-center gap-1",
                  s.done ? "text-muted-foreground" : "font-medium text-foreground"
                )}
              >
                {s.done && <CheckIcon aria-hidden className="size-3.5 text-primary dark:text-sidebar-primary" />}
                {s.name}
              </span>
            </li>
          ))}
        </ol>

        <div className="flex flex-col gap-2">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            {first ? `${first}, connect your AI` : "Connect your AI"}
            <InfoTip label="About your AI agent">
              Your agent reaches guardian over MCP with an account of its own. It hunts the flow records of your nodes and
              reports what it finds on Agent, and never holds more than you do. You can change all of it later from
              Agent.
            </InfoTip>
          </h1>
          <p className="text-sm text-muted-foreground">It watches your nodes&apos; traffic and tells you what looks wrong.</p>
        </div>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-3 text-sm font-medium">Which AI do you use?</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {OFFERED.map((c) => {
              const on = client === c.id
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  disabled={answer.isPending}
                  onClick={() => void choose(c.id)}
                  className={cn(
                    "flex min-h-24 flex-col items-start justify-between gap-3 border bg-card p-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
                    on && "border-primary ring-1 ring-primary dark:border-sidebar-primary dark:ring-sidebar-primary"
                  )}
                >
                  <span
                    className={cn(
                      "flex size-8 items-center justify-center bg-muted",
                      on && "bg-primary text-primary-foreground"
                    )}
                  >
                    {c.icon}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-sm font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.where}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </fieldset>

        {chosen && setup && (
          <section aria-label={`Set up ${chosen.name}`} className="flex flex-col gap-4 border bg-card p-4">
            {!made ? (
              turnOn.isPending && (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner aria-hidden />
                  Making your agent&apos;s account…
                </p>
              )
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Secret
                    <InfoTip label="About the secret">
                      {made.secret
                        ? "Shown once. A new one can be made from Agent, which cuts off every client using the old one."
                        : "Your agent was made before, and its secret shown then. A new one can be made from Agent."}
                    </InfoTip>
                  </span>
                  {made.secret ? (
                    <div className="flex items-center gap-2 bg-muted/60 px-3 py-2 font-mono text-sm">
                      <span data-sensitive className="min-w-0 flex-1 truncate select-all">
                        {made.secret}
                      </span>
                      <CopyButton value={made.secret} label="Copy the secret" />
                    </div>
                  ) : (
                    <Link href={agentPath()} className="text-sm font-medium underline underline-offset-3 hover:no-underline">
                      Make a new secret on Agent
                    </Link>
                  )}
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {setup.oauth ? "Add it as a custom connector" : "Paste in a terminal"}
                    <InfoTip label={`About ${chosen.name}`}>{setup.note}</InfoTip>
                  </span>
                  <div className="relative">
                    <CodeBlock lines={setup.text({ mcpUrl, clientId: made.clientId }).split("\n")} className="pr-10" />
                    <CopyButton
                      value={setup.text({ mcpUrl, clientId: made.clientId })}
                      label={`Copy the ${setup.label} setup`}
                      className="absolute top-1.5 right-1.5 dark"
                    />
                  </div>
                </div>
              </>
            )}
          </section>
        )}

        {error && <ProblemText>{error}</ProblemText>}

        <div className="flex items-center justify-end gap-2">
          {/* Once the agent is made, skipping would say it was not: Finish is the way on. */}
          {!made && (
            <Button variant="outline" disabled={busy} onClick={() => void done("skipped")}>
              Skip for now
            </Button>
          )}
          <Button disabled={busy || !made} onClick={() => void done("connected")}>
            {answer.isPending && answer.variables === "connected" && <Spinner data-icon="inline-start" aria-hidden />}
            Finish
          </Button>
        </div>
      </main>
    </div>
  )
}
