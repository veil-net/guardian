"use client"

import * as React from "react"
import { CheckIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  ADMIN_ONLY,
  agentRealmOptions,
  BLOCK_TITLE,
  blockLine,
  checkInState,
  hasCheckedIn,
  NO_OPERATED_REALM,
  NO_SUB_REALM,
  roleMayTurnOn,
  TASK_LINE,
  withheldWords,
} from "@/components/console/agent/vocabulary"
import { CodeBlock } from "@/components/console/code-block"
import { CopyButton } from "@/components/console/copy-button"
import { ProblemText } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { EditButton, EditForm, InlineEdit, useEditing } from "@/components/console/inline-edit"
import { swap } from "@/components/console/motion"
import { Loading, Segmented, StatusDot } from "@/components/console/primitives"
import { serviceAccountStatus, useMcpUrl } from "@/components/console/service-account-dialogs"
import { ReadError, type Retryable } from "@/components/console/states"
import { SubRealmMultiSelect } from "@/components/console/sub-realm-multi-select"
import {
  useAgentAccount,
  useAgentLinks,
  useAgentTasks,
  useSetAgentCadence,
  useSetAgentRedirects,
  useSetBlockNodes,
  useTurnOffTask,
  useTurnOnTask,
  type TurnOn,
} from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { useMountedRef } from "@/hooks/use-latest"
import {
  AI_SCHEDULE,
  CADENCES,
  cadenceOf,
  CLIENTS,
  PROMPT_FILE,
  promptOf,
  SCHEDULES,
  setupPromptOf,
  TASK_WORD,
  type ClientId,
  type ScheduleId,
} from "@/lib/guardian/agent-clients"
import type {
  AgentTask,
  ApiAgentAccount,
  ApiAgentLink,
  ApiAgentTask,
  ApiServiceAccount,
} from "@/lib/guardian/api-types"
import { ago, DAY, fdate, fday, ftime, getNow, listWords, ms } from "@/lib/guardian/format"

/**
 * Setup, in the order a person does it: turn on what the agent does, connect
 * an AI client, choose how often, and have the AI schedule it. Each step is
 * ticked once it is done, and each is where its values are changed. `task`
 * is the one a link asked for (Discover's card asks for the plan's): turned
 * on first, or, once there is an account, offered first.
 */
