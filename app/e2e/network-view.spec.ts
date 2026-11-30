import type { Locator, Page } from "@playwright/test"

import { asRole, commissionToReview, dialog, expect, isMobile, nodeSheet, productPages, test } from "./fixtures"

/**
 * Protect's network map in three dimensions: drawn only when something
 * changes, the flows for an auditor and up, the list beside it the way in by
 * keyboard, and the list alone without WebGL. What the scene drew is on the
 * map's card (`data-state`, `data-nodes`, `data-edges`, `data-flows`), since
 * the pixels of a software renderer differ from host to host.
 */
const map = (page: Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Network map" }) })
const picture = (page: Page) => map(page).getByRole("img", { name: /^The network in three dimensions/ })

/** The fixture fleet's lines without flows: the tree, 3 delegations, 18 members (the phone that is away among them), 4 relayed. */
const LINES = 26

/** Where the scene put a node, from its tooltip as the list's row lifts it, against the picture's corner. */
async function nodeAt(page: Page, row: Locator, id: string) {
  await row.focus()
  const tip = map(page).locator("[data-tip]")
  await expect(tip).toHaveAttribute("data-tip", id)
  const [t, c] = [await tip.boundingBox(), await picture(page).boundingBox()]
  await row.blur()
  await expect(tip).toHaveCount(0)
  return { x: t!.x - c!.x, y: t!.y - c!.y }
}

/** How far apart two realms' labels sit: it grows as the view zooms in. */
async function spread(page: Page) {
  const [a, b] = [await map(page).locator('[data-at="hub:office"]').boundingBox(), await map(page).locator('[data-at="hub:field"]').boundingBox()]
  return Math.hypot(a!.x - b!.x, a!.y - b!.y)
}

test("the realms, every node in service and the lines between them, with the last hour's flows", async ({ page }) => {
  await page.goto("/protect")
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  // rugged-05 is revoked: not drawn, and counted on its realm's label.
  await expect(card).toHaveAttribute("data-nodes", "18")
  await expect(card.locator('[data-at="hub:field"]')).toHaveText("field · 1 revoked")
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  const flows = Number(await card.getAttribute("data-flows"))
  await expect(card).toHaveAttribute("data-edges", String(LINES + flows))
  await expect(picture(page)).toHaveAccessibleName(
    `The network in three dimensions: the guardian realm with 3 genesis nodes, and 3 sub-realms with 15 members, and the last hour's flows between ${flows} pairs of nodes. The list beside it names every node.`
  )
  await expect(card.getByRole("list", { name: "Map legend" })).toContainText("Observed flow, thicker for more bytes")
  await expect(card.getByRole("group", { name: "View" }).getByRole("button")).toHaveCount(5)
})

test("a user sees the realms and nodes, and no flows are asked for", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect")
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await expect(card).toHaveAttribute("data-flows", "0")
  await expect(card).toHaveAttribute("data-edges", String(LINES))
  await expect(card).toContainText("Realms and their active nodes")
  await expect(card.getByRole("list", { name: "Map legend" })).not.toContainText("Observed flow")
  expect(asked.filter((p) => p.endsWith("/flows")), "flows a user may not read").toEqual([])
})

test("a row lifts its node, the node under the pointer says what it is, and it opens", async ({ page }) => {
  await page.goto("/protect")
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  const row = map(page).getByRole("list", { name: "Nodes in field" }).getByRole("button", { name: /^Open uplink-1/ })
  const at = await nodeAt(page, row, "n-uplink-1")
  await picture(page).scrollIntoViewIfNeeded()
  const box = (await picture(page).boundingBox())!
  const point = { x: box.x + at.x, y: box.y + at.y }
  if (isMobile(page)) {
    await page.touchscreen.tap(point.x, point.y)
  } else {
    await page.mouse.move(point.x, point.y)
    const tip = map(page).locator("[data-tip]")
    await expect(tip).toHaveAttribute("data-tip", "n-uplink-1")
    await expect(tip).toContainText("uplink-1 · field")
    await expect(tip).toContainText("Connected")
    await page.mouse.click(point.x, point.y)
  }
  await expect(nodeSheet(page, "uplink-1")).toBeVisible()
})

test("Ctrl and the wheel zoom the view, the wheel alone scrolls the page, and the buttons step it", async ({ page }) => {
  test.skip(isMobile(page), "a phone has no wheel: two fingers turn and pinch")
  await page.goto("/protect")
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const start = await spread(page)
  const box = (await picture(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)

  await page.mouse.wheel(0, 200)
  await expect.poll(async () => (await picture(page).boundingBox())!.y, "the page scrolled").toBeLessThan(box.y)
  expect(await spread(page)).toBeCloseTo(start, 0)

  const scrolled = (await picture(page).boundingBox())!.y
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -200)
  await page.keyboard.up("Control")
  await expect.poll(() => spread(page), "zoomed in").toBeGreaterThan(start * 1.05)
  expect((await picture(page).boundingBox())!.y).toBeCloseTo(scrolled, 0)

  const view = map(page).getByRole("group", { name: "View" })
  await view.getByRole("button", { name: "Reset view" }).click()
  await expect.poll(() => spread(page)).toBeCloseTo(start, 0)
  await view.getByRole("button", { name: "Zoom out" }).click()
  await expect.poll(() => spread(page)).toBeLessThan(start * 0.95)
  await view.getByRole("button", { name: "Reset view" }).click()
  const office = async () => (await map(page).locator('[data-at="hub:office"]').boundingBox())!.x
  const before = await office()
  await view.getByRole("button", { name: "Rotate left" }).click()
  await expect.poll(office, "turned").not.toBeCloseTo(before, 0)
})

