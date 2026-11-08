import type { Metadata } from "next"

import { CertificatesView } from "@/components/console/views/certificates"

export const metadata: Metadata = { title: "Certificates" }

/** The status, key and authority are the address's (`?status=expiring`), read by the view. */
export default function CertificatesPage() {
  return <CertificatesView />
}
