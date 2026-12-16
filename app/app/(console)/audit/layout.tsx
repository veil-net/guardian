import { notFound } from "next/navigation"

import { consoleProducts } from "@/lib/server/console"

/** Audit's pages are there only while GUARDIAN_AUDIT is on: off, each address answers not found. */
export default async function AuditLayout({ children }: { children: React.ReactNode }) {
  if (!(await consoleProducts()).audit) notFound()
  return children
}
