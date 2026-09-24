"use client"

import * as React from "react"

import { Card } from "@/components/ui/card"
import { CodeBlock } from "@/components/console/code-block"
import { Page } from "@/components/console/primitives"
import { useConsole } from "@/hooks/use-console"

/**
 * What a guardian with no realm credential shows in place of the fleet. It is a
 * supported state, not a broken one: the stack is up and waiting for one
 * artifact.
 */
function FirstRun() {
  const { deployment } = useConsole()
  const steps = [
    {
      t: "Put the credential on the host",
      d: "One base64 artifact from whoever delegates this realm. It carries the realm root’s private half.",
      cmd: `scp guardian.cred admin@${deployment.host}:~/guardian/`,
    },
    {
      t: "Validate and install it",
      d: "formatVersion and kind are checked by equality. A tier with pathLen 0 is flagged now, before you design a tree you cannot build.",
      cmd: `./setup.sh --profile ${deployment.profile} --mode ${deployment.identityMode} --credential ./guardian.cred`,
    },
    {
      t: "Restart the API",
      d: "It reads the credential at boot, seals the root seed into Postgres and never returns it.",
      cmd: "docker compose up -d api",
    },
  ]
  return (
    <Page className="max-w-3xl">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">This deployment has a realm credential to be given</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          The stack is up: Keycloak authenticates and this console serves. Everything that would mint or renew is
          waiting for one artifact.
        </p>
      </div>
      <Card className="gap-0 py-0">
        <ol>
          {steps.map((x, i) => (
            <li key={x.t} className="grid grid-cols-[--spacing(7)_minmax(0,1fr)] gap-3 border-b px-4 py-3.5 last:border-b-0">
              <span className="inline-flex size-6 items-center justify-center bg-muted font-mono text-xs">{i + 1}</span>
              <div className="min-w-0">
                <div className="font-medium">{x.t}</div>
                <p className="mt-0.5 text-xs/relaxed text-muted-foreground">{x.d}</p>
                <CodeBlock lines={[x.cmd]} className="mt-2" />
              </div>
            </li>
          ))}
        </ol>
      </Card>
      <p className="text-xs/relaxed text-muted-foreground">
        The credential carries this deployment&apos;s realm root, so it travels with the secrets and by hand. Once it
        is ingested this page is replaced by the dashboard.
      </p>
    </Page>
  )
}

/** Renders `children` once a realm credential is adopted, the first-run steps until then. */
export function RequireCredential({ children }: { children: React.ReactNode }) {
  const { adopted } = useConsole()
  return adopted ? children : <FirstRun />
}
