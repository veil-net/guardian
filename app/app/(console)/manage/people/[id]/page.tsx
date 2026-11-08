import type { Metadata } from "next"

import { PersonView } from "@/components/console/views/person"
import { decodeSegment } from "@/lib/guardian/format"

export const metadata: Metadata = { title: "Person" }

/** One person, by their Keycloak id: the account the API lists under it. */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <PersonView id={decodeSegment(id)} />
}
