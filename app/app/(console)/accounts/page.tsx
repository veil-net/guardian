import type { Metadata } from "next"

import { AccountsView } from "@/components/console/views/accounts"

export const metadata: Metadata = { title: "Accounts" }

export default function AccountsPage() {
  return <AccountsView />
}
