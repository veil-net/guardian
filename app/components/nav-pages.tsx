"use client"

import * as React from "react"
import {
  ClipboardCheckIcon,
  DatabaseIcon,
  LayersIcon,
  LayoutDashboardIcon,
  RadarIcon,
  SettingsIcon,
  ShieldIcon,
  UsersIcon,
} from "lucide-react"

import type { Tone } from "@/lib/guardian/tone"
import { useConsole } from "@/hooks/use-console"
import { useAgentSummary } from "@/hooks/use-findings"

export interface NavItem {
  title: string
  href: string
  icon?: React.ReactNode
  badge?: { text: string; tone: Tone; label: string }
}

export type ProductId = "overview" | "discover" | "protect" | "data" | "manage" | "audit" | "deployment"

export interface NavProduct {
  id: ProductId
  title: string
  /** What it is for, in a few words: under its name in the sidebar. */
  tagline: string
  /** Its home: its overview. */
  href: string
  icon: React.ReactNode
  /** The pages it links to, its overview first. */
  pages: NavItem[]
}

export interface Located {
  product: NavProduct | undefined
  page: NavItem | undefined
}

/** The page a path is, or sits under: a realm's own page is under Realms, an audit under Audits. */
function locateIn(products: NavProduct[], pathname: string): Located {
  for (const product of products) {
    const page =
      product.pages.find((p) => p.href === pathname) ??
      product.pages.find((p) => p.href !== product.href && pathname.startsWith(`${p.href}/`))
    if (page || pathname === product.href || pathname.startsWith(`${product.href}/`)) return { product, page }
  }
  return { product: undefined, page: undefined }
}

/**
 * The console's products and their pages, as the rail, the sidebar, the
 * phone's tab bar and the jump palette list them: one list, so the four agree
 * on names, icons, counts and who may see what. A role sees only the products
 * it may use; the rest are absent, not disabled.
 */
