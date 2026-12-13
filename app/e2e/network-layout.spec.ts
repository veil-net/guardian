import { expect, test } from "@playwright/test"

import {
  arc,
  back,
  HEIGHT,
  LIGHT_TONE,
  networkLayout,
  trailLines,
  realmHue,
  worseTone,
  type LayoutInput,
  type LayoutNode,
  type LayoutRealm,
  type Zone,
} from "@/components/console/protect/network-layout"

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
  finding: null,
  cred: "27 d",
  credTone: "default",
  silent: false,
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
    expect(x > office.x0 && x < office.x1 && y > office.y0 && y < office.y1).toBe(true)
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
    expect(h >= 180 && h < 250, `${h} is not cyan`).toBe(false)
  }
  for (let i = 0; i < 24; i++) expect(realmHue(i) >= 180 && realmHue(i) < 250, `realm ${i}'s ${realmHue(i)} is not cyan`).toBe(false)
  const input = fleet()
  input.realms.push(realm("depot", "g", 1, "2026-09-30"))
  const later = networkLayout(input)
  for (const z of m.zones) expect(later.zones.find((x) => x.id === z.id)!.hue, z.id).toBe(z.hue)
  expect(hues).not.toContain(later.zones.find((z) => z.id === "depot")!.hue)
  expect(realmHue(0)).toBe(285)
})

test("each light shows in its tone: online the accent, expiring the high, expired and blocked the critical, silent the muted", () => {
  expect(LIGHT_TONE).toEqual({ online: "ok", expiring: "warn", expired: "bad", blocked: "bad", silent: "muted" })
})

test("archiving a realm moves no other realm's colour", () => {
  const input = fleet()
  input.realms.push(realm("old", "g", 1, "2026-06-03"))
  const before = networkLayout(input)
  const after = networkLayout({ ...fleet(), gone: [{ id: "old", createdAt: "2026-06-03" }] })
  for (const z of after.zones) expect(z.hue, z.id).toBe(before.zones.find((x) => x.id === z.id)!.hue)
})

/** Each node's cell from its zone's corner. */
const slots = (m: ReturnType<typeof networkLayout>, realmId: string) => {
  const z = m.zones.find((x) => x.id === realmId)!
  return new Map(m.blocks.filter((b) => b.realm === realmId).map((b) => [b.id, `${b.cell[0] - z.x0},${b.cell[1] - z.y0}`]))
}

test("a node added moves no node named before it, and grows its zone only when its square is full", () => {
  const before = networkLayout(fleet())
  const input = fleet()
  input.nodes.push(node("office", "zz-new"))
  const after = networkLayout(input)
  const [z0, z1] = [before, after].map((m) => m.zones.find((z) => z.id === "office")!)
  expect([z1.x1 - z1.x0, z1.y1 - z1.y0]).toEqual([z0.x1 - z0.x0, z0.y1 - z0.y0])
  const [s0, s1] = [slots(before, "office"), slots(after, "office")]
  for (const [id, at] of s0) expect(s1.get(id), id).toBe(at)
  const mid = fleet()
  mid.nodes.push(node("office", "gateway-3"))
  const s2 = slots(networkLayout(mid), "office")
  for (const id of ["n-gateway-1", "n-gateway-2"]) expect(s2.get(id), id).toBe(s0.get(id))
  // Nine fill its square; the tenth grows it.
  const full = fleet()
  full.nodes.push(...["zz-1", "zz-2", "zz-3"].map((n) => node("office", n)))
  const z9 = networkLayout(full).zones.find((z) => z.id === "office")!
  full.nodes.push(node("office", "zz-4"))
  const z10 = networkLayout(full).zones.find((z) => z.id === "office")!
  expect(z9.x1 - z9.x0).toBe(z0.x1 - z0.x0)
  expect(z10.x1 - z10.x0).toBe(z0.x1 - z0.x0 + 2)
})

