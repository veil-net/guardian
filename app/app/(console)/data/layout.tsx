import { notFound } from "next/navigation"

import { consoleProducts } from "@/lib/server/console"

/** Data's pages are there only while GUARDIAN_DATA is on: off, each address answers not found. */
export default async function DataLayout({ children }: { children: React.ReactNode }) {
  if (!(await consoleProducts()).data) notFound()
  return children
}
