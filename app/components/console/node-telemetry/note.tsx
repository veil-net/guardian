import * as React from "react"

/** A line of explanation where a panel has nothing to draw. */
export function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs/relaxed text-muted-foreground">{children}</p>
}
