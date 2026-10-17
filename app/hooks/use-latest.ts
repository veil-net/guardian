import * as React from "react"

/**
 * The last non-null value seen, so a sheet or dialog keeps showing what it was
 * opened for while it animates closed. Pass a stable reference — an id or an
 * object out of state — or it will re-render forever.
 *
 * `forget` lets go of it once the close is done, from the dialog's
 * `onOpenChangeComplete`: what a dialog showed once — a manifest, a password —
 * is then held nowhere, not even here.
 */
export function useLatest<T>(value: T | null): [T | null, () => void] {
  const [kept, setKept] = React.useState(value)
  if (value !== null && value !== kept) setKept(value)
  const forget = React.useCallback(() => setKept(null), [])
  return [value ?? kept, forget]
}
