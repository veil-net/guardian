/**
 * The fixtures' answer to a paged record (`?from&to&limit&cursor`), as the API
 * gives it: newest first by `(at, id)`, `from` inclusive and `to` exclusive
 * (or inclusive when `toInclusive` is set), and a cursor naming the last row
 * of the page. The fixture's cursor is its own; the console hands it back
 * unread, as it does the API's.
 */
import { csvLine, today } from "@/lib/guardian/exports"
import { FixtureRefusal } from "@/lib/server/fixture-refusal"

export interface PagedRow {
  at: string
  id: string
}

export interface FixturePageOptions<K extends string = "at"> {
  atKey?: K
  toInclusive?: boolean
  defaultLimit?: number
  maxLimit?: number
  strictCursor?: boolean
  onInvalidCursor?: (message: string) => Error
}

const CURSOR_RE = /^[A-Za-z0-9_-]{1,200}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const readAt = <T>(row: T, atKey: string): string => String((row as Record<string, unknown>)[atKey] ?? "")

const newestFirst =
  (atKey: string, lowercaseId = false) =>
  <T extends { id: string }>(a: T, b: T) => {
    const dt = Date.parse(readAt(b, atKey)) - Date.parse(readAt(a, atKey))
    if (dt !== 0) return dt
    const aId = lowercaseId ? a.id.toLowerCase() : a.id
    const bId = lowercaseId ? b.id.toLowerCase() : b.id
    return bId < aId ? -1 : bId > aId ? 1 : 0
  }

function inRange<T extends { id: string }>(
  rows: T[],
  query: URLSearchParams,
  atKey = "at",
  toInclusive = false,
  lowercaseId = false
): T[] {
  const from = query.get("from")?.trim() || ""
  const to = query.get("to")?.trim() || ""
  const fromMs = from ? new Date(from).getTime() : -Infinity
  const toMs = to ? new Date(to).getTime() : Infinity
  return rows
    .filter((r) => {
      const t = new Date(readAt(r, atKey)).getTime()
      return t >= fromMs && (toInclusive ? t <= toMs : t < toMs)
    })
    .sort(newestFirst(atKey, lowercaseId))
}

function decodeCursor(cursor: string, requireUuidId: boolean): { atMs: number; id: string } | null {
  if (requireUuidId && !CURSOR_RE.test(cursor)) return null
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8")
    if (requireUuidId && Buffer.from(raw, "utf8").toString("base64url") !== cursor) return null
    const sep = raw.indexOf("|")
    if (sep <= 0) return null
    const atRaw = raw.slice(0, sep)
    const d = new Date(atRaw)
    const id = raw.slice(sep + 1)
    if (Number.isNaN(d.getTime()) || !id) return null
    if (requireUuidId && (d.toISOString() !== atRaw || !UUID_RE.test(id))) return null
    return { atMs: d.getTime(), id: requireUuidId ? id.toLowerCase() : id }
  } catch {
    return null
  }
}

export function fixturePage<T extends PagedRow>(
  rows: T[],
  query: URLSearchParams,
  options?: FixturePageOptions<"at">
): { items: T[]; next: string | null }
export function fixturePage<K extends string, T extends { id: string } & Record<K, string>>(
  rows: T[],
  query: URLSearchParams,
  options: FixturePageOptions<K> & { atKey: K }
): { items: T[]; next: string | null }
export function fixturePage<T extends { id: string }>(
  rows: T[],
  query: URLSearchParams,
  options: FixturePageOptions<string> = {}
): { items: T[]; next: string | null } {
  const atKey = options.atKey ?? "at"
  const toInclusive = options.toInclusive ?? false
  const defaultLimit = options.defaultLimit ?? 100
  const maxLimit = options.maxLimit ?? 1000
  const strictCursor = options.strictCursor ?? false

  const limit = Math.min(Math.max(Number(query.get("limit") ?? defaultLimit) || defaultLimit, 1), maxLimit)
  const sorted = inRange(rows, query, atKey, toInclusive, strictCursor)
  const cursor = query.get("cursor")
  let start = 0
  if (cursor) {
    const parsed = decodeCursor(cursor, strictCursor)
    if (!parsed) {
      if (strictCursor) {
        const message = "The cursor is invalid."
        throw options.onInvalidCursor ? options.onInvalidCursor(message) : new FixtureRefusal(400, message)
      }
      const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|")
      start = sorted.findIndex((r) => {
        const rAt = readAt(r, atKey)
        return rAt < at || (rAt === at && r.id < id)
      })
    } else {
      start = sorted.findIndex((r) => {
        const rMs = Date.parse(readAt(r, atKey))
        const rId = strictCursor ? r.id.toLowerCase() : r.id
        return rMs < parsed.atMs || (rMs === parsed.atMs && rId < parsed.id)
      })
    }
    if (start < 0) start = sorted.length
  }
  const items = sorted.slice(start, start + limit)
  const last = items[items.length - 1]
  const more = start + limit < sorted.length
  return {
    items,
    next: more && last ? Buffer.from(`${readAt(last, atKey)}|${last.id}`, "utf8").toString("base64url") : null,
  }
}

/** A whole period of a record as CSV, newest first, as the API streams it. */
export function fixtureCsv<T extends PagedRow>(
  header: string[],
  rows: T[],
  query: URLSearchParams,
  cells: (row: T) => unknown[],
  options: { toInclusive?: boolean } = {}
): string {
  return [header, ...inRange(rows, query, "at", options.toInclusive ?? false).map(cells)].map(csvLine).join("")
}

/** `<what>-<from>-to-<to>.csv`, as the API names an export (`common/files.ts` `rangeFilename`): with no `to`, today by the fixtures' clock. */
export function fixtureCsvName(what: string, query: URLSearchParams): string {
  const day = (iso: string) => iso.slice(0, 10)
  const from = query.get("from")
  const to = query.get("to")
  return `${what}-${from ? day(new Date(from).toISOString()) : "start"}-to-${to ? day(new Date(to).toISOString()) : today()}.csv`
}
