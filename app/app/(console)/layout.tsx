import { AppSidebar } from "@/components/app-sidebar"
import { ConsoleHeader } from "@/components/console-header"
import { ConsoleBanners } from "@/components/console/banners"
import { ConsoleGate } from "@/components/console/console-gate"
import { NoRole } from "@/components/console/no-role"
import { ConsoleOverlays } from "@/components/console/overlays"
import { SessionHydrator } from "@/components/console/session-hydrator"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { consoleInit } from "@/lib/server/console"

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const init = await consoleInit()
  if ("noRole" in init) return <NoRole username={init.noRole.username} />

  return (
    <SessionHydrator init={init}>
      <ConsoleGate>
        <SidebarProvider>
          <AppSidebar />
          <SidebarInset className="min-w-0">
            <ConsoleHeader />
            <div className="flex flex-1 flex-col gap-4 px-4 pb-4">
              <ConsoleBanners />
              {children}
            </div>
          </SidebarInset>
          <ConsoleOverlays />
        </SidebarProvider>
      </ConsoleGate>
    </SessionHydrator>
  )
}
