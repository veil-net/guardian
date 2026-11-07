import type { Metadata } from "next"

import { NodesView, type NodeFilter } from "@/components/console/views/nodes"

export const metadata: Metadata = { title: "Machines" }

const FILTERS: readonly NodeFilter[] = ["all", "genesis", "member", "expiring", "revoked"]

export default async function MachinesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { filter } = await searchParams
  const initialFilter = FILTERS.find((f) => f === filter) ?? "all"
  // Keyed so a link to another filter re-seeds the view rather than keeping the old pick.
  return <NodesView key={initialFilter} initialFilter={initialFilter} />
}
