"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { MoonIcon, SunIcon } from "lucide-react"

import { useTheme } from "@/components/theme"
import { Badge } from "@/components/ui/badge"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useConsole } from "@/hooks/use-console"

const PAGES: Record<string, string> = {
  dashboard: "Dashboard",
  realms: "Realms",
  nodes: "Nodes",
  renewals: "Renewals",
  telemetry: "Telemetry",
  accounts: "Accounts",
  deployment: "Stack & compliance",
  settings: "Settings",
}

export function ConsoleHeader() {
  const g = useConsole()
  const { theme, toggle } = useTheme()
  const [section, realmId] = usePathname().split("/").filter(Boolean)

  // An overlay realm's own page sits beneath Realms; every other page is a leaf.
  const realm = section === "realms" && realmId ? g.realmById(realmId) : undefined
  const leaf = realm ? g.realmView(realm).title : (PAGES[section] ?? "")

  return (
    <header className="sticky top-0 z-10 flex h-16 shrink-0 items-center gap-2 bg-background px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap">
          <BreadcrumbItem className="hidden md:inline-flex">
            <BreadcrumbLink render={<Link href="/dashboard" />}>Guardian</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className="hidden md:block" />
          {realm && (
            <>
              <BreadcrumbItem>
                <BreadcrumbLink render={<Link href="/realms" />}>Realms</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          )}
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate">{leaf}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Badge variant="outline" className="font-mono">
        {g.roleId}
      </Badge>
      <Button variant="ghost" size="icon" onClick={toggle} aria-label={theme === "dark" ? "Light mode" : "Dark mode"}>
        {theme === "dark" ? <SunIcon /> : <MoonIcon />}
      </Button>
    </header>
  )
}
