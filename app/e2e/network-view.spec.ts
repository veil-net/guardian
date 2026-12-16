import type { Locator, Page } from "@playwright/test"

import { asRole, commissionToReview, dialog, expect, expectRefusal, isMobile, nodeSheet, productPages, test } from "./fixtures"

/**
 * Protect's network map on its grid floor: always moving while it can be
 * seen, the flows for an auditor and up, the list behind List view the way in
 * by keyboard, and the list alone without WebGL. What the scene drew and where
 * its camera is are on the map's card (`data-state`, `data-nodes`,
 * `data-flows`, `data-online`, `data-camera`, `data-flight`, `data-floor`,
 * `data-motion`, `data-focus`, `data-lit`, `data-selected`) and on the labels
 * it lays over the canvas, since the pixels of a software renderer differ
 * from host to host.
 */
const map = (page: Page) =>
  page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Network map" }) })
const picture = (page: Page) => map(page).getByRole("img", { name: /^The network in three dimensions/ })

/**
 * Protect's overview, once the agent's section above the map has read what
 * it shows (an admin's or a manager's), scrolled so the map starts just
 * under the pinned headers, as it does on a page without that section: from
 * then on it stays where it is, so a point measured on it is still the map's,
 * and nothing pinned lies over the picture.
 */
async function overview(page: Page) {
  await page.goto("/protect")
  await expect(map(page)).toBeVisible()
  const agent = page.getByRole("region", { name: "Agent", exact: true })
  await expect(agent.getByRole("status")).toHaveCount(0)
  // A phone's map is short enough that scrolling it into view shows it whole.
  if (isMobile(page) || (await agent.count()) === 0) return
  await map(page).evaluate((el) => {
    // The console's header (3.5rem), then the page's pinned header, which says its height.
    const pinned = 56 + (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--page-header")) || 0)
    window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top - pinned - 16, behavior: "instant" })
  })
}

/**
 * Where the scene put a node, from its tooltip as the list's row lifts it, against the picture's corner.
 * The pointer goes off the map first: a row the page's scroll slides under it lifts its own node.
 */
async function nodeAt(page: Page, row: Locator, id: string) {
  await page.mouse.move(0, 0)
  await row.focus()
  const tip = map(page).locator("[data-tip]")
  await expect(tip).toHaveAttribute("data-tip", id)
  const [t, c] = [await tip.boundingBox(), await picture(page).boundingBox()]
  await row.blur()
  await expect(tip).toHaveCount(0)
  return { x: t!.x - c!.x, y: t!.y - c!.y }
}

/** How far apart two realms' zones sit: it grows as the view zooms in. */
async function spread(page: Page) {
  const [a, b] = [await map(page).locator('[data-zone="office"]').boundingBox(), await map(page).locator('[data-zone="field"]').boundingBox()]
  return Math.hypot(a!.x - b!.x, a!.y - b!.y)
}

test("the realms, every node in service and the lines between them, with the last hour's flows", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  // rugged-05 is revoked: not drawn.
  await expect(card).toHaveAttribute("data-nodes", "17")
  await expect(card.locator("[data-node]")).toHaveCount(17)
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  const flows = Number(await card.getAttribute("data-flows"))
  await expect(picture(page)).toHaveAccessibleName(
    `The network in three dimensions: the guardian realm with 3 genesis nodes, and 3 sub-realms with 14 members, and the last hour's flows between ${flows} pairs of nodes. List view names every node.`
  )
  await expect(card.getByRole("group", { name: "View" }).getByRole("button")).toHaveCount(3)
})

test("each realm is a zone in its own colour, and a delegation that needs attention says so on its line", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  // A phone opens flown in to one realm; the whole network shows every delegation.
  if (isMobile(page)) await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  const zones = card.locator("[data-zone]")
  await expect(zones).toHaveCount(4)
  const hues = await zones.evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.hue)))
  expect(new Set(hues).size, "a colour each").toBe(4)
  for (const h of hues) expect((h >= 330 || h < 55) || (h >= 190 && h < 240), `${h} reads as no state`).toBe(false)
  const lab = card.locator('[data-wire="lab"]')
  await expect(lab).toHaveText("delegation 7 d · 1 Oct")
  await expect(lab).toHaveAttribute("data-tone", /^(warn|bad)$/)
  await expect(card.locator('[data-wire="office"]')).toHaveText(/^delegation \d+ d$/)
})

/**
 * Where each node's block stands on the screen, by id: read in one call, since
 * a software renderer drawing every frame slows each call to the page.
 */
async function blocks(page: Page) {
  const at = await map(page)
    .locator("[data-node]")
    .evaluateAll((els) => els.map((el) => [el.getAttribute("data-node")!, el.getBoundingClientRect()] as const).map(([id, r]) => [id, { x: r.x, y: r.y }] as const))
  return new Map(at)
}

/** A point just inside a realm's zone, by its name along its front edge. */
async function inZone(page: Page, name: string) {
  const b = (await map(page).locator(`[data-zone="${name}"]`).boundingBox())!
  return { x: b.x + 24, y: b.y - 4 }
}

test("a click on a realm's zone flies the camera in to it, the minimap marks it, and Esc flies back out", async ({ page }) => {
  test.skip(isMobile(page), "a phone opens flown in, with chips to fly between realms")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await expect(card).toHaveAttribute("data-camera", "all")
  await picture(page).scrollIntoViewIfNeeded()
  const p = await inZone(page, "field")
  await page.mouse.click(p.x, p.y)
  await expect(card).toHaveAttribute("data-camera", "field")
  await expect(card.locator('[data-mini="field"]')).toHaveAttribute("data-current", "true")
  await page.keyboard.press("Escape")
  await expect(card).toHaveAttribute("data-camera", "all")
  // The minimap flies there too.
  const mini = (await card.locator('[data-mini="lab"]').boundingBox())!
  await page.mouse.click(mini.x + mini.width / 2, mini.y + mini.height / 2)
  await expect(card).toHaveAttribute("data-camera", "lab")
  await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect(card).toHaveAttribute("data-camera", "all")
})

test("a drag pans the view: every block moves by the same offset, and the floor follows the camera", async ({ page }) => {
  test.skip(isMobile(page), "a phone pans with two fingers")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const before = await blocks(page)
  const floor = await card.getAttribute("data-floor")
  const box = (await picture(page).boundingBox())!
  await page.mouse.move(box.x + 40, box.y + box.height - 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 240, box.y + box.height - 140, { steps: 8 })
  await page.mouse.up()
  const after = await blocks(page)
  for (const [id, b] of before) {
    expect(after.get(id)!.x - b.x, id).toBeCloseTo(200, -1)
    expect(after.get(id)!.y - b.y, id).toBeCloseTo(-100, -1)
  }
  await expect(card).not.toHaveAttribute("data-floor", floor!)
  await expect(card).toHaveAttribute("data-camera", "all")
})

