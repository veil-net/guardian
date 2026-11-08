import type { BrowserContext } from "@playwright/test"

import { BASE } from "./env"

/**
 * The suite's own pace against the API's throttle.
 *
 * The API allows 120 requests a minute from one address (`ThrottlerModule` in
 * `api/src/app.module.ts`), and the address is the operator's own: the BFF
 * passes on the one caddy saw. An operator has that minute to themselves. The
 * suite plays a dozen operators back to back from one address, and makes its
 * own reads of the routes besides, so without a pace it would measure its own
 * burst -- a spec after a busy one starting where the last left off -- rather
 * than anything an operator could do.
 *
 * So every request the suite sends through the BFF is noted here (one worker,
 * so one log: `workers: 1`), and before it opens another operator's console it
 * waits until the minute behind it leaves that console the room an operator on
 * an address of their own would have. Its own reads wait only short of the
 * limit. A console whose own polling trips the throttle still fails the run:
 * that is the 429 `fixtures.ts` watches for.
 */

const LIMIT = 120
const WINDOW_MS = 60_000

/** What a console just opened is left: its first page, its polls, the spec's own reads. */
export const CONSOLE_ROOM = 70
/** What a read of a route leaves, for the consoles still open and polling. */
export const CALL_ROOM = 20

const sent: number[] = []

function inWindow(now: number): number {
  while (sent.length && sent[0] <= now - WINDOW_MS) sent.shift()
  return sent.length
}

/** One request the suite sent, now. */
export function noted(): void {
  sent.push(Date.now())
}

/** Notes every request a context's pages send to the BFF's operator routes. */
export function track(context: BrowserContext): void {
  context.on("request", (r) => {
    if (r.url().startsWith(`${BASE}/api/guardian/`)) noted()
  })
}

/** Waits until the last minute's requests leave `room` of the limit. */
export async function room(room: number): Promise<void> {
  for (;;) {
    const now = Date.now()
    if (inWindow(now) <= LIMIT - room) return
    // Until the oldest one leaves the minute, then look again.
    await new Promise((resolve) => setTimeout(resolve, sent[0] + WINDOW_MS - now + 100))
  }
}
