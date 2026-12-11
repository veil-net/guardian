"use client"

/**
 * One choice among a few, each a card with what it is and what it means: a
 * realm to commission into, a role to give. Native radios, so the arrow keys
 * move between them and a screen reader hears a group.
 */
import * as React from "react"
import { cn } from "cn"

import { InfoTip } from "@/components/console/info-tip"

export interface Choice {
  value: string
  title: React.ReactNode
  /** One line under the title. */
  detail?: React.ReactNode
  /** At the card's end: a role badge, say. */
  aside?: React.ReactNode
}

export function ChoiceList({
  name,
  legend,
  info,
  choices,
  value,
  onChange,
  note,
}: {
  /** The radios' group name, unique on the page. */
  name: string
  legend: string
  info?: { label: string; text: React.ReactNode }
  choices: Choice[]
  value: string
  onChange: (value: string) => void
  /** A few words under the cards. */
  note?: React.ReactNode
}) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 flex items-center gap-1.5 text-sm font-medium">
        {legend}
        {info && <InfoTip label={info.label}>{info.text}</InfoTip>}
      </legend>
      <div className="flex flex-col gap-2">
        {choices.map((c) => {
          const checked = c.value === value
          return (
            <label
              key={c.value}
              className={cn(
                "flex cursor-pointer items-center gap-3 border p-3 hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                checked && "border-primary ring-1 ring-primary dark:border-sidebar-primary dark:ring-sidebar-primary"
              )}
            >
              <input
                type="radio"
                name={name}
                value={c.value}
                checked={checked}
                onChange={() => onChange(c.value)}
                className="size-4 shrink-0 accent-primary"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{c.title}</span>
                {c.detail && <span className="text-xs text-muted-foreground">{c.detail}</span>}
              </span>
              {c.aside}
            </label>
          )
        })}
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </fieldset>
  )
}
