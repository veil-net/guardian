import { asRole, commissionToReview, dialog, expect, test, toast } from "./fixtures"

/**
 * The conflux this guardian serves its machines: every build of the live
 * release on the Deployment page, and the one a machine needs in the dialog
 * that hands over its manifest. The fixture release is `latest` at cd4a1fb, and
 * its last check refused a newer one pinned to another genesis.
 */

const AMD64 = "824de67a958a7b6df9b46172063b4691c5f0d2f65b03e22d2467de04511df660"

test.use({ permissions: ["clipboard-read", "clipboard-write"] })

test("the Deployment page lists every build, its digest and the release it is", async ({ page }) => {
  await page.goto("/deployment")
  const panel = page.locator("#conflux")
  await expect(panel).toContainText("latest · production release")
  await expect(panel).toContainText("cd4a1fb · 19 Sep 2026")
  await expect(panel).toContainText("Release e81c0d2 refused · pinned to another genesis. Still serving cd4a1fb.")
  await expect(panel).toContainText("for all seven builds")

  const download = panel.getByRole("link", { name: "Download Linux amd64" })
  await expect(download).toHaveAttribute("href", "/api/guardian/conflux/conflux-linux-amd64")
  for (const name of ["Linux arm64", "macOS arm64", "Windows amd64", "Windows arm64", "FreeBSD amd64", "OpenBSD amd64"])
    await expect(panel.getByRole("link", { name: `Download ${name}` })).toBeVisible()

  // Through the BFF, as the API names it.
  const build = await page.request.get("/api/guardian/conflux/conflux-linux-amd64")
  expect(build.headers()["content-disposition"]).toBe('attachment; filename="conflux-linux-amd64"')
  expect(build.headers()["content-type"]).toBe("application/octet-stream")
  const sums = await page.request.get("/api/guardian/conflux/SHA256SUMS")
  expect(await sums.text()).toContain(`${AMD64}  conflux-linux-amd64`)
  await expect(panel.getByRole("link", { name: "SHA256SUMS" })).toHaveAttribute("href", "/api/guardian/conflux/SHA256SUMS")

  await panel.getByRole("button", { name: "Copy SHA-256 for Linux amd64" }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(AMD64)
})

test("an admin checks the channel now; nobody else is offered it", async ({ page }) => {
  let releaseCheck!: () => void
  const checkGate = new Promise<void>((resolve) => {
    releaseCheck = resolve
  })
  await page.route("**/api/guardian/conflux/check", async (route) => {
    if (route.request().method() === "POST") {
      await checkGate
    }
    await route.continue()
  })
  await page.goto("/deployment")
  const panel = page.locator("#conflux")
  await panel.getByRole("button", { name: "Check now" }).click()
  const checkingBtn = panel.getByRole("button", { name: "Checking…", exact: true })
  await expect(checkingBtn).toBeVisible()
  await expect(checkingBtn).toBeDisabled()
  releaseCheck()
  await expect(toast(page, "Up to date: this is the latest conflux release on the channel.")).toBeVisible()
})

test("same-tick double-click on Check now sends a single POST", async ({ page }) => {
  let checkPosts = 0
  let releaseCheck!: () => void
  const checkGate = new Promise<void>((resolve) => {
    releaseCheck = resolve
  })
  await page.route("**/api/guardian/conflux/check", async (route) => {
    if (route.request().method() === "POST") {
      checkPosts += 1
      await checkGate
    }
    await route.continue()
  })
  await page.goto("/deployment")
  const panel = page.locator("#conflux")
  const btn = panel.getByRole("button", { name: "Check now" })
  await expect(btn).toBeEnabled()
  await btn.evaluate((el) => {
    const b = el as HTMLButtonElement
    b.click()
    b.click()
  })
  await expect.poll(() => checkPosts).toBe(1)
  releaseCheck()
  await expect(toast(page, "Up to date: this is the latest conflux release on the channel.")).toBeVisible()
  expect(checkPosts).toBe(1)
})

test("non-admin roles cannot access Stack & compliance", async ({ page }) => {
  await asRole(page, "user")
  await page.goto("/deployment")
  await expect(page.getByText("Admin role required")).toBeVisible()
  await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(0)
})

test("the commissioned dialog offers the machine's build, and the commands follow it", async ({ page }) => {
  await page.goto("/network/nodes")
  await page.getByRole("button", { name: "Commission node" }).click()
  const form = dialog(page, "Commission node")
  await commissionToReview(form, "gateway-3")
  await form.getByRole("button", { name: "Commission and sign" }).click()
  const shown = dialog(page, "gateway-3 commissioned")
  const get = shown.getByRole("region", { name: "Get conflux" })

  const platform = get.getByLabel("Platform")
  await expect(platform).toHaveValue("conflux-linux-amd64")
  await expect(get).toContainText(AMD64)
  await expect(get.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", "/api/guardian/conflux/conflux-linux-amd64")
  await expect(shown).toContainText("sha256sum conflux-linux-amd64")
  await expect(shown).toContainText("sudo install -m 0755 conflux-linux-amd64 /usr/local/bin/conflux")
  await expect(shown).toContainText("sudo conflux up --observe")

  await platform.selectOption("conflux-darwin-arm64")
  await expect(get.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", "/api/guardian/conflux/conflux-darwin-arm64")
  await expect(shown).toContainText("shasum -a 256 conflux-darwin-arm64")
  await expect(get.getByRole("link", { name: "SHA256SUMS" })).toHaveAttribute("href", "/api/guardian/conflux/SHA256SUMS")

  await get.getByRole("button", { name: "Copy SHA-256" }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^4e20ab9c[0-9a-f]{48}e399c5b7$/)
})