test("the wheel zooms, a pinch by as much as it moved, and W A S D and the arrows pan", async ({ page }) => {
  test.skip(isMobile(page), "a phone has no wheel or keys: two fingers pan and pinch")
  await overview(page)
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const start = await spread(page)
  const box = (await picture(page).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.wheel(0, -200)
  await expect.poll(() => spread(page), "zoomed in").toBeGreaterThan(start * 1.1)
  expect((await picture(page).boundingBox())!.y, "the page did not scroll").toBeCloseTo(box.y, 0)

  await map(page).getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect.poll(() => spread(page)).toBeCloseTo(start, 0)
  // A trackpad's pinch: a run of small wheel events, Ctrl set by the browser.
  await picture(page).evaluate((canvas) => {
    for (let i = 0; i < 20; i++) canvas.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -2, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => spread(page), "zoomed in").toBeGreaterThan(start * 1.02)
  expect(await spread(page), "not to the limit").toBeLessThan(start * 1.5)

  const before = (await blocks(page)).get("n-genesis-1")!
  await picture(page).focus()
  await page.keyboard.press("d")
  await page.keyboard.press("ArrowDown")
  await expect.poll(async () => (await blocks(page)).get("n-genesis-1")!.x, "moved left").toBeLessThan(before.x - 10)
  expect((await blocks(page)).get("n-genesis-1")!.y, "and up").toBeLessThan(before.y - 10)
})

test("each node's block shows its light, and each genesis node is a lit beacon", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  const node = (name: string) => card.locator(`[data-node="n-${name}"]`)
  await expect(node("gateway-1")).toHaveAttribute("data-light", "online")
  await expect(node("rugged-03")).toHaveAttribute("data-light", "expiring")
  await expect(node("rugged-04")).toHaveAttribute("data-light", "expired")
  // Not reporting and within 3 days of expiring: unlit, since it cannot renew, and its tag says both, then its open
  // finding (the fixtures' seed 13, low): the light's words first.
  await expect(node("ws-ops-03")).toHaveAttribute("data-light", "silent")
  await expect(card.locator('[data-tag="n-ws-ops-03"]')).toHaveText(/^silent · \d d left · low finding$/)
  await expect(card.locator("[data-beacon]")).toHaveCount(3)
  for (const g of ["genesis-1", "genesis-2", "genesis-3"]) await expect(node(g)).toHaveAttribute("data-beacon", "lit")
  // Relayed is said in words, not drawn.
  await map(page).getByRole("button", { name: "List view" }).click()
  await map(page).getByRole("button", { name: /^Open rugged-02/ }).focus()
  await expect(card.locator("[data-tip]")).toContainText("relayed")
})

test("a genesis node not reporting is unlit, and its beacon goes dark", async ({ page }) => {
  await page.route("**/api/guardian/realms/g/telemetry", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { nodes: { node: { name: string }; telemetry: { reporting: boolean } }[] }
    for (const x of body.nodes) if (x.node.name === "genesis-1") x.telemetry.reporting = false
    await route.fulfill({ response, json: body })
  })
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await expect(card.locator('[data-node="n-genesis-1"]')).toHaveAttribute("data-light", "silent")
  await expect(card.locator('[data-node="n-genesis-1"]')).toHaveAttribute("data-beacon", "dark")
  await expect(card.locator('[data-beacon="lit"]')).toHaveCount(2)
})

test("every node reporting pulses from its base, and one not reporting stays still", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  // 17 in service, ws-ops-03 and rugged-04 not reporting.
  await expect(card).toHaveAttribute("data-online", "15")
  await expect(card.locator('[data-node="n-ws-ops-03"]')).toHaveAttribute("data-pulse", "still")
  await expect(card.locator('[data-node="n-rugged-03"]')).toHaveAttribute("data-pulse", "on")
})

test("hovering a block lifts it, says what it is and lights its flows", async ({ page }) => {
  test.skip(isMobile(page), "a phone has no pointer to hover with: a tap selects")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  await picture(page).scrollIntoViewIfNeeded()
  const top = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
  await page.mouse.move(top.x, top.y + 8)
  await expect(card).toHaveAttribute("data-focus", "n-ws-ops-01")
  const tip = card.locator("[data-tip]")
  await expect(tip).toHaveAttribute("data-tip", "n-ws-ops-01")
  await expect(tip).toContainText("ws-ops-01 · office")
  await expect(card).toHaveAttribute("data-lit", /^[1-9]\d*$/)
  await page.mouse.move(5, 5)
  await expect(card).not.toHaveAttribute("data-focus", /./)
})

test("a node with an open finding says it in the inspector, its level and its title", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  await overview(page)
  const card = map(page)
  await picture(page).scrollIntoViewIfNeeded()
  const b = (await card.locator('[data-node="n-ws-ops-02"]').boundingBox())!
  await page.mouse.click(b.x, b.y + 8)
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-02")
  await expect(card.getByRole("region", { name: "ws-ops-02" })).toContainText(
    /Finding\s*Critical · Port scan of the office subnet from ws-ops-02/
  )
})

test("a click on a block selects its node, and the inspector says its path and peers and opens it", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  await picture(page).scrollIntoViewIfNeeded()
  const b = (await card.locator('[data-node="n-rugged-02"]').boundingBox())!
  await page.mouse.click(b.x, b.y + 8)
  await expect(card).toHaveAttribute("data-selected", "n-rugged-02")
  await expect(card).toHaveAttribute("data-camera", "field")
  const inspector = card.getByRole("region", { name: "rugged-02" })
  await expect(inspector).toContainText("Relayed through the genesis nodes")
  await expect(inspector).toContainText(/Credential\s*18 d left/)
  await expect(inspector.getByRole("listitem")).toHaveCount(3)

  // Closed, the realm's card is back in the corner, and a row of it selects too.
  await inspector.getByRole("button", { name: "Close" }).click()
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await card.locator('[data-realm-card="field"]').getByRole("listitem").filter({ hasText: "uplink-1" }).click()
  await expect(card).toHaveAttribute("data-selected", "n-uplink-1")
  await card.getByRole("region", { name: "uplink-1" }).getByRole("button", { name: "Open node" }).click()
  await expect(nodeSheet(page, "uplink-1")).toBeVisible()
})

test("Realms folds every realm into one tower, a card's + shows its nodes again, and a tower says what needs someone", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  await card.getByRole("tab", { name: "Realms" }).click()
  await expect(card.locator("[data-tower]")).toHaveCount(4)
  await expect(card.locator("[data-node]")).toHaveCount(0)
  await expect(card).toHaveAttribute("data-flows", "0")
  await expect(card.locator('[data-tower="office"]')).toHaveAttribute("data-storeys", "6")
  await expect(card.locator('[data-tag="realm:office"]')).toContainText("silent")
  // Folded, a realm's card still counts and lists its nodes, and the picture still names them.
  if (!isMobile(page)) await expect(card.locator('[data-realm-card="guardian"]')).toContainText(/\d+ relay circuits/)
  await expect(picture(page)).toHaveAccessibleName(/^The network in three dimensions: the guardian realm with 3 genesis nodes, and 3 sub-realms with 14 members/)
  if (!isMobile(page)) {
    // A phone has no room for the cards beside the zones: its realm's card is in the corner (the phone's own test).
    await card.locator('[data-realm-card="field"]').getByRole("button", { name: "Show field's nodes" }).click()
    await expect(card.locator("[data-tower]")).toHaveCount(3)
    await expect(card.locator("[data-node]")).toHaveCount(5)
    await card.locator('[data-realm-card="field"]').getByRole("button", { name: "Hide field's nodes" }).click()
    await expect(card.locator("[data-tower]")).toHaveCount(4)
  }
  await card.getByRole("tab", { name: "Nodes" }).click()
  await expect(card.locator("[data-tower]")).toHaveCount(0)
  await expect(card.locator("[data-node]")).toHaveCount(17)
})

