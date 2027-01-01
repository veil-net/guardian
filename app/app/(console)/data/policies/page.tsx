import type { Metadata } from "next"

import { DataPoliciesView } from "@/components/console/views/data-policies"

export const metadata: Metadata = { title: "Policies & holds" }

export default function DataPoliciesPage() {
  return <DataPoliciesView />
}