test("a pinch zooms by as much as it moved, not a step an event", async ({ page }) => {
  test.skip(isMobile(page), "a phone pinches with two fingers")
  await page.goto("/protect")
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const start = await spread(page)

  // A trackpad's pinch: a run of small wheel events, Ctrl set by the browser.
  await picture(page).evaluate((canvas) => {
    for (let i = 0; i < 20; i++) {
      canvas.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -2, bubbles: true, cancelable: true }))
    }
  })
  await expect.poll(() => spread(page), "zoomed in").toBeGreaterThan(start * 1.02)
  expect(await spread(page), "not to the limit").toBeLessThan(start * 1.5)
})

test("a context the browser takes away leaves the list, with no warning or error from three", async ({ page }) => {
  // Errors fail every test (fixtures.ts); three's warnings fail this one.
  const warned: string[] = []
  page.on("console", (m) => {
    if (m.type() === "warning" && m.text().startsWith("THREE.")) warned.push(m.text())
  })
  await page.goto("/protect")
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")

  await picture(page).evaluate((canvas) => {
    const gl = (canvas as HTMLCanvasElement).getContext("webgl2")
    gl?.getExtension("WEBGL_lose_context")?.loseContext()
  })

  await expect(card).toHaveAttribute("data-state", "fallback")
  await expect(picture(page)).toHaveCount(0)
  await expect(card.getByRole("group", { name: "View" })).toHaveCount(0)
  await expect(card.getByRole("list", { name: "Nodes in field" }).getByRole("button")).toHaveCount(6)
  // Leaving tears the scene down, which must not ask a lost context to be lost.
  await page.goto("/discover")
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  expect(warned).toEqual([])
})

test("nothing is drawn while nothing changes", async ({ page }) => {
  // Every frame the scene draws clears its canvas first.
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: number }
    w.__frames = 0
    const clear = WebGL2RenderingContext.prototype.clear
    WebGL2RenderingContext.prototype.clear = function (mask) {
      w.__frames++
      return clear.call(this, mask)
    }
  })
  await page.goto("/protect")
  // Drawn, flows and all: the last read in.
  await expect(map(page)).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  const frames = () => page.evaluate(() => (window as unknown as { __frames: number }).__frames)
  await page.waitForTimeout(300)
  const rest = await frames()
  expect(rest).toBeGreaterThan(0)
  await page.waitForTimeout(1000)
  expect(await frames(), "frames at rest").toBe(rest)
  // A row lifting its node is a change, and draws once more.
  await map(page).getByRole("button", { name: /^Open gateway-1/ }).focus()
  await expect.poll(frames).toBeGreaterThan(rest)
  const lifted = await frames()
  await page.waitForTimeout(1000)
  expect(await frames(), "frames at rest").toBe(lifted)
})

test("commissioning a node moves no other, nor the camera", async ({ page }) => {
  await page.goto("/protect")
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  const row = () => map(page).getByRole("list", { name: "Nodes in office" }).getByRole("button", { name: /^Open gateway-1/ })
  const before = await nodeAt(page, row(), "n-gateway-1")

  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await commissionToReview(form, "gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await dialog(page, "gateway-3 commissioned").getByRole("button", { name: "Done" }).click()

  await expect(map(page)).toHaveAttribute("data-nodes", "19")
  const after = await nodeAt(page, row(), "n-gateway-1")
  expect(after.x).toBeCloseTo(before.x, 0)
  expect(after.y).toBeCloseTo(before.y, 0)
})

test("without WebGL the map is the list alone, and nothing is said in the console", async ({ page }) => {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith("webgl") ? null : (get as (...a: unknown[]) => unknown).call(this, kind, ...rest)
    } as typeof get
  })
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await page.goto("/protect")
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "fallback")
  await expect(picture(page)).toHaveCount(0)
  await expect(card.getByRole("group", { name: "View" })).toHaveCount(0)
  await expect(card.getByRole("list", { name: "Nodes in field" }).getByRole("button")).toHaveCount(6)
  // The muted mark is a node that says nothing, and the fleet has a phone that is away: the key names both.
  await expect(card.getByRole("list", { name: "Map legend" })).toContainText("Not reporting or away")
  await expect(card.getByRole("list", { name: "Map legend" })).not.toContainText("Realm")
  expect(asked.filter((p) => p.endsWith("/flows")), "flows nothing draws").toEqual([])
})

test("leaving the overview and coming back draws again each time, and lets each context go", async ({ page }) => {
  // Every WebGL2 context the page makes, the probe's included.
  await page.addInitScript(() => {
    const made: WebGL2RenderingContext[] = []
    ;(window as unknown as { __contexts: WebGL2RenderingContext[] }).__contexts = made
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      const ctx = (get as (...a: unknown[]) => unknown).call(this, kind, ...rest)
      if (kind === "webgl2" && ctx && !made.includes(ctx as WebGL2RenderingContext)) made.push(ctx as WebGL2RenderingContext)
      return ctx
    } as typeof get
  })
  const live = () =>
    page.evaluate(() => (window as unknown as { __contexts: WebGL2RenderingContext[] }).__contexts.filter((c) => !c.isContextLost()).length)
  await page.goto("/protect")
  for (let i = 0; i < 5; i++) {
    await expect(map(page)).toHaveAttribute("data-state", "ready")
    // The probe's is gone, and only the one drawing now is held.
    expect(await live()).toBe(1)
    await productPages(page, "Protect").getByRole("link", { name: /^Nodes/ }).click()
    await expect(page).toHaveURL(/\/protect\/nodes$/)
    await expect.poll(live, "released on leaving").toBe(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/protect$/)
  }
  await expect(map(page)).toHaveAttribute("data-state", "ready")
})
