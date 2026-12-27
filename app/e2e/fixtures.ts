import AxeBuilder from "@axe-core/playwright"
import { test as base, expect, type Locator, type Page } from "@playwright/test"

import { isMobile, sidebar } from "./shared"

export { isMobile, openPage, productPages, rail, sidebar, tabBar } from "./shared"

/**
 * `/guardian` as another deployment would answer it: the fixture's answer with
 * `change` laid over it, in the API's shape (`GuardianStatus`). Call it before
 * the first navigation.
 */
export async function guardianAs(page: Page, change: Record<string, unknown>) {
  await page.route("**/api/guardian/guardian", async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...((await response.json()) as object), ...change } })
  })
}

/**
 * The fixture console signed in as another tier: the session's role comes from
 * the `guardian_fixture_role` cookie, which only the fixture mode reads. Call it
 * before the first navigation. `external-auditor` is an outside auditor's
 * account (Eve Marsh, e.marsh), holding guardian-external-auditor alone, which
 * the fixtures' audit area answers as the API answers one.
 */
export async function asRole(
  page: Page,
  role: "user" | "auditor" | "manager" | "admin" | "external-auditor" | "scoped-manager"
) {
  const url = base.info().project.use.baseURL ?? "http://localhost:3210"
  await page.context().addCookies([{ name: "guardian_fixture_role", value: role, url }])
}

/**
 * The fixture console with specific guardian credential capabilities disabled.
 * Useful for verifying that all 6 sections stay visible while disabled ones
 * render the animated VeilnetMark card with zero raw capability bit names.
 */
export async function capabilitiesAs(
  page: Page,
  powers: Partial<{
    discovery: boolean
    defense: boolean
    protect: boolean
    data: boolean
    dataNode: boolean
    telemetry: boolean
    subnets: boolean
    block: boolean
    taint: boolean
    policy: boolean
  }>
) {
  await page.route("**/api/guardian/guardian", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { powers?: Record<string, boolean> }
    await route.fulfill({
      response,
      json: {
        ...body,
        powers: {
          telemetry: true,
          subnets: true,
          block: true,
          taint: true,
          policy: true,
          data: true,
          defense: true,
          discovery: true,
          protect: true,
          dataNode: true,
          ...body.powers,
          ...powers,
        },
      },
    })
  })
}

/**
 * The fixture console as a new account sees it at its first sign-in: no AI
 * agent yet, and "Connect your AI" not answered. The `guardian_fixture_fresh`
 * cookie, which only the fixture mode reads; call it before the first navigation.
 */
export async function freshAccount(page: Page) {
  const url = base.info().project.use.baseURL ?? "http://localhost:3210"
  await page.context().addCookies([{ name: "guardian_fixture_fresh", value: "1", url }])
}

/**
 * The fixture console as a brokered stack's: people sign in at the agency's
 * identity provider, which Keycloak brokers. The `guardian_fixture_brokered`
 * cookie, which only the fixture mode reads; call it before the first navigation.
 */
export async function brokered(page: Page) {
  const url = base.info().project.use.baseURL ?? "http://localhost:3210"
  await page.context().addCookies([{ name: "guardian_fixture_brokered", value: "1", url }])
}

/**
 * The console as a guardian with GUARDIAN_CONSOLE_CONTROL=off shows it. The
 * fixture deployment acts from the console, so `/guardian` is answered with
 * `control: "cli"`; call it before the first navigation.
 */
export const cliMode = (page: Page) => guardianAs(page, { control: "cli" })

/**
 * Holds the API's answers on `url` — to `method` alone, if given — until the
 * test lets them through: an answer that lands after the operator has moved on.
 */
export async function holdAnswers(page: Page, url: string, method?: string) {
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  await page.route(url, async (route) => {
    if (method && route.request().method() !== method) return route.fallback()
    await held
    await route.continue()
  })
  return release
}

/** The refusals a test provokes on purpose, by page. */
const provoked = new WeakMap<Page, number[]>()

/**
 * A refusal the test provokes on purpose — anchor turning down an order, say,
 * which only the machine can decide. The browser logs every failed request as
 * a console error, and this one is not a fault.
 */
export function expectRefusal(page: Page, status: number) {
  provoked.set(page, [...(provoked.get(page) ?? []), status])
}

