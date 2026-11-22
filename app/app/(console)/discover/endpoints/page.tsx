import type { Metadata } from "next"

import { EndpointsView } from "@/components/console/views/endpoints"

export const metadata: Metadata = { title: "TLS endpoints" }

export default function TlsEndpointsPage() {
  return <EndpointsView />
}
