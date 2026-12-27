import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectRenewalsRedirectPage({ searchParams }: { searchParams: RedirectSearchParams }) {
  await redirectWithQuery("/network/renewals", searchParams)
}
