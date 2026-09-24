import { buttonVariants } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ROLE_LADDER } from "@/lib/guardian/fixtures"

/**
 * A signed-in account with no guardian role: Keycloak let them in, and the API
 * would refuse every route. Says who grants what, and offers the way out.
 */
export function NoRole({ username }: { username: string }) {
  return (
    <div className="flex min-h-svh items-center justify-center bg-muted p-6">
      <Card className="w-full max-w-lg gap-4 p-6">
        <h1 className="text-xl font-semibold tracking-tight">{username} has no role yet</h1>
        <p className="text-sm/relaxed text-muted-foreground">
          A Guardian administrator grants one of four roles in the Keycloak realm. Until then this console can show you
          nothing. Ask for the lowest one that covers your job:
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
