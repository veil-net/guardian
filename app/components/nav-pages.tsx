"use client"

import * as React from "react"
import {
  ClipboardCheckIcon,
  DatabaseIcon,
  LayersIcon,
  LayoutDashboardIcon,
  NetworkIcon,
  RadarIcon,
  SettingsIcon,
  ShieldAlertIcon,
  UsersIcon,
} from "lucide-react"

import type { Tone } from "@/lib/guardian/tone"
import type { SectionCapability } from "@/lib/guardian/types"
import { useConsole } from "@/hooks/use-console"
import { useAgentSummary } from "@/hooks/use-findings"

export interface NavItem {
  title: string
  href: string
  icon?: React.ReactNode
  badge?: { text: string; tone: Tone; label: string }
}

export type ProductId =
  | "overview"
  | "discover"
  | "defence"
  | "network"
  | "data"
  | "manage"
  | "audit"
  | "deployment"

export interface NavProduct {
  id: ProductId
  title: string
  tagline: string
  href: string
  icon: React.ReactNode
  pages: NavItem[]
  capability?: SectionCapability
  locked?: boolean
}

export interface Located {
  product: NavProduct | undefined
  page: NavItem | undefined
}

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
 * The console's six sections (Discovery, Defence, Network, Data, Manage, Audit)
 * plus Overview. Sections without their credential capability stay visible and
 * clickable as `locked: true`, opening their capability-disabled view with the
 * animated VeilNet global mark background. Manage and Audit are always enabled.
 */
export function useNavPages(): {
  products: NavProduct[]
  deployment: NavProduct | null
  locate: (pathname: string) => Located
  name: (pathname: string) => Located
} {
  const g = useConsole()
  const agent = g.can.agent && g.caps.defense
  const findings = useAgentSummary("", agent).read.data
  const urgent = findings ? findings.open.critical + findings.open.high : 0

  const overview: NavProduct = {
    id: "overview",
    title: "Overview",
    tagline: "Capabilities and posture",
    href: "/overview",
    icon: <LayoutDashboardIcon />,
    pages: [{ title: "Overview", href: "/overview" }],
  }

  const discover: NavProduct = {
    id: "discover",
    title: "Discovery",
    tagline: "PQC discovery and migration",
    href: "/discover",
    icon: <RadarIcon />,
    capability: "discovery",
    locked: !g.caps.discovery,
    pages: [
      { title: "Overview", href: "/discover" },
      { title: "Inventory", href: "/discover/inventory" },
      { title: "Migration plan", href: "/discover/plan" },
      { title: "TLS endpoints", href: "/discover/endpoints" },
      { title: "Reports", href: "/discover/reports" },
      { title: "Observers", href: "/discover/observers" },
      ...(g.can.pqcAgent ? [{ title: "PQC Agent", href: "/discover/agent" }] : []),
    ],
  }

  const defence: NavProduct = {
    id: "defence",
    title: "Defence",
    tagline: "Deception and intrusion",
    href: "/defence",
    icon: <ShieldAlertIcon />,
    capability: "defense",
    locked: !g.caps.defense,
    pages: [
      { title: "Overview", href: "/defence" },
      { title: "Protections & traps", href: "/defence/protections" },
      { title: "Defence nodes", href: "/defence/nodes" },
      ...(g.can.agent
        ? [
            {
              title: "Intrusion Agent",
              href: "/defence/agent",
              badge: urgent
                ? { text: String(urgent), tone: "bad" as const, label: "critical or high findings open" }
                : undefined,
            },
          ]
        : []),
    ],
  }

  const network: NavProduct = {
    id: "network",
    title: "Network",
    tagline: "Overlay, nodes and telemetry",
    href: "/network",
    icon: <NetworkIcon />,
    capability: "network",
    locked: !g.caps.network,
    pages: [
      { title: "Overview", href: "/network" },
      {
        title: "Nodes",
        href: "/network/nodes",
        badge: g.expiring.length ? { text: String(g.expiring.length), tone: "warn", label: "expiring" } : undefined,
      },
      { title: "Realms", href: "/network/realms" },
      { title: "Policies", href: "/network/policies" },
      { title: "Temporary access", href: "/network/jit" },
      { title: "Telemetry", href: "/network/telemetry" },
      { title: "Access", href: "/network/access" },
      {
        title: "Renewals",
        href: "/network/renewals",
        badge: g.can.realmAudit && g.refused24 ? { text: String(g.refused24), tone: "bad", label: "refused" } : undefined,
      },
    ],
  }

  const data: NavProduct = {
    id: "data",
    title: "Data",
    tagline: "Encrypted storage and ACLs",
    href: "/data",
    icon: <DatabaseIcon />,
    capability: "data",
    locked: !g.caps.data,
    pages: [
      { title: "Overview", href: "/data" },
      { title: "Buckets", href: "/data/buckets" },
      { title: "S3 browser", href: "/data/explorer" },
      { title: "Policies & holds", href: "/data/policies" },
      { title: "Activity", href: "/data/audit" },
    ],
  }

  const manage: NavProduct = {
    id: "manage",
    title: "Manage",
    tagline: "Accounts, IdP and certificates",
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
    tagline: "Compliance and evidence",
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

  const every = [overview, discover, defence, network, data, manage, audit, deployment]

  const discoverForRole: NavProduct = g.can.manage
    ? discover
    : { ...discover, pages: discover.pages.filter((p) => p.href !== "/discover/endpoints") }
  const hiddenFromUser = ["/network/renewals", "/network/realms", "/network/access", "/network/policies"]
  const networkForRole: NavProduct = g.can.realmAudit
    ? network
    : {
        ...network,
        pages: network.pages.filter((p) => !(g.isUserOnly ? hiddenFromUser : ["/network/renewals"]).includes(p.href)),
      }
  const networkForAuditor: NavProduct = {
    ...network,
    href: "/network/policies",
    pages: [
      { title: "Policies", href: "/network/policies" },
      { title: "Temporary access", href: "/network/jit" },
    ],
  }
  const defenceForRole: NavProduct = g.isUserOnly
    ? {
        ...defence,
        href: "/defence/agent",
        pages: [{ title: "Intrusion Agent", href: "/defence/agent" }],
      }
    : g.isAuditorOnly
      ? {
          ...defence,
          href: "/defence/protections",
          pages: [
            { title: "Protections & traps", href: "/defence/protections" },
            { title: "Defence nodes", href: "/defence/nodes" },
          ],
        }
      : defence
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
    ? [audit, discoverForRole, defenceForRole, networkForAuditor, data, manageForRole]
    : [
        overview,
        ...(g.can.discover ? [discoverForRole] : []),
        ...(g.can.defense ? [defenceForRole] : []),
        ...(g.can.protect ? [networkForRole] : []),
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

export const pagesBeyondOverview = (product: NavProduct) => product.pages.filter((p) => p.href !== product.href)
