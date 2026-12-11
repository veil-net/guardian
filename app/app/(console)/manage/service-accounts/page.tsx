import type { Metadata } from "next"

import { ServiceAccountsView } from "@/components/console/views/service-accounts"

export const metadata: Metadata = { title: "Service accounts" }

export default function ServiceAccountsPage() {
  return <ServiceAccountsView />
}
