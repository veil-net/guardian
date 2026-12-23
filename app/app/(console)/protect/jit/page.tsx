import type { Metadata } from "next"

import { JitView } from "@/components/console/views/jit"

export const metadata: Metadata = { title: "Temporary access" }

export default function JitPage() {
  return <JitView />
}
