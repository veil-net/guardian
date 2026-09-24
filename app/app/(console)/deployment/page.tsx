import type { Metadata } from "next"

import { DeploymentView } from "@/components/console/views/deployment"

export const metadata: Metadata = { title: "Stack & compliance" }

export default function DeploymentPage() {
  return <DeploymentView />
}
