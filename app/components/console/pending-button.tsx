"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

export function PendingButton({
  pending,
  pendingLabel,
  disabled,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children"> & {
  pending: boolean
  pendingLabel: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <Button {...props} disabled={disabled || pending}>
      {pending && <Spinner data-icon="inline-start" aria-hidden />}
      {pending ? pendingLabel : children}
    </Button>
  )
}
