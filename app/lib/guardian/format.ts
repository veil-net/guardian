/**
 * Dates, durations and identifiers, formatted the way the console shows them.
 *
 * Everything is UTC and computed by hand rather than through `Intl`, so the
 * server render and the browser agree to the character.
 */

/** The fixed "now" the fixture data is written against. */
export const FIXTURE_NOW = Date.UTC(2026, 8, 23, 5, 48)
export const DAY = 864e5

/**
 * The instant every relative date is measured from: the fixtures' fixed one,
 * or the real clock when `null` — live data is only ever rendered in the browser.
 */
let fixed: number | null = FIXTURE_NOW
export const setNow = (t: number | null) => {
  fixed = t
}
export const getNow = () => fixed ?? Date.now()

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export const ms = (iso: string) => new Date(iso).getTime()

/** Whole days from now until `iso`; negative once it has passed. */
export const daysLeft = (iso: string) => Math.floor((ms(iso) - getNow()) / DAY)

export const p2 = (n: number) => String(n).padStart(2, "0")

/** `19 Oct 2026` */
export function fdate(iso: string) {
  const x = new Date(iso)
  return `${x.getUTCDate()} ${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}`
}

/** `19 Oct`, where the year goes without saying */
export function fday(iso: string) {
  const x = new Date(iso)
  return `${x.getUTCDate()} ${MON[x.getUTCMonth()]}`
}

/** `22 Sep 23:10` */
export function ftime(iso: string) {
  const x = new Date(iso)
  return `${x.getUTCDate()} ${MON[x.getUTCMonth()]} ${p2(x.getUTCHours())}:${p2(x.getUTCMinutes())}`
}

/** `8h ago`, `26d ago`, `never` */
export function ago(iso: string | null) {
  if (!iso) return "never"
  const s = Math.round((getNow() - ms(iso)) / 1000)
  if (s < 60) return `${Math.max(0, s)}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

/** `in 45s`, `in 12m`, `in 3h`, `in 2d`: `ago` for an instant still to come; `now` once it has come. */
export function until(iso: string) {
  const s = Math.round((ms(iso) - getNow()) / 1000)
  if (s <= 0) return "now"
  if (s < 60) return `in ${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `in ${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `in ${h}h`
  return `in ${Math.round(h / 24)}d`
}

/** How long something has been up, in its two largest units: `3d 4h`, `4h 12m`, `12m`, `45s`. */
export function uptime(seconds: number) {
  const d = Math.floor(seconds / 86_400)
  const h = Math.floor((seconds % 86_400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m`
  return `${Math.max(0, Math.floor(seconds))}s`
}

/** `anchor1qpzry9x…k4zw2` */
export const short = (id: string) => `${id.slice(0, 11)}…${id.slice(-5)}`

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"

/** A deterministic bech32-looking string, for fixture identifiers. */
export function h32(str: string, n: number) {
  let x = 2166136261
  let out = ""
  for (let i = 0; i < n; i++) {
    const s = `${str}:${i}`
    for (let j = 0; j < s.length; j++) {
      x ^= s.charCodeAt(j)
      x = Math.imul(x, 16777619) >>> 0
    }
    out += ALPHABET[x % 32]
  }
  return out
}

/** A deterministic integer in `[lo, hi]` for `seed`. */
export function seeded(seed: string, lo: number, hi: number) {
  let x = 0
  for (const c of h32(seed, 4)) x = x * 32 + ALPHABET.indexOf(c)
  return lo + (x % (hi - lo + 1))
}

/** A tier as the console names it: a credential may name none. */
export const tierLabel = (tier: string | null) => tier ?? "no tier"

/** Clamp a ratio to a bar width in percent, never quite empty. */
export const barPct = (value: number, of: number, floor = 0) =>
  of > 0 ? Math.max(floor, Math.min(100, (value / of) * 100)) : floor

/** A share as a whole percentage: 0 of nothing. */
export const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

/** Names in running text: "a, b and c". */
export const listWords = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`)

/** A count with its noun: "1 node", "3 nodes", or the plural given ("2 people"). */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * A dynamic route's segment as an id: Next hands it over percent-encoded, and
 * a malformed one is left as it came, to show as not found.
 */
export function decodeSegment(s: string) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
