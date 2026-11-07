import type { Metadata } from "next"

import { CertificatesView } from "@/components/console/views/certificates"

export const metadata: Metadata = { title: "Certificates" }

export default function CertificatesPage() {
  return <CertificatesView />
}