test("the map leads the secure network: above its figures, the content's full width, with no legend", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  const [m, tiles, care] = [
    (await card.boundingBox())!,
    (await page.getByRole("region", { name: "Fleet at a glance" }).boundingBox())!,
    (await page.getByRole("region", { name: "Nodes needing attention" }).boundingBox())!,
  ]
  expect(m.y, "above the figures").toBeLessThan(tiles.y)
  expect(m.y, "above the attention table").toBeLessThan(care.y)
  expect(m.width).toBeCloseTo(tiles.width, 0)
  if (!isMobile(page)) expect((await picture(page).boundingBox())!.height, "about 720 px").toBeGreaterThanOrEqual(640)
  await expect(card.getByRole("list", { name: "Map legend" })).toHaveCount(0)
  // The list is the keyboard's way to every node, behind List view.
  await expect(card.getByRole("list", { name: "Nodes in field" })).toBeHidden()
  await card.getByRole("button", { name: "List view" }).click()
  await expect(card.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "true")
  await expect(card.getByRole("list", { name: "Nodes in field" }).getByRole("button")).toHaveCount(5)
  await expect(card).toContainText("Reached: 3 public address")
})

test("on a phone the map opens flown in to the realm that needs someone, chips fly between realms, and a tap inspects", async ({ page }) => {
  test.skip(!isMobile(page), "a phone's map")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await expect(card).toHaveAttribute("data-camera", "field")
  const chips = card.getByRole("group", { name: "Realms" })
  await expect(chips.getByRole("button")).toHaveCount(4)
  await expect(chips.getByRole("button", { name: "field" })).toHaveAttribute("aria-pressed", "true")
  // Its nodes in a panel at the map's foot, with no card beside a zone.
  const roster = card.locator('[data-realm-card="field"]')
  await expect(roster.getByRole("listitem")).toHaveCount(5)
  await expect(card.locator("[data-label^='card:']")).toHaveCount(0)

  await chips.getByRole("button", { name: "lab" }).click()
  await expect(card).toHaveAttribute("data-camera", "lab")
  await expect(card.locator('[data-realm-card="lab"]').getByRole("listitem")).toHaveCount(3)
  await chips.getByRole("button", { name: "field" }).click()
  await expect(card).toHaveAttribute("data-camera", "field")

  await picture(page).scrollIntoViewIfNeeded()
  await expect(card).toHaveAttribute("data-flight", "still")
  const b = (await card.locator('[data-node="n-uplink-1"]').boundingBox())!
  await page.touchscreen.tap(b.x, b.y + 8)
  await expect(card).toHaveAttribute("data-selected", "n-uplink-1")
  const inspector = card.getByRole("region", { name: "uplink-1" })
  await expect(inspector).toBeVisible()
  // At the map's foot, not beside the block.
  await expect(card.locator("[data-foot]").getByRole("region", { name: "uplink-1" })).toBeVisible()
  await expect(card.locator('[data-kind="panel"]')).toHaveCount(0)
  await inspector.getByRole("button", { name: "Close" }).click()
  // A row taps to its inspector too, and the realm folds from its panel.
  await roster.getByRole("listitem").filter({ hasText: "rugged-02" }).click()
  await expect(card).toHaveAttribute("data-selected", "n-rugged-02")
  await card.getByRole("region", { name: "rugged-02" }).getByRole("button", { name: "Close" }).click()
  await roster.getByRole("button", { name: "Hide field's nodes" }).click()
  await expect(card.locator('[data-tower="field"]')).toHaveCount(1)
})

/** Everything laid over the canvas. */
const OVER = "[data-bare] *:not(canvas):not(:has(canvas)) { opacity: 0 !important; transition: none !important }"

/**
 * What the map showed at each point of the page, with what `hide` names
 * hidden. The picture is read in a blank page of its own, which no policy of
 * the console's governs. Pixels are compared within one run, never with a
 * host's numbers, since software renderers differ.
 */
async function drawn(page: Page, points: { x: number; y: number }[], hide = OVER, settle = rest) {
  const card = map(page)
  await card.evaluate((el) => el.setAttribute("data-bare", ""))
  const style = await page.addStyleTag({ content: hide })
  await settle(page)
  const shot = await page.screenshot({ scale: "css" })
  await style.evaluate((el) => (el as HTMLElement).remove())
  await card.evaluate((el) => el.removeAttribute("data-bare"))
  const blank = await page.context().newPage()
  try {
    return await blank.evaluate(
      async ({ png, points }) => {
        const img = new Image()
        img.src = `data:image/png;base64,${png}`
        await img.decode()
        const c = new OffscreenCanvas(img.width, img.height).getContext("2d")!
        c.drawImage(img, 0, 0)
        const px = c.getImageData(0, 0, img.width, img.height).data
        return points.map(({ x, y }) => {
          const i = (Math.round(y) * img.width + Math.round(x)) * 4
          return [px[i], px[i + 1], px[i + 2]] as [number, number, number]
        })
      },
      { png: shot.toString("base64"), points }
    )
  } finally {
    await blank.close()
  }
}
/** Two frames drawn, so what was just hidden is hidden in the picture. */
const rest = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const luma = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/**
 * A delegation's light trail comes round once in this long, in ms: its dash
 * pattern is 4 cells, run at 2.2 cells a second, and a point under its line is
 * lit, by its streak with the head at its front, for 1.2 cells of the 4, under
 * a third of the round (`lightTrail` and its wires in network-scene.tsx).
 */
const TRAIL_ROUND = (4 / 2.2) * 1000

/** A few frames on the held clock before each picture: 48 ms moves a trail a tenth of a cell. */
const SETTLE = 48

/**
 * `drawn`'s pictures, each with what its `hide` names hidden, at three moments
 * a third of a delegation trail's round apart, on the page's clock, held still
 * for each (the test installs the clock before the page loads). Neither test
 * that reads them draws a flow (the strip test answers the flows empty, and a
 * user is shown none), and the genesis beams rise over the guardian towers,
 * away from the points they read. So what moves under those points is a
 * delegation's trail, lighting a point in one of the three at most (two at
 * most where two delegations share the line), the pulses round the nodes'
 * bases, which move on between them, and an expiring block's edges, each of
 * whose two colours holds for less than the time between two moments, so the
 * three show both. The least of a point over the three is what holds still
 * there, and an edge, a block or a label over the point is in all three. Each
 * picture's three, in the order of `hides`.
 */
async function thirds(page: Page, points: { x: number; y: number }[], hides: (string | undefined)[]) {
  const pictures: [number, number, number][][][] = hides.map(() => [])
  // Ahead of the page's time by more than a slow renderer can spend before the pause lands.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000)
  try {
    for (let k = 0; k < 3; k++) {
      // A third of a round on from the moment before, counting the frames each picture ran.
      if (k) await page.clock.fastForward(Math.round(TRAIL_ROUND / 3) - SETTLE * hides.length)
      for (const [j, hide] of hides.entries()) pictures[j].push(await drawn(page, points, hide, (p) => p.clock.runFor(SETTLE)))
    }
  } finally {
    await page.clock.resume()
  }
  return pictures
}

/** The least of each point over three pictures. */
const least = (pictures: [number, number, number][][]) => pictures[0].map((_, i) => Math.min(...pictures.map((p) => luma(p[i]))))

