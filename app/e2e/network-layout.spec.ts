import { expect, test } from "@playwright/test"

import { LIGHT_TONE, networkLayout, realmHue, type LayoutInput, type LayoutNode, type LayoutRealm, type Zone } from "@/components/console/protect/network-layout"

/**
 * The network map's model, without a browser: where the grid puts each realm,
 * node and line. The scene draws the model as it is, so what is true here is
 * true of the picture.
 */
test.skip(({ isMobile }) => isMobile, "the model is the same on every screen")

const realm = (id: string, parent: string | null, depth: number, createdAt: string, extra: Partial<LayoutRealm> = {}): LayoutRealm => ({
  id,
  parent,
  depth,
  name: id,
  cidr: "10.0.0.0/24",
  createdAt,
  tone: "ok",
  delegation: depth ? "delegation 80 d" : "",
  revoked: 0,
  ...extra,
})

const node = (realmId: string, name: string, extra: Partial<LayoutNode> = {}): LayoutNode => ({
  id: `n-${name}`,
  realm: realmId,
  name,
  anchor: `a-${name}`,
  genesis: realmId === "g",
  light: "online",
  word: "Connected",
  meta: "",
  tag: "",
  cred: "27 d",
  live: true,
  relayed: false,
  relay: 0,
  ...extra,
})

/** The fixture fleet's shape, with a depth-2 realm under field. */
function fleet(): LayoutInput {
  return {
    realms: [
      realm("g", null, 0, "2026-06-02"),
      realm("office", "g", 1, "2026-06-04"),
      realm("field", "g", 1, "2026-06-11"),
      realm("lab", "g", 1, "2026-07-02", { tone: "bad", delegation: "delegation 7 d · 1 Oct" }),
      realm("vehicles", "field", 2, "2026-08-01"),
    ],
    nodes: [
      ...["genesis-1", "genesis-2", "genesis-3"].map((n) => node("g", n)),
      ...["gateway-1", "gateway-2", "ws-ops-01", "ws-ops-02", "ws-ops-03", "ws-ops-04"].map((n) => node("office", n)),
      ...["uplink-1", "rugged-01", "rugged-02", "rugged-03", "rugged-04"].map((n) => node("field", n)),
      ...["bench-1", "bench-2", "bench-3"].map((n) => node("lab", n)),
      ...["truck-1", "truck-2"].map((n) => node("vehicles", n)),
    ],
    flows: [],
    folded: [],
  }
}

const whole = (n: number) => Number.isInteger(n)
const meet = (a: Zone, b: Zone) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

test("every zone, block and wire bend lands on a whole grid cell, and no two zones meet", () => {
  const m = networkLayout(fleet())
  expect(m.zones).toHaveLength(5)
  for (const z of m.zones) expect([z.x0, z.y0, z.x1, z.y1].every(whole), z.id).toBe(true)
  for (const b of m.blocks) expect(b.cell.every(whole), b.id).toBe(true)
  for (const w of m.wires) for (const p of w.path) expect(p.every(whole), w.realm).toBe(true)
  for (const a of m.zones) for (const b of m.zones) if (a !== b) expect(meet(a, b), `${a.id} and ${b.id}`).toBe(false)
})

test("a node stands one to a cell inside its zone, ordered by name, with an empty cell between", () => {
  const m = networkLayout(fleet())
  const office = m.zones.find((z) => z.id === "office")!
  expect(office.nodes).toEqual(["n-gateway-1", "n-gateway-2", "n-ws-ops-01", "n-ws-ops-02", "n-ws-ops-03", "n-ws-ops-04"])
  const cells = office.nodes.map((id) => m.blocks.find((b) => b.id === id)!.cell)
  for (const [x, y] of cells) {
    expect(x > office.x0 && x < office.x1 - 0 && y > office.y0 && y < office.y1).toBe(true)
    expect((x - office.x0) % 2, "an empty cell between").toBe(1)
  }
  expect(new Set(cells.map((c) => c.join())).size).toBe(cells.length)
})

test("the guardian realm is at the back, each level in front of the one before, a deeper realm in front of its parent", () => {
  const m = networkLayout(fleet())
  const z = (id: string) => m.zones.find((x) => x.id === id)!
  const back = (x: Zone) => x.x0 + x.y0
  const front = (x: Zone) => x.x1 + x.y1
  for (const id of ["office", "field", "lab"]) expect(back(z(id)), id).toBeGreaterThan(front(z("g")))
  expect(back(z("vehicles"))).toBeGreaterThan(front(z("field")))
})

test("a delegation runs along grid lines from its parent's zone to its realm's, and carries its days", () => {
  const m = networkLayout(fleet())
  const lab = m.wires.find((w) => w.realm === "lab")!
  expect(lab.label).toBe("delegation 7 d · 1 Oct")
  expect(lab.tone).toBe("bad")
  for (const w of m.wires) {
    for (let i = 1; i < w.path.length; i++) {
      const [a, b] = [w.path[i - 1], w.path[i]]
      expect(a[0] === b[0] || a[1] === b[1], `${w.realm} turns at right angles`).toBe(true)
    }
  }
  expect(m.wires.map((w) => w.realm).sort()).toEqual(["field", "lab", "office", "vehicles"])
})

test("a realm of 100 nodes gets a zone holding them all, overlapping no other", () => {
  const input = fleet()
  input.nodes = [...input.nodes.filter((n) => n.realm !== "lab"), ...Array.from({ length: 100 }, (_, i) => node("lab", `bench-${String(i).padStart(3, "0")}`))]
  const m = networkLayout(input)
  const lab = m.zones.find((z) => z.id === "lab")!
  expect(lab.nodes).toHaveLength(100)
  const cells = m.blocks.filter((b) => b.realm === "lab").map((b) => b.cell)
  expect(new Set(cells.map((c) => c.join())).size).toBe(100)
  for (const [x, y] of cells) expect(x > lab.x0 && x < lab.x1 && y > lab.y0 && y < lab.y1).toBe(true)
  for (const z of m.zones) if (z !== lab) expect(meet(z, lab), z.id).toBe(false)
})

test("each realm has its own colour, clear of the critical red and the online cyan, and a realm made later moves no other's", () => {
  const m = networkLayout(fleet())
  const hues = m.zones.map((z) => z.hue)
  expect(new Set(hues).size).toBe(hues.length)
  for (const h of hues) {
    expect(h >= 330 || h < 55, `${h} is not red`).toBe(false)
    expect(h >= 190 && h < 240, `${h} is not cyan`).toBe(false)
  }
  const input = fleet()
  input.realms.push(realm("depot", "g", 1, "2026-09-30"))
  const later = networkLayout(input)
  for (const z of m.zones) expect(later.zones.find((x) => x.id === z.id)!.hue, z.id).toBe(z.hue)
  expect(hues).not.toContain(later.zones.find((z) => z.id === "depot")!.hue)
  expect(realmHue(0)).toBe(285)
})

test("each light shows in its tone: online the accent, expiring and expired and blocked the critical, silent unlit", () => {
  expect(LIGHT_TONE).toEqual({ online: "ok", expiring: "warn", expired: "bad", blocked: "bad", silent: "muted" })
})
