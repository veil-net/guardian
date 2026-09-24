"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { CircleAlertIcon, TriangleAlertIcon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { useConsole } from "@/hooks/use-console"

/**
 * The deployment-wide conditions an operator must see before the page they
 * came for: a stopped signer everywhere, a failing upstream renewal where the
 * overlay realm tree is shown, and the bootstrap-admin question on the
 * dashboard.
 */
export function ConsoleBanners() {
  const g = useConsole()
  const pathname = usePathname()
  const onDashboard = pathname === "/dashboard"
  const onTree = onDashboard || pathname === "/realms"

  return (
    <>
      {g.signerDown && (
        <Alert variant="destructive" className="border-destructive/30 dark:bg-destructive/10">
          <CircleAlertIcon />
          <AlertTitle className="font-semibold">
            The signer has stopped. Nothing can be commissioned and no node can renew.
          </AlertTitle>
          <AlertDescription>
            anchord failed to restart and the API stopped retrying. The console stays up so you can read the fleet.
            Restart the api container once the cause in its log is fixed.
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.upstreamFailing && onTree && (
        <Alert variant="destructive" className="border-destructive/30 dark:bg-destructive/10">
          <CircleAlertIcon />
          <AlertTitle className="font-semibold">
            Renewal with Traveller is failing. Nothing inside this tree has stopped.
          </AlertTitle>
          <AlertDescription>
            <p>
              If it lapses on {g.credential.notAfterLabel}, the tree is cut at that edge only. Every sub-realm and
              node here keeps being issued and renewed with the root key this host holds.
            </p>
            <p className="font-mono text-xs wrap-anywhere">{g.credential.error}</p>
          </AlertDescription>
        </Alert>
      )}

      {onDashboard && g.can.realm && !g.state.bannerDismissed && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">Has bootstrap-admin been disabled?</AlertTitle>
          <AlertDescription>
            <p>
              The stack cannot see Keycloak&apos;s user store, so it asks. bootstrap-admin is a setup artefact with a
              generated password — create the real break-glass admin, sign in as it, then disable this one.
            </p>
            <div className="flex gap-2">
              <Link href="/deployment" className={buttonVariants({ variant: "outline", size: "sm" })}>
                Post-install steps
              </Link>
              <Button variant="ghost" size="sm" onClick={g.dismissBanner}>
                Dismiss
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}
