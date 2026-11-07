import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "TLS endpoints" }

export default function TlsEndpointsPage() {
  return <LaterView href="/discover/endpoints" />
}
