import type { Metadata } from "next"

import { ManageOverviewView } from "@/components/console/views/manage-overview"

export const metadata: Metadata = { title: "Manage" }

export default function ManagePage() {
  return <ManageOverviewView />
}
