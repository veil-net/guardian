import type { Metadata } from "next"

import { ManageActivityView } from "@/components/console/views/manage-activity"

export const metadata: Metadata = { title: "Activity" }

/** The record shown, one or both, is the address's (`?record=accounts`), read by the view. */
export default function ActivityPage() {
  return <ManageActivityView />
}
