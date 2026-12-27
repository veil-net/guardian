import type { Metadata } from "next"

import { DefenceOverviewView } from "@/components/console/views/defence"

export const metadata: Metadata = { title: "Defence" }

export default function DefencePage() {
  return <DefenceOverviewView />
}
