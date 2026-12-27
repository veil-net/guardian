import type { Metadata } from "next"

import { RenewalsView } from "@/components/console/views/renewals"

export const metadata: Metadata = { title: "Renewals" }

export default function RenewalsPage() {
  return <RenewalsView />
}
