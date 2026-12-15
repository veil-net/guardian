import { redirect } from "next/navigation"

import { IdleSignOut } from "@/components/console/idle-sign-out"
import { ConsoleMotion } from "@/components/console/motion"
import { NoRole } from "@/components/console/no-role"
import { SessionHydrator } from "@/components/console/session-hydrator"
import { consoleInit, onboardingDue } from "@/lib/server/console"

/**
 * A new account's first sign-in ends here, on its own: none of the console's
 * shell around it. Only while the step is the person's to answer; answered, or
 * for a role with no agent, the address is the console's.
 */
export default async function WelcomeLayout({ children }: { children: React.ReactNode }) {
  const init = await consoleInit()
  if ("noRole" in init) return <NoRole username={init.noRole.username} />
  if (!(await onboardingDue(init))) redirect("/overview")
  return (
    <SessionHydrator init={init}>
      <ConsoleMotion>
        <IdleSignOut />
        {children}
      </ConsoleMotion>
    </SessionHydrator>
  )
}
