import type * as React from "react"

import { Badge } from "@/components/ui/badge"
import { toneBadge, type Tone } from "@/lib/guardian/tone"

/**
 * A level as its soft badge: the tone's tint with its word. The agent's
 * findings and the readiness report's each say their severities with it,
 * from their own words and tones.
 */
export function LevelBadge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <Badge variant="outline" className={toneBadge[tone]}>
      {children}
    </Badge>
  )
}