test("a realm's name and subnet lie on open floor beside its zone, with no edge, block or label over them", async ({ page }) => {
  test.skip(isMobile(page), "a phone shows one realm, its nodes in a panel over the map's foot")
  // Two pictures, each three times a third of a trail's round apart (`thirds`).
  test.slow()
  await page.clock.install()
  // With flows empty, what is drawn is all four zones, their blocks and the delegations.
  await page.route("**/api/guardian/realms/*/flows*", (route) => route.fulfill({ json: { prometheus: "ok", window: "1h", flows: [] } }))
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await expect(card).toHaveAttribute("data-flight", "still")
  const view = (await picture(page).boundingBox())!
  // Points over each name's own strip, as its transform lays it on the floor.
  const names = await card.locator("[data-zone]").evaluateAll((els) =>
    els.map((el) => {
      const o = el.getBoundingClientRect()
      const text = el.firstElementChild as HTMLElement
      const m = new DOMMatrix(getComputedStyle(text).transform)
      const points: { x: number; y: number }[] = []
      for (let u = 0; u <= 40; u++)
        for (let v = 0; v <= 4; v++) {
          const p = m.transformPoint(new DOMPoint((u / 40) * text.offsetWidth, (v / 4) * text.offsetHeight))
          points.push({ x: o.x + p.x, y: o.y + p.y })
        }
      return { name: (el as HTMLElement).dataset.zone!, points }
    })
  )
  expect(names.map((n) => n.name).sort()).toEqual(["field", "guardian", "lab", "office"])
  const labels = await card.locator("[data-label]:visible").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
  const inside = (p: { x: number; y: number }) => p.x >= view.x && p.y >= view.y && p.x <= view.x + view.width && p.y <= view.y + view.height
  for (const { name, points } of names) {
    const shown = points.filter(inside)
    expect(shown.length, `${name} is in view`).toBe(points.length)
    const under = shown.filter((p) => labels.some((l) => p.x >= l.left && p.x <= l.right && p.y >= l.top && p.y <= l.bottom))
    expect.soft(under.length, `${name} under a label`).toBe(0)
  }
  // Under each name, its words hidden, nothing that holds still shows brighter than the floor's grid.
  const all = names.flatMap((n) => n.points)
  // And under its strip too, the canvas itself: no edge, glow or block, only, at most, a delegation's thin line passing under it.
  const [shown, bare] = (
    await thirds(page, all, ["[data-bare] [data-zone] * { color: transparent !important }", undefined])
  ).map(least)
  let i = 0
  for (const { name, points } of names) {
    const [seen, under] = [shown, bare].map((c) => c.slice(i, i + points.length))
    i += points.length
    expect.soft(Math.max(...seen), `${name}'s strip`).toBeLessThan(60)
    expect.soft(under.filter((l) => l >= 60).length, `${name}'s floor`).toBeLessThanOrEqual(points.length * 0.04)
  }
})

test("a selected node's block is lit brighter, edges and fill, with nothing laid round it on the floor", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  test.slow()
  // Its frames are held still on the page's clock (`thirds`).
  await page.clock.install()
  await asRole(page, "user")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-camera", "office")
  await page.mouse.move(0, 0)
  await expect(card).toHaveAttribute("data-flight", "still")
  await expect(card).not.toHaveAttribute("data-focus", /./)
  const b = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
  // The block's top, and the floor about it, a few cells each way.
  const top: { x: number; y: number }[] = []
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) top.push({ x: b.x + dx, y: b.y + 3 + dy })
  const round: { x: number; y: number }[] = []
  for (let dx = -90; dx <= 90; dx += 2) for (let dy = -40; dy <= 110; dy += 2) round.push({ x: b.x + dx, y: b.y + dy })
  // The floor further out, off the block and its own glow.
  const far = round.map((p, i) => [p, i] as const).filter(([p]) => Math.abs(p.x - b.x) > 40 || p.y < b.y - 20 || p.y > b.y + 80).map(([, i]) => i)
  const white = (c: [number, number, number]) => Math.min(...c) > 200 && Math.max(...c) - Math.min(...c) < 40
  // Three frames: the white in the first, turning or not; and each point's least over the three, since the pulses
  // from the nodes' bases and the delegations' trails move on and what stays is what is drawn there.
  const read = async () => {
    const [frames] = await thirds(page, [...top, ...round], [undefined])
    const first = frames[0].slice(top.length)
    return {
      top: frames[0].slice(0, top.length).map(luma).reduce((s, l) => s + l, 0) / top.length,
      white: first.filter(white).length,
      least: least(frames.map((f) => f.slice(top.length))),
    }
  }
  const before = await read()

  await page.mouse.click(b.x, b.y + 8)
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  await page.mouse.move(0, 0)
  await expect(card).toHaveAttribute("data-flight", "still")
  await expect(card).not.toHaveAttribute("data-focus", /./)
  await page.waitForTimeout(400)
  const after = await read()
  expect(after.top, "its top is lit brighter").toBeGreaterThan(before.top * 1.25)
  // No ring or plate in the foreground's white round it, and further out nothing laid in any colour.
  expect(after.white, "nothing white round it").toBeLessThanOrEqual(before.white + 4)
  const lit = far.filter((i) => after.least[i] > before.least[i] + 30).length
  expect(lit, "nothing lit further out").toBeLessThanOrEqual(far.length * 0.01)

  // Let go, it is drawn as it was.
  await picture(page).focus()
  await page.keyboard.press("Escape")
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await expect(card).toHaveAttribute("data-flight", "still")
  const z2 = await inZone(page, "office")
  await page.mouse.click(z2.x, z2.y)
  await expect(card).toHaveAttribute("data-camera", "office")
  await expect(card).toHaveAttribute("data-flight", "still")
  await page.mouse.move(0, 0)
  await expect(card).not.toHaveAttribute("data-focus", /./)
  await page.waitForTimeout(400)
  const again = await read()
  expect(again.top, "its top as before").toBeLessThan(before.top * 1.1)
  // Its faces and its edges, and all round it, as before.
  const changed = round.filter((_, i) => Math.abs(again.least[i] - before.least[i]) > 30).length
  expect(changed, "drawn as it was").toBeLessThanOrEqual(round.length * 0.01)
})

const OFFICE = ["n-gateway-1", "n-gateway-2", "n-ws-ops-01", "n-ws-ops-02", "n-ws-ops-03", "n-ws-ops-04"]

/** Where the pointer lands at each of a node's points down its block's face: a tag's label, by id, where one covers it. */
async function overBlocks(page: Page) {
  return map(page)
    .locator("[data-node]")
    .evaluateAll((els) =>
      els.flatMap((el) => {
        const r = el.getBoundingClientRect()
        const id = (el as HTMLElement).dataset.node!
        return [6, 12, 18, 24].flatMap((dy) => {
          const hit = document.elementFromPoint(r.x, r.y + dy)?.closest<HTMLElement>("[data-label]")
          return hit && hit.dataset.label !== `tag:${id}` ? [`${id} at +${dy} under ${hit.dataset.label}`] : []
        })
      })
    )
}

test("zoomed out, a tag for a node that needs someone always shows, and a plain name gives way rather than cover another block", async ({ page }) => {
  test.skip(isMobile(page), "a phone opens flown in")
  // With the agent's open findings, and without: a node with one needs someone, so its name is a tag that always
  // shows, and the fixtures' findings leave no plain name in the way of a block. Drawn without them, as for a user,
  // some plain names are, and give way.
  for (const findings of [true, false]) {
    if (!findings) await page.route(/\/api\/guardian\/findings(\?|$)/, (r) => r.fulfill({ json: { items: [], next: null } }))
    for (const width of [1440, 1024]) {
      const at = `at ${width}, ${findings ? "with" : "without"} findings`
      await page.setViewportSize({ width, height: 900 })
      await overview(page)
      const card = map(page)
      await expect(card).toHaveAttribute("data-state", "ready")
      await expect(card).toHaveAttribute("data-camera", "all")
      await picture(page).scrollIntoViewIfNeeded()
      await page.mouse.move(0, 0)
      const tags = card.locator('[data-label^="tag:"]')
      await expect(tags.first()).toBeVisible()
      const shown = await tags.evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.kind, getComputedStyle(el).visibility] as const))
      expect(shown.filter(([kind, v]) => kind === "tag" && v !== "visible"), `${at}: every tag that needs someone`).toEqual([])
      if (!findings) expect(shown.some(([kind, v]) => kind === "name" && v === "hidden"), `${at}: a name gave way`).toBe(true)
      expect((await overBlocks(page)).filter((hit) => / under tag:/.test(hit)), `${at}: no tag over another block`).toEqual([])
    }
  }
})

