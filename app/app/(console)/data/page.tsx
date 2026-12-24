import type { Metadata } from "next"

import { DataOverviewView } from "@/components/console/views/data-overview"

export const metadata: Metadata = { title: "Data" }

export default function DataPage() {
  return <DataOverviewView />
}
