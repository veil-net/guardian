import type { Metadata } from "next"

import { DataBucketsView } from "@/components/console/views/data-buckets"

export const metadata: Metadata = { title: "Buckets" }

export default function DataBucketsPage() {
  return <DataBucketsView />
}
