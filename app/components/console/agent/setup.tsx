"use client"

import * as React from "react"
import { CheckIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { checkInState } from "@/components/console/agent/vocabulary"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { InfoTip } from "@/components/console/info-tip"
import { InlineEdit } from "@/components/console/inline-edit"
import { Blocked, Loading, Segmented, StatusDot } from "@/components/console/primitives"
import { ReadError, type Retryable } from "@/components/console/states"
import {
  useAgentAccount,
  useAgentLinks,
  useAgentTasks,
  useSetAgentCadence,
  useSetAgentRedirects,
  useSetBlockNodes,
  useTurnOffTask,
  useTurnOnTask,
} from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import {
  CADENCES,
  cadenceOf,
  CLIENTS,
  PROMPTS,
  SCHEDULES,
  TASK_WORD,
  type ClientId,
  type ScheduleId,
} from "@/lib/guardian/agent-clients"
import type { AgentTask, ApiAgentAccount, ApiAgentTask } from "@/lib/guardian/api-types"
import { ago, ftime, listWords } from "@/lib/guardian/format"

const TASKS: AgentTask[] = ["hunt", "quantum-safety"]

/** The MCP endpoint every client is given: the API's, at `/mcp`. */
export const useMcpUrl = () => {
  const g = useConsole()
  return `${g.deployment.apiUrl.replace(/\/+$/, "")}/mcp`
}

/**
 * Setup, in the order a person does it: turn on what the agent does, connect
 * an AI client, give it the prompt, and run it on a schedule. Each step is
 * ticked once it is done, and each is where its values are changed.
 */
export function AgentSetup({ task = "hunt" }: { task?: AgentTask }) {
  const g = useConsole()
  const account = useAgentAccount(g.isManager)
  const tasks = useAgentTasks(g.isManager)
  const links = useAgentLinks(g.isManager && !!account.data?.account)

  if (account.isPending)
    return <Loading label="Loading your agent…" lines={6} className="bg-card p-4 ring-1 ring-foreground/10" />
  if (account.error || !account.data)
    return (
      <ReadError
        title="Your agent could not be loaded"
        error={account.error}
        retry={account}
        className="bg-card ring-1 ring-foreground/10"
      />
    )

  const a = account.data
  const made = !!a.account
  const linked = (links.data?.length ?? 0) > 0
  const checkedIn = (tasks.data ?? []).some((t) => t.lastCheckIn)
  return (
    <Card className="gap-0 py-0">
      <ol aria-label="Setup">
        <SetupStep n={1} done={made} title="Turn on what the agent does">
          <TurnOn account={a} task={task} />
        </SetupStep>
        <SetupStep n={2} done={linked || checkedIn} title="Connect your AI" off={!made}>
          {made && <Connect account={a} />}
        </SetupStep>
        <SetupStep n={3} done={checkedIn} title="Give it the prompt" off={!made}>
          {made && <Prompt account={a} />}
        </SetupStep>
        <SetupStep n={4} done={checkedIn} title="Run it on a schedule" off={!made}>
          {made && <Schedule tasks={tasks.data ?? []} pending={tasks.isPending} error={tasks.error} retry={tasks} />}
        </SetupStep>
      </ol>
    </Card>
  )
}

function SetupStep({
  n,
  done,
  title,
  off = false,
  children,
}: {
  n: number
  done: boolean
  title: string
  off?: boolean
  children?: React.ReactNode
}) {
  const id = React.useId()
  return (
    <li
      aria-labelledby={id}
      className="grid grid-cols-[--spacing(7)_minmax(0,1fr)] gap-3 border-b px-4 py-4 last:border-b-0 max-sm:gap-2 max-sm:px-3 sm:px-5"
    >
      <span
        className={cn(
          "inline-flex size-6 items-center justify-center font-mono text-xs",
          done ? "bg-primary text-primary-foreground" : "bg-muted"
        )}
      >
        {done ? <CheckIcon aria-hidden className="size-3.5" /> : n}
        {done && <span className="sr-only">Done: </span>}
      </span>
      <div className="flex min-w-0 flex-col gap-3">
        <h2 id={id} className={cn("text-sm/6 font-semibold", off && "text-muted-foreground")}>
          {n}. {title}
        </h2>
        {off ? <p className="-mt-2 text-xs text-muted-foreground">After step 1.</p> : children}
      </div>
    </li>
  )
}

/** Step 1: the account, each task on or off, whether it may block nodes, and its secret. */
function TurnOn({ account: a, task }: { account: ApiAgentAccount; task: AgentTask }) {
  const g = useConsole()
  const sa = a.account
  if (!sa)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Your agent gets an account of its own, holding no more than you do. Every task uses it, so your AI client
          links once.
        </p>
        <div>
          <Button onClick={() => g.openModal({ kind: "agent-turn-on", task })}>Turn on the agent</Button>
        </div>
      </div>
    )
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        <span className="font-mono text-foreground">{sa.name}</span> ·{" "}
        {sa.realmScope === "all" ? "all realms" : listWords(sa.realmIds.map((id) => g.realmById(id)?.name ?? id))}
      </p>
      <ul aria-label="What it does" className="flex flex-col divide-y border">
        {TASKS.map((t) => (
          <TaskSwitch key={t} task={t} on={a.tasks[t]} />
        ))}
        <BlockSwitch on={a.blockNodes} />
      </ul>
      <div>
        <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "agent-rotate" })}>
          Rotate secret
        </Button>
      </div>
    </div>
  )
}

