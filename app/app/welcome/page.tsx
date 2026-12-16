import type { Metadata } from "next"

import { WelcomeView } from "@/components/console/views/welcome"

export const metadata: Metadata = { title: "Connect your AI" }

export default function WelcomePage() {
  return <WelcomeView />
}
