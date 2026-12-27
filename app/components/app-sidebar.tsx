"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { LockIcon, ShieldIcon } from "lucide-react"
import { cn } from "cn"

import { HomeNav, NavMark, ProductNav } from "@/components/nav-main"
import { useNavPages } from "@/components/nav-pages"
import { AccountMenu } from "@/components/nav-user"
import { Sidebar, SidebarContent, SidebarFooter, SidebarRail, useSidebar } from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useConsole } from "@/hooks/use-console"

/**
 * The console's sidebar, inset: the page sits beside it as a raised panel. A
 * rail of products, and beside it the current product's pages; collapsed, the
 * rail alone.
 */
export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const g = useConsole()
  const pathname = usePathname()
  const { products, deployment, locate } = useNavPages()
  const here = locate(pathname)
  // One mark per rail, sliding between its products.
  const mark = React.useId()
  // A path under no product this role may use shows the suite's home beside the rail.
  const product = here.product ?? products[0]

  return (
    <Sidebar collapsible="icon" variant="inset" {...props}>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border group-data-[collapsible=icon]:border-r-0">
          <Rail
            label={`${g.deployment.name}: ${products[0]?.title.toLowerCase() ?? "overview"}`}
            href={products[0]?.href ?? "/overview"}
            mark={mark}
            logo
          >
            {/* White on the accent in both themes: the dark theme's sidebar-primary is too bright to carry it. */}
            <span className="flex size-8 items-center justify-center bg-sidebar-primary text-primary-foreground dark:bg-primary">
              <ShieldIcon className="size-4" />
            </span>
          </Rail>
          <nav aria-label="Products" className="flex flex-1 flex-col items-center gap-1">
            {products.map((p) => (
              <Rail
                key={p.id}
                label={p.locked ? `${p.title} (not enabled)` : p.title}
                href={p.href}
                mark={mark}
                current={here.product?.id === p.id}
                exact={pathname === p.href}
                locked={p.locked}
              >
                {p.icon}
              </Rail>
            ))}
            <div className="flex-1" />
            {deployment?.pages.map((p) => (
              <Rail key={p.href} label={p.title} href={p.href} mark={mark} current={here.page?.href === p.href} exact>
                {p.icon}
              </Rail>
            ))}
          </nav>
          <AccountMenu place="rail" />
        </div>

        <div className="flex min-w-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
          <div className="px-2 pt-1 pb-3">
            <div className="flex items-center gap-1.5 text-base/tight font-semibold">
              <span>{product.title}</span>
              {product.locked && <LockIcon aria-hidden className="size-3.5 text-sidebar-foreground/60" />}
            </div>
            <div className="text-xs text-sidebar-foreground/70">{product.tagline}</div>
          </div>
          <SidebarContent className="px-0">
            {product.id === "overview" ? (
              <HomeNav products={products} current={pathname === product.href} />
            ) : (
              <ProductNav product={product} current={here.product ? here.page : undefined} />
            )}
          </SidebarContent>
          <SidebarFooter className="border-t border-sidebar-border px-2 text-xs">
            <span className="truncate font-medium text-sidebar-foreground">{g.deployment.name}</span>
            <span className="-mt-2 truncate text-sidebar-foreground/70">
              {g.deployment.profile}
            </span>
          </SidebarFooter>
        </div>
      </div>
      <SidebarRail />
    </Sidebar>
  )
}

/**
 * One of the rail's marks: a product, a deployment page, or the logo. Its name
 * is a tooltip beside it and words for a screen reader; the current one wears
 * the sidebar's sliding mark.
 */
function Rail({
  label,
  href,
  mark,
  current = false,
  exact = false,
  logo = false,
  locked = false,
  children,
}: {
  label: string
  href: string
  mark: string
  current?: boolean
  exact?: boolean
  logo?: boolean
  locked?: boolean
  children: React.ReactNode
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const props = {
    href,
    "aria-current": current ? (exact ? ("page" as const) : ("true" as const)) : undefined,
    "data-active": current ? "" : undefined,
    onClick: () => setOpenMobile(false),
    className: cn(
      "relative flex size-10 shrink-0 items-center justify-center text-sidebar-foreground/70 outline-none transition-colors hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring [&_svg]:relative [&_svg]:size-5",
      logo ? "mb-1" : "hover:bg-sidebar-accent",
      locked && !current && "opacity-55",
      current && "text-sidebar-accent-foreground hover:bg-transparent [&_svg]:text-primary dark:[&_svg]:text-sidebar-primary"
    ),
  }
  const content = (
    <>
      {current && <NavMark layoutId={mark} />}
      {children}
      <span className="sr-only">{label}</span>
    </>
  )
  // A phone's slide-over has no tooltips: one never shows there, and it swallows the Escape that closes it.
  if (isMobile) return <Link {...props}>{content}</Link>
  return (
    <Tooltip>
      <TooltipTrigger render={<Link {...props} />}>{content}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}
