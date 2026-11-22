import type { Metadata } from "next"

import { AuthoritiesView } from "@/components/console/views/authorities"

export const metadata: Metadata = { title: "Authorities" }

export default function AuthoritiesPage() {
  return <AuthoritiesView />
}
