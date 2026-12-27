/**
 * What every browser suite does alike -- this directory's, against the fixture
 * console, `e2e-system/` and `e2e-live/`: getting around the console as a
 * person would, and signing in through Keycloak's own pages with no secret in
 * the report.
 */
import { expect, type Page } from "@playwright/test"

export const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/** The phone's tab bar: the products the role may use. */
export const tabBar = (page: Page) => page.locator("nav[data-slot=tab-bar]")

/** A wide screen's sidebar: the rail of products, and beside it the current product's pages. */
export const sidebar = (page: Page) => page.locator("[data-slot=sidebar-container]")

/** A wide screen's rail: the products, and Stack & compliance and Settings at its foot. */
export const rail = (page: Page) => sidebar(page).getByRole("navigation", { name: "Products", exact: true })

/** A product's own pages: the sidebar beside the rail on a wide screen, the list on its overview on a phone. */
export const productPages = (page: Page, product: string) =>
  isMobile(page)
    ? page.getByRole("navigation", { name: `${product} pages`, exact: true })
    : sidebar(page).getByRole("navigation", { name: product, exact: true })

/**
 * Goes to a product, and to one of its pages, as a person would: the rail and
 * the sidebar on a wide screen; the tab bar and the product's page list on a
 * phone. A page's link may carry a count after its name.
 */
export async function openPage(page: Page, product: string, title?: string) {
  const products = isMobile(page) ? tabBar(page) : rail(page)
  await products.getByRole("link", { name: product, exact: true }).click()
  if (!title) return
  if (isMobile(page)) {
    const slug = product === "Discovery" ? "discover" : product.toLowerCase()
    await expect(page).toHaveURL(new RegExp(`/${slug}$`))
  }
  await productPages(page, product).getByRole("link", { name: new RegExp(`^${title}( |$)`) }).click()
}

/**
 * Types a secret — a password, a one-time code — without putting it in the
 * report. Playwright titles a fill step `Fill "<value>"`, the HTML report keeps
 * every title, and a report can leave the machine (the system suite's is a CI
 * artifact). Set through the page instead, with the events typing raises, the
 * step is a bare "Evaluate".
 */
export async function fillSecret(page: Page, selector: string, value: string): Promise<void> {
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
 * Ticks the system-use notice's consent, which the profile's banner puts
 * before the sign-in form, where it shows one. The system suite's 10-accounts
 * proves the notice is there; this only gets past it.
 */
export async function consent(page: Page) {
  const box = page.getByRole("checkbox", { name: CONSENT })
  if (await box.count()) await box.check()
}

/**
 * Keycloak's sign-in form, filled in as a person would reach it: the console's
 * sign-in link, consent to the system-use notice, then the username and the
 * password. Pressing "Sign in" is the caller's, as is whatever Keycloak answers.
 */
export async function fillSignIn(page: Page, username: string, password: string) {
  await page.goto("/login")
  // A standalone stack's "Sign in", and nothing else: the accounts the suites
  // sign in as are in its Keycloak (setup.sh seeds test users in standalone
  // mode only), and a brokered stack's "Sign in with agency SSO" leads to the
  // agency, which holds none of them.
  await page.getByRole("link", { name: "Sign in", exact: true }).click()
  await fillSignInForm(page, username, password)
}

/**
 * Keycloak's sign-in form, however the page was sent to it: consent to the
 * system-use notice, then the username and the password.
 */
export async function fillSignInForm(page: Page, username: string, password: string) {
  await page.waitForURL(/\/auth\/realms\/guardian\//)
  await consent(page)
  await page.fill("#username", username)
  await fillSecret(page, "#password", password)
}
