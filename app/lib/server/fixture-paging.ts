/**
 * The fixtures' answer to a paged record (`?from&to&limit&cursor`), as the API
 * gives it: newest first by `(at, id)`, `from` inclusive and `to` exclusive,
 * and a cursor naming the last row of the page. The fixture's cursor is its
 * own; the console hands it back unread, as it does the API's.
 */

export interface PagedRow {
  at: string
  id: string
}

const newestFirst = (a: PagedRow, b: PagedRow) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)

function inRange<T extends PagedRow>(rows: T[], query: URLSearchParams): T[] {
  const from = query.get("from")
  const to = query.get("to")
  const fromMs = from ? new Date(from).getTime() : -Infinity
  const toMs = to ? new Date(to).getTime() : Infinity
  return rows
    .filter((r) => {
      const t = new Date(r.at).getTime()
      return t >= fromMs && t < toMs
    })
    .sort(newestFirst)
}

export function fixturePage<T extends PagedRow>(rows: T[], query: URLSearchParams): { items: T[]; next: string | null } {
  const limit = Math.min(Math.max(Number(query.get("limit") ?? 100) || 100, 1), 1000)
  const sorted = inRange(rows, query)
  const cursor = query.get("cursor")
  let start = 0
  if (cursor) {
    const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|")
    start = sorted.findIndex((r) => r.at < at || (r.at === at && r.id < id))
    if (start < 0) start = sorted.length
  }
  const items = sorted.slice(start, start + limit)
  const last = items[items.length - 1]
  const more = start + limit < sorted.length
  return { items, next: more && last ? Buffer.from(`${last.at}|${last.id}`, "utf8").toString("base64url") : null }
}

/** One CSV field, escaped as the API escapes it. */
function field(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** A whole period of a record as CSV, newest first, as the API streams it. */
export function fixtureCsv<T extends PagedRow>(
  header: string[],
  rows: T[],
  query: URLSearchParams,
  cells: (row: T) => unknown[]
): string {
  return [header, ...inRange(rows, query).map(cells)].map((line) => line.map(field).join(",") + "\r\n").join("")
}

/** `<what>-<from>-to-<to>.csv`, as the API names an export. */
export function fixtureCsvName(what: string, query: URLSearchParams): string {
  const day = (iso: string) => iso.slice(0, 10)
  const from = query.get("from")
  const to = query.get("to")
  return `${what}-${from ? day(new Date(from).toISOString()) : "start"}-to-${day((to ? new Date(to) : new Date()).toISOString())}.csv`
}