export function AgentSetup({ task = "hunt", asked = false }: { task?: AgentTask; asked?: boolean }) {
  const g = useConsole()
  // An admin's, a manager's, or a user's, bounded to their own nodes.
  const may = g.isManager || g.isUserOnly
  const account = useAgentAccount(may)
  const tasks = useAgentTasks(may)
  const links = useAgentLinks(may && !!account.data?.account)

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
  const sa = a.account
  // Made, working, and doing something: a disabled or expired account, or one with every task off, is not done.
  const made = !!sa
  const working = !!sa && serviceAccountStatus(sa).active && !!a.tasks[task]
  const linked = (links.data?.length ?? 0) > 0
  const checkedIn = hasCheckedIn(tasks.data, task)
  // A failed read replaces the prompts and the schedule only while there are none:
  // a refetch that fails keeps what was read.
  const tasksError = tasks.data ? null : tasks.error
  return (
    <Card className="gap-0 py-0">
      <ol aria-label="Setup">
        <SetupStep n={1} done={working} title="Turn on what the agent does">
          <TurnOn account={a} task={task} asked={asked} />
        </SetupStep>
        <SetupStep n={2} done={linked || checkedIn} title="Connect your AI" off={!made}>
          {sa && <Connect account={a} sa={sa} links={links} />}
        </SetupStep>
        <SetupStep n={3} done={checkedIn} title="Choose how often" off={!made}>
          {made && (
            <HowOften
              account={a}
              task={task}
              tasks={tasks.data ?? []}
              pending={tasks.isPending}
              error={tasksError}
              stale={!!tasks.error}
              retry={tasks}
            />
          )}
        </SetupStep>
        <SetupStep n={4} done={checkedIn} title="Have your AI schedule it" off={!made}>
          {made && (
            <Schedule
              account={a}
              task={task}
              tasks={tasks.data ?? []}
              pending={tasks.isPending}
              error={tasksError}
              retry={tasks}
            />
          )}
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
        {/* The heading says the step's number: the badge's is for the eye. */}
        {done ? <CheckIcon aria-hidden className="size-3.5" /> : <span aria-hidden>{n}</span>}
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

/**
 * Step 1: the account and how it stands, this product's task on or off (and
 * whether it may block nodes for `hunt`), and its secret. A task a link asked
 * for that is still off is offered first.
 */
function TurnOn({ account: a, task, asked }: { account: ApiAgentAccount; task: AgentTask; asked: boolean }) {
  const g = useConsole()
  const sa = a.account
  if (!sa)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {task === "quantum-safety"
            ? "Your PQC agent gets a scoped service account holding no more than you do."
            : "Your Intrusion Agent gets a scoped service account holding no more than you do."}
        </p>
        <div>
          <Button onClick={() => g.openModal({ kind: "agent-turn-on", task })}>
            {task === "quantum-safety" ? "Turn on PQC agent" : "Turn on the agent"}
          </Button>
        </div>
      </div>
    )
  const state = serviceAccountStatus(sa)
  // This product's task when already on and allowed: turning it on again is how the API re-scopes and renews the account.
  const again = a.tasks[task] && roleMayTurnOn(g.isAdmin, task) ? task : undefined
  const withheld = withheldWords(
    a.withheld,
    a.tasks[task] ? [task] : [],
    task === "hunt" ? a.blockNodes : false,
    a.mayHold,
    task
  )
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <span className="font-mono text-foreground">{sa.name}</span>
        {" · "}
        <AgentRealms sa={sa} task={again} productTask={task} />
        {" · "}
        <span className="inline-flex items-center gap-1.5 text-foreground">
          <StatusDot tone={state.tone} className="size-2" />
          {state.label}
        </span>
        <AccountExpiry sa={sa} />
      </div>
      {(!state.active || endsSoon(sa)) && (
        <AccountNotice sa={sa} label={state.label} paused={a.pausedByTasks} byAdmin={a.expiryByAdmin} task={again} />
      )}
      {withheld && (
        <div role="status" className="bg-muted/50 px-3 py-2 text-xs">
          {withheld}
        </div>
      )}
      {asked && !a.tasks[task] && roleMayTurnOn(g.isAdmin, task) && <AddTask task={task} />}
      <ul aria-label="What it does" className="flex flex-col divide-y border">
        <TaskSwitch task={task} on={a.tasks[task]} />
        {task === "hunt" && <BlockSwitch on={a.blockNodes} />}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => g.openServiceAccount(sa.id, true)}>
          Manage account
        </Button>
        <Button variant="outline" size="sm" onClick={() => g.openModal({ kind: "agent-rotate" })}>
          Rotate secret
        </Button>
      </div>
    </div>
  )
}

/** How near its end turning a task on renews the account: the API's `RENEW_WITHIN_MS`, compared as it does, in ms. */
const RENEW_WITHIN_MS = 30 * DAY

/** An active account within a month of its end: turning a task on renews it now. */
const endsSoon = (sa: ApiServiceAccount) =>
  !sa.expired && !!sa.expiresAt && ms(sa.expiresAt) - getNow() <= RENEW_WITHIN_MS

/**
 * Why no AI client can reach guardian as the agent, or soon will not, and how
 * that ends. An account expired or within a month of an end guardian gave is
 * renewed for a year by turning a task on, the one it already does when it
 * does one, an expired one with a new secret; an end an admin set is never
 * renewed so, and its owner moves it under Manage account; one guardian paused
 * because every task went off (the API's `pausedByTasks`) is enabled by
 * turning one on; one its owner or an admin disabled stays so, whatever its
 * tasks, until one of them enables it.
 */
