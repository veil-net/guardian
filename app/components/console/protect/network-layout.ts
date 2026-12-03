/**
 * Where Protect's network map puts each realm, node and line: a pure model of
 * the picture on a grid floor, with no three.js in it, which the scene draws
 * as it is.
 *
 * Everything sits on the grid. A realm is a zone of whole cells, as large as
 * its nodes need, with no limit; its nodes stand one to a cell, ordered by
 * name, with an empty cell between them. The guardian realm is at the back and
 * each level of sub-realms in front of the one before (a deeper realm in front
 * of its parent), laid out as a tree across the screen so no two zones meet.
 * Delegations and flows run along grid lines, turning at right angles.
 *
 * Coordinates: `x` and `y` are cells on the floor and the camera looks in from
 * the front, so a larger `x + y` is nearer and a larger `x - y` is further
 * right on the screen. Heights are in cells too.
 */
import type { Tone } from "@/lib/guardian/tone"

/** A node's light: what its block shows, in the colour of its tone (`LIGHT_TONE`). */
export type Light = "online" | "expiring" | "expired" | "blocked" | "silent"

export const LIGHT_TONE: Record<Light, Tone> = { online: "ok", expiring: "warn", expired: "bad", blocked: "bad", silent: "muted" }

/** How much a light needs someone: a tower stacks the calmest at the bottom, and is tagged worst first. */
const RANK: Record<Light, number> = { online: 0, silent: 1, expiring: 2, expired: 3, blocked: 4 }

/** A realm as the map draws it: its delegation's tone is the meter's (`meterTone`). */
export interface LayoutRealm {
  id: string
  parent: string | null
  depth: number
  name: string
  cidr: string
  /** When it was made: realms take their colours in this order, so a new one moves no other's. */
  createdAt: string
  tone: Tone
  /** "delegation 7 d · 1 Oct" on its wire; empty for the guardian realm. */
  delegation: string
  revoked: number
}

/** A node in service, with what its tooltip and tag say. */
export interface LayoutNode {
  id: string
  realm: string
  name: string
  anchor: string
  genesis: boolean
  light: Light
  /** Its state's word, and how it is reached and its credential, for the tooltip. */
  word: string
  meta: string
  /** Over its block when it needs someone: "expired", "5 d left", "silent"; empty when it does not. */
  tag: string
  /** Its credential's days left, "24 d", or "Expired", for its realm's card. */
  cred: string
  /** Reporting: its block pulses, and a genesis node's beacon is lit. */
  live: boolean
  /** Behind a symmetric NAT: its traffic is relayed through the genesis nodes. */
  relayed: boolean
  /** The relay circuits a genesis node carries. */
  relay: number
}

/** One of a realm's largest flows: the member that reported it, the peer's AnchorID, bytes both ways. */
export interface LayoutFlow {
  node: string
  peer: string
  bytes: number
}

export interface LayoutInput {
  realms: LayoutRealm[]
  nodes: LayoutNode[]
  flows: LayoutFlow[]
  /** Realms shown as one tower rather than their nodes. */
  folded: string[]
}

/** A point on the floor, in cells. */
export type Cell = [number, number]

export interface Zone {
  id: string
  name: string
  cidr: string
  root: boolean
  /** Its own hue, in degrees (`realmHue`). */
  hue: number
  x0: number
  y0: number
  x1: number
  y1: number
  folded: boolean
  online: number
  total: number
  revoked: number
  /** Its nodes' ids, in the order they stand. */
  nodes: string[]
}

export interface Block {
  /** The node's id, or `realm:<id>` for a folded realm's tower. */
  id: string
  realm: string
  kind: "node" | "genesis" | "tower"
  /** The cell it stands on: its corner nearest the back. */
  cell: Cell
  height: number
  light: Light
  tag: string
  /** A tower's storeys, bottom first, one per node; a node's block has none. */
  storeys: Light[]
  /** It pulses: its node reports, or for a tower, any of its nodes. */
  live: boolean
  node: LayoutNode | null
}

export interface Wire {
  /** The realm the delegation is to. */
  realm: string
  tone: Tone
  path: Cell[]
  label: string
  /** Where its label sits: the middle of its longest run. */
  at: Cell
}

