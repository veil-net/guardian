import type { Metadata } from "next"

import { ProductHomeView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Discover" }

export default function DiscoverPage() {
  return <ProductHomeView product="discover" />
}
