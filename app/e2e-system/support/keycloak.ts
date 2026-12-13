import { expect, type Page } from "@playwright/test"

import { consent, fillSecret, fillSignIn } from "../../e2e/shared"
import { docker } from "./docker"
import { secret, service } from "./env"
import { evidence } from "./evidence"
import { save, type Person } from "./state"
import { freshCode } from "./totp"

/**
 * Where Keycloak says why it stopped someone: a field's error, or the page's
 * alert. Not the system-use notice, which is an alert too, and comes first.
 */
const REFUSAL = "#input-error, [id^=input-error], .kc-feedback-text, .pf-v5-c-alert:not(#guardian-banner)"

/**
 * Signing in through Keycloak's own pages, as a person would: the console's
 * sign-in link, consent to the system-use notice, the username and password,
 * then whatever Keycloak asks for on the way — setting up a one-time code and
 * choosing a password at the first sign-in (in that order, by the realm's
 * priorities), a code every time after.
 * Whatever is chosen or enrolled is recorded against the person. With
 * `atForm`, the page has already been sent to Keycloak's form by a link of its
 * own, and comes back wherever that link said.
 */
export async function signIn(
  page: Page,
  person: Person,
  opts: { wrongCodeFirst?: boolean; shots?: string; atForm?: boolean } = {}
): Promise<void> {
  if (opts.atForm) {
    // Reached by a link of the page's own, such as an AI client's approval page.
    await page.waitForURL(/\/auth\/realms\/guardian\//)
    await consent(page)
    await page.fill("#username", person.username)
    await fillSecret(page, "#password", person.password)
  } else {
    await fillSignIn(page, person.username, person.password)
  }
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
  await fillSignIn(page, username, password)
  await page.click("#kc-login")
  await page.waitForLoadState("domcontentloaded")
  expect(page.url()).toContain("/auth/")
  const message = page.locator(REFUSAL).first()
  return ((await message.textContent({ timeout: 10_000 }).catch(() => null)) ?? "").trim()
}

/**
 * Keycloak's admin CLI, as the bootstrap admin, in Keycloak's own container:
 * `lines`, each a shell line calling `kc` (kcadm.sh on a config of the run's
 * own, removed after), one after another once signed in. The passwords go in
 * on stdin, never on docker's command line, and on to kcadm through its own
 * environment variables, never its arguments, as setup.sh hands them over:
 * any process on the host can read another's arguments. What it printed, and
 * the status of the first line that failed (0 when none did): the rest are not
 * run, and the config is removed either way.
 */
export function kcadm(lines: string[]): { code: number; out: string } {
  const config = "/tmp/system-kcadm.config"
  return docker(
    [
      "exec", "-i", service("keycloak"), "bash", "-c",
      [
        `trap 'rm -f ${config}' EXIT`,
        "read -r KC_PW; read -r KC_TS",
        "set -e",
        'export KC_CLI_TRUSTSTORE_PASSWORD="$KC_TS" KC_CLI_PASSWORD="$KC_PW"',
        `kc() { /opt/keycloak/bin/kcadm.sh "$@" --config ${config}; }`,
        "kc config truststore /opt/keycloak/tls/truststore.p12 >/dev/null",
        "kc config credentials --server https://localhost:8443/auth --realm master --user bootstrap-admin >/dev/null 2>&1",
        ...lines,
      ].join("\n"),
    ],
    { input: `${secret("keycloak_bootstrap_password")}\n${secret("keycloak_truststore_password")}\n` }
  )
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
