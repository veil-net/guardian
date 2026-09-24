import * as React from "react"

/**
 * The last non-null value seen, so a sheet or dialog keeps showing what it was
 * opened for while it animates closed. Pass a stable reference — an id or an
 * object out of state — or it will re-render forever.
 */
export function useLatest<T>(value: T | null): T | null {
  const [kept, setKept] = React.useState(value)
  if (value !== null && value !== kept) setKept(value)
  return value ?? kept
}
