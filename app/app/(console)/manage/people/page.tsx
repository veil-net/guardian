import type { Metadata } from "next"

import { PeopleView } from "@/components/console/views/people"

export const metadata: Metadata = { title: "People" }

/** The filter and the role are the address's (`?filter=pending&role=guardian-admin`), read by the view. */
export default function PeoplePage() {
  return <PeopleView />
}
