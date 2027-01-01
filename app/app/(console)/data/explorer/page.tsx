import type { Metadata } from "next"

import { DataExplorerView } from "@/components/console/views/data-explorer"

export const metadata: Metadata = { title: "S3 browser" }

export default function DataExplorerPage() {
  return <DataExplorerView />
}