test("a node not reporting says in its panel why in its state, and a dash for when it last reported", async ({ page }) => {
  test.skip(isMobile(page), "a phone lists the realm's nodes at its foot")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-flight", "still")
  await card.locator('[data-tag="n-ws-ops-03"]').click()
  const panel = card.getByRole("region", { name: "ws-ops-03" })
  const value = (k: string) => panel.getByText(k, { exact: true }).locator("xpath=following-sibling::*[1]")
  await expect(value("State")).toContainText("Not reporting")
  await expect(value("Reported")).toHaveText("—")
})

test("a flow is drawn as an arc over the floor, from one block's top to the other's", async ({ page }) => {
  test.skip(isMobile(page), "the same scene: its blocks are read from the desktop's view")
  // Two blocks level on the screen, a cell apart along it; the office's one flow between them, or none.
  const [from, to] = ["n-ws-ops-02", "n-ws-ops-03"]
  type FlowItem = {
    node: string
    nodeName: string
    peer: string
    peerName: string
    transport: string
    source: string
    destination: string
    port: string
    bytes: number
  }
  const column = async (officeFlow: FlowItem | null) => {
    await page.unrouteAll()
    await page.route("**/api/guardian/realms/*/flows*", async (route) => {
      const flows = officeFlow && route.request().url().includes("/realms/office/") ? [officeFlow] : []
      await route.fulfill({ json: { prometheus: "ok", window: "1h", flows } })
    })
    await overview(page)
    const card = map(page)
    await expect(card).toHaveAttribute("data-state", "ready")
    await expect(card).toHaveAttribute("data-flows", officeFlow ? "1" : "0")
    await picture(page).scrollIntoViewIfNeeded()
    const z = await inZone(page, "office")
    await page.mouse.click(z.x, z.y)
    await expect(card).toHaveAttribute("data-flight", "still")
    await page.mouse.move(0, 0)
    const [a, b] = await Promise.all([from, to].map(async (id) => (await card.locator(`[data-node="${id}"]`).boundingBox())!))
    expect(Math.abs(a.y - b.y), "level on the screen").toBeLessThan(2)
    // Over the middle of the two tops, up from them: where an arc between them rises, and the floor is not.
    const points = Array.from({ length: 30 }, (_, i) => ({ x: (a.x + b.x) / 2, y: a.y - 4 - i * 4 }))
    return (await drawn(page, points)).map(luma)
  }
  const bare = await column(null)
  const nodes = (await (await page.request.get("/api/guardian/realms/office/nodes")).json()) as {
    id: string
    name: string
    anchorId: string
  }[]
  const [a, b] = [from, to].map((id) => nodes.find((n) => n.id === id)!)
  const lit = await column({
    node: a.id,
    nodeName: a.name,
    peer: b.anchorId,
    peerName: b.name,
    transport: "tcp",
    source: "10.20.0.6",
    destination: "10.20.0.7",
    port: "443",
    bytes: 5e9,
  })
  expect(Math.max(...lit.map((l, i) => l - bare[i])), "the arc rises over the two tops").toBeGreaterThan(30)
})

test("a node's panel keeps out from under the list and whatever else lies over the map", async ({ page }) => {
  test.skip(isMobile(page), "a phone's panel fills the map's foot")
  await page.setViewportSize({ width: 1280, height: 900 })
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-flight", "still")
  await card.locator('[data-name="n-ws-ops-01"]').click()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  await card.getByRole("button", { name: "List view" }).click()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  // Its block dragged to the top of the view, halfway across: the list covers the place beside it.
  const view = (await picture(page).boundingBox())!
  const b = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
  const to = { x: view.x + view.width / 2, y: view.y + 72 }
  const from = await page.evaluate(
    ({ x0, y0, w, h }) => {
      for (let y = y0 + h - 30; y > y0 + 30; y -= 20)
        for (let x = x0 + 40; x < x0 + w / 3; x += 20) if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return { x, y }
      return null
    },
    { x0: view.x, y0: view.y, w: view.width, h: view.height }
  )
  expect(from, "open floor to drag").not.toBeNull()
  await page.mouse.move(from!.x, from!.y)
  await page.mouse.down()
  await page.mouse.move(from!.x + to.x - b.x, from!.y + to.y - b.y, { steps: 8 })
  await page.mouse.up()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  const at = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
  expect(Math.hypot(at.x - to.x, at.y - to.y), "dragged there").toBeLessThan(12)
  const p = (await card.getByRole("region", { name: "ws-ops-01" }).boundingBox())!
  const over = await card.locator("[data-obstacle]").evaluateAll(
    (els, p) =>
      els
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.left < p.x + p.width && r.right > p.x && r.top < p.y + p.height && r.bottom > p.y)
        .map((r) => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]),
    p
  )
  expect(over, "nothing lies over the panel").toEqual([])
})

test("a tag is part of the map: it covers no other node's block, the wheel over it zooms, and a drag from it pans", async ({ page }) => {
  test.skip(isMobile(page), "a phone pans and pinches with two fingers")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  for (const realm of ["field", "office"]) {
    const z = await inZone(page, realm)
    await page.mouse.click(z.x, z.y)
    await expect(card).toHaveAttribute("data-camera", realm)
    await expect(card).toHaveAttribute("data-flight", "still")
    await page.mouse.move(0, 0)
    expect(await overBlocks(page), `flown into ${realm}`).toEqual([])
    await picture(page).focus()
    await page.keyboard.press("Escape")
    await expect(card).toHaveAttribute("data-camera", "all")
    await expect(card).toHaveAttribute("data-flight", "still")
  }
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-camera", "office")
  await expect(card).toHaveAttribute("data-flight", "still")
  await page.mouse.move(0, 0)

  const gap = async () => {
    const at = await blocks(page)
    return Math.hypot(at.get("n-ws-ops-01")!.x - at.get("n-gateway-1")!.x, at.get("n-ws-ops-01")!.y - at.get("n-gateway-1")!.y)
  }
  const tag = card.locator('[data-label="tag:n-ws-ops-02"]')
  const t = (await tag.boundingBox())!
  const [start, top] = [await gap(), await page.evaluate(() => scrollY)]
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2)
  await page.mouse.wheel(0, -200)
  await expect.poll(gap, "zoomed in").toBeGreaterThan(start * 1.1)
  expect(await page.evaluate(() => scrollY), "the page did not scroll").toBe(top)

  await expect(card).toHaveAttribute("data-flight", "still")
  const before = (await blocks(page)).get("n-ws-ops-01")!
  const from = (await tag.boundingBox())!
  // From its first letter, where a press on words would start selecting them.
  await page.mouse.move(from.x + 4, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 4 + 120, from.y + from.height / 2 + 60, { steps: 8 })
  await page.mouse.up()
  const after = (await blocks(page)).get("n-ws-ops-01")!
  expect(after.x - before.x, "panned across").toBeCloseTo(120, -1)
  expect(after.y - before.y, "and down").toBeCloseTo(60, -1)
  await expect(card, "a drag selects nothing").not.toHaveAttribute("data-selected", /./)
  expect(await page.evaluate(() => String(getSelection())), "nor any of the words over the map").toBe("")

  // The tags are the map's, a phone layout's foot is not: the wheel over it scrolls it.
  await page.setViewportSize({ width: 700, height: 900 })
  await expect(card.locator("[data-foot]")).toBeVisible()
  await expect(card).toHaveAttribute("data-flight", "still")
  const foot = card.locator("[data-foot]")
  await foot.evaluate((el) => el.scrollIntoView({ block: "center" }))
  const f = (await foot.boundingBox())!
  const zone = async () => (await card.locator("[data-zone]").first().boundingBox())!.width
  const wide = await zone()
  await page.mouse.move(f.x + f.width / 2, f.y + 40)
  await page.mouse.wheel(0, 120)
  await expect.poll(() => foot.evaluate((el) => el.scrollTop), "the foot scrolled").toBeGreaterThan(0)
  expect(await zone(), "the map did not zoom").toBeCloseTo(wide, 0)
})

