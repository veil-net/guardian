import type { Metadata } from "next"

import { LaterView } from "@/components/console/views/later"

export const metadata: Metadata = { title: "Authorities" }

export default function AuthoritiesPage() {
  return <LaterView href="/manage/authorities" />
}
