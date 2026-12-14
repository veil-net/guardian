"use client"

/**
 * Editing where a value shows: a pencil beside it turns it into its input, with
 * Save and Cancel right there. Enter saves, Escape cancels without closing the
 * sheet or dialog around it, and focus comes back to the pencil. A refusal
 * stays in the form, in the API's words, until the operator fixes it.
 *
 * The save is a mutation's `mutateAsync` from a hook, so the cache write stays
 * in the hook. Only values a route can change get a pencil (the ui-ux-design
 * skill's editable.md).
 */
import * as React from "react"
import { AnimatePresence, motion } from "motion/react"
import { CheckIcon, PencilIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ProblemText } from "@/components/console/form-field"
import { swap } from "@/components/console/motion"
import { Blocked } from "@/components/console/primitives"

/**
 * The pencil beside a value, named for what it edits. `disabled` is why the
 * value's state forbids the edit just now: the pencil stays, greyed, with the
 * reason in its tooltip on a wrapper that takes focus.
 */
export function EditButton({
  label,
  onClick,
  ref,
  className,
  disabled,
}: {
  label: string
  onClick: () => void
  ref?: React.Ref<HTMLButtonElement>
  className?: string
  disabled?: string
}) {
  if (disabled)
    return (
      <Blocked reason={disabled}>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit ${label}`} disabled className={cn("text-muted-foreground", className)}>
          <PencilIcon />
        </Button>
      </Blocked>
    )
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={ref}
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Edit ${label}`}
            onClick={(e) => {
              // In a row that opens something, the pencil is the row's exception.
              e.stopPropagation()
              onClick()
            }}
            className={cn("text-muted-foreground", className)}
          />
        }
      >
        <PencilIcon />
      </TooltipTrigger>
      <TooltipContent>Edit {label}</TooltipContent>
    </Tooltip>
  )
}

/** The form a value turns into: its fields, the refusal if any, then Save and Cancel. */
export function EditForm({
  label,
  onSubmit,
  onCancel,
  pending,
  error,
  saveLabel = "Save",
  pendingLabel = "Saving…",
  disabled = false,
  aside,
  children,
  className,
}: {
  label: string
  onSubmit: () => void
  onCancel: () => void
  pending: boolean
  error: string
  saveLabel?: string
  pendingLabel?: string
  disabled?: boolean
  /** A few words after the buttons: what the save does. */
  aside?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  // Opened in a scrolling region (a sheet's facts, a long table): Save and Cancel come into view with it.
  // A block body: current browsers return a Promise from scrollIntoView, which React would call as the cleanup.
  const form = React.useRef<HTMLFormElement>(null)
  React.useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" })
  }, [])
  // The pencil that opened it is gone, and a sheet or dialog around it puts focus
  // lost that way back on its popup (Base UI's focus restore, again a frame
  // later). Where frames lag, that second move lands after the field's
  // autofocus, and Escape would then close the sheet. For the form's first few
  // frames, focus that leaves a field of the form for the dialog that holds the
  // form goes back to that field. A form that takes no focus is left alone, and
  // so is focus moved anywhere else first (Shift+Tab, a page focusing a request).
  React.useEffect(() => {
    const el = form.current
    if (!el) return
    const doc = el.ownerDocument
    let field: HTMLElement | null = null
    const watch = (e: FocusEvent) => {
      const to = e.target
      if (!(to instanceof HTMLElement)) return
      if (el.contains(to)) field = to
      else if (!(to.contains(el) && /^(alert)?dialog$/.test(to.getAttribute("role") ?? ""))) field = null
      else if (field) field.focus()
    }
    // A field may have its focus already, or take it in a moment.
    if (doc.activeElement instanceof HTMLElement && el.contains(doc.activeElement)) field = doc.activeElement
    doc.addEventListener("focusin", watch)
    let frames = 3
    const tick = () => {
      frames -= 1
      if (frames === 0) doc.removeEventListener("focusin", watch)
      else frame = requestAnimationFrame(tick)
    }
    let frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      doc.removeEventListener("focusin", watch)
    }
  }, [])

  return (
    <motion.form
      ref={form}
      {...swap}
      aria-label={`Edit ${label}`}
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return
        // The edit's to cancel, not the sheet's or dialog's to close.
        e.stopPropagation()
        if (!pending) onCancel()
      }}
      onClick={(e) => e.stopPropagation()}
      className={cn("flex min-w-0 flex-col gap-1.5", className)}
    >
      {children}
      {error && <ProblemText>{error}</ProblemText>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="submit" size="sm" disabled={pending || disabled} focusableWhenDisabled className="data-disabled:opacity-50">
          {pending ? <Spinner data-icon="inline-start" aria-hidden /> : <CheckIcon data-icon="inline-start" />}
          {pending ? pendingLabel : saveLabel}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={pending} focusableWhenDisabled className="data-disabled:opacity-50">
          Cancel
        </Button>
        {aside && <span className="text-xs text-muted-foreground">{aside}</span>}
      </div>
    </motion.form>
  )
}

