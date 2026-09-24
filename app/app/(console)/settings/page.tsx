import type { Metadata } from "next"

import { SettingsView } from "@/components/console/views/settings"

export const metadata: Metadata = { title: "Settings" }

export default function SettingsPage() {
  return <SettingsView />
}
