/**
 * What conflux will carry as a compartment label, as the API holds it
 * (`api/src/conflux-node/conflux-node.dto.ts`, `TAINT`): printable ASCII, none
 * of space, comma, `+` or `@`, at most 64. A comma would split one label in two,
 * and `+` and `@` bind a served network to compartments (`lan0@a+b`).
 */
export const TAINT = /^[\x21-\x2a\x2d-\x3f\x41-\x7e]{1,64}$/

/** anchor carries at most 32 compartments for one node. */
export const MAX_TAINTS = 32

/** A comma-separated list as typed, trimmed and without the empties. */
export function splitList(typed: string) {
  return typed
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
}

/** Why a set of taints will be refused, or null when it will not be. */
export function taintsProblem(taints: string[]): string | null {
  const bad = taints.find((t) => !TAINT.test(t))
  if (bad) return `Compartment “${bad}” contains an unsupported character. Use printable ASCII without spaces, commas, + or @.`
  if (taints.length > MAX_TAINTS) return `A node can be in at most ${MAX_TAINTS} compartments.`
  const seen = new Set<string>()
  const twice = taints.find((t) => seen.size === seen.add(t).size)
  if (twice) return `Compartment “${twice}” is listed twice.`
  return null
}
