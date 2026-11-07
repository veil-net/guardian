import type { Metadata } from "next"

import { ProductHomeView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Manage" }

export default function ManagePage() {
  return <ProductHomeView product="manage" />
}
