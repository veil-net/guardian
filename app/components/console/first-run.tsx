"use client"

import * as React from "react"

import { Card } from "@/components/ui/card"
import { CodeBlock } from "@/components/console/code-block"
import { Page, PageHeader } from "@/components/console/primitives"
import { Banner } from "@/components/console/states"
import { useConsole } from "@/hooks/use-console"
import { ftime } from "@/lib/guardian/format"

/**
 * What a guardian with no realm credential shows in place of the fleet. It is a
 * supported state, not a broken one: the stack is up and waiting for one
 * artifact. A mounted one the API refused is said first, in its words; one the
 * signer has not answered for yet needs no step, and says only that.
 */
function FirstRun() {
  const { deployment } = useConsole()
  const refused = deployment.credentialRefused
  const unchecked = deployment.credentialUnchecked
  if (unchecked) {
    return (
      <Page className="max-w-3xl">
        <PageHeader
          title="Checking the realm credential"
          description="The stack is running. A realm credential is mounted; commissioning and renewal start once the signer has checked it."
        />
        <Banner title="The signer has not answered yet." detail={unchecked.message}>
          Since {ftime(unchecked.at)}. The API asks again until it answers; nothing needs replacing.
        </Banner>
      </Page>
    )
  }
  const steps = [
    {
      t: "Copy the realm credential to the host",
      d: "A base64 artifact issued by the delegating realm. It contains the realm root private key; store it in secrets/ with the other stack secrets.",
      cmd: `scp guardian_credential admin@${deployment.host}:~/guardian/secrets/`,
    },
    {
      t: "Validate the credential",
      d: "setup.sh checks formatVersion and kind, and flags a credential with pathLen 0, which cannot delegate sub-realms.",
      cmd: "./setup.sh",
    },
    {
      t: "Restart the API",
      d: "The API reads the credential at startup and seals the root seed into Postgres. No route returns the seed.",
      cmd: "docker compose restart api",
    },
  ]
  return (
    <Page className="max-w-3xl">
      <PageHeader
        title="Realm credential required"
        description="The stack is running. Commissioning and renewal are unavailable until a realm credential is installed."
      />
      {refused && (
        <Banner tone="bad" title="The mounted realm credential was refused." detail={refused.message}>
          At the API’s start, {ftime(refused.at)}. Replace secrets/guardian_credential with a valid credential, then follow the steps below.
        </Banner>
      )}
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
        The credential contains this deployment&apos;s realm root key: transfer it out of band, like the other
        secrets. Once it is ingested, this page is replaced by the overview.
      </p>
    </Page>
  )
}

/** Renders `children` once a realm credential is adopted, the first-run steps until then. */
export function RequireCredential({ children }: { children: React.ReactNode }) {
  const { adopted } = useConsole()
  return adopted ? children : <FirstRun />
}
