import type { Metadata } from "next"

import { TelemetryView } from "@/components/console/views/telemetry"

export const metadata: Metadata = { title: "Telemetry" }

export default function TelemetryPage() {
  return <TelemetryView />
}
