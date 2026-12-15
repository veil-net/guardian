import { notFound } from "next/navigation"

import { consoleProducts } from "@/lib/server/console"

/** Protect's pages are there only while GUARDIAN_PROTECT is on: off, each address answers not found. */
export default async function ProtectLayout({ children }: { children: React.ReactNode }) {
  if (!(await consoleProducts()).protect) notFound()
  return children
}