function AccountNotice({
  sa,
  label,
  paused,
  byAdmin,
  task,
}: {
  sa: ApiServiceAccount
  label: string
  paused: boolean
  /** An admin set its end: turning a task on never renews it. */
  byAdmin: boolean
  task: AgentTask | undefined
}) {
  const g = useConsole()
  const turnOn = useTurnOnShowingSecret()
  const [error, setError] = React.useState("")
  async function renew(t: AgentTask) {
    setError("")
    try {
      const change = await turnOn.mutateAsync({ task: t })
      const after = change.account
      // Said from the answer: a turn-on the API did not renew it with says nothing it did not do.
      if (after?.expiresAt && ms(after.expiresAt) > ms(sa.expiresAt))
        g.flash("Your agent's account is renewed for a year.")
      // An admin set its end since this was drawn: the notice, drawn again from the answer, says who moves it.
      else if (!change.expiryByAdmin)
        setError("Its account was not renewed: the API renews it only within a month of its end.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  const renewal = byAdmin
    ? "An admin set its end: extend it under Manage account."
    : task
      ? sa.expired
        ? "Renew it for another year, with a new secret for your AI clients."
        : "Renew it for another year."
      : `Turn a task on to renew it for a year${sa.expired ? ", with a new secret for your AI clients" : ""}.`
  const words =
    label === "Disabled"
      ? paused
        ? "Its account is paused while every task is off: turn one on to enable it again."
        : "Its account is disabled: no AI client can reach guardian as it. Enable it again under Manage account."
      : label === "Expired"
        ? `Its account has expired: no AI client can reach guardian as it. ${renewal}`
        : `Its account expires on ${sa.expiresAt ? fdate(sa.expiresAt) : "soon"}, and its AI clients stop with it. ${renewal}`
  const renews = label !== "Disabled" && !byAdmin
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-xs",
        label === "Active" ? "bg-muted/50" : "bg-destructive/8"
      )}
    >
      <div className="min-w-0 flex-1">
        {words}
        {error && <ProblemText className="mt-1">{error}</ProblemText>}
      </div>
      {renews && task && (
        <Button size="sm" variant="outline" onClick={() => void renew(task)} disabled={turnOn.isPending}>
          {turnOn.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {turnOn.isPending ? "Renewing…" : "Renew"}
        </Button>
      )}
    </div>
  )
}

/**
 * The agent's realms at rest, and the pencil that changes them. The API
 * re-scopes the account when a task is turned on with realms, so the save
 * turns on again one it already does; with none on, the pencil says so.
 */
function AgentRealms({
  sa,
  task,
  productTask,
}: {
  sa: ApiServiceAccount
  task: AgentTask | undefined
  productTask: AgentTask
}) {
  const g = useConsole()
  const { editing, pencil, open, close } = useEditing()
  // A user's agent sees their own nodes, which nothing here changes.
  if (sa.realmScope === "owned-nodes") return <span>your own nodes</span>
  const words = sa.realmScope === "all" ? "all realms" : listWords(sa.realmIds.map((id) => g.realmById(id)?.name ?? id))
  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing && task ? (
        <RealmsForm key="edit" sa={sa} task={task} onDone={close} />
      ) : (
        <motion.span key="view" {...swap} className="inline-flex items-center gap-0.5">
          {words}
          <EditButton
            ref={pencil}
            label="the agent's realms"
            onClick={open}
            disabled={task ? undefined : `Turn ${productTask === "hunt" ? "Intrusion agent" : "PQC agent"} on first: its realms change with it.`}
          />
        </motion.span>
      )}
    </AnimatePresence>
  )
}

