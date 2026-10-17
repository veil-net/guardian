import { expect, type Page } from "@playwright/test"

import { evidence } from "./evidence"
import { save, type Person } from "./state"
import { freshCode } from "./totp"

/**
 * Where Keycloak says why it stopped someone: a field's error, or the page's
 * alert. Not the system-use notice, which is an alert too, and comes first.
 */
const REFUSAL = "#input-error, [id^=input-error], .kc-feedback-text, .pf-v5-c-alert:not(#guardian-banner)"

/**
 * Types a secret — a password, a one-time code — without putting it in the
 * report. Playwright titles a fill step `Fill "<value>"`, the HTML report keeps
 * every title, and the report leaves the run as an artifact. Set through the
 * page instead, with the events typing raises, the step is a bare "Evaluate".
 */
async function fillSecret(page: Page, selector: string, value: string): Promise<void> {
  await page.locator(selector).evaluate((el, v) => {
    const input = el as HTMLInputElement
    input.value = v
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }, value)
}

/** What a person ticks under the system-use notice (keycloak/themes/guardian). */
export const CONSENT = "I have read this notice and consent to its conditions"

/**
 * Signing in through Keycloak's own pages, as a person would: the console's
 * sign-in link, consent to the system-use notice, the username and password,
 * then whatever Keycloak asks for on the way — setting up a one-time code and
 * choosing a password at the first sign-in (in that order, by the realm's
 * priorities), a code every time after.
 * Whatever is chosen or enrolled is recorded against the person.
 */
export async function signIn(
  page: Page,
  person: Person,
  opts: { wrongCodeFirst?: boolean; shots?: string } = {}
): Promise<void> {
  await page.goto("/login")
  await page.getByRole("link", { name: "Sign in" }).click()
  await page.waitForURL(/\/auth\/realms\/guardian\//)
  await consent(page)
  await page.fill("#username", person.username)
  await fillSecret(page, "#password", person.password)
  if (opts.shots) await evidence(page, `${opts.shots}-a-sign-in`)
  await page.click("#kc-login")

  for (let i = 0; i < 6; i++) {
    await page.waitForLoadState("domcontentloaded")
    if (!page.url().includes("/auth/")) break

    if (await page.locator("#mode-manual").count()) {
      // Mobile Authenticator Setup: the key as text rather than a QR code.
      await page.click("#mode-manual")
      if (opts.shots) await evidence(page, `${opts.shots}-b-one-time-code`, [page.locator("#kc-totp-secret-key, img")])
      const secret = ((await page.locator("#kc-totp-secret-key").textContent()) ?? "").replace(/\s+/g, "")
      person.totp = secret
      const { code, step } = await freshCode(person)
      await fillSecret(page, "#totp", code)
      await page.fill("#userLabel", "system suite")
      await page.click("#saveTOTPBtn")
      person.step = step
      record(person)
    } else if (await page.locator("#password-new").count()) {
      const chosen = choosePassword()
      await fillSecret(page, "#password-new", chosen)
      await fillSecret(page, "#password-confirm", chosen)
      if (opts.shots) await evidence(page, `${opts.shots}-c-new-password`)
      await page.click("#kc-submit")
      person.password = chosen
      record(person)
    } else if (await page.locator("#otp").count()) {
      if (opts.wrongCodeFirst) {
        opts.wrongCodeFirst = false
        await page.fill("#otp", "000000")
        await page.click("#kc-login")
        await expect(page.getByText(/Invalid authenticator code/i)).toBeVisible()
        if (opts.shots) await evidence(page, `${opts.shots}-wrong-code`)
        continue
      }
      const { code, step } = await freshCode(person)
      await fillSecret(page, "#otp", code)
      await page.click("#kc-login")
      person.step = step
      record(person)
    } else {
      const error = await page
        .locator(REFUSAL)
        .first()
        .textContent({ timeout: 3_000 })
        .catch(() => null)
      throw new Error(`Keycloak stopped ${person.username} at ${page.url()}: ${error?.trim() ?? "no message"}`)
    }
  }
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/") && !url.pathname.startsWith("/login"))
}

/**
 * Reaches Keycloak's answer to a sign-in that must not succeed — a disabled
 * account, a deleted one, a wrong password — and returns what it said.
 */
export async function refusedSignIn(page: Page, username: string, password: string): Promise<string> {
  await page.goto("/login")
  await page.getByRole("link", { name: "Sign in" }).click()
  await page.waitForURL(/\/auth\/realms\/guardian\//)
  await consent(page)
  await page.fill("#username", username)
  await fillSecret(page, "#password", password)
  await page.click("#kc-login")
  await page.waitForLoadState("domcontentloaded")
  expect(page.url()).toContain("/auth/")
  const message = page.locator(REFUSAL).first()
  return ((await message.textContent({ timeout: 10_000 }).catch(() => null)) ?? "").trim()
}

/**
 * Ticks the system-use notice's consent, which the profile's banner puts
 * before the sign-in form. 10-accounts proves the notice is there; this only
 * gets past it.
 */
async function consent(page: Page) {
  const box = page.getByRole("checkbox", { name: CONSENT })
  if (await box.count()) await box.check()
}

function record(person: Person) {
  save((s) => {
    s.people[person.username] = { ...s.people[person.username], ...person }
  })
}

/**
 * A password the strictest profile takes (us-dod: fifteen characters, every
 * class, five remembered), and never one used before.
 */
function choosePassword(): string {
  const tail = Math.random().toString(36).slice(2, 10)
  return `Sys-${tail}-Pa55word!${Date.now() % 100_000}`
}
