import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectTelemetryRedirectPage({ searchParams }: { searchParams: RedirectSearchParams }) {
  await redirectWithQuery("/network/telemetry", searchParams)
}
