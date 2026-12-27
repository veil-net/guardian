import type { Metadata } from "next"

import { DefenceProtectionsView } from "@/components/console/views/defence"

export const metadata: Metadata = { title: "Protections" }

export default function DefenceProtectionsPage() {
  return <DefenceProtectionsView />
}
