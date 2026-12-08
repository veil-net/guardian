import { AppSidebar } from "@/components/app-sidebar"
import { ConsoleHeader } from "@/components/console-header"
import { ConsoleBannerSlot } from "@/components/console/banners"
import { ConsoleGate } from "@/components/console/console-gate"
import { FleetPoller } from "@/components/console/fleet-poller"
import { IdleSignOut } from "@/components/console/idle-sign-out"
import { ConsoleMotion } from "@/components/console/motion"
import { NoRole } from "@/components/console/no-role"
import { ConsoleOverlays } from "@/components/console/overlays"
import { SessionHydrator } from "@/components/console/session-hydrator"
import { OutsideShell } from "@/components/outside-shell"
import { RealmShell } from "@/components/realm-shell"
import { TabBar } from "@/components/tab-bar"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { consoleInit } from "@/lib/server/console"

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const init = await consoleInit()
  if ("noRole" in init) return <NoRole username={init.noRole.username} />
  // An outside auditor's console is its audits alone: nothing of the fleet, which it may not read.
  if (init.session.externalAuditor)
    return (
      <SessionHydrator init={init}>
        <ConsoleMotion>
          <IdleSignOut />
          <OutsideShell>{children}</OutsideShell>
        </ConsoleMotion>
      </SessionHydrator>
    )
  // A sub-realm-scoped member's console is its assigned sub-realms alone.
  if (init.session.realmMember)
    return (
      <SessionHydrator init={init}>
        <ConsoleMotion>
          <IdleSignOut />
          <RealmShell>{children}</RealmShell>
        </ConsoleMotion>
      </SessionHydrator>
    )

  return (
    <SessionHydrator init={init}>
      <ConsoleMotion>
        <IdleSignOut />
        <ConsoleGate>
          <FleetPoller />
          {/* Printed, a page is its own content: the shell, the banners and the tab bar stay on screen. */}
          <SidebarProvider className="print:[&_[data-slot=sidebar-container]]:hidden print:[&_[data-slot=sidebar-gap]]:hidden print:[&_[data-slot=tab-bar]]:hidden">
            <AppSidebar />
            <SidebarInset className="min-w-0 print:m-0! print:rounded-none! print:shadow-none!">
              <ConsoleHeader />
              {/* On a phone the tab bar covers the bottom: the page ends clear of it. Each page's pinned header draws the banners under it. */}
              <div className="flex flex-1 flex-col gap-4 px-4 pb-24 md:pb-4 print:p-0">
                <ConsoleBannerSlot>{children}</ConsoleBannerSlot>
              </div>
            </SidebarInset>
            <TabBar />
            <ConsoleOverlays />
          </SidebarProvider>
        </ConsoleGate>
      </ConsoleMotion>
    </SessionHydrator>
  )
}
