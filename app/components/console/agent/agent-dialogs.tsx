"use client"

import * as React from "react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { ChoiceList } from "@/components/console/choice-list"
import { ConsequenceList } from "@/components/console/consequence-list"
import { ProblemText, type FieldProblem } from "@/components/console/form-field"
import { InfoTip } from "@/components/console/info-tip"
import { StepsForm, StepsReview, stepsDialog, useSteps, type Step } from "@/components/console/steps"
import { SubRealmMultiSelect } from "@/components/console/sub-realm-multi-select"
import { agentAccountName } from "@/components/console/agent/account-name"
import {
  ADMIN_ONLY,
  agentRealmOptions,
  BLOCK_TITLE,
  blockLine,
  NO_OPERATED_REALM,
  roleMayTurnOn,
  TASK_LINE,
} from "@/components/console/agent/vocabulary"
import { useAgentAccount, useRotateAgentSecret, useTurnOnTask, useUnlinkClient } from "@/hooks/use-agent"
import { useConsole } from "@/hooks/use-console"
import { useLatest } from "@/hooks/use-latest"
import { TASK_WORD } from "@/lib/guardian/agent-clients"
import { AGENT_TASKS, agentNeeds, mayDo, mayNotDo } from "@/lib/guardian/agent-link"
import type { AgentTask } from "@/lib/guardian/api-types"
import { listWords } from "@/lib/guardian/format"

/** Where the account's secret goes next: Setup's second step. */
const NEXT = "Next: connect your AI client with these, on the Setup tab's step 2."

const STEPS: Step[] = [
  { id: "does", label: "What it does" },
  { id: "realms", label: "Realms" },
  { id: "review", label: "Review" },
]
/** A user's: their agent sees their own nodes, which is no choice to make, but said. */
const USER_STEPS: Step[] = STEPS.map((x) => (x.id === "realms" ? { ...x, label: "Nodes" } : x))

/**
 * Turning the person's agent on the first time: what it does, which realms it
 * sees, a review, then the account's secret, shown once. The account is the
 * person's own, capped at what they hold: a manager's sees the realms they
 * operate, hunts, and neither publishes Discover's plan nor blocks nodes.
 */
export function TurnOnAgentDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "agent-turn-on" ? modal : null
  const [shown, forget] = useLatest(mine)
  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className={stepsDialog}>{shown && <TurnOnForm first={shown.task} />}</DialogContent>
    </Dialog>
  )
}

