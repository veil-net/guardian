import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Migration plan" }

export default function MigrationPlanPage() {
  return <LaterView href="/discover/plan" />
}
