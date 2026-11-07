import type { Metadata } from "next"

import { ProtectOverviewView } from "@/components/console/views/protect-overview"

export const metadata: Metadata = { title: "Protect" }

export default function ProtectPage() {
  return <ProtectOverviewView />
}
