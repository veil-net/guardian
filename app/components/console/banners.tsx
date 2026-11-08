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
            Signer unavailable. Node commissioning and renewal are suspended.
          </AlertTitle>
          <AlertDescription>
            anchord has failed repeatedly and the API restarts it every 30 seconds. Fleet status remains available.
            Check the api container log for the cause.
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier === "tier0" && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            Upstream renewal unavailable on tier0. Traveller renews subscribed guardians only.
          </AlertTitle>
          <AlertDescription>
            <p>
              Traveller issues tier0 delegations already expired. Subscribe this guardian on its page in the VeilNet
              console; the next renewal, within 6 hours, applies the paid delegation without re-commissioning. Until
              then, sub-realms and nodes continue to be issued and renewed with this host&apos;s root key.
            </p>
            <p className="font-mono text-xs wrap-anywhere">{g.credential.error}</p>
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier !== "tier0" && (
        <Alert variant="destructive" className="border-destructive/30 dark:bg-destructive/10">
          <CircleAlertIcon />
          <AlertTitle className="font-semibold">
            Upstream renewal with Traveller is failing. Realms and nodes in this tree are unaffected.
          </AlertTitle>
          <AlertDescription>
            <p>
              If the realm credential expires on {g.credential.notAfterLabel}, only the link to the parent tree is
              lost. Sub-realms and nodes continue to be issued and renewed with this host&apos;s root key.
            </p>
            <p className="font-mono text-xs wrap-anywhere">{g.credential.error}</p>
          </AlertDescription>
        </Alert>
      )}

      {g.adopted && g.cut && onTree && (
        <Alert>
          <TriangleAlertIcon className="text-destructive" />
          <AlertTitle className="font-semibold">
            This realm tree is disconnected from the genesis tree. Realms and nodes in it are unaffected.
          </AlertTitle>
          <AlertDescription>
            <p>
              The delegation expired on {g.credential.notAfterLabel}, or the parent link was severed. Sub-realms and
              nodes continue to be issued and renewed; connectivity to the parent tree and its peers is lost. A new
              realm credential restores it without re-commissioning.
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
              <AlertTitle className="font-medium">Confirm bootstrap-admin is disabled</AlertTitle>
              <AlertDescription>Create a permanent break-glass admin in Keycloak, then disable bootstrap-admin.</AlertDescription>
              <InfoTip label="About bootstrap-admin">
                A setup account with a generated password, in Keycloak&apos;s master realm, which this stack cannot read.
                Console accounts are created on the People page.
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
