import type { Page } from "@playwright/test"

import { BASE } from "./env"
import { CALL_ROOM, noted, room, routeOf } from "./pace"

/**
 * The operator routes as a signed-in page reaches them: through the BFF, with
 * its session cookie, and from its own origin on a write -- the check the BFF
 * makes before it forwards one.
 */
// The API's answers, read as each spec needs them; their shapes are the console's types' to hold.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  // page.request raises no request event on the page's context: noted here (pace.ts).
  const route = routeOf(method, `/api/guardian${path}`)
  await room(CALL_ROOM, route)
  noted(route)
  const response = await page.request.fetch(`/api/guardian${path}`, {
    method,
    data: body,
    headers: method === "GET" ? {} : { Origin: BASE },
    failOnStatusCode: false,
  })
  const text = await response.text()
  let parsed: unknown = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // Not JSON; the text stands.
  }
  return { status: response.status(), body: parsed }
}
