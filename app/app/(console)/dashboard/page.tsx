import type { Metadata } from "next"

import { DashboardView } from "@/components/console/views/dashboard"

export const metadata: Metadata = { title: "Dashboard" }

export default function DashboardPage() {
  return <DashboardView />
}