function TurnOnForm({ first }: { first: AgentTask }) {
  const g = useConsole()
  const steps = useSteps(STEPS.length)
  const turnOn = useTurnOnTask()
  const [tasks, setTasks] = React.useState<Record<AgentTask, boolean>>({
    hunt: first === "hunt",
    "quantum-safety": first === "quantum-safety",
  })
  const [block, setBlock] = React.useState(false)
  const [scope, setScope] = React.useState<"all" | "specific">("all")
  const [realmIds, setRealmIds] = React.useState<string[]>([])
  const [error, setError] = React.useState("")
  const [problem, setProblem] = React.useState<FieldProblem | null>(null)
  const [pending, setPending] = React.useState(false)

  // A manager scoped to some realms has the ones they operate, and no choice; a user has their own nodes, and no
  // choice; anyone else chooses sub-realms.
  const options = agentRealmOptions(g)
  const fixed = g.scopedManager || g.isUserOnly
  // Only what the role may turn on counts, whatever was ticked or asked for: a role can change while this is open.
  const chosen = AGENT_TASKS.filter((t) => tasks[t] && roleMayTurnOn(g.isAdmin, t))
  const blocks = block && g.isAdmin
  const name = agentAccountName(g.session.username)
  // What the account will hold, said from the scopes the API gives the chosen tasks, as the approval page says it.
  const scopes = agentNeeds(chosen, blocks, g.isUserOnly)
  const holds = mayDo(scopes)
  const realmWords = g.isUserOnly
    ? "Your own nodes"
    : g.scopedManager
      ? listWords(options.map((o) => o.name))
      : scope === "all"
        ? "All realms, and realms made later"
        : listWords(realmIds.map((id) => options.find((r) => r.id === id)?.name ?? id))

  const doesProblem = (): string | null => (chosen.length ? null : "Choose at least one thing for it to do.")
  const realmsProblem = (): FieldProblem | null =>
    g.isUserOnly
      ? null
      : g.scopedManager && options.length === 0
        ? { field: "agent-realms", message: NO_OPERATED_REALM }
        : !g.scopedManager && scope === "specific" && realmIds.length === 0
          ? { field: "agent-realms", message: "Choose at least one realm." }
          : null

  async function submit() {
    const asked = g.state.modal
    // The last step sends without the steps' checks, and a role can change while this is open: check again first.
    const does = doesProblem()
    const realms = realmsProblem()
    if (does || realms) {
      setProblem(realms)
      return setError(does ?? realms?.message ?? "")
    }
    setError("")
    setPending(true)
    try {
      // The first task makes the account and answers its secret; any other widens it. A role that may not
      // block sends false: an old account's switch, left on, is not carried into a role that may not hold it.
      const [head, ...rest] = chosen
      const made = await turnOn.mutateAsync({
        task: head,
        ...(fixed ? {} : { realmScope: scope, ...(scope === "specific" ? { realmIds } : {}) }),
        blockNodes: blocks,
      })
      // The secret is answered once: a later task that fails must not lose it. It is said, and Setup's switch turns it on.
      const failed: string[] = []
      for (const task of rest)
        try {
          await turnOn.mutateAsync({ task })
        } catch (err) {
          failed.push(`${TASK_WORD[task]} did not turn on: ${err instanceof Error ? err.message : String(err)}`)
        }
      const sa = made.account
      if (sa && made.clientSecret) {
        if (
          !g.replaceModalIf(asked, {
            kind: "service-account-secret",
            name: sa.name,
            clientId: sa.clientId,
            clientSecret: made.clientSecret,
            rotated: false,
            next: NEXT,
          })
        )
          g.flash(`${sa.name} made. Rotate its secret on Setup to see a new one.`)
        for (const f of failed) g.flash(`${f} Turn it on from Setup.`)
      } else if (failed.length) {
        setError(failed.join(" "))
      } else {
        g.closeModalIf(asked)
        g.flash(`${listWords(chosen.map((t) => TASK_WORD[t]))} turned on.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <StepsForm
      title="Turn on the AI agent"
      description="One account for every task, so your AI client links once."
      steps={g.isUserOnly ? USER_STEPS : STEPS}
      flow={steps}
      check={(at) => (at === 0 ? doesProblem() : at === 1 ? realmsProblem() : null)}
      onSubmit={() => void submit()}
      submitLabel="Make the account"
      pendingLabel="Making the account…"
      pending={pending}
      error={error}
      setError={setError}
      setProblem={setProblem}
    >
      {steps.at === 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-3 text-sm font-medium">What should it do?</legend>
          <TaskBox
            id="agent-does-hunt"
            title={TASK_WORD.hunt}
            detail={TASK_LINE.hunt}
            checked={tasks.hunt}
            onChange={(v) => setTasks((t) => ({ ...t, hunt: v }))}
          />
          <TaskBox
            id="agent-does-quantum"
            title={TASK_WORD["quantum-safety"]}
            detail={TASK_LINE["quantum-safety"]}
            checked={tasks["quantum-safety"]}
            onChange={(v) => setTasks((t) => ({ ...t, "quantum-safety": v }))}
            blocked={g.isAdmin ? undefined : ADMIN_ONLY["quantum-safety"]}
          />
          <TaskBox
            id="agent-does-block"
            title={BLOCK_TITLE}
            detail={blockLine(block)}
            checked={block}
            onChange={setBlock}
            blocked={g.isAdmin ? undefined : ADMIN_ONLY.block}
          />
        </fieldset>
      )}

      {steps.at === 1 &&
        (g.isUserOnly ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">Which nodes may it see?</p>
            <p className="text-muted-foreground">Your own nodes, and no others. It sees no more than you do.</p>
          </div>
        ) : g.scopedManager ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="font-medium">Which realms may it see?</p>
            <p className="text-muted-foreground">
              The realms you operate: {realmWords || "none"}. It sees no more than you do.
            </p>
            {problem?.field === "agent-realms" && <ProblemText>{problem.message}</ProblemText>}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <ChoiceList
              name="agent-realm-scope"
              legend="Which realms may it see?"
              value={scope}
              onChange={(v) => setScope(v as "all" | "specific")}
              choices={[
                {
                  value: "all",
                  title: "All realms",
                  detail: `${listWords(g.realms.filter((r) => r.status !== "archived").map((r) => r.name))}, and realms made later.`,
                },
                { value: "specific", title: "Chosen realms", detail: "Only the sub-realms you pick." },
              ]}
            />
            {scope === "specific" && (
              <div className="flex flex-col gap-2">
                <SubRealmMultiSelect
                  id="agent-realms"
                  options={options}
                  selectedIds={realmIds}
                  onChange={(ids) => {
                    setRealmIds(ids)
                    setProblem(null)
                  }}
                />
                {problem?.field === "agent-realms" && <ProblemText>{problem.message}</ProblemText>}
              </div>
            )}
          </div>
        ))}

      {steps.at === 2 && (
        <StepsReview
          label="The agent's account"
          onEdit={(i) => steps.go(i)}
          rows={[
            // The API adds four hex digits to a name another account already has.
            ["Account", `${name}, new (four hex digits are added if the name is taken)`, 0],
            ["Does", listWords(chosen.map((t) => TASK_WORD[t])), 0],
            [g.isUserOnly ? "Nodes" : "Realms", realmWords, 1],
            ["It may read", listWords(holds.read), 0],
            ["It may write", listWords(holds.write), 0],
            ["It may not", listWords(mayNotDo(scopes)), 0],
          ]}
        >
          <p className="bg-muted px-3 py-2.5 text-xs/relaxed text-foreground/60">
            Its secret is shown once on the next screen. The account is yours: it holds no more than you do, and goes if
            your role does.
          </p>
        </StepsReview>
      )}
    </StepsForm>
  )
}

/** A task to turn on, as a box with its line; disabled, with who may, where the role cannot. */
function TaskBox({
  id,
  title,
  detail,
  checked,
  onChange,
  blocked,
}: {
  id: string
  title: string
  detail: string
  checked: boolean
  onChange: (v: boolean) => void
  blocked?: string
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 border p-3",
        blocked ? "opacity-60" : "has-focus-visible:ring-3 has-focus-visible:ring-ring/50 hover:bg-muted"
      )}
    >
      <Checkbox
        id={id}
        checked={checked && !blocked}
        disabled={!!blocked}
        onCheckedChange={(v) => onChange(v === true)}
        className="mt-0.5"
      />
      <label htmlFor={id} className={cn("flex min-w-0 flex-1 flex-col gap-0.5", !blocked && "cursor-pointer")}>
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </label>
      {blocked && <InfoTip label={`Why ${title.toLowerCase()} is off`}>{blocked}</InfoTip>}
    </div>
  )
}

/** A new secret for the person's agent, shown once; the old one stops working. */
export function RotateAgentSecretDialog() {
  const g = useConsole()
  const open = g.state.modal?.kind === "agent-rotate"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && g.closeModal()}>
      <DialogContent className="sm:max-w-md">
        <RotateForm />
      </DialogContent>
    </Dialog>
  )
}

function RotateForm() {
  const g = useConsole()
  const account = useAgentAccount(true)
  const rotate = useRotateAgentSecret()
  const [error, setError] = React.useState("")
  const sa = account.data?.account

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      const rotated = await rotate.mutateAsync()
      if (
        !g.replaceModalIf(asked, {
          kind: "service-account-secret",
          name: sa?.name ?? rotated.clientId,
          clientId: rotated.clientId,
          clientSecret: rotated.clientSecret,
          rotated: true,
          next: "Give it to every AI client set up with the old one, on the Setup tab's step 2.",
        })
      )
        g.flash("Secret rotated.")
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Rotate the agent&apos;s secret?</DialogTitle>
        <DialogDescription>
          A new client secret for <span className="font-mono text-foreground">{sa?.name ?? "your agent"}</span>.
        </DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          { key: "now", when: "Now", what: "The old secret stops working, and so does every token made with it." },
          {
            key: "next",
            when: "Next",
            what: "The new one is shown once: give it to every AI client set up with the old one.",
          },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={rotate.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {rotate.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {rotate.isPending ? "Rotating…" : "Rotate secret"}
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * An AI client linked by OAuth, unlinked: its next refresh is refused, an
 * access token it already holds works until it expires, and linking it again
 * asks the person again. Rotating the secret cuts every client off at once.
 */
export function UnlinkClientDialog() {
  const g = useConsole()
  const modal = g.state.modal
  const mine = modal?.kind === "agent-unlink" ? modal : null
  const [shown, forget] = useLatest(mine)
  return (
    <Dialog
      open={mine !== null}
      onOpenChange={(o) => !o && g.closeModal()}
      onOpenChangeComplete={(o) => !o && forget()}
    >
      <DialogContent className="sm:max-w-md">
        {shown && <UnlinkForm linkId={shown.linkId} client={shown.client} />}
      </DialogContent>
    </Dialog>
  )
}

function UnlinkForm({ linkId, client }: { linkId: string; client: string }) {
  const g = useConsole()
  const unlink = useUnlinkClient()
  const [error, setError] = React.useState("")

  async function confirm() {
    const asked = g.state.modal
    setError("")
    try {
      await unlink.mutateAsync(linkId)
      g.closeModalIf(asked)
      g.flash(`${client} unlinked.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Unlink {client}?</DialogTitle>
        <DialogDescription>It stops reaching guardian as your agent.</DialogDescription>
      </DialogHeader>
      <ConsequenceList
        items={[
          {
            key: "now",
            when: "Now",
            what: `${client} can no longer refresh its access. The access token it already holds works until it expires.`,
          },
          {
            key: "cut",
            when: "At once",
            what: "To cut it off now, rotate the agent's secret: every client set up with it stops.",
          },
          { key: "again", when: "Again", what: "Linking it again asks you to approve it again." },
        ]}
      />
      {error && <ProblemText>{error}</ProblemText>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          variant="destructive"
          disabled={unlink.isPending}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => void confirm()}
        >
          {unlink.isPending && <Spinner data-icon="inline-start" aria-hidden />}
          {unlink.isPending ? "Unlinking…" : "Unlink"}
        </Button>
      </DialogFooter>
    </>
  )
}
