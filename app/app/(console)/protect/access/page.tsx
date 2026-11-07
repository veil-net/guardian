import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Access" }

export default function AccessPage() {
  return <LaterView href="/protect/access" />
}
