"use client"

/**
 * A table whose rows are a tree (the realm tree; a certificate authority's
 * chain): each row under its parent, indented a step a level, with the lines
 * that join it to its parent drawn in its first cell, so the hierarchy reads
 * at a glance and every other column stays a column. `treeRows` orders the
 * rows and works out their lines; `TreeCell` is the first cell. On a phone the
 * same rows become an indented list (`treeIndent`).
 */
import * as React from "react"
import { cn } from "cn"

import { TableCell } from "@/components/ui/table"
import { tableCell } from "@/components/console/primitives"

export interface TreeRow<T> {
  item: T
  depth: number
  /** A sibling follows it under the same parent. */
  more: boolean
  /** Its children follow it. */
  parent: boolean
  /** The levels whose line passes it by, joining a later sibling of an ancestor. */
  rails: number[]
}

/** Every item under its parent, depth first, in the order given; an item whose parent is not listed is a root. */
export function treeRows<T>(items: T[], id: (t: T) => string, parentOf: (t: T) => string | null): TreeRow<T>[] {
  const ids = new Set(items.map(id))
  const children = new Map<string | null, T[]>()
  for (const t of items) {
    const p = parentOf(t)
    const key = p && ids.has(p) ? p : null
    children.set(key, [...(children.get(key) ?? []), t])
  }
  const out: TreeRow<T>[] = []
  const walk = (key: string | null, depth: number, rails: number[]) => {
    const kids = children.get(key) ?? []
    kids.forEach((t, i) => {
      const more = i < kids.length - 1
      const own = children.get(id(t)) ?? []
      out.push({ item: t, depth, more, parent: own.length > 0, rails })
      // Below it, its own line runs on past its children only while a sibling of its follows.
      walk(id(t), depth + 1, depth > 0 && more ? [...rails, depth - 1] : rails)
    })
  }
  walk(null, 0, [])
  return out
}

/** How far a level is indented: 1.75rem a level. */
export const treeIndent = (depth: number) => `${depth * 1.75}rem`

/** Where a level's line runs, from the cell's left edge: under the first letters of its parent's name. */
const lineAt = (level: number) => `${1.5 + level * 1.75}rem`

const line = "pointer-events-none absolute border-foreground/30"

/** The first cell of a tree row: its lines, then its content, indented to its depth. */
export function TreeCell({ row, className, children }: { row: TreeRow<unknown>; className?: string; children: React.ReactNode }) {
  return (
    <TableCell className={cn(tableCell, "relative", className)} style={{ paddingLeft: `calc(1rem + ${treeIndent(row.depth)})` }}>
      {row.rails.map((level) => (
        <span key={level} aria-hidden className={cn(line, "inset-y-0 border-l")} style={{ left: lineAt(level) }} />
      ))}
      {row.depth > 0 && (
        <>
          {/* The elbow from its parent's line to its name, and the line on to its next sibling. */}
          <span aria-hidden className={cn(line, "top-0 h-1/2 w-3.5 border-b border-l")} style={{ left: lineAt(row.depth - 1) }} />
          {row.more && <span aria-hidden className={cn(line, "top-1/2 bottom-0 border-l")} style={{ left: lineAt(row.depth - 1) }} />}
        </>
      )}
      {/* Down to its first child, from under its words. */}
      {row.parent && <span aria-hidden className={cn(line, "top-[calc(100%-0.625rem)] bottom-0 border-l")} style={{ left: lineAt(row.depth) }} />}
      {children}
    </TableCell>
  )
}
