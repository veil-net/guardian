"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { CircleAlertIcon, TriangleAlertIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { InfoTip } from "@/components/console/info-tip"
import { collapse } from "@/components/console/motion"
import { useConsole } from "@/hooks/use-console"

/**
 * The deployment-wide conditions an operator must see before the page they
 * came for: a failing signer everywhere; a failing upstream renewal, or a tree
 * cut from the one above, where the overlay realm tree is shown; and the
 * bootstrap-admin question on the Overview.
 */
export function ConsoleBanners() {
  const g = useConsole()
  const pathname = usePathname()
  const onHome = pathname === "/overview"
  const onTree = onHome || pathname === "/protect" || pathname === "/protect/realms"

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

      {/* A question, not a fault: one line, the why behind its mark, and it folds away when dismissed. */}
      <AnimatePresence initial={false}>
        {onHome && g.can.realm && !g.state.bannerDismissed && (
          <motion.div key="bootstrap-admin" {...collapse}>
            <Alert className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 py-2.5 *:[svg]:translate-y-0">
              <TriangleAlertIcon className="text-destructive" />
              <AlertTitle className="font-medium">Has bootstrap-admin been disabled?</AlertTitle>
              <AlertDescription>Create the real break-glass admin in Keycloak, then disable this one.</AlertDescription>
              <InfoTip label="About bootstrap-admin">
                It lives in Keycloak&apos;s master realm, which this stack does not read, so it asks. It is a setup
                artefact with a generated password. The people who use this console are made on the People page.
              </InfoTip>
              <div className="ml-auto flex gap-1.5">
                <Link href="/deployment" className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Post-install steps
                </Link>
                <Button variant="ghost" size="sm" onClick={g.dismissBanner}>
                  Dismiss
                </Button>
              </div>
            </Alert>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
