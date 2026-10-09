"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { CircleAlertIcon, TriangleAlertIcon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { useConsole } from "@/hooks/use-console"

/**
 * The deployment-wide conditions an operator must see before the page they
 * came for: a failing signer everywhere; a failing upstream renewal, or a tree
 * cut from the one above, where the overlay realm tree is shown; and the
 * bootstrap-admin question on the dashboard.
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
            The signer keeps failing. Nothing can be commissioned and no node can renew while it is down.
          </AlertTitle>
          <AlertDescription>
            anchord has failed repeatedly, and the API goes on restarting it every half minute. The console stays up
            so you can read the fleet. The cause is in the api container&apos;s log.
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier === "tier0" && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            This guardian is on tier0: nothing is paying for it, so Traveller will not renew it.
          </AlertTitle>
          <AlertDescription>
            <p>
              Traveller signs a tier0 delegation already expired and renews only a subscribed guardian. Subscribe it in
              the VeilNet console, on the guardian&apos;s page; the next renewal, within six hours, picks the paid
              delegation up with nothing re-commissioned. Until then every sub-realm and node here keeps being issued
              and renewed with the root key this host holds.
            </p>
            <p className="font-mono text-xs wrap-anywhere">{g.credential.error}</p>
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier !== "tier0" && (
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

      {g.adopted && g.cut && onTree && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            This tree is cut from the genesis tree. Nothing inside it has stopped.
          </AlertTitle>
          <AlertDescription>
            <p>
              Its delegation lapsed on {g.credential.notAfterLabel}, or the link above it was severed. Every sub-realm
              and node here keeps being issued and renewed; what is lost is the tree above and its peers. A fresh
              credential for this realm rejoins it, with nothing re-commissioned.
            </p>
          </AlertDescription>
        </Alert>
      )}

      {onDashboard && g.can.realm && !g.state.bannerDismissed && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">Has bootstrap-admin been disabled?</AlertTitle>
          <AlertDescription>
            <p>
              It lives in Keycloak&apos;s master realm, which this stack does not read, so it asks. bootstrap-admin is a
              setup artefact with a generated password — create the real break-glass admin there, sign in as it, then
              disable this one. The people who use this console are made on the Accounts page.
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
