"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronRightIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"

import { Button } from "@/components/ui/button"
import { InfoTip } from "@/components/console/info-tip"
import { collapse } from "@/components/console/motion"
import { Banner, BannerSlot, bannerLink } from "@/components/console/states"
import { useStackChecklist } from "@/hooks/use-checklist"
import { useConsole } from "@/hooks/use-console"
import { plural } from "@/lib/guardian/format"

/**
 * Hands every page's pinned header the deployment's banners, to draw under
 * it: the signed-in console's alone (an outside auditor's has none).
 */
export function ConsoleBannerSlot({ children }: { children: React.ReactNode }) {
  return <BannerSlot.Provider value={<ConsoleBanners />}>{children}</BannerSlot.Provider>
}

/**
 * The deployment-wide conditions an operator must see before the page they
 * came for, under its header: a failing signer everywhere, which blocks and
 * cannot be dismissed; a failing renewal with Traveller, or a tree cut from
 * the one above, where the overlay realm tree is shown; and the
 * bootstrap-admin question on the Overview, which can be.
 */
export function ConsoleBanners() {
  const g = useConsole()
  const pathname = usePathname()
  const onHome = pathname === "/overview"
  const onTree = onHome || pathname === "/protect" || pathname === "/protect/realms"
  const days = g.credential.days
  const checklist = useStackChecklist(onHome && g.can.realm)
  const bootstrapReplaced = !!checklist.data?.["bootstrap-admin"]

  return (
    <>
      {g.signerDown && (
        <Banner tone="bad" title="Signer unavailable. Node commissioning and renewal are suspended.">
          The API restarts anchord every 30 seconds. Fleet status remains available; check the api container log for
          the cause.
        </Banner>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier === "tier0" && (
        <Banner
          title="Upstream renewal unavailable on tier0. Traveller renews subscribed guardians only."
          detail={g.credential.error}
        >
          Subscribe this guardian on its page in the VeilNet console; the next renewal, within 6 hours, applies the paid
          delegation without re-commissioning. Existing realms and nodes keep running; once the delegation expires, new
          issuance and renewals wait for a valid delegation.
        </Banner>
      )}

      {g.adopted && g.upstreamFailing && onTree && g.deployment.tier !== "tier0" && (
        <Banner
          title={
            days >= 0
              ? `Realm credential expires in ${plural(days, "day")}. Renewal with Traveller is failing.`
              : "Renewal with Traveller is failing."
          }
          detail={g.credential.error}
          action={
            g.can.realm ? (
              <Link href="/settings" className={bannerLink}>
                View realm credential
              </Link>
            ) : undefined
          }
        >
          Realms and nodes keep running; at expiry, reachability to the parent tree and new credential issuance pause until renewed.
        </Banner>
      )}

      {g.adopted && g.cut && onTree && (
        <Banner title="This realm tree is disconnected from the genesis tree. Existing realms and nodes continue to work.">
          The delegation expired on {g.credential.notAfterLabel}, or the parent link was severed. Existing nodes keep
          exchanging data, while new commissioning and credential renewal pause until a fresh realm credential restores
          the link.
        </Banner>
      )}

      {/* A question, not a fault: it folds away when dismissed. A phone keeps it to one line, which leads to the steps. */}
      <AnimatePresence initial={false}>
        {onHome && g.can.realm && !g.state.bannerDismissed && checklist.isSuccess && !bootstrapReplaced && (
          <motion.div key="bootstrap-admin" {...collapse} className="print:hidden">
            <Banner
              className="max-md:hidden"
              title={
                <span className="inline-flex items-center gap-1.5">
                  Confirm bootstrap-admin is disabled.
                  <InfoTip label="About bootstrap-admin">
                    A temporary setup account with a generated password. Replace it with a permanent break-glass
                    administrator directly on Stack &amp; compliance without leaving Guardian.
                  </InfoTip>
                </span>
              }
              action={
                <>
                  <Link href="/deployment" className={bannerLink}>
                    Post-install steps
                  </Link>
                  <Button variant="ghost" size="sm" className="ml-auto" onClick={g.dismissBanner}>
                    Dismiss
                  </Button>
                </>
              }
            >
              Replace bootstrap-admin with a permanent break-glass administrator on Stack &amp; compliance.
            </Banner>
            <div
              role="status"
              className="flex items-center bg-foreground/24 text-sm shadow-[inset_2px_0_0_var(--foreground)] md:hidden dark:bg-foreground/16"
            >
              <Link
                href="/deployment"
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 py-2.5 pl-3 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
              >
                <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-foreground/60" />
                <span className="min-w-0 flex-1">Confirm bootstrap-admin is disabled</span>
                <span className="sr-only">: post-install steps</span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-foreground/60" />
              </Link>
              <Button variant="ghost" size="icon-lg" aria-label="Dismiss" onClick={g.dismissBanner}>
                <XIcon />
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