test("a node's panel stays in the view and off its own block, even by the view's edge", async ({ page }) => {
  test.skip(isMobile(page), "a phone's panel fills the map's foot")
  test.slow()
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-flight", "still")
  await card.locator('[data-name="n-ws-ops-01"]').click()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  await expect(card).toHaveAttribute("data-flight", "still")
  const view = (await picture(page).boundingBox())!
  const panel = card.getByRole("region", { name: "ws-ops-01" })
  // Its block dragged to each edge of the view in turn, from open floor.
  for (const edge of [view.x + view.width - 40, view.x + 40]) {
    const b = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
    const from = await page.evaluate(
      ({ x0, y0, w, h }) => {
        for (let y = y0 + h - 30; y > y0 + 30; y -= 20)
          for (let x = x0 + w / 2; x < x0 + w - 20; x += 20) if (document.elementFromPoint(x, y)?.tagName === "CANVAS") return { x, y }
        return null
      },
      { x0: view.x, y0: view.y, w: view.width, h: view.height }
    )
    expect(from, "open floor to drag").not.toBeNull()
    await page.mouse.move(from!.x, from!.y)
    await page.mouse.down()
    await page.mouse.move(from!.x + edge - b.x, from!.y, { steps: 8 })
    await page.mouse.up()
    await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
    const at = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
    expect(Math.abs(at.x - edge), "dragged to the edge").toBeLessThan(12)
    const p = (await panel.boundingBox())!
    expect(p.x >= view.x && p.x + p.width <= view.x + view.width + 1 && p.y >= view.y && p.y + p.height <= view.y + view.height + 1, "in the view").toBe(true)
    expect(at.x >= p.x && at.x <= p.x + p.width && at.y >= p.y && at.y <= p.y + p.height, "off its own block").toBe(false)
  }

  // Zoomed in, the block wider than the gap beside it; and in a map too narrow for the panel beside it.
  // Points across the block's top, which is as wide as 0.8 of a cell's step across the screen:
  // ws-ops-02 stands a cell from ws-ops-01.
  const off = async (why: string) => {
    await expect(card).toHaveAttribute("data-flight", "still")
    const at = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
    const next = (await card.locator('[data-node="n-ws-ops-02"]').boundingBox())!
    const half = Math.abs(next.x - at.x) * 0.35
    const p = (await panel.boundingBox())!
    const points = [-1, -0.5, 0, 0.5, 1].flatMap((f) => [0, half / 3].map((dy) => ({ x: Math.round(at.x + f * half), y: Math.round(at.y + dy) })))
    const inside = points.filter((q) => q.x >= p.x && q.x <= p.x + p.width && q.y >= p.y && q.y <= p.y + p.height)
    expect(inside, why).toEqual([])
  }
  await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect(card).toHaveAttribute("data-flight", "still")
  const z2 = await inZone(page, "office")
  await page.mouse.click(z2.x, z2.y)
  await expect(card).toHaveAttribute("data-flight", "still")
  await card.locator('[data-name="n-ws-ops-01"]').click()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  const zoom = card.getByRole("group", { name: "View" }).getByRole("button", { name: "Zoom in" })
  for (let i = 0; i < 5 && (await zoom.isEnabled()); i++) await zoom.click()
  await off("zoomed in")
  await page.setViewportSize({ width: 800, height: 700 })
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  await off("in a narrow map")
})

test("folding the realm of a selected node lets it go: showing its nodes again does not bring it back", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const b = await onBlock(page, '[data-node="n-ws-ops-01"]')
  await page.mouse.click(b.x, b.y)
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  await card.getByRole("tab", { name: "Realms" }).click()
  await expect(card.locator("[data-tower]")).toHaveCount(4)
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await picture(page).focus()
  await page.keyboard.press("Escape")
  await expect(card).toHaveAttribute("data-camera", "all")
  await card.getByRole("tab", { name: "Nodes" }).click()
  await expect(card.locator("[data-tower]")).toHaveCount(0)
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await expect(card.getByRole("region", { name: "ws-ops-01" })).toHaveCount(0)
})

test("every node carries a tag over its block, its name or what needs someone, and a click on it opens its panel there, with Open node", async ({ page }) => {
  test.skip(isMobile(page), "a phone lists the realm's nodes at its foot")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const z = await inZone(page, "office")
  await page.mouse.click(z.x, z.y)
  await expect(card).toHaveAttribute("data-camera", "office")
  await expect(card).toHaveAttribute("data-flight", "still")
  await page.mouse.move(0, 0)
  // Flown in, each of the realm's nodes has its tag: its name, or what needs someone.
  for (const id of OFFICE) await expect(card.locator(`[data-label="tag:${id}"]`), id).toBeVisible()
  const tag = card.locator('[data-name="n-ws-ops-01"]')
  await expect(tag).toBeVisible()
  await expect(tag).toHaveText("ws-ops-01")
  await expect(card.locator('[data-tag="n-ws-ops-03"]')).toHaveText(/^silent/)
  const at = (await card.locator('[data-node="n-ws-ops-01"]').boundingBox())!
  await tag.click()
  await expect(card).toHaveAttribute("data-selected", "n-ws-ops-01")
  const panel = card.getByRole("region", { name: "ws-ops-01" })
  await expect(panel).toBeVisible()
  // The tag opened into the panel, there by its node rather than in a corner.
  await expect(tag).toHaveCount(0)
  const box = (await panel.boundingBox())!
  const gap = Math.hypot(Math.max(box.x - at.x, 0, at.x - box.x - box.width), Math.max(box.y - at.y, 0, at.y - box.y - box.height))
  expect(gap, "beside its node").toBeLessThan(80)
  // What there is to know of it at a glance, and the way to the rest.
  for (const k of ["State", "Credential", "Renewed", "Address", "AnchorID", "Owner", "Path", "Reported", "Connections", "Last hour"])
    await expect(panel.getByText(k, { exact: true })).toBeVisible()
  // When it last reported, and for how long it has been up.
  await expect(panel.getByText("Reported", { exact: true }).locator("xpath=following-sibling::*[1]")).toContainText(" · up ")
  // Its connections now, and how many peers they reach.
  await expect(panel.getByText("Connections", { exact: true }).locator("xpath=following-sibling::*[1]")).toHaveText(/^\d+ · \d+ peers?$/)
  await panel.getByRole("button", { name: "Open node" }).click()
  await expect(nodeSheet(page, "ws-ops-01")).toBeVisible()
})

