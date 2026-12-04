/**
 * A finding's step ids as the report prints them: three or more in a row are
 * one range ("S-29 to S-454"), and five ranges or ids are said and the rest
 * counted ("and 35 more in section 5") where more than one is left, so a
 * finding with hundreds of steps is a line or two, not a wall of ids;
 * `shortened` where any is, for the count to be said beside them. The ids keep the report's order, which is the plan's.
 */
export function stepList(ids: readonly string[]): { count: number; ranges: string; shortened?: true } {
  const n = (id: string) => Number(/^S-(\d+)$/.exec(id)?.[1] ?? NaN)
  const runs: string[][] = []
  for (const id of ids) {
    const run = runs.at(-1)
    if (run && n(id) === n(run.at(-1)!) + 1) run.push(id)
    else runs.push([id])
  }
  const parts = runs.flatMap((r) => (r.length >= 3 ? [{ said: `${r[0]} to ${r.at(-1)}`, ids: r.length }] : r.map((id) => ({ said: id, ids: 1 }))))
  // At most PARTS said, and the rest counted, named in the roadmap; but one part over is said, being no longer than its count.
  const said = parts.length > PARTS + 1 ? parts.slice(0, PARTS) : parts
  const rest = ids.length - said.reduce((n, p) => n + p.ids, 0)
  const ranges = said.map((p) => p.said).join(", ") + (rest ? ` and ${rest} more in section 5` : "")
  const shortened = rest > 0 || runs.some((r) => r.length >= 3)
  return shortened ? { count: ids.length, ranges, shortened } : { count: ids.length, ranges }
}

/** The most ranges or ids a finding's step list says before counting the rest. */
const PARTS = 5

/** As the findings summary says them: "14 steps: S-05 to S-18", or the ids where none is shortened. */
export function stepWords(ids: readonly string[]): string {
  const { count, ranges, shortened } = stepList(ids)
  return shortened ? `${count} steps: ${ranges}` : ranges
}

/** As a finding's Recommendation opens: "14 steps (S-05 to S-18): ", "S-02, S-10: ", or nothing for none. */
export function stepsFirst(ids: readonly string[]): string {
  const { count, ranges, shortened } = stepList(ids)
  if (!count) return ""
  return shortened ? `${count} steps (${ranges}): ` : `${ranges}: `
}
