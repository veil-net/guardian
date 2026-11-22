import type { Metadata } from "next"

import { AuditReviewsView } from "@/components/console/views/audit-reviews"

export const metadata: Metadata = { title: "Access reviews" }

/** The review open below the list is the address's (`?review=…`), read by the view. */
export default function ReviewsPage() {
  return <AuditReviewsView />
}
