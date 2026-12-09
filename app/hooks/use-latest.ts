import * as React from "react"

import { useUiStore } from "@/stores/ui"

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

/**
 * A dialog that hands something over once -- a key, a credential -- driven by
 * the open dialog of kind `kind`. The answer is shown only to the opening that
 * asked for it: one that lands after its dialog was closed, or reopened for
 * something else, is dropped (`hold` keeps nothing), and whatever was held is
 * forgotten as the dialog closes, including by another taking its place, which
 * gets no `onOpenChange`. Spread `dialog` on the `Dialog`.
 */
export function useOnce<K extends { kind: string }, T>(kind: K["kind"]) {
  const modal = useUiStore((s) => s.modal)
  const closeModal = useUiStore((s) => s.closeModal)
  const mine = modal?.kind === kind ? (modal as unknown as K) : null
  const [shown, forget] = useLatest(mine)
  const [held, setHeld] = React.useState<{ for: K; value: T } | null>(null)
  // The dialog open now, as the answer lands.
  const open = React.useRef(mine)
  React.useEffect(() => {
    open.current = mine
  }, [mine])
  return {
    mine,
    shown,
    done: held && held.for === shown ? held.value : null,
    hold: (value: T) => mine && open.current === mine && setHeld({ for: mine, value }),
    dialog: {
      open: mine !== null,
      onOpenChange: (o: boolean) => {
        if (o) return
        closeModal()
        setHeld(null)
      },
      onOpenChangeComplete: (o: boolean) => {
        if (o) return
        setHeld(null)
        forget()
      },
    },
  }
}

/**
 * Tracks whether the calling component is currently mounted, safe under React
 * Strict Mode (re-arms `current = true` inside the effect body after simulated
 * unmount/remount).
 */
export function useMountedRef(): React.RefObject<boolean> {
  const mounted = React.useRef(true)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}
