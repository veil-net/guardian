/**
 * A finding's step ids as the report prints them: three or more in a row are
 * one range ("S-29 to S-454"), so a finding with hundreds of steps is one
 * line, not a wall of ids; `shortened` where any range is, for the count to
 * be said beside them. The ids keep the report's order, which is the plan's.
 */
export function stepList(ids: readonly string[]): { count: number; ranges: string; shortened?: true } {
  const n = (id: string) => Number(/^S-(\d+)$/.exec(id)?.[1] ?? NaN)
  const runs: string[][] = []
  for (const id of ids) {
    const run = runs.at(-1)
    if (run && n(id) === n(run.at(-1)!) + 1) run.push(id)
    else runs.push([id])
  }
  const shortened = runs.some((r) => r.length >= 3)
  const ranges = runs.flatMap((r) => (r.length >= 3 ? [`${r[0]} to ${r.at(-1)}`] : r)).join(", ")
  return shortened ? { count: ids.length, ranges, shortened } : { count: ids.length, ranges }
}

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