/**
 * View and edit for one value, with focus handed back to the pencil once the
 * form has gone: `pencil` is a callback ref that focuses the pencil as it
 * mounts again after a close, whenever the form's exit lets it.
 */
export function useEditing() {
  const [editing, setEditing] = React.useState(false)
  const returning = React.useRef(false)
  const pencil = React.useCallback((el: HTMLButtonElement | null) => {
    if (!el || !returning.current) return
    returning.current = false
    el.focus()
  }, [])
  return {
    editing,
    pencil,
    open: () => setEditing(true),
    close: () => {
      returning.current = true
      setEditing(false)
    },
  }
}

/** A text value edited in place: an input, or a textarea with `multiline`. */
export function InlineEdit({
  label,
  value,
  canEdit,
  onSave,
  validate,
  multiline = false,
  maxLength,
  aside,
  children,
  className,
  inputClassName,
}: {
  /** What the value is, lowercase: "name" reads "Edit name". */
  label: string
  value: string
  /** The role and the state allow it; otherwise there is no pencil at all. */
  canEdit: boolean
  onSave: (next: string) => Promise<unknown>
  /** What is wrong with a draft, in words, or null. */
  validate?: (next: string) => string | null
  multiline?: boolean
  maxLength?: number
  aside?: React.ReactNode
  /** The value as it reads at rest. */
  children: React.ReactNode
  className?: string
  inputClassName?: string
}) {
  const { editing, pencil, open, close } = useEditing()
  const [draft, setDraft] = React.useState(value)
  const [error, setError] = React.useState("")
  const [pending, setPending] = React.useState(false)

  const cancel = () => {
    setError("")
    close()
  }
  const save = async () => {
    const next = draft.trim()
    if (next === value.trim()) return cancel()
    const problem = validate?.(next) ?? null
    if (problem) return setError(problem)
    setPending(true)
    try {
      await onSave(next)
      cancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(false)
    }
  }
  const field = {
    "aria-label": label.charAt(0).toUpperCase() + label.slice(1),
    "aria-invalid": error ? true : undefined,
    autoFocus: true,
    value: draft,
    maxLength,
    disabled: pending,
    onChange: (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setDraft(ev.target.value)
      setError("")
    },
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {editing ? (
        <EditForm
          key="edit"
          label={label}
          onSubmit={save}
          onCancel={cancel}
          pending={pending}
          error={error}
          aside={aside}
          className={className}
        >
          {multiline ? (
            <Textarea {...field} rows={2} className={inputClassName} />
          ) : (
            <Input {...field} className={inputClassName} onFocus={(ev) => ev.currentTarget.select()} />
          )}
        </EditForm>
      ) : (
        <motion.div key="view" {...swap} className={cn("flex min-w-0 items-center gap-1.5", className)}>
          {children}
          {canEdit && (
            <EditButton
              ref={pencil}
              label={label}
              onClick={() => {
                setDraft(value)
                open()
              }}
            />
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
