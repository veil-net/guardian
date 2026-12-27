import type { Metadata } from "next"

import { NetworkOverviewView } from "@/components/console/views/protect-overview"

export const metadata: Metadata = { title: "Network" }

export default function NetworkPage() {
  return <NetworkOverviewView />
}
