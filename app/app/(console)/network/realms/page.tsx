import type { Metadata } from "next"

import { RealmsView } from "@/components/console/views/realms"

export const metadata: Metadata = { title: "Realms" }

export default function RealmsPage() {
  return <RealmsView />
}