export function useNavPages(): {
  /** The products this role may use, in the rail's order. */
  products: NavProduct[]
  /** Stack & compliance and Settings: Admin-only, at the rail's foot and phone account menu. */
  deployment: NavProduct | null
  /** Where a path sits among the products this role may use. */
  locate: (pathname: string) => Located
  /** Where a path sits among every product, for its name: the header's breadcrumb. */
  name: (pathname: string) => Located
} {
  const g = useConsole()
  // Open critical and high findings in every realm the person sees: the entry the Agent page reads while it shows every
  // realm, polled from `useFleetPolling`.
  const agent = g.can.agent
  const findings = useAgentSummary("", agent).read.data
  const urgent = findings ? findings.open.critical + findings.open.high : 0
  const agentPage = (href: string) => ({
    title: "Agent",
    href,
    badge: urgent ? { text: String(urgent), tone: "bad" as const, label: "critical or high findings open" } : undefined,
  })
  const overview: NavProduct = {
    id: "overview",
    title: "Overview",
    tagline: "Security posture summary",
    href: "/overview",
    icon: <LayoutDashboardIcon />,
    pages: [{ title: "Overview", href: "/overview" }],
  }
  const discover: NavProduct = {
    id: "discover",
    title: "Discover",
    tagline: "PQC discovery and reporting",
    href: "/discover",
    icon: <RadarIcon />,
    pages: [
      { title: "Overview", href: "/discover" },
      { title: "Inventory", href: "/discover/inventory" },
      { title: "Migration plan", href: "/discover/plan" },
      { title: "TLS endpoints", href: "/discover/endpoints" },
      { title: "Reports", href: "/discover/reports" },
      // Discover commissions its own machines: observers, whatever else this guardian runs. An auditor reads them.
      { title: "Observers", href: "/discover/observers" },
      // With Protect off, the agent comes to Discover, where its quantum-safety work is.
      ...(!g.products.protect && g.isManager ? [agentPage("/discover/agent")] : []),
    ],
  }
  const protect: NavProduct = {
    id: "protect",
    title: "Protect",
    tagline: "Overlay, nodes and telemetry",
    href: "/protect",
    icon: <ShieldIcon />,
    pages: [
      { title: "Overview", href: "/protect" },
      {
        title: "Nodes",
        href: "/protect/nodes",
        badge: g.expiring.length ? { text: String(g.expiring.length), tone: "warn", label: "expiring" } : undefined,
      },
      { title: "Realms", href: "/protect/realms" },
      { title: "Policies", href: "/protect/policies" },
      { title: "Temporary access", href: "/protect/jit" },
      { title: "Telemetry", href: "/protect/telemetry" },
      { title: "Access", href: "/protect/access" },
      {
        title: "Renewals",
        href: "/protect/renewals",
        badge: g.can.realmAudit && g.refused24 ? { text: String(g.refused24), tone: "bad", label: "refused" } : undefined,
      },
      // A user's agent hunts on their own nodes.
      ...(agent ? [agentPage("/protect/agent")] : []),
    ],
  }
  const data: NavProduct = {
    id: "data",
    title: "Data",
    tagline: "Encrypted storage and ACLs",
    href: "/data",
    icon: <DatabaseIcon />,
    pages: [
      { title: "Overview", href: "/data" },
      { title: "Buckets", href: "/data/buckets" },
      { title: "Activity", href: "/data/audit" },
    ],
  }
  const manage: NavProduct = {
    id: "manage",
    title: "Manage",
    tagline: "Accounts and certificates",
    href: "/manage",
    icon: <UsersIcon />,
    pages: [
      { title: "Overview", href: "/manage" },
      { title: "People", href: "/manage/people" },
      { title: "Service accounts", href: "/manage/service-accounts" },
      { title: "Certificates", href: "/manage/certificates" },
      { title: "Authorities", href: "/manage/authorities" },
      { title: "Integrations", href: "/manage/integrations" },
      { title: "Activity", href: "/manage/activity" },
    ],
  }
  const audit: NavProduct = {
    id: "audit",
    title: "Audit",
    tagline: "Compliance evidence and testing",
    href: "/audit",
    icon: <ClipboardCheckIcon />,
    pages: [
      { title: "Overview", href: "/audit" },
      { title: "Tests", href: "/audit/tests" },
      { title: "Controls", href: "/audit/controls" },
      { title: "Evidence", href: "/audit/evidence" },
      { title: "Reviews", href: "/audit/reviews" },
      { title: "Audits", href: "/audit/audits" },
    ],
  }
  const deployment: NavProduct = {
    id: "deployment",
    title: "Deployment",
    tagline: "Stack configuration and compliance",
    href: "/deployment",
    icon: <LayersIcon />,
    pages: [
      { title: "Stack & compliance", href: "/deployment", icon: <LayersIcon /> },
      { title: "Settings", href: "/settings", icon: <SettingsIcon /> },
    ],
  }

  const every = [overview, discover, protect, data, manage, audit, deployment]
  // Each role sees ONLY the products and pages it may access — absent, never disabled:
  // - Admin: Overview, Discover, Protect, Data, Manage, Audit + Stack & compliance / Settings
  // - Manager (any realms): Overview, Discover, Protect, Data, Manage (for the realms they operate), Audit (read-only)
  // - Auditor: Audit (landing), Discover (read-only), Protect (Policies & Temporary access read-only), Data (read-only), Manage (read-only) — no Stack
  // - User: Overview, Protect (owned nodes, telemetry, temporary access, agent), Data (owned-node Activity only)
  // With GUARDIAN_PROTECT, GUARDIAN_AUDIT, or GUARDIAN_DATA off, that product is absent for every role (`can`).
  const discoverForRole: NavProduct = g.can.manage
    ? discover
    : { ...discover, pages: discover.pages.filter((p) => p.href !== "/discover/endpoints") }
  // A user sees what their nodes need: their nodes, their telemetry, temporary access, their agent.
  const hiddenFromUser = ["/protect/renewals", "/protect/realms", "/protect/access", "/protect/policies"]
  const protectForRole: NavProduct = g.can.realmAudit
    ? protect
    : { ...protect, pages: protect.pages.filter((p) => !(g.isUserOnly ? hiddenFromUser : ["/protect/renewals"]).includes(p.href)) }
  const protectForAuditor: NavProduct = {
    ...protect,
    href: "/protect/policies",
    pages: [
      { title: "Policies", href: "/protect/policies" },
      { title: "Temporary access", href: "/protect/jit" },
    ],
  }
  const dataForRole: NavProduct = g.isUserOnly
    ? {
        ...data,
        href: "/data/audit",
        pages: [{ title: "Activity", href: "/data/audit" }],
      }
    : data

  const manageForRole: NavProduct = g.can.idpRead
    ? manage
    : { ...manage, pages: manage.pages.filter((p) => p.href !== "/manage/integrations") }

  const products: NavProduct[] = g.isAuditorOnly
    ? [
        ...(g.can.audit ? [audit] : []),
        discoverForRole,
        ...(g.products.protect ? [protectForAuditor] : []),
        ...(g.can.dataRead ? [data] : []),
        manageForRole,
      ]
    : [
        overview,
        ...(g.can.discover ? [discoverForRole] : []),
        ...(g.can.protect ? [protectForRole] : []),
        ...(g.can.data ? [dataForRole] : []),
        ...(g.can.manage ? [manageForRole] : []),
        ...(g.can.audit ? [audit] : []),
      ]
  const adminDeployment = g.can.realm ? deployment : null
  return {
    products,
    deployment: adminDeployment,
    locate: (pathname) => locateIn(adminDeployment ? [...products, adminDeployment] : products, pathname),
    name: (pathname) => locateIn(every, pathname),
  }
}

/** The pages a product links to past its overview: the phone's list on that overview. */
export const pagesBeyondOverview = (product: NavProduct) => product.pages.filter((p) => p.href !== product.href)