/** Every cell a path passes through. */
function walk(path: [number, number][]) {
  const out: [number, number][] = [path[0]]
  for (let i = 1; i < path.length; i++) {
    let [x, y] = path[i - 1]
    const [tx, ty] = path[i]
    while (x !== tx || y !== ty) {
      x += Math.sign(tx - x)
      y += Math.sign(ty - y)
      out.push([x, y])
    }
  }
  return out
}

/** A fixed stream of numbers in [0, 1), the same on every run. */
function seeded(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

test("a delegation runs through no other realm's zone, over 300 trees of every shape", () => {
  const rand = seeded(7)
  const crossed: string[] = []
  for (let t = 0; t < 300; t++) {
    const realms = [realm("g", null, 0, "2026-06-01")]
    const count = 1 + Math.floor(rand() * 24)
    for (let i = 1; i <= count; i++) {
      const parent = realms[Math.floor(rand() * realms.length)]
      realms.push(realm(`r${i}`, parent.id, parent.depth + 1, `2026-06-01T00:${String(i).padStart(2, "0")}`))
    }
    const nodes = realms.flatMap((r) => Array.from({ length: Math.floor(rand() ** 3 * 120) }, (_, i) => node(r.id, `${r.id}-${String(i).padStart(3, "0")}`)))
    const folded = realms.filter(() => rand() < 0.2).map((r) => r.id)
    const m = networkLayout({ realms, nodes, flows: [], folded })
    for (const w of m.wires) {
      const r = realms.find((x) => x.id === w.realm)!
      for (const z of m.zones) {
        if (z.id === w.realm || z.id === r.parent) continue
        if (walk(w.path).some(([x, y]) => x > z.x0 && x < z.x1 && y > z.y0 && y < z.y1)) crossed.push(`tree ${t}: ${w.realm}'s wire through ${z.id}`)
      }
    }
  }
  expect(crossed).toEqual([])
})

test("a tower stacks its nodes calmest first and is tagged worst first, and its realm takes its worst light", () => {
  const input = fleet()
  const lights: Record<string, Partial<LayoutNode>> = {
    "gateway-1": { light: "blocked", tag: "blocked" },
    "gateway-2": { light: "silent", tag: "silent · 3 d left", silent: true, live: false },
    "ws-ops-01": { light: "expiring", tag: "3 d left" },
    "ws-ops-02": { light: "expired", tag: "expired" },
  }
  input.nodes = input.nodes.map((n) => ({ ...n, ...lights[n.name] }))
  const open = networkLayout(input)
  expect(open.zones.find((z) => z.id === "office")!.light).toBe("blocked")
  expect(open.zones.find((z) => z.id === "field")!.light).toBe("online")
  const tower = networkLayout({ ...input, folded: ["office"] }).blocks.find((b) => b.id === "realm:office")!
  expect(tower.storeys).toEqual(["online", "online", "expiring", "silent", "expired", "blocked"])
  expect(tower.light).toBe("blocked")
  expect(tower.tag).toBe("blocked · expired · silent · expiring")
})

test("a node with an open finding keeps its tag and its finding's tone on its block, and its realm's tower says it too", () => {
  const input = fleet()
  const found: Record<string, Partial<LayoutNode>> = {
    "ws-ops-02": { tag: "critical finding", finding: "bad" },
    "gateway-1": { light: "expiring", tag: "3 d left · medium finding", finding: "default" },
  }
  input.nodes = input.nodes.map((n) => ({ ...n, ...found[n.name] }))
  const open = networkLayout(input)
  const block = (id: string) => open.blocks.find((b) => b.id === id)!
  expect(block("n-ws-ops-02")).toMatchObject({ light: "online", tag: "critical finding", finding: "bad" })
  expect(block("n-gateway-1")).toMatchObject({ light: "expiring", tag: "3 d left · medium finding", finding: "default" })
  expect(block("n-ws-ops-01").finding).toBeNull()
  // The mark beside a tag is the worse of its light's tone and its finding's.
  expect(worseTone(LIGHT_TONE.online, "bad")).toBe("bad")
  expect(worseTone(LIGHT_TONE.expiring, "default")).toBe("warn")
  // A medium finding on an online node is the page's colour, which the tag still draws as a mark (network-view.spec).
  expect(worseTone(LIGHT_TONE.online, "default")).toBe("default")
  expect(worseTone(LIGHT_TONE.online, null)).toBe("ok")
  const tower = networkLayout({ ...input, folded: ["office"] }).blocks.find((b) => b.id === "realm:office")!
  expect(tower.tag).toBe("expiring · 2 with findings")
  expect(tower.finding).toBe("bad")
})

test("a node with telemetry off puts no silent on its realm's tower", () => {
  const input = fleet()
  input.nodes = input.nodes.map((n) => (n.name === "ws-ops-01" ? { ...n, live: false } : n))
  const tower = networkLayout({ ...input, folded: ["office"] }).blocks.find((b) => b.id === "realm:office")!
  expect(tower.tag).toBe("")
  expect(tower.light).toBe("online")
})

/** A flow `from` reported with `to`, opened by `from` unless said: `opener` names the end that opened it, or null for neither known. */
const flow = (from: string, to: string, bytes: number, opener: string | null = from) => ({
  node: `n-${from}`,
  peer: `a-${to}`,
  bytes,
  client: opener === null ? null : `a-${opener}`,
})

test("a flow's trail runs from the node that opened it to the one serving it, both ways where each opened one, and still where neither is known", () => {
  const input = fleet()
  input.flows = [
    // Reported by the server: uplink-1 opened it.
    flow("gateway-1", "uplink-1", 100, "uplink-1"),
    // Each opened one, reported by either.
    flow("ws-ops-01", "ws-ops-02", 60),
    flow("ws-ops-02", "ws-ops-01", 40),
    // Neither end known to have opened it.
    flow("rugged-01", "rugged-02", 30, null),
  ]
  const m = networkLayout(input)
  const cell = (id: string) => m.blocks.find((x) => x.id === id)!.cell
  const mid = (id: string) => [cell(id)[0] + 0.5, cell(id)[1] + 0.5]
  const trail = (x: string, y: string) => m.flows.find((f) => [f.a, f.b].sort().join() === [`n-${x}`, `n-${y}`].sort().join())!

  const opened = trail("gateway-1", "uplink-1")
  expect([opened.from, opened.to, opened.both, opened.moving]).toEqual(["n-uplink-1", "n-gateway-1", false, true])
  expect(opened.path).toEqual([mid("n-uplink-1"), mid("n-gateway-1")])

  const each = trail("ws-ops-01", "ws-ops-02")
  expect([each.both, each.moving]).toEqual([true, true])
  expect(each.path).toEqual([mid(each.from), mid(each.to)])

  const unknown = trail("rugged-01", "rugged-02")
  expect([unknown.both, unknown.moving]).toEqual([false, false])

  // Whichever end's report is read first.
  expect(networkLayout({ ...input, flows: [...input.flows].reverse() }).flows).toEqual(m.flows)

  // What the scene draws: a light from the opener's block top to the server's, and back as well where each opened one.
  const top = (id: string) => (id === "n-uplink-1" ? 0.9 : 0.5)
  const ends = (line: number[]) => [line.slice(0, 3), line.slice(-3)]
  const one = trailLines(opened, top)
  expect(one.moving).toHaveLength(1)
  expect(ends(one.moving[0])).toEqual([
    [...mid("n-uplink-1").slice(0, 1), 0.9, mid("n-uplink-1")[1]],
    [...mid("n-gateway-1").slice(0, 1), 0.5, mid("n-gateway-1")[1]],
  ])
  const two = trailLines(each, () => 0.5)
  expect(two.moving).toHaveLength(2)
  expect(ends(two.moving[1])).toEqual([...ends(two.moving[0])].reverse())
  expect(trailLines(unknown, () => 0.5).moving).toEqual([])
})

test("a line from its far end is the same segments, each the other way round, last first", () => {
  const line = arc([0.5, 0.9, 0.5], [4.5, 0.5, 2.5])
  const reversed = back(line)
  expect(reversed).toHaveLength(line.length)
  const segs = (l: number[]) => Array.from({ length: l.length / 6 }, (_, i) => l.slice(i * 6, i * 6 + 6))
  expect(segs(reversed)).toEqual(segs(line).reverse().map((s) => [...s.slice(3), ...s.slice(0, 3)]))
  // One joined line: each segment starts where the one before it ended.
  for (const [a, b] of segs(reversed).slice(1).map((s, i) => [segs(reversed)[i], s])) expect(b.slice(0, 3)).toEqual(a.slice(3))
})

test("a pair among its realm's six largest whose opener no report names stays still, and does not give its place to the seventh", () => {
  const input = fleet()
  const peers = ["genesis-1", "genesis-2", "genesis-3", "uplink-1", "rugged-01", "rugged-02", "rugged-03"]
  input.flows = peers.map((p, i) => flow("gateway-1", p, 10_000 - i * 1000, i === 2 ? null : "gateway-1"))
  const m = networkLayout(input)
  const office = m.flows.filter((f) => f.realm === "office")
  expect(office.map((f) => [f.to, f.moving])).toEqual(peers.map((p, i) => [`n-${p}`, i < 6 && i !== 2]))
})

test("a flow runs straight from one block's middle to the other's, to be drawn as an arc over them, not along the grid", () => {
  const input = fleet()
  input.flows = [flow("gateway-1", "uplink-1", 100), flow("ws-ops-01", "ws-ops-02", 40)]
  const m = networkLayout(input)
  expect(m.flows).toHaveLength(2)
  for (const f of m.flows) {
    const [a, b] = [m.blocks.find((x) => x.id === f.from)!, m.blocks.find((x) => x.id === f.to)!]
    expect(f.path, `${f.from} to ${f.to}`).toEqual([
      [a.cell[0] + 0.5, a.cell[1] + 0.5],
      [b.cell[0] + 0.5, b.cell[1] + 0.5],
    ])
  }
})

test("a flow's arc runs from one block's top to the other's, over both, and over a genesis tower between them", () => {
  const points = (segments: number[]) => Array.from({ length: segments.length / 3 }, (_, i) => segments.slice(i * 3, i * 3 + 3))
  // Two members four cells apart, with a genesis tower half way.
  const [a, b] = [[0.5, HEIGHT.node, 0.5], [4.5, HEIGHT.node, 0.5]] as [number, number, number][]
  const line = points(arc(a, b))
  expect(line[0]).toEqual(a)
  expect(line.at(-1)).toEqual(b)
  const peak = Math.max(...line.map((p) => p[1]))
  expect(peak, "clears both tops").toBeGreaterThan(HEIGHT.node + 0.4)
  const over = line.filter((p) => Math.abs(p[0] - 2.5) <= 0.2).map((p) => p[1])
  expect(Math.min(...over), "clears the genesis tower half way").toBeGreaterThan(HEIGHT.genesis)
  // Not along the floor: every point but its ends stands over the lower top.
  for (const p of line.slice(1, -1)) expect(p[1]).toBeGreaterThan(HEIGHT.node)
  // A nearer pair arcs lower than a farther one.
  const near = Math.max(...points(arc(a, [2.5, HEIGHT.node, 0.5])).map((p) => p[1]))
  expect(near).toBeLessThan(peak)
})

test("a pair both ends report is as large as the larger report, in the colour of the realm that counted it", () => {
  const input = fleet()
  input.flows = [flow("gateway-1", "uplink-1", 100), flow("uplink-1", "gateway-1", 80), flow("ws-ops-01", "rugged-01", 40), flow("rugged-01", "ws-ops-01", 90)]
  const m = networkLayout(input)
  expect(m.flows.map((f) => [f.a, f.b, f.bytes, f.realm])).toEqual([
    ["n-gateway-1", "n-uplink-1", 100, "office"],
    ["n-rugged-01", "n-ws-ops-01", 90, "field"],
  ])
  // Both ends counting the same, the realm is the same whichever was read first.
  const even = [flow("gateway-1", "uplink-1", 500), flow("uplink-1", "gateway-1", 500)]
  const realms = [even, [...even].reverse()].map((flows) => networkLayout({ ...fleet(), flows }).flows[0].realm)
  expect(realms[0]).toBe(realms[1])
})

test("a hundred realms side by side are laid out in well under a second", () => {
  const input: LayoutInput = {
    realms: [realm("g", null, 0, "2026-06-01"), ...Array.from({ length: 100 }, (_, i) => realm(`r${String(i).padStart(3, "0")}`, "g", 1, `2026-06-02T${String(i).padStart(4, "0")}`))],
    nodes: Array.from({ length: 100 }, (_, i) => Array.from({ length: 20 }, (_, k) => node(`r${String(i).padStart(3, "0")}`, `r${i}-n${k}`))).flat(),
    flows: [],
    folded: [],
  }
  const t0 = performance.now()
  networkLayout(input)
  expect(performance.now() - t0).toBeLessThan(500)
})

test("a folded realm's pairs are not drawn but are still its peers'", () => {
  const input = fleet()
  input.flows = [flow("gateway-1", "uplink-1", 100), flow("gateway-1", "genesis-1", 50)]
  const m = networkLayout({ ...input, folded: ["field"] })
  expect(m.flows.map((f) => f.b)).toEqual(["n-genesis-1"])
  expect(m.pairs).toEqual([
    { a: "n-gateway-1", b: "n-uplink-1", bytes: 100 },
    { a: "n-gateway-1", b: "n-genesis-1", bytes: 50 },
  ])
})

test("control: a realm's six largest pairs move, 10 MB and more is heavy, and the order of the reads changes nothing", () => {
  const input = fleet()
  const peers = ["genesis-1", "genesis-2", "genesis-3", "uplink-1", "rugged-01", "rugged-02", "rugged-03", "bench-1"]
  input.flows = peers.map((p, i) => flow("gateway-1", p, i === 0 ? 20_000_000 : 1000 * (i + 1)))
  input.flows.push(flow("gateway-2", "bench-2", 5000), flow("gateway-2", "bench-3", 5000))
  const m = networkLayout(input)
  const office = m.flows.filter((f) => f.realm === "office")
  expect(office.map((f) => f.bytes)).toEqual([...office.map((f) => f.bytes)].sort((a, b) => b - a))
  expect(office.filter((f) => f.moving)).toHaveLength(6)
  expect(office.slice(0, 6).every((f) => f.moving)).toBe(true)
  expect(m.flows.filter((f) => f.heavy).map((f) => f.b)).toEqual(["n-genesis-1"])
  const again = networkLayout({ ...input, flows: [...input.flows].reverse() })
  expect(again).toEqual(m)
})

test("a node's light: not reporting outranks days left, which its tag still says, and telemetry off is not missed", async () => {
  const { nodeLight } = await import("@/components/console/protect/network-layout")
  const at = (days: number, credTone: "default" | "warn" | "bad", block = false) => ({ days, credTone, block: block ? { reason: "x" } : null }) as never
  const quiet = { silent: true, why: "not heard from" } as never
  const off = { silent: true, why: "export off" } as never
  const on = { silent: false } as never
  expect(nodeLight(at(3, "warn"), quiet)).toEqual({ light: "silent", tag: "silent · 3 d left", silent: true })
  expect(nodeLight(at(3, "warn"), on)).toEqual({ light: "expiring", tag: "3 d left", silent: false })
  expect(nodeLight(at(-2, "bad"), quiet)).toEqual({ light: "expired", tag: "expired · silent", silent: true })
  expect(nodeLight(at(20, "default", true), quiet)).toEqual({ light: "blocked", tag: "blocked · silent", silent: true })
  // Telemetry off: unlit, since its state is not known, but not missed, so no "silent".
  expect(nodeLight(at(20, "default"), off)).toEqual({ light: "silent", tag: "", silent: false })
  expect(nodeLight(at(3, "warn"), off)).toEqual({ light: "silent", tag: "3 d left", silent: false })
})

test("a node with telemetry off is unlit in its tower, but its realm's words and light say only its credential", () => {
  const input = fleet()
  const off = { light: "silent" as const, tag: "3 d left", silent: false, live: false, credTone: "warn" as const }
  input.nodes = input.nodes.map((n) => (n.name === "bench-3" ? { ...n, ...off } : n))
  const lab = networkLayout(input).zones.find((z) => z.id === "lab")!
  expect(lab.light).toBe("expiring")
  const tower = networkLayout({ ...input, folded: ["lab"] }).blocks.find((b) => b.id === "realm:lab")!
  expect(tower.storeys).toEqual(["online", "online", "silent"])
  expect(tower.tag).toBe("expiring")
  // Its light, which marks its words, is what they say.
  expect(tower.light).toBe("expiring")
  input.nodes = input.nodes.map((n) => (n.name === "bench-3" ? { ...n, tag: "", credTone: "default" } : n))
  expect(networkLayout(input).zones.find((z) => z.id === "lab")!.light).toBe("online")
  expect(networkLayout({ ...input, folded: ["lab"] }).blocks.find((b) => b.id === "realm:lab")!.tag).toBe("")
})

test("a node with flows off that is reporting is online, and counted in its realm's online total (#68)", async () => {
  // The chain the map is drawn from: the API's node and telemetry (telemetryFromApi),
  // the node's light (nodeLight), and `live` as network-view.tsx sets it. Whether a
  // node is online is its gauges' to say, in-band or over OTLP; its flows only draw trails.
  const { telemetryFromApi } = await import("@/lib/guardian/map")
  const { nodeLight } = await import("@/components/console/protect/network-layout")
  const api = (exports: boolean) =>
    ({ id: "n-bench-3", status: "active", exports, flows: false }) as Parameters<typeof telemetryFromApi>[0]
  const gauges = (source: "in-band" | "otlp") => ({
    reporting: true,
    lastSeen: new Date().toISOString(),
    connections: 2,
    peersKnown: 3,
    neighbours: 1,
    reachability: 2,
    overlayMtuBytes: 1280,
    routesServed: 0,
    relayCircuits: 0,
    source,
    uptimeSeconds: source === "in-band" ? 60 : null,
    inBand: { askedAt: source === "in-band" ? new Date().toISOString() : null, failure: null },
    otlpLastSeen: source === "otlp" ? new Date().toISOString() : null,
  })
  // Flows off, exporting over OTLP; flows off, read in-band; and export off altogether, read in-band.
  for (const [exports, source] of [[true, "otlp"], [true, "in-band"], [false, "in-band"]] as const) {
    const t = telemetryFromApi(api(exports), gauges(source))
    expect(t.silent, `exports ${exports}, ${source}`).toBe(false)
    const input = fleet()
    input.nodes = input.nodes.map((n) =>
      n.name === "bench-3" ? { ...n, ...nodeLight({ block: null, days: 60, credTone: "default" }, t), live: !t.silent } : n
    )
    expect(input.flows).toEqual([])
    const m = networkLayout(input)
    expect(m.members.find((n) => n.name === "bench-3")!.light).toBe("online")
    expect(m.zones.find((z) => z.id === "lab")!.online).toBe(3)
    expect(m.online).toBe(networkLayout(fleet()).online)
  }
})