test("the map says what it shows: a card by each realm, a tag over each node that needs someone, and no label over another", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const field = card.locator('[data-realm-card="field"]')
  await expect(field).toContainText("4 of 5 online")
  await expect(field).toContainText("1 revoked")
  await expect(card.locator('[data-tag="n-rugged-04"]')).toHaveText(/^expired/)
  await expect(card.locator('[data-tag="n-rugged-03"]')).toHaveText(/^\d+ d left$/)
  // A node with an open finding needs someone too: its tag says the finding (the fixtures' admin reads them).
  await expect(card.locator('[data-tag="n-gateway-1"]')).toHaveText("high finding")
  // A medium finding on a node online is marked too, in the page's colour: a lesser one is never marked more.
  await expect(card.locator('[data-tag="n-rugged-01"]')).toHaveText("medium finding")
  await expect(card.locator('[data-tag="n-rugged-01"] > span')).toHaveCount(1)
  await expect(card.locator('[data-tag="n-ws-ops-01"]')).toHaveCount(0)

  if (!isMobile(page)) {
    // No label's box over another's.
    await expect(card).toHaveAttribute("data-flight", "still")
    const boxes = await card.locator("[data-label]").evaluateAll((els) =>
      els.filter((el) => getComputedStyle(el).visibility !== "hidden").map((el) => {
        const r = el.getBoundingClientRect()
        return { id: (el as HTMLElement).dataset.label!, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }
      })
    )
    expect(boxes.length).toBeGreaterThan(8)
    for (const a of boxes)
      for (const b of boxes)
        if (a.id < b.id) expect(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1, `${a.id} over ${b.id}`).toBe(false)

    // Hovering a realm's zone opens its card to list its nodes.
    const p = (await card.locator('[data-zone="field"]').boundingBox())!
    await page.mouse.move(p.x + 24, p.y - 4)
    await expect(field.getByRole("listitem")).toHaveCount(5)
    await expect(field.getByRole("listitem").filter({ hasText: "rugged-04" })).toContainText("Expired")
  }
})

test("a user sees the realms and nodes, and no flows are asked for", async ({ page }) => {
  await asRole(page, "user")
  const asked: string[] = []
  page.on("request", (r) => asked.push(new URL(r.url()).pathname))
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await expect(card).toHaveAttribute("data-flows", "0")
  await expect(card).toContainText("Realms and their active nodes")
  expect(asked.filter((p) => p.endsWith("/flows")), "flows a user may not read").toEqual([])
})

test("a row shows its node's tooltip over its block, and opens it", async ({ page }) => {
  await overview(page)
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await map(page).getByRole("button", { name: "List view" }).click()
  const row = map(page).getByRole("list", { name: "Nodes in field" }).getByRole("button", { name: /^Open uplink-1/ })
  await row.focus()
  const tip = map(page).locator("[data-tip]")
  await expect(tip).toHaveAttribute("data-tip", "n-uplink-1")
  await expect(tip).toContainText("uplink-1 · field")
  await expect(tip).toContainText("Connected")
  await row.click()
  await expect(nodeSheet(page, "uplink-1")).toBeVisible()
})

test("the buttons zoom the view in and out, and Reset view brings it back", async ({ page }) => {
  await overview(page)
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const view = map(page).getByRole("group", { name: "View" })
  // A phone opens flown in to one realm: start from the whole network.
  if (isMobile(page)) {
    await view.getByRole("button", { name: "Reset view" }).click()
    await expect(map(page)).toHaveAttribute("data-camera", "all")
    await expect(map(page)).toHaveAttribute("data-flight", "still")
  }
  const start = await spread(page)
  await view.getByRole("button", { name: "Zoom in" }).click()
  await expect.poll(() => spread(page), "zoomed in").toBeGreaterThan(start * 1.1)
  await view.getByRole("button", { name: "Reset view" }).click()
  await expect.poll(() => spread(page)).toBeCloseTo(start, 0)
  await view.getByRole("button", { name: "Zoom out" }).click()
  await expect.poll(() => spread(page)).toBeLessThan(start * 0.95)
})

test("a context the browser takes away leaves the list, with no warning or error from three", async ({ page }) => {
  // Errors fail every test (fixtures.ts); three's warnings fail this one.
  const warned: string[] = []
  page.on("console", (m) => {
    if (m.type() === "warning" && m.text().startsWith("THREE.")) warned.push(m.text())
  })
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")

  await picture(page).evaluate((canvas) => {
    const gl = (canvas as HTMLCanvasElement).getContext("webgl2")
    gl?.getExtension("WEBGL_lose_context")?.loseContext()
  })

  await expect(card).toHaveAttribute("data-state", "fallback")
  await expect(picture(page)).toHaveCount(0)
  await expect(card.getByRole("group", { name: "View" })).toHaveCount(0)
  await expect(card.getByRole("list", { name: "Nodes in field" }).getByRole("button")).toHaveCount(5)
  // Leaving tears the scene down, which must not ask a lost context to be lost.
  await page.goto("/discover")
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  expect(warned).toEqual([])
})

test("the map moves all the time, reduced motion or not, with no Pause button, and stops drawing off screen", async ({ page }) => {
  // Every frame the scene draws clears its canvas first. The suite runs with reduced motion.
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: number }
    w.__frames = 0
    const clear = WebGL2RenderingContext.prototype.clear
    WebGL2RenderingContext.prototype.clear = function (mask) {
      w.__frames++
      return clear.call(this, mask)
    }
  })
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  await expect(card).toHaveAttribute("data-motion", "running")
  await expect(card.getByRole("button", { name: /pause/i })).toHaveCount(0)
  const frames = () => page.evaluate(() => (window as unknown as { __frames: number }).__frames)
  const rest = await frames()
  await expect.poll(frames, "frames at rest").toBeGreaterThan(rest + 10)

  // Scrolled away, it draws nothing.
  await card.evaluate((el) => {
    const room = document.createElement("div")
    room.style.height = "3000px"
    el.after(room)
    window.scrollBy(0, el.getBoundingClientRect().bottom + 10)
  })
  await expect(card).toHaveAttribute("data-motion", "off-screen")
  const away = await frames()
  await page.waitForTimeout(500)
  expect(await frames(), "frames off screen").toBe(away)
  await picture(page).scrollIntoViewIfNeeded()
  await expect(card).toHaveAttribute("data-motion", "running")
})

test("commissioning a node moves neither the camera nor the nodes named before it", async ({ page }) => {
  await overview(page)
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await map(page).getByRole("button", { name: "List view" }).click()
  const row = () => map(page).getByRole("list", { name: "Nodes in office" }).getByRole("button", { name: /^Open gateway-1/ })
  const before = await nodeAt(page, row(), "n-gateway-1")

  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await commissionToReview(form, "gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  await dialog(page, "gateway-3 commissioned").getByRole("button", { name: "Done" }).click()

  await expect(map(page)).toHaveAttribute("data-nodes", "18")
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
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "fallback")
  await expect(picture(page)).toHaveCount(0)
  await expect(card.getByRole("group", { name: "View" })).toHaveCount(0)
  await expect(card.getByRole("list", { name: "Nodes in field" }).getByRole("button")).toHaveCount(5)
  await expect(card.getByRole("list", { name: "Map legend" })).toHaveCount(0)
  await expect(card).toContainText("Reached: 3 public address")
  expect(asked.filter((p) => p.endsWith("/flows")), "flows nothing draws").toEqual([])
})

