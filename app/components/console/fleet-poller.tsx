"use client"

import { usePathname } from "next/navigation"

import { useFleetPolling } from "@/hooks/use-console"
import { useUiStore } from "@/stores/ui"

/**
 * The pages that show what each node reports now, or the blocks in force: the
 * Overview's figures, Protect's overview, the machines, telemetry, access, an
 * overlay realm.
 */
const FLEET_PAGES = /^\/(overview|protect|protect\/machines|protect\/telemetry|protect\/access|protect\/realms\/[^/]+)$/

/**
 * Keeps the open console current: the one place its reads are polled from, so
 * each is asked once an interval however many components read it. With
 * `fleet` false nothing of the fleet is on screen at all, and only who the
 * operator is and the API's readiness are asked. Renders nothing.
 */
export function FleetPoller({ fleet = true }: { fleet?: boolean }) {
  const pathname = usePathname()
  // A node's sheet opens over any page, and shows its block.
  const sheetOpen = useUiStore((s) => s.drawer !== null)
  useFleetPolling({ fleet: fleet && (sheetOpen || FLEET_PAGES.test(pathname)) })
  return null
}
