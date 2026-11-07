import type { Metadata } from "next"

import { PlanView } from "@/components/console/views/plan"

export const metadata: Metadata = { title: "Migration plan" }

export default function MigrationPlanPage() {
  return <PlanView />
}
