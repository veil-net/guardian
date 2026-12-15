import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ROLE_LADDER } from "@/lib/guardian/types"

/**
 * A signed-in account with no guardian role: Keycloak let them in, and the API
 * would refuse every route. Says who grants what, and offers the way out.
 */
export function NoRole({ username }: { username: string }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-muted p-6">
      <Card className="w-full max-w-lg gap-4 p-6">
        <h1 className="text-xl font-semibold tracking-tight">No role assigned to {username}</h1>
        <p className="text-sm/relaxed text-muted-foreground">
          A guardian administrator assigns roles in Guardian (or the agency identity provider in brokered mode). Until a
          role is assigned, no console data is available. Request the least-privileged role your duties require:
        </p>
        <dl className="flex flex-col gap-1.5 bg-muted p-4 text-sm">
          {ROLE_LADDER.map((r) => (
            <div key={r.id} className="flex gap-2.5">
              <dt className="w-36 shrink-0 font-mono text-xs/5">{r.id}</dt>
              <dd className="text-foreground/60">{r.what}</dd>
            </div>
          ))}
        </dl>
        <form action="/api/auth/logout" method="post">
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            Sign out
          </button>
        </form>
      </Card>
    </div>
  )
}

/**
 * An outside auditor on a guardian whose console shows no Audit (GUARDIAN_AUDIT
 * off): their console is their audits alone, so there is nothing to show. Says
 * so, and offers the way out, rather than a page that cannot be found.
 */
export function NoAudits() {
  return (
    <div className="flex min-h-svh items-center justify-center bg-muted p-6">
      <Card className="w-full max-w-lg gap-4 p-6">
        <h1 className="text-xl font-semibold tracking-tight">Audits are not available</h1>
        <p className="text-sm/relaxed text-muted-foreground">
          This guardian runs without its Audit product, so there are no audits to take part in. Ask the guardian’s
          administrator if you expected one.
        </p>
        <form action="/api/auth/logout" method="post">
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            Sign out
          </button>
        </form>
      </Card>
    </div>
  )
}
