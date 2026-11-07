"use client"

import {
  ActivityIcon,
  BadgeCheckIcon,
  LayersIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  RefreshCwIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react"

import type { NavItem } from "@/components/nav-main"
import { useConsole } from "@/hooks/use-console"

/**
 * The console's pages, as the sidebar, the phone's tab bar and the jump
 * palette list them: one list, so the three agree on names, icons, counts and
 * who may see what.
 */
export function useNavPages(): { platform: NavItem[]; deployment: NavItem[] } {
  const g = useConsole()
  return {
    platform: [
      { title: "Dashboard", href: "/dashboard", icon: <LayoutDashboardIcon /> },
      { title: "Realms", href: "/realms", icon: <NetworkIcon /> },
      {
        title: "Nodes",
        href: "/nodes",
        icon: <ServerIcon />,
        badge: g.expiring.length ? { text: String(g.expiring.length), tone: "warn", label: "expiring" } : undefined,
      },
      {
        title: "Renewals",
        href: "/renewals",
        icon: <RefreshCwIcon />,
        badge: g.can.audit && g.refused24 ? { text: String(g.refused24), tone: "bad", label: "refused" } : undefined,
      },
      { title: "Telemetry", href: "/telemetry", icon: <ActivityIcon /> },
      // What every machine talks to, and how: an auditor's record, like flows.
      ...(g.can.audit ? [{ title: "PQC inventory", href: "/inventory", icon: <ShieldCheckIcon /> }] : []),
      // What this guardian certified and where it is served: an auditor's record too.
      ...(g.can.audit ? [{ title: "Certificates", href: "/certificates", icon: <BadgeCheckIcon /> }] : []),
    ],
    deployment: [
      // The access review: auditors and up. A user's own account is Keycloak's page.
      ...(g.can.audit ? [{ title: "Accounts", href: "/accounts", icon: <UsersIcon /> }] : []),
      { title: "Stack & compliance", href: "/deployment", icon: <LayersIcon /> },
      { title: "Settings", href: "/settings", icon: <SettingsIcon /> },
    ],
  }
}
