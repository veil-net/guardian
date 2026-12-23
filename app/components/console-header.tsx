"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ShieldIcon } from "lucide-react"
import { useMotionValueEvent, useScroll } from "motion/react"

import { CommandPalette } from "@/components/console/command-palette"
import { RealmScope, useRealmScopeSync } from "@/components/console/realm-scope"
import { useNavPages } from "@/components/nav-pages"
import { personName } from "@/components/console/manage/vocabulary"
import { AccountMenu } from "@/components/nav-user"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useAccounts } from "@/hooks/use-accounts"
import { useAudit } from "@/hooks/use-audit"
import { useConsole } from "@/hooks/use-console"
import { decodeSegment } from "@/lib/guardian/format"

/**
 * The page's place, the realm scope (from `md` up; a phone has it beside the
 * title of a page that reads a realm), the jump palette, and on a phone the
 * logo and the account menu, which hold what the rail holds on a wide screen.
 */
export function ConsoleHeader() {
  const g = useConsole()
  useRealmScopeSync()
  const pathname = usePathname()
  const { name, products, deployment } = useNavPages()
  const { product, page } = name(pathname)
  const allowedProducts = deployment ? [...products, deployment] : products
  const allowedProduct = product ? allowedProducts.find((p) => p.id === product.id) : undefined
  const canVisitProduct = !!allowedProduct

  // An overlay realm's own page sits beneath Realms, a person's beneath People, an audit beneath Audits.
  const rawRealmId = pathname.match(/^\/protect\/realms\/([^/]+)$/)?.[1]
  const realmId = rawRealmId ? decodeSegment(rawRealmId) : undefined
  const realm = realmId ? g.realmById(realmId) : undefined
  const rawPersonId = pathname.match(/^\/manage\/people\/([^/]+)$/)?.[1]
  const personId = rawPersonId ? decodeSegment(rawPersonId) : undefined
  const accounts = useAccounts(g.can.manage && !!personId)
  const person = personId ? accounts.data?.[personId] : undefined
  const rawAuditId = pathname.match(/^\/audit\/audits\/([^/]+)$/)?.[1]
  const auditId = rawAuditId ? decodeSegment(rawAuditId) : undefined
  const audit = useAudit(auditId ?? "", g.can.audit && !!auditId)
  const beneath = realm
    ? g.realmView(realm).title
    : person
      ? personName(person)
      : personId
        ? "Person"
        : auditId
          ? (audit.data?.name ?? "Audit")
          : null
  // The suite's home and the deployment's pages stand alone; a product's pages sit beneath it.
  const grouped = product && product.id !== "overview" && product.id !== "deployment"

  // From md up the page shows through it, blurred; on a phone it is opaque, so nothing scrolled beneath it
  // can take the breadcrumb below AA. A rule under it once the page has moved beneath.
  const { scrollY } = useScroll()
  const [scrolled, setScrolled] = React.useState(false)
  useMotionValueEvent(scrollY, "change", (y) => setScrolled(y > 4))

  return (
    <header
      data-scrolled={scrolled}
      className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-transparent bg-background px-4 transition-colors data-[scrolled=true]:border-border md:bg-background/80 md:backdrop-blur-md print:hidden"
    >
      <SidebarTrigger className="-ml-1 max-md:hidden" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto max-md:hidden" />
      {/* A phone has no rail: the logo leads home. White on the accent in both themes. */}
      <Link
        href={products[0]?.href ?? "/overview"}
        className="flex size-7 shrink-0 items-center justify-center bg-sidebar-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden dark:bg-primary"
      >
        <ShieldIcon className="size-4" />
        <span className="sr-only">{g.deployment.name}: home</span>
      </Link>
      <Breadcrumb className="min-w-0 max-md:flex-1">
        <BreadcrumbList className="flex-nowrap">
          {grouped && (
            <>
              <BreadcrumbItem>
                {canVisitProduct ? (
                  <BreadcrumbLink render={<Link href={allowedProduct.href} />}>{product.title}</BreadcrumbLink>
                ) : (
                  <BreadcrumbPage>{product.title}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          )}
          {beneath && page && (
            <>
              <BreadcrumbItem>
                <BreadcrumbLink render={<Link href={page.href} />}>{page.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          )}
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate">{beneath ?? page?.title ?? ""}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <RealmScope place="header" />
      <div className="md:ml-auto">
        <CommandPalette />
      </div>
      <div className="md:hidden">
        <AccountMenu place="header" />
      </div>
    </header>
  )
}