/**
 * Every test fails on a console error or an uncaught exception — a hydration
 * mismatch, a missing key, a thrown handler — even if what it asserted passed.
 */
export const test = base.extend<{ expectAccessible: (scope?: string) => Promise<void> }>({
  page: async ({ page }, use) => {
    const errors: string[] = []
    page.on("console", (m) => {
      if (m.type() !== "error") return
      const refused = (provoked.get(page) ?? []).some((status) => m.text().includes(`status of ${status} `))
      if (!refused) errors.push(`console.error: ${m.text()}`)
    })
    page.on("pageerror", (e) => errors.push(`uncaught: ${e.message}`))
    await use(page)
    expect(errors, "console errors and uncaught exceptions").toEqual([])
  },

  /** WCAG 2.2 AA, as Section 508, the ISM and the UK public-sector regulations ask. */
  expectAccessible: async ({ page }, use) => {
    await use(async (scope?: string) => {
      await settle(page)
      const axe = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      if (scope) axe.include(scope)
      const { violations } = await axe.analyze()
      const found = violations.flatMap((v) =>
        v.nodes.map((n) => `${v.id} (${v.impact}): ${n.target.join(" ")} — ${n.failureSummary?.split("\n")[1]?.trim()}`)
      )
      expect(found, "accessibility violations").toEqual([])
    })
  },
})

export { expect }

/**
 * The page at rest: the pointer off every control and entry animations done,
 * so a check or a screenshot sees what a reader sees rather than a hover state
 * or a dialog half faded in.
 */
export async function settle(page: Page) {
  // The console's first read, if it is still in flight: its spinner animates
  // forever, so waiting on animations alone would not wait for it.
  await expect(page.getByRole("status").filter({ hasText: "Loading fleet data" })).toHaveCount(0)
  await page.mouse.move(0, 0)
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined))
    )
  )
}

/**
 * Opens the account menu: at the rail's foot on a wide screen, in the header
 * on a phone, where it also holds Stack & compliance and Settings.
 */
export async function accountMenu(page: Page): Promise<Locator> {
  const where = isMobile(page) ? page.locator("header") : sidebar(page)
  await where.getByRole("button", { name: /Rhea Okafor/ }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeVisible()
  return menu
}

/** A dialog or sheet by its accessible name. Toasts are dialogs too, so the name matters. */
export const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name })

/** No dialog or sheet is open, once exit animations have finished. */
export async function expectNoOverlay(page: Page) {
  await expect(page.locator("[data-slot=dialog-content], [data-slot=sheet-content]")).toHaveCount(0)
}

/** The toast region's latest message. */
export const toast = (page: Page, text: string | RegExp) => page.locator("[data-slot=toast]").filter({ hasText: text })

/** The node sheet: a dialog whose name is the node's. */
export const nodeSheet = (page: Page, name: string) => page.locator("[data-slot=sheet-content]").filter({
  has: page.getByRole("heading", { name, exact: true }),
})

/**
 * A facet's choice as the viewport offers it (Activity's, a table with facets
 * beside it): beside the table on a wide screen, in the Filters sheet on a
 * phone, which this opens. Its name is its words and its count.
 */