export interface Trail {
  a: string
  b: string
  /** The reporting node's realm, whose colour it runs in. */
  realm: string
  path: Cell[]
  bytes: number
  /** 10 MB and more: thicker and faster. */
  heavy: boolean
  /** One of its realm's six largest: it moves; the rest are faint lines. */
  moving: boolean
}

export interface NetworkModel {
  zones: Zone[]
  blocks: Block[]
  wires: Wire[]
  flows: Trail[]
  /** Nodes in service, how many and each, folded or not. */
  nodes: number
  members: LayoutNode[]
  /** Blocks that pulse: nodes reporting, and folded realms with any node reporting. */
  online: number
  bounds: { x0: number; y0: number; x1: number; y1: number }
}

/** Cells between one subtree and the next across the screen, and between one level and the next. */
const GAP = 4
const LEVEL_GAP = 4
/** Heights: a member's block, a genesis tower, a tower's first storey and each one after (a tall realm's thinner). */
export const HEIGHT = { node: 0.9, genesis: 1.9, base: 0.5, storey: 0.35, tower: 4.2 }
/** How many pairs of a realm move. */
const MOVING = 6
const HEAVY = 10_000_000

/** Hues a realm may not take: the critical red and the online cyan, so a realm's colour never reads as a state. */
const SKIP: [number, number][] = [
  [330, 360],
  [0, 55],
  [190, 240],
]
const GOLDEN = 137.508

/**
 * The hue of the `i`th realm made: golden-angle steps from violet, skipping
 * the red and cyan bands, so neighbours in time are far apart in colour and a
 * realm made later takes a new hue without moving any other's.
 */
export function realmHue(i: number): number {
  let k = 0
  for (let taken = -1; ; k++) {
    const h = (285 + k * GOLDEN) % 360
    if (SKIP.some(([a, b]) => h >= a && h < b)) continue
    if (++taken === i) return Math.round(h * 10) / 10
  }
}

/** The zone a realm of `n` nodes needs: about half again as wide as deep, a cell around and between nodes. */
function size(n: number) {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.5)))
  const rows = Math.max(1, Math.ceil(n / cols))
  return { cols, w: 2 * cols + 1, h: 2 * rows + 1 }
}

const inside = ([x, y]: Cell, z: { x0: number; y0: number; x1: number; y1: number }, strict = false) =>
  strict ? x > z.x0 && x < z.x1 && y > z.y0 && y < z.y1 : x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1

/** A right-angled route from `a` to `b` through `via`, as unit steps along the grid. */
function steps(a: Cell, via: Cell, b: Cell): Cell[] {
  const out: Cell[] = [a]
  for (const [from, to] of [
    [a, via],
    [via, b],
  ] as const) {
    let [x, y] = from
    while (x !== to[0] || y !== to[1]) {
      x += Math.sign(to[0] - x)
      y += Math.sign(to[1] - y)
      out.push([x, y])
    }
  }
  return out
}

/** Only the corners of a route of unit steps. */
function corners(path: Cell[]): Cell[] {
  return path.filter((p, i) => {
    if (i === 0 || i === path.length - 1) return true
    const [a, b] = [path[i - 1], path[i + 1]]
    return (a[0] - p[0]) * (b[1] - p[1]) - (a[1] - p[1]) * (b[0] - p[0]) !== 0
  })
}

const centre = (z: { x0: number; y0: number; x1: number; y1: number }): Cell => [Math.floor((z.x0 + z.x1) / 2), Math.floor((z.y0 + z.y1) / 2)]

