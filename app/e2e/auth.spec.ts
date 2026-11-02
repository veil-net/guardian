import { expect, test } from "./fixtures"

test.describe("sign in", () => {
  test("every field is required, and a complete form reaches the dashboard", async ({ page }) => {
    await page.goto("/login")
    const login = page.getByRole("button", { name: "Login" })

    await login.click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByLabel("Username")).toHaveJSProperty("validity.valueMissing", true)

    await page.getByLabel("Username").fill("r.okafor")
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
    await page.getByLabel("One-time code").fill("123456")
    await page.getByLabel("One-time code").press("Enter")
    await expect(page).toHaveURL(/\/dashboard$/)
  })

  test("fields carry the autocomplete hints password managers need", async ({ page }) => {
    await page.goto("/login")
    await expect(page.getByLabel("Username")).toHaveAttribute("autocomplete", "username")
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password")
    await expect(page.getByLabel("One-time code")).toHaveAttribute("autocomplete", "one-time-code")
    await expect(page.getByLabel("One-time code")).toHaveAttribute("inputmode", "numeric")
  })

  test("offers no registration", async ({ page }) => {
    await page.goto("/login")
    // Operators' accounts are made in Keycloak; guardian has no self-service registration.
    await expect(page.getByRole("link", { name: /create|sign up|register/i })).toHaveCount(0)
    expect((await page.request.get("/signup")).status()).toBe(404)
  })
})

test.describe("sign out when idle", () => {
  test("after the session's idle period with nobody at the console, and not before", async ({ page }) => {
    await page.clock.install()
    await page.goto("/dashboard")
    await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible()

    // Fourteen minutes of nothing, then somebody: the clock starts again.
    await page.clock.runFor("14:00")
    await page.mouse.wheel(0, 100)
    // The wheel reaches the page after the call returns (its listener is
    // passive, so the browser does not wait for it), and a clock run started
    // first would sign out before it lands: wait until the console has it.
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem("guardian:activity"))).not.toBeNull()
    await page.clock.runFor("14:00")
    await expect(page).toHaveURL(/\/dashboard$/)

    // Then fifteen with nobody at all, jumped as a laptop wakes from sleep: each
    // timer fires at most once. Run minute by minute instead, the clock would
    // also drive the sign-in page it lands on through those minutes' frames.
    await page.clock.fastForward("15:30")
    await expect(page).toHaveURL(/\/login$/)
  })
})

test("the sign-in page says only its own sentences", async ({ page }) => {
  await page.goto("/login?error=expired")
  await expect(page.getByText("The sign-in took too long. Try again.")).toBeVisible()

  await page.goto("/login?error=Your%20account%20is%20locked.%20Call%20this%20number")
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible()
  await expect(page.getByText(/call this number/i)).toHaveCount(0)
})