export async function facet(page: Page, label: string) {
  if (isMobile(page)) {
    if (!(await dialog(page, "Filters").isVisible())) await page.getByRole("button", { name: /^Filters/ }).click()
    await expect(dialog(page, "Filters")).toBeVisible()
  }
  return page.getByRole("checkbox", { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\d+$`) })
}

/**
 * Ticks or clears a facet's choice, then waits for the address to follow; a
 * phone's sheet then closes on the rows it leaves (`Show 4 entries`).
 */
export async function pickFacet(page: Page, label: string, on = true) {
  const box = await facet(page, label)
  await box.click()
  if (on) await expect(box).toBeChecked()
  else await expect(box).not.toBeChecked()
  if (isMobile(page)) {
    await dialog(page, "Filters").getByRole("button", { name: /^Show \d+ / }).click()
    await expect(dialog(page, "Filters")).toHaveCount(0)
  }
}

/** Rows of the first table on the page, header excluded. */
export const tableRows = (page: Page) => page.locator("table tbody tr")

export async function horizontalOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

/**
 * Tab lists that scroll up and down, by name. A row of tabs is one line high:
 * it may scroll sideways on a narrow screen, never vertically. What scrolls is
 * the list or a box around it no taller than the row, allowing for a sideways
 * scrollbar; a pane that holds more than the row is the page's, not the row's.
 */
export async function tabsThatScrollVertically(page: Page) {
  return page.evaluate(() => {
    const found: string[] = []
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const row = list.getBoundingClientRect().height
      for (let el: Element | null = list; el && el !== document.body; el = el.parentElement) {
        if (el.getBoundingClientRect().height > row + 20) break
        const { overflowY } = getComputedStyle(el)
        if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) {
          found.push(list.getAttribute("aria-label") ?? "a tab list with no name")
          break
        }
      }
    }
    return found
  })
}

/**
 * Text and icons on the accent — a teal fill, `bg-primary` and its kin — that
 * are not white, as "colour on fill: text". The browser computes the theme's
 * oklch colours as lab(), or oklch() in older builds.
 */
export async function notWhiteOnAccent(page: Page) {
  return page.evaluate(() => {
    const parse = (s: string) => {
      const m = s.match(/^(lab|oklch)\(([-\d.]+)%?\s+([-\d.e]+)\s+([-\d.e]+)(?:\s*\/\s*([\d.]+))?\)/)
      if (!m) return null
      const alpha = m[5] === undefined ? 1 : +m[5]
      if (m[1] === "oklch") return { L: +m[2] * 100, C: +m[3] * 250, H: +m[4], alpha }
      const H = (Math.atan2(+m[4], +m[3]) * 180) / Math.PI
      return { L: +m[2], C: Math.hypot(+m[3], +m[4]), H: H < 0 ? H + 360 : H, alpha }
    }
    const teal = (s: string) => {
      const c = parse(s)
      return !!c && c.C > 15 && c.H > 190 && c.H < 265 && c.alpha >= 0.5
    }
    const painted = (s: string) => s !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(s) && !/\/\s*0\)$/.test(s)
    const shown = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"
    const found: string[] = []
    for (const fill of document.querySelectorAll("body *")) {
      if (!teal(getComputedStyle(fill).backgroundColor) || !shown(fill)) continue
      for (const el of [fill, ...fill.querySelectorAll("*")]) {
        const text = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
        if ((!text && el.tagName.toLowerCase() !== "svg") || !shown(el)) continue
        // Only what sits on this fill, not on a surface of its own inside it.
        let p: Element | null = el
        while (p && p !== fill && !painted(getComputedStyle(p).backgroundColor)) p = p.parentElement
        if (p !== fill) continue
        const color = getComputedStyle(el).color
        const c = parse(color)
        if (!c || c.L < 95) found.push(`${color} on ${getComputedStyle(fill).backgroundColor}: ${el.textContent?.trim() || "icon"}`)
      }
    }
    return found
  })
}

/** How the console saved a file it made itself, by the blob link it clicked. */
export interface Save {
  href: string
  /** The link was in the document when clicked: Firefox follows no other. */
  attached: boolean
  /** Its address was let go in the click's own task, which can be before the browser has read it. */
  revokedInClick: boolean
}

/**
 * Records every file the console makes and saves through a blob link (a
 * manifest, a key, a table's export): call it before the first navigation and
 * read the record with `savesOf`. A click's task is over once a timer set
 * during it fires, so a revoke that comes before that is in the click's task.
 */
export async function watchSaves(page: Page) {
  await page.addInitScript(() => {
    const saves: Save[] = []
    ;(window as unknown as { __saves: Save[] }).__saves = saves
    let clicking: Save | null = null
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.href.startsWith("blob:")) {
        const save = { href: this.href, attached: this.isConnected, revokedInClick: false }
        saves.push(save)
        clicking = save
        setTimeout(() => {
          if (clicking === save) clicking = null
        }, 0)
      }
      return click.call(this)
    }
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = (url: string) => {
      if (clicking?.href === url) clicking.revokedInClick = true
      revoke(url)
    }
  })
}

/** The files saved since `watchSaves`, in order. */
export const savesOf = (page: Page) => page.evaluate(() => (window as unknown as { __saves: Save[] }).__saves)

/** Commissioning walked to its review: the realm as it opened, a name, and the rest as offered. */
export async function commissionToReview(form: Locator, name: string) {
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByLabel("Name", { exact: true }).fill(name)
  await form.getByRole("button", { name: "Next" }).click()
  await form.getByRole("button", { name: "Next" }).click()
  await expect(form.getByRole("button", { name: "Commission and sign" })).toBeVisible()
}

/**
 * A Discover page's scope sheet: on a phone, the button at the title's end
 * opens it (the realm, the policy, the window, the network); a wide screen
 * has the top bar's realm and the header's choices, so there is nothing to
 * open. `closeScope` closes it with Done.
 */
export async function openScope(page: Page) {
  if (!isMobile(page)) return
  await page.getByRole("button", { name: /^Scope: / }).click()
  await expect(dialog(page, "Scope")).toBeVisible()
}

export async function closeScope(page: Page) {
  if (!isMobile(page)) return
  await dialog(page, "Scope").getByRole("button", { name: "Done" }).click()
  await expect(dialog(page, "Scope")).toHaveCount(0)
}

/**
 * Chooses a Discover page's scope as the viewport offers it: a realm (by id),
 * a policy, a window or a network (by the words its choice shows).
 */
export async function discoverScope(page: Page, change: { realm?: string; policy?: string; window?: string; network?: string }) {
  await openScope(page)
  if (change.realm !== undefined) {
    if (isMobile(page)) {
      // The choice is the address's, which follows the click a moment later: a click, then the state.
      const radio = dialog(page, "Scope").locator(`input[type=radio][value="${change.realm}"]`)
      await radio.click()
      await expect(radio).toBeChecked()
    } else await page.getByRole("combobox", { name: "Realm" }).selectOption(change.realm)
  }
  if (change.policy) await page.getByRole("tablist", { name: "Policy" }).getByRole("tab", { name: change.policy }).click()
  if (change.window) await page.getByRole("tablist", { name: "Window" }).getByRole("tab", { name: change.window }).click()
  if (change.network) {
    if (isMobile(page)) await page.getByRole("tablist", { name: "Network" }).getByRole("tab", { name: change.network }).click()
    else await page.getByRole("combobox", { name: "Network" }).selectOption({ label: change.network })
  }
  await closeScope(page)
}

/**
 * Chooses the realm scope as the viewport offers it: the top bar's select on a
 * wide screen; on a phone, the button at the title's end ("Realm: All
 * realms"), opening the scope sheet, whose radio lands as it is chosen.
 */
export async function chooseRealm(page: Page, realm: string) {
  if (!isMobile(page)) return page.getByRole("combobox", { name: "Realm" }).selectOption(realm)
  await page.getByRole("button", { name: /^Realm: / }).click()
  const sheet = dialog(page, "Scope")
  // The choice is the address's, which follows the click a moment later: a click, then the state.
  const radio = sheet.locator(`input[type=radio][value="${realm}"]`)
  await radio.click()
  await expect(radio).toBeChecked()
  await sheet.getByRole("button", { name: "Done" }).click()
  await expect(sheet).toHaveCount(0)
}

/** The realm scope a Protect page reads, as the viewport shows it: the top bar's select, or the scope sheet's choice. */
export async function expectScope(page: Page, realm: string) {
  if (!isMobile(page)) return expect(page.getByRole("combobox", { name: "Realm" })).toHaveValue(realm)
  await page.getByRole("button", { name: /^Realm: / }).click()
  const sheet = dialog(page, "Scope")
  await expect(sheet.locator(`input[type=radio][value="${realm}"]`)).toBeChecked()
  await sheet.getByRole("button", { name: "Done" }).click()
  await expect(sheet).toHaveCount(0)
}

/** The realm a Discover page reads, as the viewport shows it: the top bar's select, or the scope sheet's choice. */
export async function expectRealm(page: Page, realm: string) {
  if (!isMobile(page)) return expect(page.getByRole("combobox", { name: "Realm" })).toHaveValue(realm)
  await openScope(page)
  await expect(dialog(page, "Scope").locator(`input[type=radio][value="${realm}"]`)).toBeChecked()
  await closeScope(page)
}
