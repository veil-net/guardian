import type { Metadata } from "next"

import { InventoryView } from "@/components/console/views/inventory"

export const metadata: Metadata = { title: "Inventory" }

export default function InventoryPage() {
  return <InventoryView />
}