const TASK_LINE: Record<AgentTask, string> = {
  hunt: "Reads flow records and writes findings here.",
  "quantum-safety": "Reads the inventory and writes its analysis to Discover's plan and report.",
}

function TaskSwitch({ task, on }: { task: AgentTask; on: boolean }) {
  const g = useConsole()
  const turnOn = useTurnOnTask()
  const turnOff = useTurnOffTask()
  const [error, setError] = React.useState("")
  const id = React.useId()
  const may = task === "hunt" || g.isAdmin
  const pending = turnOn.isPending || turnOff.isPending

  async function change(next: boolean) {
    setError("")
    try {
      if (next) await turnOn.mutateAsync({ task })
      else await turnOff.mutateAsync(task)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const sw = <Switch id={id} checked={on} disabled={!may || pending} onCheckedChange={(v) => void change(v)} />
  return (
    <li className="flex items-center gap-3 px-3 py-2.5 max-md:min-h-14">
      <label htmlFor={id} className={cn("flex min-w-0 flex-1 flex-col gap-0.5", may && "cursor-pointer")}>
        <span className="text-sm font-medium">{TASK_WORD[task]}</span>
        <span className="text-xs text-muted-foreground">
          {error ? <span className="text-destructive">{error}</span> : TASK_LINE[task]}
        </span>
      </label>
      {pending && <Spinner aria-label="Saving" />}
      {may ? sw : <Blocked reason="Publishing Discover's plan and report is an admin's.">{sw}</Blocked>}
    </li>
  )
}

function BlockSwitch({ on }: { on: boolean }) {
  const g = useConsole()
  const set = useSetBlockNodes()
  const [error, setError] = React.useState("")
  const id = React.useId()

  async function change(next: boolean) {
    setError("")
    try {
      await set.mutateAsync(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const sw = (
    <Switch id={id} checked={on} disabled={!g.isAdmin || set.isPending} onCheckedChange={(v) => void change(v)} />
  )
  return (
    <li className="flex items-center gap-3 px-3 py-2.5 max-md:min-h-14">
      <label htmlFor={id} className={cn("flex min-w-0 flex-1 flex-col gap-0.5", g.isAdmin && "cursor-pointer")}>
        <span className="text-sm font-medium">Let it block nodes itself</span>
        <span className="text-xs text-muted-foreground">
          {error ? (
            <span className="text-destructive">{error}</span>
          ) : on ? (
            "On: it may block a node it finds attacking, and says so in the finding."
          ) : (
            "Off: it only suggests a block, and a person presses the button."
          )}
        </span>
      </label>
      {set.isPending && <Spinner aria-label="Saving" />}
      {g.isAdmin ? sw : <Blocked reason="Blocking nodes is an admin's.">{sw}</Blocked>}
    </li>
  )
}

/** Step 2: what to paste into each client, the clients linked by OAuth, and where they may return. */
function Connect({ account: a }: { account: ApiAgentAccount }) {
  const g = useConsole()
  const mcpUrl = useMcpUrl()
  const links = useAgentLinks(true)
  const redirects = useSetAgentRedirects()
  const [client, setClient] = React.useState<ClientId>("claude-code")
  const c = CLIENTS.find((x) => x.id === client) ?? CLIENTS[0]
  const text = c.text({ mcpUrl, clientId: a.account?.clientId ?? "" })

  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label="AI client"
        value={client}
        onValueChange={setClient}
        items={CLIENTS.map((x) => ({ value: x.id, label: x.label }))}
        className="max-w-full overflow-x-auto"
      />
      <p className="text-xs text-muted-foreground">{c.note}</p>
      <div className="relative">
        <CodeBlock lines={text.split("\n")} className="pr-10" />
        <CopyButton value={text} label={`Copy the ${c.label} setup`} className="absolute top-1.5 right-1.5 dark" />
      </div>
      <p className="text-xs text-muted-foreground">
        The client secret is shown once, when the account is made or its secret rotated.{" "}
        <span className="inline-flex items-center gap-1">
          Client ID <span className="font-mono text-foreground">{a.account?.clientId}</span>
          <CopyButton value={a.account?.clientId ?? ""} label="Copy the client ID" />
        </span>
      </p>

      <div className="flex flex-col gap-2 border-t pt-3">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold">
          Linked clients
          <InfoTip label="About linked clients">
            Clients that sign in by OAuth, each approved by you once. Unlinking one stops its tokens.
          </InfoTip>
        </h3>
        {links.isPending ? (
          <Loading label="Loading linked clients…" lines={1} />
        ) : links.error ? (
          <ReadError title="Linked clients could not be loaded" error={links.error} retry={links} />
        ) : !links.data?.length ? (
          <p className="text-xs text-muted-foreground">
            None yet. A client that signs in by OAuth shows here once you approve it.
          </p>
        ) : (
          <ul aria-label="Linked clients" className="divide-y border">
            {links.data.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{l.client}</span>
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    · approved by {g.session.username} {ftime(l.createdAt)} · last used {ago(l.usedAt)}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => g.openModal({ kind: "agent-unlink", linkId: l.id, client: l.client })}
                >
                  Unlink
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-1 text-xs">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            Allowed redirect addresses
            <InfoTip label="About redirect addresses">
              Where an AI client may send you back after you approve it, one per line: an https address, or http on this
              computer.
            </InfoTip>
          </span>
          <InlineEdit
            label="allowed redirect addresses"
            value={a.redirectUris.join("\n")}
            canEdit
            multiline
            validate={(next) => (next.split("\n").some((l) => l.trim()) ? null : "Keep at least one address.")}
            onSave={(next) =>
              redirects.mutateAsync(
                next
                  .split("\n")
                  .map((l) => l.trim())
                  .filter(Boolean)
              )
            }
            inputClassName="font-mono text-xs"
          >
            <ul className="flex flex-col font-mono">
              {a.redirectUris.map((u) => (
                <li key={u} className="break-all">
                  {u}
                </li>
              ))}
            </ul>
          </InlineEdit>
        </div>
      </div>
    </div>
  )
}

/** Step 3: the prompt for each task that is on, to copy. */
function Prompt({ account: a }: { account: ApiAgentAccount }) {
  const on = TASKS.filter((t) => a.tasks[t])
  if (!on.length) return <p className="text-xs text-muted-foreground">Turn a task on in step 1 to see its prompt.</p>
  return (
    <div className="flex flex-col gap-3">
      {on.map((t) => (
        <div key={t} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground/60">{TASK_WORD[t]}</span>
            <CopyButton value={PROMPTS[t]} label={`Copy the ${TASK_WORD[t].toLowerCase()} prompt`} />
          </div>
          <p className="bg-muted px-3 py-2.5 text-sm/relaxed">{PROMPTS[t]}</p>
        </div>
      ))}
    </div>
  )
}

/** Step 4: how often each task is expected (overdue is judged against it), and a way to run it that often. */
function Schedule({
  tasks,
  pending,
  error,
  retry,
}: {
  tasks: ApiAgentTask[]
  pending: boolean
  error: Error | null
  retry: Retryable
}) {
  const [way, setWay] = React.useState<ScheduleId>("cron")
  if (pending) return <Loading label="Loading the schedule…" lines={2} />
  if (error) return <ReadError title="The schedule could not be loaded" error={error} retry={retry} />
  const on = tasks.filter((t) => t.enabled)
  if (!on.length) return <p className="text-xs text-muted-foreground">Turn a task on in step 1 to schedule it.</p>
  const w = SCHEDULES.find((x) => x.id === way) ?? SCHEDULES[0]
  const text = w.text(on.map((t) => ({ task: t.task, minutes: t.cadenceMinutes })))
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label="How often" className="flex flex-col divide-y border">
        {on.map((t) => (
          <CadenceRow key={t.task} task={t} />
        ))}
      </ul>
      <Segmented
        label="Way to run it"
        value={way}
        onValueChange={setWay}
        items={SCHEDULES.map((x) => ({ value: x.id, label: x.label }))}
        className="max-w-full overflow-x-auto"
      />
      <p className="text-xs text-muted-foreground">{w.note}</p>
      <div className="relative">
        <CodeBlock lines={text.split("\n")} className="pr-10" />
        <CopyButton value={text} label={`Copy the ${w.label} setup`} className="absolute top-1.5 right-1.5 dark" />
      </div>
    </div>
  )
}

function CadenceRow({ task: t }: { task: ApiAgentTask }) {
  const set = useSetAgentCadence()
  const [error, setError] = React.useState("")
  const id = React.useId()
  const state = checkInState(t)
  const known = CADENCES.some((c) => c.minutes === t.cadenceMinutes)

  async function change(minutes: number) {
    setError("")
    try {
      await set.mutateAsync({ task: t.task, cadenceMinutes: minutes })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">
          {TASK_WORD[t.task]}
        </label>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {error ? (
            <span className="text-destructive">{error}</span>
          ) : (
            <>
              <StatusDot tone={state.tone} className="size-2" />
              {state.word}
            </>
          )}
        </span>
      </span>
      <span className="text-xs text-muted-foreground tabular-nums">{cadenceOf(t.cadenceMinutes).perDay}</span>
      {set.isPending && <Spinner aria-label="Saving" />}
      <NativeSelect
        id={id}
        size="sm"
        value={String(t.cadenceMinutes)}
        disabled={set.isPending}
        onChange={(e) => void change(Number(e.target.value))}
        className="max-sm:w-full"
      >
        {!known && (
          <NativeSelectOption value={String(t.cadenceMinutes)}>{cadenceOf(t.cadenceMinutes).label}</NativeSelectOption>
        )}
        {CADENCES.map((c) => (
          <NativeSelectOption key={c.minutes} value={String(c.minutes)}>
            {c.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </li>
  )
}
