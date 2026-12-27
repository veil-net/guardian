import type { Metadata } from "next"

import { PoliciesView } from "@/components/console/views/policies"

export const metadata: Metadata = { title: "Network policies" }

export default function PoliciesPage() {
  return <PoliciesView />
}
