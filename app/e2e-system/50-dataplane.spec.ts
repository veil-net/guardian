import { eventually } from "./support/docker"
import { expect, test } from "./support/fixtures"
import { INTO_TUN, Machine } from "./support/machine"
import { load } from "./support/state"

/**
 * What the overlay carries, and what it refuses. Every service binds to its
 * machine's overlay address alone, so an answer is proof the overlay carried
 * the request; and every refusal here is anchor's policy, not a missing route:
 *
 * - **another compartment, same realm**: `finance` shares office's range and
 *   its routes, and holds a different taint;
 * - **another realm**: every member routes the whole tree's /48 into its TUN,
 *   so a packet for lab's overlay IPv6 address goes in and is refused there.
 *   (Its IPv4 range is not routed at all, which is said too.)
 * - **the genesis tier**: data flows within one realm and nowhere else.
 */

// Each test builds on the one before: after a failure, the rest are skipped.
test.describe.configure({ mode: "serial" })
const client = new Machine("client")
const lab2 = new Machine("lab-2")

test("members of one realm and one compartment reach each other's services", async () => {
  const n = load().nodes
  await eventually(
    "client fetches web's page over the overlay",
    () => client.run(["curl", "-fsS", "--max-time", "5", `http://${n.web.address}/`]).out.trim() === "web",
    120_000
  )
  const echo = client.run(["sh", "-c", `printf 'hello\\n' | socat -T 3 - TCP:${n.db.address}:5432,connect-timeout=5`])
  expect(echo.out.trim()).toBe("hello")
  await eventually(
    "lab-2 resolves through lab-1, over UDP",
    () => lab2.run(["dig", "+short", "+time=3", "+tries=1", `@${n["lab-1"].address}`, "web.lab.test"]).out.trim() === "10.30.0.99",
    90_000
  )
})

test("the overlay refuses another compartment, another realm and the genesis tier", async () => {
  const n = load().nodes
  const v6 = (name: string) => new Machine(name).status()!.overlay6

  // Another compartment: routed, and refused.
  expect(client.run(["curl", "-fsS", "--max-time", "5", `http://${n.finance.address}/`]).code, "client → finance").not.toBe(0)
  expect(client.run(["ping", "-c", "2", "-W", "2", n.finance.address!]).code, "client ⇢ finance").not.toBe(0)

  // Another realm, by the overlay address the tree's /48 routes to it.
  expect(client.run(["ip", "-6", "route", "get", v6("lab-1")]).out, "lab's address goes into the TUN").toMatch(INTO_TUN)
  expect(client.run(["ping", "-6", "-c", "2", "-W", "2", v6("lab-1")]).code, "client ⇢ lab-1 over IPv6").not.toBe(0)
  expect(client.run(["curl", "-fsS", "--max-time", "5", `http://[${v6("lab-1")}]/`]).code).not.toBe(0)
  expect(client.run(["ping", "-c", "1", "-W", "2", n["lab-1"].address!]).out, "lab's IPv4 range is not routed").toMatch(/unreachable|100% packet loss/i)

  // The genesis tier.
  expect(client.run(["ping", "-6", "-c", "2", "-W", "2", v6("genesis-1")]).code, "client ⇢ genesis-1").not.toBe(0)

  // While, inside one realm and compartment, the same probe answers.
  expect(client.run(["ping", "-6", "-c", "2", "-W", "3", v6("web")]).code, "client ⇢ web over IPv6").toBe(0)
})