/** The picture of the realms, their nodes and the flows between them. */
export function networkLayout({ realms, nodes, flows, folded }: LayoutInput): NetworkModel {
  const fold = new Set(folded)
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1
  const members = new Map<string, LayoutNode[]>()
  for (const n of [...nodes].sort(byName)) members.set(n.realm, [...(members.get(n.realm) ?? []), n])

  // Colours in the order the realms were made.
  const hue = new Map(
    [...realms].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1)).map((r, i) => [r.id, realmHue(i)])
  )

  // The tree: the guardian realm at its root, a realm whose parent is not here under the root.
  const ids = new Set(realms.map((r) => r.id))
  const root = realms.find((r) => r.depth === 0) ?? null
  const parentOf = (r: LayoutRealm) => (r === root ? null : r.parent && ids.has(r.parent) ? r.parent : root?.id ?? null)
  const children = new Map<string | null, LayoutRealm[]>()
  for (const r of [...realms].sort(byName)) children.set(parentOf(r), [...(children.get(parentOf(r)) ?? []), r])
  const level = new Map<string, number>()
  const walk = (r: LayoutRealm, d: number) => {
    level.set(r.id, d)
    for (const c of children.get(r.id) ?? []) walk(c, d + 1)
  }
  for (const r of children.get(null) ?? []) walk(r, 0)

  const dims = new Map(realms.map((r) => [r.id, size(members.get(r.id)?.length ?? 0)]))
  const extent = (id: string) => dims.get(id)!.w + dims.get(id)!.h
  // Each subtree's width across the screen, in cells of x - y.
  const span = new Map<string, number>()
  const measure = (r: LayoutRealm): number => {
    const kids = children.get(r.id) ?? []
    const inner = kids.reduce((t, c) => t + measure(c), 0) + GAP * Math.max(0, kids.length - 1)
    const s = Math.max(extent(r.id), inner)
    span.set(r.id, s)
    return s
  }
  const tops = children.get(null) ?? []
  tops.forEach(measure)
  // Each level starts where the deepest-reaching zone of the level behind it ends.
  const depthAt: number[] = [0]
  const levels = Math.max(0, ...level.values())
  for (let d = 1; d <= levels; d++) {
    const behind = realms.filter((r) => level.get(r.id) === d - 1)
    depthAt[d] = depthAt[d - 1] + Math.max(...behind.map((r) => extent(r.id))) + LEVEL_GAP
  }

  const zones: Zone[] = []
  const place = (r: LayoutRealm, left: number) => {
    const { w, h } = dims.get(r.id)!
    const D = depthAt[level.get(r.id)!]
    let s0 = Math.round(left + span.get(r.id)! / 2 + (h - w) / 2)
    if (Math.abs(D + s0) % 2) s0 += 1
    const x0 = (D + s0) / 2
    const y0 = (D - s0) / 2
    const own = members.get(r.id) ?? []
    zones.push({
      id: r.id,
      name: r.name,
      cidr: r.cidr,
      root: r === root,
      hue: hue.get(r.id)!,
      x0,
      y0,
      x1: x0 + w,
      y1: y0 + h,
      folded: fold.has(r.id),
      online: own.filter((n) => n.live).length,
      total: own.length,
      revoked: r.revoked,
      nodes: own.map((n) => n.id),
    })
    const kids = children.get(r.id) ?? []
    let at = left + (span.get(r.id)! - (kids.reduce((t, c) => t + span.get(c.id)!, 0) + GAP * Math.max(0, kids.length - 1))) / 2
    for (const c of kids) {
      place(c, at)
      at += span.get(c.id)! + GAP
    }
  }
  let left = 0
  for (const r of tops) {
    place(r, left)
    left += span.get(r.id)! + GAP
  }
  const zoneOf = new Map(zones.map((z) => [z.id, z]))

  // Blocks: a node to a cell, or a folded realm's one tower in its middle cell.
  const blocks: Block[] = []
  const cellOf = new Map<string, Cell>()
  for (const z of zones) {
    const own = members.get(z.id) ?? []
    const { cols } = dims.get(z.id)!
    own.forEach((n, i) => cellOf.set(n.id, [z.x0 + 1 + 2 * (i % cols), z.y0 + 1 + 2 * Math.floor(i / cols)]))
    if (z.folded) {
      if (!own.length) continue
      const storeys = own.map((n) => n.light).sort((a, b) => RANK[a] - RANK[b])
      const worst = storeys.at(-1)!
      const said = [...new Set([...storeys].reverse().filter((l) => l !== "online"))]
      // A node not reporting says so whatever its light, as its own tag does.
      if (own.some((n) => !n.live) && !said.includes("silent")) said.push("silent")
      blocks.push({
        id: `realm:${z.id}`,
        realm: z.id,
        kind: "tower",
        cell: centre(z),
        height: HEIGHT.base + Math.min(HEIGHT.storey * own.length, HEIGHT.tower),
        light: worst,
        tag: said.join(" · "),
        storeys,
        live: own.some((n) => n.live),
        node: null,
      })
      continue
    }
    for (const n of own)
      blocks.push({
        id: n.id,
        realm: z.id,
        kind: n.genesis ? "genesis" : "node",
        cell: cellOf.get(n.id)!,
        height: n.genesis ? HEIGHT.genesis : HEIGHT.node,
        light: n.light,
        tag: n.tag,
        storeys: [],
        live: n.live,
        node: n,
      })
  }

  // Delegations: from the parent's middle to the child's, along the grid, drawn only between the two zones.
  const wires: Wire[] = []
  for (const r of realms) {
    const p = parentOf(r)
    const [from, to] = [p ? zoneOf.get(p) : undefined, zoneOf.get(r.id)]
    if (!from || !to) continue
    const [a, b] = [centre(from), centre(to)]
    const routes = [steps(a, [b[0], a[1]], b), steps(a, [a[0], b[1]], b)]
    const clear = (path: Cell[]) => !zones.some((z) => z !== from && z !== to && path.some((c) => inside(c, z, true)))
    const route = routes.find(clear) ?? routes[0]
    const start = route.findLastIndex((c) => inside(c, from))
    const end = route.findIndex((c) => inside(c, to))
    const path = corners(route.slice(start, end + 1))
    let at: Cell = path[0]
    let longest = -1
    for (let i = 1; i < path.length; i++) {
      const run = Math.abs(path[i][0] - path[i - 1][0]) + Math.abs(path[i][1] - path[i - 1][1])
      if (run > longest) [longest, at] = [run, [(path[i][0] + path[i - 1][0]) / 2, (path[i][1] + path[i - 1][1]) / 2]]
    }
    wires.push({ realm: r.id, tone: r.tone, path, label: r.delegation, at })
  }

  // A pair's flows as one trail, whichever end reported them, whatever port or protocol; none to or from a folded realm.
  const byAnchor = new Map(nodes.map((n) => [n.anchor, n]))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const pairs = new Map<string, { a: LayoutNode; b: LayoutNode; bytes: number }>()
  for (const f of flows) {
    const a = byId.get(f.node)
    const b = byAnchor.get(f.peer)
    if (!a || !b || a === b || fold.has(a.realm) || fold.has(b.realm) || !cellOf.has(a.id) || !cellOf.has(b.id)) continue
    const key = a.id < b.id ? `${a.id}\u0000${b.id}` : `${b.id}\u0000${a.id}`
    const held = pairs.get(key)
    if (held) held.bytes += f.bytes
    else pairs.set(key, { a, b, bytes: f.bytes })
  }
  const sorted = [...pairs.values()].sort((x, y) => y.bytes - x.bytes || (x.a.id + x.b.id < y.a.id + y.b.id ? -1 : 1))
  const moved = new Map<string, number>()
  const trails: Trail[] = sorted.map(({ a, b, bytes }, i) => {
    const [ca, cb] = [cellOf.get(a.id)!, cellOf.get(b.id)!]
    // From each block's front corner, turning once.
    const A: Cell = [ca[0] + 1, ca[1] + 1]
    const B: Cell = [cb[0] + 1, cb[1] + 1]
    const via: Cell = i % 2 ? [B[0], A[1]] : [A[0], B[1]]
    const n = moved.get(a.realm) ?? 0
    moved.set(a.realm, n + 1)
    return { a: a.id, b: b.id, realm: a.realm, path: corners(steps(A, via, B)), bytes, heavy: bytes >= HEAVY, moving: n < MOVING }
  })

  const bounds = zones.length
    ? {
        x0: Math.min(...zones.map((z) => z.x0)),
        y0: Math.min(...zones.map((z) => z.y0)),
        x1: Math.max(...zones.map((z) => z.x1)),
        y1: Math.max(...zones.map((z) => z.y1)),
      }
    : { x0: 0, y0: 0, x1: 1, y1: 1 }

  return {
    zones,
    blocks,
    wires,
    flows: trails,
    nodes: nodes.filter((n) => cellOf.has(n.id)).length,
    members: [...nodes].sort(byName).filter((n) => cellOf.has(n.id)),
    online: blocks.filter((b) => b.live).length,
    bounds,
  }
}
