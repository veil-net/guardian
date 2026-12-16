import { asRole, expect, expectRefusal, test } from "./fixtures"

/**
 * The fixture console answers each role as the API does: what the round-1
 * audit found it answering otherwise. The console's own tests lean on it.
 */

test("a user asks for flow records in a realm none of their nodes is in, and it is not found (F1)", async ({ page }) => {
  await asRole(page, "user")
  expectRefusal(page, 404)
  await page.goto("/overview")
  const answer = await page.request.get("/api/guardian/realms/lab/flow-records/coverage")
  expect(answer.status()).toBe(404)
})

test("a revoked node is never handed to a new user (F1)", async ({ page, baseURL }) => {
  await asRole(page, "manager")
  await page.goto("/overview")
  const answer = await page.request.post("/api/guardian/realms/field/nodes/n-rugged-05/owner-account", {
    headers: { origin: new URL(baseURL!).origin },
    data: { username: "z.ray", firstName: "Zed", lastName: "Ray" },
  })
  expect(answer.status()).toBe(409)
  expect((await answer.json()).message).toBe("rugged-05 is revoked, so it is not handed to anyone: make the user with a running node.")
})
