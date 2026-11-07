import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Activity" }

export default function ActivityPage() {
  return <LaterView href="/manage/activity" />
}
