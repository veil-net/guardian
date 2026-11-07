import type { Metadata } from "next"

import { AccountsView } from "@/components/console/views/accounts"

export const metadata: Metadata = { title: "People" }

export default function PeoplePage() {
  return <AccountsView />
}
