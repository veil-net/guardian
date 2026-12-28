import { expect, test } from "@playwright/test"

import { isFleetPage } from "@/components/console/fleet-poller"

// Pure route predicate: one project reads it.
test.skip(({ isMobile }) => isMobile, "the same route matcher on every screen")

test("isFleetPage matches Overview and /network/* fleet routes and rejects legacy /protect and unrelated routes", () => {
  for (const path of [
    "/overview",
    "/network",
    "/network/nodes",
    "/network/telemetry",
    "/network/access",
    "/network/realms/office",
    "/network/realms/lab",
  ]) {
    expect(isFleetPage(path), path).toBe(true)
  }

  for (const path of [
    "/protect",
    "/protect/nodes",
    "/protect/realms/office",
    "/network/realms",
    "/network/realms/office/extra",
    "/network/policies",
    "/network/renewals",
    "/discover",
    "/defence",
    "/data",
    "/manage",
    "/audit",
    "/settings",
  ]) {
    expect(isFleetPage(path), path).toBe(false)
  }
})
