import type { BrowserContext } from "@playwright/test"

import { BASE } from "./env"

/**
 * The suite's own pace against the API's throttle.
 *
 * The API allows 120 requests a minute to one route from one address
 * (`ThrottlerModule` in `api/src/app.module.ts`; the throttler keys its count
 * on the controller, the handler and the address), and the address is the
 * operator's own: the BFF passes on the one caddy saw. An operator has that to
 * themselves. The suite plays a dozen operators from one address, each console
 * polling the same routes -- every realm's machines are one handler -- so
 * without a pace a console opened after a busy spec would find a route's
 * minute already spent by consoles that are closed, and the suite would
 * measure its own burst rather than anything an operator could do.
 *
 * So every request the suite sends through the BFF is noted against its route
 * (one worker, so one log: `workers: 1`), its ids folded out of the path as
 * the router folds them into one handler. Before it opens another operator's
 * console it waits until no route's last minute leaves that console less room
 * than an operator on an address of their own would have; a read of a route
 * waits only short of that route's limit. A console whose own polling trips
 * the throttle still fails the run: that is the 429 `fixtures.ts` watches for.
 */

const LIMIT = 120
const WINDOW_MS = 60_000

/** What a console just opened is left on every route: its first page and a minute of polls. */
export const CONSOLE_ROOM = 60
/** What a read of a route leaves on it, for the consoles still open and polling it. */
export const CALL_ROOM = 15

/**
 * A path segment that is an id rather than a route's own word: a UUID, a
 * realm id, a hex digest or AnchorID, a number. Slugs (an evidence item, a
 * test) stay apart, which undercounts only routes the suite reads a few times.
 */
const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|realm[a-z2-7]{20,}|[0-9a-f]{16,}|\d+)$/

/** A request's route as the API's router sees it: method, and path with its ids folded. */
export function routeOf(method: string, url: string): string {
  const path = new URL(url, BASE).pathname.replace(/^\/api\/guardian/, "")
  return `${method.toUpperCase()} ${path
    .split("/")
    .map((s) => (ID.test(s) ? ":id" : s))
    .join("/")}`
}

const sent = new Map<string, number[]>()

function inWindow(times: number[], now: number): number {
  while (times.length && times[0] <= now - WINDOW_MS) times.shift()
  return times.length
}

/** One request the suite sent to `route`, now. */
export function noted(route: string): void {
  const times = sent.get(route) ?? []
  times.push(Date.now())
  sent.set(route, times)
}

/** Notes every request a context's pages send to the BFF's operator routes. */
export function track(context: BrowserContext): void {
  context.on("request", (r) => {
    if (r.url().startsWith(`${BASE}/api/guardian/`)) noted(routeOf(r.method(), r.url()))
  })
}

/**
 * Waits until the last minute leaves `room` of the limit: on `route`, or on
 * every route when none is named (a console about to open reads many).
 */
export async function room(room: number, route?: string): Promise<void> {
  const allowed = LIMIT - room
  for (;;) {
    const now = Date.now()
    // For each route over what it may hold, how long until enough of its
    // oldest have left the minute; the longest of them is the wait.
    const waits = [...(route ? [sent.get(route) ?? []] : sent.values())]
      .map((times) => {
        const count = inWindow(times, now)
        return count > allowed ? times[count - allowed - 1] + WINDOW_MS - now + 100 : 0
      })
      .filter((ms) => ms > 0)
    if (!waits.length) return
    await new Promise((resolve) => setTimeout(resolve, Math.max(...waits, 100)))
  }
}
