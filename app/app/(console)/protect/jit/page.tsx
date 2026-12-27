import { redirectWithQuery, type RedirectSearchParams } from "@/lib/server/redirect"

export default async function ProtectJitRedirectPage({ searchParams }: { searchParams: RedirectSearchParams }) {
  await redirectWithQuery("/network/jit", searchParams)
}
