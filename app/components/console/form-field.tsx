"use client"

/**
 * A field as a form step draws it, and the problem with what was typed said
 * under the field it belongs to: the label (with its tip beside it), the
 * input, a format hint of a few words, and, when the step refuses it, the
 * problem as its mark and words, the input marked `aria-invalid` and pointing
 * at both. A problem that belongs to no one field (the API's refusal) is the
 * same `ProblemText`, under the step.
 */
import * as React from "react"
import { cn } from "cn"

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { InfoTip } from "@/components/console/info-tip"
import { StatusDot } from "@/components/console/primitives"

/** What is wrong with one field: its input's id, and the words. */
export interface FieldProblem {
  field: string
  message: string
}

/** The words of a problem, if it is this field's. */
export const problemOf = (p: FieldProblem | null | undefined, field: string) => (p && p.field === field ? p.message : null)

/** A problem in words: the critical mark and the words in the page's colour, announced as it appears. */
export function ProblemText({ id, className, children }: { id?: string; className?: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className={cn("flex items-start gap-1.5 text-xs text-foreground", className)}>
      <StatusDot tone="bad" className="mt-1 size-1.5" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

/** What an input takes to be read with its hint and its problem. */
export interface FieldAria {
  id: string
  "aria-invalid"?: true
  "aria-describedby"?: string
}

export function FormField({
  id,
  label,
  optional = false,
  info,
  hint,
  problem,
  after,
  className,
  children,
}: {
  /** The input's id: the label's target, and the root of its hint's and problem's ids. */
  id: string
  label: React.ReactNode
  /** "optional" after the label, muted. */
  optional?: boolean
  /** The why, behind the mark beside the label, outside it. */
  info?: { label: string; text: React.ReactNode }
  /** A format hint of a few words. */
  hint?: React.ReactNode
  problem?: string | null
  /** Under the problem: what the value gives as it is typed (a range's addresses). */
  after?: React.ReactNode
  className?: string
  /** The input, given its id and what describes it. */
  children: (aria: FieldAria) => React.ReactNode
}) {
  const hintId = hint ? `${id}-hint` : undefined
  const problemId = problem ? `${id}-problem` : undefined
  const describedBy = [hintId, problemId].filter(Boolean).join(" ")
  return (
    <Field className={className}>
      <div className="flex min-h-6 items-center gap-1.5">
        <FieldLabel htmlFor={id}>
          {label}
          {optional && <span className="font-normal text-muted-foreground"> optional</span>}
        </FieldLabel>
        {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
      </div>
      {children({ id, "aria-invalid": problem ? true : undefined, "aria-describedby": describedBy || undefined })}
      {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
      {problem && <ProblemText id={problemId}>{problem}</ProblemText>}
      {after}
    </Field>
  )
}
