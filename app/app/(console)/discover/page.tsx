import type { Metadata } from "next"

import { DiscoverView } from "@/components/console/views/discover"

export const metadata: Metadata = { title: "Discover" }

export default function DiscoverPage() {
  return <DiscoverView />
}
