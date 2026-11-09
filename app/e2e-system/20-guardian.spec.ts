import { call } from "./support/bff"
import { REALM_PATH_LEN } from "./support/env"
import { evidence, expect, test } from "./support/fixtures"

/**
 * The realm credential, as the console tells an operator about it: the signed
 * pathLen, renewal offline (the suite takes only offline credentials), and cut
 * exactly when its delegation has lapsed -- which is a state the tree keeps
 * running in, so every spec after this one passes either way.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
test("the console reports the credential's verified chain, and whether the tree is cut", async ({ as }) => {
  const page = await as("sysadmin")
  const { status, body } = await call(page, "GET", "/guardian")
  expect(status).toBe(200)
  expect(body.adopted).toBe(true)
  expect(body.pathLen).toBe(REALM_PATH_LEN)
  expect(body.renewal).toBe("offline")
  const lapsed = Date.parse(body.notAfter) <= Date.now()
  expect(body.cut).toBe(lapsed)

  await page.goto("/protect")
  await expect(page.getByText(`${REALM_PATH_LEN} · from the verified chain`)).toBeVisible()
  const banner = page.getByText("This realm tree is disconnected from the genesis tree. Realms and nodes in it are unaffected.")
  if (lapsed) await expect(banner).toBeVisible()
  else await expect(banner).toHaveCount(0)
  await evidence(page, "09-dashboard")

  // The rail's Settings: the realm credential card links to Settings too.
  await page.getByRole("navigation", { name: "Products" }).getByRole("link", { name: "Settings", exact: true }).click()
  await page.getByRole("tab", { name: "Realm credential" }).click()
  await expect(page.getByText(`pathLen ${REALM_PATH_LEN}`)).toBeVisible()
  await evidence(page, "10-settings-realm-credential")
})
