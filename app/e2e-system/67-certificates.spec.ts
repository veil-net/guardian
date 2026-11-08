import { call } from "./support/bff"
import { eventually } from "./support/docker"
import { HOST } from "./support/env"
import { evidence, expect, rail, test } from "./support/fixtures"

/**
 * Certificates on the sealed stack, made and checked by the conflux the API
 * runs, in FIPS 140-3 mode: an admin makes an authority in the console, a
 * manager issues a server certificate with a key made here and takes the key
 * away once, anyone fetches the authority's list through caddy with no
 * session, and an admin revokes, which publishes the list again.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })

const AUTHORITY = "System Suite"
const SLUG = "system-suite"
const CN = `certs.${HOST}`

test("the conflux this stack runs makes certificates", async ({ as }) => {
  const aud = await as("aud")
  const { status, body } = await call(aud, "GET", "/pki/toolkit")
  expect(status).toBe(200)
  expect(body).toMatchObject({ available: true, reason: null })
})

test("an admin makes a two-tier ML-DSA authority in the console", async ({ as }) => {
  const adm = await as("sysadmin")
  await adm.goto("/manage/authorities")
  await adm.getByRole("button", { name: "New authority" }).click()
  const d = adm.getByRole("dialog", { name: "New authority" })
  await d.getByLabel("Name", { exact: true }).fill(AUTHORITY)
  for (let i = 0; i < 3; i++) await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Create authority" }).click()
  const card = adm.getByRole("region", { name: AUTHORITY })
  await expect(card.getByText("Fully post-quantum")).toBeVisible()
  await expect(card.getByText(`${AUTHORITY} Root CA`, { exact: true })).toBeVisible()
  await expect(card.getByText(`${AUTHORITY} Issuing CA`, { exact: true })).toBeVisible()
  await evidence(adm, "67-certificates-authority")
})

test("its list and chain are public through caddy, signing nothing", async ({ as }) => {
  const usr = await as("usr")
  const crl = await usr.request.get(`/ca/${SLUG}/ca.crl`, { failOnStatusCode: false })
  expect(crl.status()).toBe(200)
  expect(crl.headers()["content-type"]).toBe("application/pkix-crl")
  expect((await crl.body())[0]).toBe(0x30)
  const chain = await usr.request.get(`/ca/${SLUG}/chain.pem`, { failOnStatusCode: false })
  expect(chain.status()).toBe(200)
  const pem = await chain.text()
  expect(pem.match(/BEGIN CERTIFICATE/g)).toHaveLength(2)
  expect(pem).not.toContain("PRIVATE KEY")
  // Only the four files: anything else under /ca is the console's, which knows no such page.
  expect((await usr.request.post(`/ca/${SLUG}/ca.crl`, { failOnStatusCode: false })).status()).not.toBe(200)
})

test("a manager issues with a key made here, and takes the key away once", async ({ as }) => {
  const mgr = await as("mgr")
  await mgr.goto("/manage/certificates")
  await mgr.getByRole("button", { name: "Issue certificate" }).click()
  const d = mgr.getByRole("dialog", { name: "Issue certificate" })
  await d.getByText("Generate a key pair").click()
  await d.getByLabel("PKCS#12 passphrase").fill("system suite passphrase")
  await d.getByLabel("Again").fill("system suite passphrase")
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByLabel("Common name").fill(CN)
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByText(`${AUTHORITY} Issuing CA`).click()
  await d.getByRole("button", { name: "Next" }).click()
  await d.getByRole("button", { name: "Issue certificate" }).click()

  const done = mgr.getByRole("dialog", { name: "Issued" })
  const download = mgr.waitForEvent("download")
  await done.getByRole("button", { name: `Download ${CN}.p12` }).click()
  expect((await download).suggestedFilename()).toBe(`${CN}.p12`)
  await evidence(mgr, "67-certificates-issued")
  await done.getByRole("button", { name: "Open certificate" }).click()
  const sheet = mgr.locator("[data-slot=sheet-content]")
  await expect(sheet.getByText("made here, handed over once; guardian keeps no copy")).toBeVisible()
  await sheet.getByRole("tab", { name: "Chain" }).click()
  await expect(sheet.getByText("ML-DSA from the root to the leaf. Nothing in this chain could be forged by a quantum computer.")).toBeVisible()
  await expect(sheet.getByText(/^Verified at .* as a server, against CRL 1: not revoked\.$/)).toBeVisible()

  // The API keeps no key: no answer of its carries one.
  const list = await call(mgr, "GET", "/pki/certificates")
  expect(JSON.stringify(list.body)).not.toMatch(/PRIVATE KEY|pkcs12/)
})

test("the endpoint it is served on is probed from the stack", async ({ as }) => {
  const aud = await as("aud")
  const probed = await eventually(
    `${CN}:443 probed`,
    async () => {
      const { status, body } = await call(aud, "GET", "/pki/endpoints")
      if (status !== 200) return null
      const e = (body as { host: string; port: number; probedAt: string | null }[]).find((x) => x.host === CN && x.port === 443)
      return e?.probedAt ? e : null
    },
    60_000
  )
  expect(probed).toBeTruthy()

  // Discover lists it, with what the probe saw.
  await aud.goto("/discover/endpoints")
  await aud.getByRole("searchbox", { name: "Search endpoints" }).fill(CN)
  await expect(aud.locator("table tbody tr").filter({ hasText: `${CN}:443` })).toBeVisible()
  await expect(aud.getByRole("button", { name: "Watch endpoint" })).toHaveCount(0)
  await evidence(aud, "67-certificates-endpoint")
})

test("an admin revokes it, and the list published says so", async ({ as }) => {
  const adm = await as("sysadmin")
  await adm.goto("/manage/certificates")
  await adm.getByRole("searchbox", { name: "Search certificates" }).fill(CN)
  await adm.getByRole("button", { name: new RegExp(`^Open ${CN.replaceAll(".", "\\.")}`) }).first().click()
  await adm.locator("[data-slot=sheet-content]").getByRole("button", { name: "Revoke" }).click()
  const d = adm.getByRole("dialog", { name: `Revoke ${CN}?` })
  await d.getByLabel(/^Type .* to confirm$/).fill(CN)
  await d.getByRole("button", { name: "Revoke certificate" }).click()
  await expect(adm.getByRole("dialog", { name: "Revoked" }).getByText(/List 2 published/)).toBeVisible()
  await evidence(adm, "67-certificates-revoked")

  const authorities = await call(adm, "GET", "/pki/authorities")
  const mine = (authorities.body as { name: string; crl: { number: number; revoked: number } }[]).find((a) => a.name === AUTHORITY)
  expect(mine?.crl).toMatchObject({ number: 2, revoked: 1 })
})

test("an auditor reads the record; a user is refused it, and offered no way to it", async ({ as }) => {
  const aud = await as("aud")
  const events = await call(aud, "GET", "/pki/events")
  expect(events.status).toBe(200)
  const actions = (events.body.items as { action: string }[]).map((e) => e.action)
  for (const a of ["authority-created", "issued", "revoked"]) expect(actions).toContain(a)
  // And Manage's Activity says it, by whom.
  await aud.goto("/manage/activity?record=certificates")
  const record = aud.getByRole("main").getByRole("table")
  await expect(record.getByRole("row").filter({ hasText: `Created certificate authority ${AUTHORITY}` })).toContainText("Done")
  await expect(record.getByRole("row").filter({ hasText: `Revoked ${CN}` }).first()).toContainText("Done")
  await expect(aud.getByRole("link", { name: "Certificates CSV" })).toHaveAttribute("href", "/api/guardian/pki/events.csv?")

  const usr = await as("usr")
  expect((await call(usr, "GET", "/pki/certificates")).status).toBe(403)
  await usr.goto("/overview")
  // Certificates are Manage's, an auditor's product: a user's rail leaves it out.
  await expect(rail(usr).getByRole("link", { name: "Manage", exact: true })).toHaveCount(0)
})