test("leaving the overview and coming back draws again each time, and lets each context go", async ({ page }) => {
  // Five visits, each drawing the map again and waiting for its context to go: near half a minute on a loaded runner.
  test.slow()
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
  await overview(page)
  for (let i = 0; i < 5; i++) {
    await expect(map(page)).toHaveAttribute("data-state", "ready")
    // The probe's is gone, and only the one drawing now is held.
    expect(await live()).toBe(1)
    await productPages(page, "Protect").getByRole("link", { name: /^Nodes/ }).click()
    // Leaving tears the map down before the next page draws: a second here, and
    // past an expectation's 5 s on a loaded runner. What is held is the release.
    await expect(page).toHaveURL(/\/protect\/nodes$/, { timeout: 20_000 })
    await expect.poll(live, "released on leaving").toBe(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/protect$/, { timeout: 20_000 })
  }
  await expect(map(page)).toHaveAttribute("data-state", "ready")
})

/** The middle of a block's top face, by the point the scene keeps over it. */
async function onBlock(page: Page, selector: string) {
  const b = (await map(page).locator(selector).boundingBox())!
  return { x: b.x, y: b.y + 6 }
}

test("a click on a tower shows its realm's nodes, and a right click does nothing", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  const p = await inZone(page, "field")
  await page.mouse.click(p.x, p.y, { button: "right" })
  await expect(card).toHaveAttribute("data-flight", "still")
  await expect(card).toHaveAttribute("data-camera", "all")
  await card.getByRole("tab", { name: "Realms" }).click()
  await expect(card.locator("[data-tower]")).toHaveCount(4)
  const t = await onBlock(page, '[data-tower="lab"]')
  await page.mouse.click(t.x, t.y)
  await expect(card.locator("[data-tower]")).toHaveCount(3)
  await expect(card.locator('[data-node="n-bench-1"]')).toHaveCount(1)
  // Some realms folded and some not: neither tab is chosen.
  for (const name of ["Realms", "Nodes"]) await expect(card.getByRole("tab", { name })).toHaveAttribute("aria-selected", "false")
})

test("a realm's card flies in to it, and zooming well out of a realm leaves it", async ({ page }) => {
  test.skip(isMobile(page), "a phone's chips fly: its own test")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  await card.locator('[data-realm-card="lab"]').getByRole("button", { name: /^lab/ }).click()
  await expect(card).toHaveAttribute("data-camera", "lab")
  await expect(card).toHaveAttribute("data-flight", "still")
  const out = card.getByRole("group", { name: "View" }).getByRole("button", { name: "Zoom out" })
  for (let i = 0; i < 5; i++) await out.click()
  await expect(card).toHaveAttribute("data-camera", "all")
})

test("Reset view and Esc let the selection go, and a row of a folded realm shows its nodes and selects", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-flows", /^[1-9]\d*$/)
  await picture(page).scrollIntoViewIfNeeded()
  const b = await onBlock(page, '[data-node="n-rugged-02"]')
  await page.mouse.click(b.x, b.y)
  await expect(card).toHaveAttribute("data-selected", "n-rugged-02")
  await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await expect(card.getByRole("region", { name: "rugged-02" })).toHaveCount(0)
  await expect(card).toHaveAttribute("data-flight", "still")
  const again = await onBlock(page, '[data-node="n-rugged-02"]')
  await page.mouse.click(again.x, again.y)
  await expect(card).toHaveAttribute("data-selected", "n-rugged-02")
  await picture(page).focus()
  await page.keyboard.press("Escape")
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await expect(card).toHaveAttribute("data-camera", "all")

  await expect(card).toHaveAttribute("data-flight", "still")
  const field = card.locator('[data-realm-card="field"]')
  await field.getByRole("button", { name: "Hide field's nodes" }).click()
  await expect(card.locator('[data-tower="field"]')).toHaveCount(1)
  await field.hover()
  await field.getByRole("listitem").filter({ hasText: "uplink-1" }).click()
  await expect(card).toHaveAttribute("data-selected", "n-uplink-1")
  await expect(card.locator('[data-tower="field"]')).toHaveCount(0)
  await expect(card).toHaveAttribute("data-camera", "field")
})

test("after the page is resized, Reset view frames the whole network again", async ({ page }) => {
  test.skip(isMobile(page), "a phone's view is the phone's")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await page.setViewportSize({ width: 900, height: 900 })
  await picture(page).scrollIntoViewIfNeeded()
  await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect(card).toHaveAttribute("data-flight", "still")
  const box = (await picture(page).boundingBox())!
  for (const z of await card.locator("[data-zone]").all()) {
    const at = (await z.boundingBox())!
    expect(at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height, (await z.getAttribute("data-zone")) ?? "").toBe(true)
  }
})

test("a node's last hour is \"Not read\" where its realm's flows could not be read", async ({ page }) => {
  test.skip(isMobile(page), "a phone taps: its own test")
  expectRefusal(page, 500)
  await page.route("**/api/guardian/realms/field/flows**", (route) => route.fulfill({ status: 500, json: { message: "store down" } }))
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  await card.locator('[data-realm-card="field"]').getByRole("button", { name: /^field/ }).click()
  await expect(card).toHaveAttribute("data-flight", "still")
  const b = await onBlock(page, '[data-node="n-uplink-1"]')
  await page.mouse.click(b.x, b.y)
  const inspector = card.getByRole("region", { name: "uplink-1" })
  await expect(inspector).toContainText(/Last hour\s*Not read/)
  await expect(inspector.getByRole("list", { name: "Top peers" })).toHaveCount(0)
})

test("the map stops drawing while the tab is hidden", async ({ page }) => {
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-state", "ready")
  await picture(page).scrollIntoViewIfNeeded()
  await expect(card).toHaveAttribute("data-motion", "running")
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect(card).toHaveAttribute("data-motion", "hidden")
})

test("control: no other page fetches three", async ({ page }) => {
  // three's chunk by what it holds, since a production build names chunks by hash: its renderer's own warnings.
  let three = 0
  page.on("response", async (r) => {
    if (r.request().resourceType() !== "script") return
    const body = await r.text().catch(() => "")
    if (body.includes("THREE.WebGLRenderer")) three++
  })
  await page.goto("/protect/nodes")
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await page.goto("/discover")
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await page.waitForLoadState("networkidle")
  expect(three, "three's chunk").toBe(0)
  await overview(page)
  await expect(map(page)).toHaveAttribute("data-state", "ready")
  await expect.poll(() => three, "the overview fetches it").toBeGreaterThan(0)
})

test("on a phone, a chip to another realm lets the selection go, and over the whole network its foot lists the realms", async ({ page }) => {
  test.skip(!isMobile(page), "a phone's map")
  await overview(page)
  const card = map(page)
  await expect(card).toHaveAttribute("data-camera", "field")
  await picture(page).scrollIntoViewIfNeeded()
  await expect(card).toHaveAttribute("data-flight", "still")
  await card.locator('[data-realm-card="field"]').getByRole("listitem").filter({ hasText: "uplink-1" }).click()
  await expect(card).toHaveAttribute("data-selected", "n-uplink-1")
  const chips = card.getByRole("group", { name: "Realms" })
  await chips.getByRole("button", { name: "lab" }).click()
  await expect(card).toHaveAttribute("data-camera", "lab")
  await expect(card).not.toHaveAttribute("data-selected", /./)
  await card.getByRole("group", { name: "View" }).getByRole("button", { name: "Reset view" }).click()
  await expect(card).toHaveAttribute("data-camera", "all")
  const foot = card.getByRole("list", { name: "Realms on the map" })
  await expect(foot.getByRole("button")).toHaveCount(4)
  await foot.getByRole("button", { name: /^office/ }).click()
  await expect(card).toHaveAttribute("data-camera", "office")
})
