import type { Metadata } from "next"

import { ManageIntegrationsView } from "@/components/console/views/manage-integrations"

export const metadata: Metadata = { title: "Integrations" }

export default function ManageIntegrationsPage() {
  return <ManageIntegrationsView />
}
