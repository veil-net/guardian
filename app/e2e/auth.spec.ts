import { expect, test } from "./fixtures"

test.describe("sign in", () => {
  test("every field is required, and a complete form reaches the overview", async ({ page }) => {
    await page.goto("/login")
    const login = page.getByRole("button", { name: "Sign in", exact: true })

    await login.click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByLabel("Username")).toHaveJSProperty("validity.valueMissing", true)

    await page.getByLabel("Username").fill("r.okafor")
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery staple")
    await page.getByLabel("One-time code").fill("123456")
    await page.getByLabel("One-time code").press("Enter")
    await expect(page).toHaveURL(/\/overview$/)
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
  const warning = (page: import("@playwright/test").Page) => page.getByRole("alertdialog", { name: "Session about to expire" })

  test("after the session's idle period with nobody at the console, and not before", async ({ page }) => {
    await page.clock.install()
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()

    // Fourteen minutes of nothing -- the warning is up -- then somebody: the
    // clock starts again.
    await page.clock.runFor("14:00")
    await expect(warning(page)).toBeVisible()
    await page.mouse.wheel(0, 100)
    // The wheel reaches the page after the call returns (its listener is
    // passive, so the browser does not wait for it), and a clock run started
    // first would sign out before it lands: wait until the console has it.
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem("guardian:activity"))).not.toBeNull()
    await page.clock.runFor(1_000)
    await expect(warning(page)).toBeHidden()
    await page.clock.runFor("13:58")
    await expect(page).toHaveURL(/\/overview$/)

    // Then fifteen with nobody at all, jumped as a laptop wakes from sleep: each
    // timer fires at most once. Run minute by minute instead, the clock would
    // also drive the sign-in page it lands on through those minutes' frames.
    await page.clock.fastForward("15:30")
    await expect(page).toHaveURL(/\/login$/)
  })

  /**
   * WCAG 2.2.1: a minute's warning, with a way to stay. It is an alert dialog
   * with "Stay signed in" focused, so Enter keeps the session; the seconds are
   * for the eye, and a screen reader hears "less than a minute".
   */
  test("warns a minute before, counting down, and Stay signed in keeps the session", async ({ page }) => {
    const start = Date.parse("2026-09-23T05:48:00Z")
    await page.clock.install({ time: start })
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()

    // The seconds shown are exact, so the page's clock stops once it has
    // loaded, however long that took, and moves only when the test moves it.
    // Stopping runs every timer due by then, which sets the console's
    // once-a-second check going from that instant; a key pressed there starts
    // the idle period at it too.
    const stopped = start + 60_000
    await page.clock.pauseAt(stopped)
    await page.keyboard.press("Shift")
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem("guardian:activity"))).toBe(String(stopped))

    await page.clock.runFor("13:58")
    await expect(warning(page)).toBeHidden()
    await page.clock.runFor(3_000)
    await expect(warning(page)).toBeVisible()
    await expect(warning(page)).toContainText("Due to inactivity, you will be signed out in 0:59")
    await expect(warning(page)).toHaveAccessibleDescription("Due to inactivity, you will be signed out in less than a minute.")
    await page.clock.runFor(10_000)
    await expect(warning(page)).toContainText("0:49")
    // The focus lands on the dialog's first frame, and a stopped clock draws a
    // frame only as it runs.
    await expect(warning(page).getByRole("button", { name: "Stay signed in" })).toBeFocused()

    await page.keyboard.press("Enter")
    await page.clock.runFor(1_000)
    await expect(warning(page)).toBeHidden()
    // Fourteen more minutes from now, not from the first warning.
    await page.clock.runFor("13:58")
    await expect(page).toHaveURL(/\/overview$/)
    await expect(warning(page)).toBeHidden()
  })

  test("Sign out in the warning signs out at once", async ({ page }) => {
    await page.clock.install()
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()

    await page.clock.runFor("14:01")
    await warning(page).getByRole("button", { name: "Sign out" }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test("Escape stays, and so does the window coming back into focus", async ({ page }) => {
    await page.clock.install()
    await page.goto("/overview")
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible()

    await page.clock.runFor("14:01")
    await expect(warning(page)).toBeVisible()
    await page.keyboard.press("Escape")
    await page.clock.runFor(1_000)
    await expect(warning(page)).toBeHidden()

    // Somebody coming back to the window -- focus, and nothing else -- is
    // somebody at the console. An element taking focus is not: the warning
    // focusing its own button must not close it.
    await page.clock.runFor("14:01")
    await expect(warning(page)).toBeVisible()
    await page.clock.runFor(2_000)
    await expect(warning(page)).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))
    await page.clock.runFor(1_000)
    await expect(warning(page)).toBeHidden()
    await page.clock.runFor("13:58")
    await expect(page).toHaveURL(/\/overview$/)
  })
})

test("the sign-in page says only its own sentences", async ({ page }) => {
  await page.goto("/login?error=expired")
  await expect(page.getByText("The sign-in timed out. Try again.")).toBeVisible()

  await page.goto("/login?error=Your%20account%20is%20locked.%20Call%20this%20number")
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible()
  await expect(page.getByText(/call this number/i)).toHaveCount(0)
})
