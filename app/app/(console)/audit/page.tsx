import type { Metadata } from "next"

import { ProductHomeView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Audit" }

export default function AuditPage() {
  return <ProductHomeView product="audit" />
}
