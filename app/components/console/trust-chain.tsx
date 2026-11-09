"use client"

/**
 * A chain of trust read down from its root: each certificate authority (and,
 * last, the certificate itself, or what the chain issued) a box indented a step
 * under the one that signed it, an elbow joining the two. Each box says its
 * role, its name in mono, its key with the class mark and how it was signed,
 * one line of what it does or when it ends, and at its top end a note (its key
 * sealed here, or not revoked against a list). A certificate authority's
 * hierarchy and a certificate's chain are drawn so.
 */
import * as React from "react"
import { cn } from "cn"

import { Algorithm } from "@/components/console/class-mark"
import { treeIndent } from "@/components/console/tree-table"

export interface ChainLink {
  key: string
  /** "Root CA", "Issuing CA", "This certificate". */
  role: string
  name: string
  algorithm: string
  cls: string | null
  /** After the key: "path length 1 · self-signed". */
  signed?: React.ReactNode
  /** A line under it: what it signs, when it ends. */
  detail?: React.ReactNode
  /** At the box's top end: "Key sealed", "Not revoked · CRL 14". */
  note?: React.ReactNode
  /** The certificate the chain is for: its box ruled a shade stronger. */
  current?: boolean
}

export function TrustChain({
  links,
  label,
  end,
  className,
}: {
  links: ChainLink[]
  /** Its name for a screen reader: "Chain", "Hierarchy". */
  label: string
  /** One more box under the last link, already styled by the caller: what the chain issued. */
  end?: React.ReactNode
  className?: string
}) {
  return (
    <ol aria-label={label} className={cn("flex flex-col gap-2.5", className)}>
      {links.map((l, depth) => (
        <Step key={l.key} depth={depth}>
          <div className={cn("flex flex-col gap-1 border px-3 py-2.5", l.current && "border-foreground/60")}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-medium text-foreground/60">{l.role}</span>
              {l.note && <span className="ml-auto inline-flex items-center gap-1.5 text-foreground/60">{l.note}</span>}
            </div>
            <span className="font-mono text-sm font-medium wrap-anywhere">{l.name}</span>
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
              <Algorithm name={l.algorithm} cls={l.cls} />
              {l.signed && <span className="text-muted-foreground">· {l.signed}</span>}
            </span>
            {l.detail && <span className="text-xs text-muted-foreground">{l.detail}</span>}
          </div>
        </Step>
      ))}
      {end && <Step depth={links.length}>{end}</Step>}
    </ol>
  )
}

/** One box of the chain, indented to its depth, the elbow to the box above drawn at its left. */
function Step({ depth, children }: { depth: number; children: React.ReactNode }) {
  return (
    <li className="relative" style={{ marginLeft: treeIndent(depth) }}>
      {depth > 0 && (
        <span aria-hidden className="pointer-events-none absolute -top-3 -left-4 h-8 w-3 border-b border-l border-foreground/30" />
      )}
      {children}
    </li>
  )
}
