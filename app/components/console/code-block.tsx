import { cn } from "cn"

/**
 * Shell commands, on the dark surface in either theme: the block scopes the
 * theme's own `.dark` tokens to itself rather than naming a colour.
 */
export function CodeBlock({
  lines,
  prompt = false,
  className,
}: {
  lines: string[]
  /** Prefix each line with a muted `$`. */
  prompt?: boolean
  className?: string
}) {
  return (
    // Focusable so a keyboard can scroll a line wider than the block.
    <pre
      tabIndex={0}
      className={cn(
        "dark overflow-x-auto bg-background px-3 py-2.5 font-mono text-xs/relaxed text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
    >
      {lines.map((l, i) => (
        <div key={i}>
          {prompt && <span className="text-muted-foreground select-none">$ </span>}
          {l}
        </div>
      ))}
    </pre>
  )
}
