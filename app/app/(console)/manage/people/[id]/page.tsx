import type { Metadata } from "next"

import { PersonView } from "@/components/console/views/person"

export const metadata: Metadata = { title: "Person" }

/** Next hands the segment over percent-encoded; a malformed one is left as it came and shows as not found. */
function decodeSegment(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** One person, by their Keycloak id: the account the API lists under it. */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <PersonView id={decodeSegment(id)} />
}