function RealmsForm({ sa, task, onDone }: { sa: ApiServiceAccount; task: AgentTask; onDone: () => void }) {
  const g = useConsole()
  const turnOn = useTurnOnShowingSecret()
  // A manager of some realms gives it some of those they operate; anyone else every realm or chosen sub-realms.
  const scoped = g.scopedManager
  const options = agentRealmOptions(g)
  const [scope, setScope] = React.useState<"all" | "specific">(!scoped && sa.realmScope === "all" ? "all" : "specific")
  // Only the realms it may still be given: one archived since, or no longer operated, is not sent again.
  const [ids, setIds] = React.useState<string[]>(() =>
    sa.realmScope === "specific" ? sa.realmIds.filter((id) => options.some((o) => o.id === id)) : []
  )
  const [error, setError] = React.useState("")
  // None to choose from: a manager of some realms operates none, or no sub-realm is left.
  const none = options.length === 0 ? (scoped ? NO_OPERATED_REALM : NO_SUB_REALM) : null

  async function save() {
    if (scope === "specific" && none) return setError(none)
    if (scope === "specific" && ids.length === 0) return setError("Choose at least one realm.")
    setError("")
    try {
      await turnOn.mutateAsync({ task, realmScope: scope, ...(scope === "specific" ? { realmIds: ids } : {}) })
      g.flash(
        scope === "all"
          ? "Your agent now sees every realm."
          : `Your agent now sees ${listWords(ids.map((id) => options.find((o) => o.id === id)?.name ?? id))}.`
      )
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <EditForm
      label="the agent's realms"
      onSubmit={() => void save()}
      onCancel={onDone}
      pending={turnOn.isPending}
      error={error}
      className="w-full basis-full py-1"
    >
      {!scoped && (
        <Segmented
          label="Realms it may see"
          value={scope}
          onValueChange={(v) => {
            setScope(v)
            setError("")
          }}
          items={[
            { value: "all", label: "All realms" },
            { value: "specific", label: "Chosen realms" },
          ]}
        />
      )}
      {scope === "specific" &&
        (none ? (
          <p className="text-xs text-muted-foreground">{none}</p>
        ) : (
          <SubRealmMultiSelect
            options={options}
            selectedIds={ids}
            onChange={(next) => {
              setIds(next)
              setError("")
            }}
          />
        ))}
    </EditForm>
  )
}

/** When the agent's account stops working: an account lasts a year from when it was made, or last renewed. */
function AccountExpiry({ sa }: { sa: ApiServiceAccount }) {
  if (!sa.expiresAt) return null
  return (
    <span>
      · {sa.expired ? "expired" : "expires"} <span className="font-mono tabular-nums">{fday(sa.expiresAt)}</span>
    </span>
  )
}

/**
 * Turning a task on from Setup. An expired account is renewed only with a new
 * secret, which the API answers once: it is shown as a rotation's is, since
 * the old one stopped with the account, and the mutation then lets go of it,
 * so it goes with the dialog (`gcTime: 0`) though the switch that asked stays.
 */
function useTurnOnShowingSecret() {
  const g = useConsole()
  const turnOn = useTurnOnTask()
  const mounted = useMountedRef()
  const mutateAsync = async (vars: TurnOn) => {
    const change = await turnOn.mutateAsync(vars)
    if (change.account && change.clientSecret) {
      if (mounted.current) {
        g.openModal({
          kind: "service-account-secret",
          name: change.account.name,
          clientId: change.account.clientId,
          clientSecret: change.clientSecret,
          rotated: true,
          next: "Its old secret stopped with the account: give this one to every AI client, on the Setup tab's step 2.",
        })
      } else {
        g.flash(`${change.account.name} renewed. Rotate its secret on Setup to see a new one.`)
      }
    }
    if (change.clientSecret) {
      turnOn.reset()
      return { ...change, clientSecret: undefined }
    }
    return change
  }
  return { isPending: turnOn.isPending, mutateAsync }
}

/** The task a link asked for, offered first: "Add plan and report to your agent". */
function AddTask({ task }: { task: AgentTask }) {
  const turnOn = useTurnOnShowingSecret()
  const g = useConsole()
  const [error, setError] = React.useState("")
  async function add() {
    setError("")
    try {
      await turnOn.mutateAsync({ task })
      g.flash(`${TASK_WORD[task]} turned on.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border bg-muted/50 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">Add {TASK_WORD[task].toLowerCase()} to your agent</span>
        {error ? <ProblemText>{error}</ProblemText> : <span className="text-xs text-foreground/60">{TASK_LINE[task]}</span>}
      </div>
      <Button onClick={() => void add()} disabled={turnOn.isPending} className="max-sm:w-full">
        {turnOn.isPending && <Spinner data-icon="inline-start" aria-hidden />}
        {turnOn.isPending ? "Adding…" : `Add ${TASK_WORD[task].toLowerCase()}`}
      </Button>
    </div>
  )
}

/**
 * One of step 1's switches: its title, its line (or the API's refusal), and
 * the switch. Left out for a role that may not turn it on while it is off; a
 * switch that is on can always be turned off, whatever the role is now.
 */
function SwitchRow({
  title,
  line,
  on,
  may,
  pending,
  change,
}: {
  title: string
  line: string
  on: boolean
  may: boolean
  pending: boolean
  change: (next: boolean) => Promise<unknown>
}) {
  const [error, setError] = React.useState("")
  const id = React.useId()
  const descId = `${id}-desc`
  if (!may && !on) return null

  async function flip(next: boolean) {
    setError("")
    try {
      await change(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2.5 max-md:min-h-14">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="cursor-pointer text-sm font-medium">
          {title}
        </label>
        {error ? (
          <ProblemText id={descId}>{error}</ProblemText>
        ) : (
          <span id={descId} className="text-xs text-muted-foreground">
            {line}
          </span>
        )}
      </div>
      {pending && <Spinner aria-label="Saving" />}
      <Switch
        id={id}
        checked={on}
        disabled={pending || (!may && !on)}
        aria-describedby={descId}
        aria-invalid={error ? true : undefined}
        onCheckedChange={(v) => void flip(v)}
      />
    </li>
  )
}

function TaskSwitch({ task, on }: { task: AgentTask; on: boolean }) {
  const g = useConsole()
  const turnOn = useTurnOnShowingSecret()
  const turnOff = useTurnOffTask()
  const may = roleMayTurnOn(g.isAdmin, task)
  return (
    <SwitchRow
      title={TASK_WORD[task]}
      // Still on for a role that no longer may: say why it can only go off.
      line={may || !on ? TASK_LINE[task] : `${TASK_LINE[task]} ${ADMIN_ONLY[task as "quantum-safety"]}`}
      on={on}
      may={may}
      pending={turnOn.isPending || turnOff.isPending}
      change={(next) => (next ? turnOn.mutateAsync({ task }) : turnOff.mutateAsync(task))}
    />
  )
}

function BlockSwitch({ on }: { on: boolean }) {
  const g = useConsole()
  const set = useSetBlockNodes()
  const may = roleMayTurnOn(g.isAdmin, "block")
  return (
    <SwitchRow
      title={BLOCK_TITLE}
      line={may || !on ? blockLine(on) : `${blockLine(on)} ${ADMIN_ONLY.block}`}
      on={on}
      may={may}
      pending={set.isPending}
      change={(next) => set.mutateAsync(next)}
    />
  )
}

/** Step 2: what to paste into each client, the clients linked by OAuth, and where they may return. */
function Connect({
  account: a,
  sa,
  links,
}: {
  account: ApiAgentAccount
  sa: ApiServiceAccount
  links: ReturnType<typeof useAgentLinks>
}) {
  const g = useConsole()
  const mcpUrl = useMcpUrl()
  const redirects = useSetAgentRedirects()
  const [client, setClient] = React.useState<ClientId>("claude-code")
  const c = CLIENTS.find((x) => x.id === client) ?? CLIENTS[0]
  const text = c.text({ mcpUrl, clientId: sa.clientId })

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
          Client ID <span className="font-mono text-foreground">{sa.clientId}</span>
          <CopyButton value={sa.clientId} label="Copy the client ID" />
        </span>
      </p>

      <div className="flex flex-col gap-2 border-t pt-3">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold">
          Linked clients
          <InfoTip label="About linked clients">
            Clients that sign in by OAuth, each approved by you once. Unlinking one refuses its next refresh; a token it
            already holds works until it expires. To cut every client off at once, rotate the secret.
          </InfoTip>
        </h3>
        <LinkedClients links={links} owner={g.session.username} />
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

function LinkedClients({ links, owner }: { links: ReturnType<typeof useAgentLinks>; owner: string }) {
  const g = useConsole()
  if (links.isPending) return <Loading label="Loading linked clients…" lines={1} />
  if (links.error) return <ReadError title="Linked clients could not be loaded" error={links.error} retry={links} />
  if (!links.data?.length)
    return (
      <p className="text-xs text-muted-foreground">
        None yet. A client that signs in by OAuth shows here once you approve it.
      </p>
    )
  return (
    <ul aria-label="Linked clients" className="divide-y border">
      {links.data.map((l: ApiAgentLink) => (
        <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <span className="min-w-0 flex-1 text-sm">
            <span className="font-medium">{l.client}</span>
            <span className="text-xs text-muted-foreground">
              {" "}
              · approved by {owner} {ftime(l.createdAt)} · last used {ago(l.usedAt)}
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
  )
}

/** Step 3: how often each task that is on is expected to run; overdue is judged against it, and step 4 schedules it so. */
function HowOften({
  account: a,
  task,
  tasks,
  pending,
  error,
  stale,
  retry,
}: {
  account: ApiAgentAccount
  task: AgentTask
  tasks: ApiAgentTask[]
  pending: boolean
  error: Error | null
  /** A later read failed: the cadences hold, but each check-in mark goes, as the header's does. */
  stale: boolean
  retry: Retryable
}) {
  if (pending) return <Loading label="Loading the schedule…" lines={2} />
  if (error) return <ReadError title="The schedule could not be loaded" error={error} retry={retry} />
  const on = tasks.filter((t) => t.task === task && a.tasks[t.task])
  if (!on.length)
    return <p className="text-xs text-muted-foreground">Turn {TASK_WORD[task].toLowerCase()} on in step 1 to choose how often it runs.</p>
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="How often" className="flex flex-col divide-y border">
        {on.map((t) => (
          <CadenceRow key={t.task} task={t} stale={stale} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Guardian marks a task overdue once twice this passes since a realm it covers was last checked in.
      </p>
    </div>
  )
}

type Way = "ai" | ScheduleId

/**
 * Step 4: a way to run each task that is on at its cadence, written only once
 * `/agent/tasks` has said it, never from a guess, since a hunt's prompt says
 * how far back to start. First the person's own AI, from a setup prompt that
 * carries the run's; then a scheduler of their own, which reads each run's
 * prompt from a file.
 */
function Schedule({
  account: a,
  task,
  tasks,
  pending,
  error,
  retry,
}: {
  account: ApiAgentAccount
  task: AgentTask
  tasks: ApiAgentTask[]
  pending: boolean
  error: Error | null
  retry: Retryable
}) {
  const [way, setWay] = React.useState<Way>("ai")
  if (pending) return <Loading label="Loading the prompts…" lines={2} />
  if (error) return <ReadError title="The prompts could not be loaded" error={error} retry={retry} />
  const on = tasks.filter((t) => t.task === task && a.tasks[t.task])
  if (!on.length) return <p className="text-xs text-muted-foreground">Turn {TASK_WORD[task].toLowerCase()} on in step 1 to schedule it.</p>
  const w = way === "ai" ? null : (SCHEDULES.find((x) => x.id === way) ?? SCHEDULES[0])
  const text = w?.text(on.map((t) => ({ task: t.task, minutes: t.cadenceMinutes })))
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label="Where it runs"
        value={way}
        onValueChange={setWay}
        items={[
          { value: "ai" as Way, label: AI_SCHEDULE.label },
          ...SCHEDULES.map((x) => ({ value: x.id as Way, label: x.label })),
        ]}
        className="max-w-full overflow-x-auto"
      />
      {w ? (
        <p className="text-xs text-muted-foreground">{w.note}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {AI_SCHEDULE.note}{" "}
          <InfoTip label="About scheduled tasks">
            {AI_SCHEDULE.more}
          </InfoTip>
        </p>
      )}
      {on.map(({ task: t, cadenceMinutes }) =>
        w ? (
          <PromptText
            key={t}
            title={`${TASK_WORD[t]}, saved as ${PROMPT_FILE[t]}`}
            prompt={promptOf(t, cadenceMinutes)}
            copyLabel={`Copy the ${TASK_WORD[t].toLowerCase()} prompt`}
          />
        ) : !AI_SCHEDULE.can(cadenceMinutes) ? (
          <p key={t} role="note" className="flex gap-2.5 bg-foreground/24 px-3 py-2.5 text-xs dark:bg-foreground/16">
            <StatusDot tone="default" className="mt-1 size-2" />
            <span>{AI_SCHEDULE.tooOften(t, cadenceMinutes)}</span>
          </p>
        ) : (
          <PromptText
            key={t}
            title={TASK_WORD[t]}
            prompt={setupPromptOf(t, cadenceMinutes)}
            copyLabel={`Copy the ${TASK_WORD[t].toLowerCase()} setup prompt`}
          />
        )
      )}
      {w && text && (
        <div className="relative">
          <CodeBlock lines={text.split("\n")} className="pr-10" />
          <CopyButton value={text} label={`Copy the ${w.label} setup`} className="absolute top-1.5 right-1.5 dark" />
        </div>
      )}
    </div>
  )
}

/** A prompt to copy, under its task's name: kept as written, its lines and all. */
function PromptText({ title, prompt, copyLabel }: { title: string; prompt: string; copyLabel: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-foreground/60">{title}</span>
        <CopyButton value={prompt} label={copyLabel} />
      </div>
      <p className="bg-muted px-3 py-2.5 text-sm/relaxed whitespace-pre-wrap">{prompt}</p>
    </div>
  )
}

function CadenceRow({ task: t, stale }: { task: ApiAgentTask; stale: boolean }) {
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
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">
          {TASK_WORD[t.task]}
        </label>
        {error ? (
          <ProblemText>{error}</ProblemText>
        ) : (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {stale ? (
              "Could not be read."
            ) : (
              <>
                <StatusDot tone={state.tone} className="size-2" />
                {state.word}
              </>
            )}
          </span>
        )}
      </div>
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
