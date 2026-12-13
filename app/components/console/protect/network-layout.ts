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
 * Delegations run along grid lines, turning at right angles; a flow runs
 * straight from one block's middle to the other's, drawn as an arc over the
 * floor from one block's top to the other's (`arc`), and moves from the node
 * that opened its flows to the one serving them.
 *
 * Coordinates: `x` and `y` are cells on the floor and the camera looks in from
 * the front, so a larger `x + y` is nearer and a larger `x - y` is further
 * right on the screen. Heights are in cells too.
 */
import type { NodeView } from "@/hooks/use-console"
import type { Tone } from "@/lib/guardian/tone"
import type { NodeTelemetry } from "@/lib/guardian/types"

/** A node's light: what its block shows, in the colour of its tone (`LIGHT_TONE`). */
export type Light = "online" | "expiring" | "expired" | "blocked" | "silent"

export const LIGHT_TONE: Record<Light, Tone> = { online: "ok", expiring: "warn", expired: "bad", blocked: "bad", silent: "muted" }

/**
 * Lights from the calmest: a tower stacks the calmest at its foot and is
 * tagged worst first, and a realm's light is its worst node's. A node not
 * reporting outranks a credential about to lapse, since it cannot renew it.
 */
export const LIGHTS: Light[] = ["online", "expiring", "silent", "expired", "blocked"]
const RANK = Object.fromEntries(LIGHTS.map((l, i) => [l, i])) as Record<Light, number>
/** The light that most needs someone, of some lights; online when there are none. */
export const worstLight = (lights: Light[]) => lights.reduce<Light>((t, l) => (RANK[l] > RANK[t] ? l : t), "online")

/** Tones from the worst, for the mark beside a tag that says two things: its light and its finding. */
const TONE_RANK: Record<Tone, number> = { bad: 0, warn: 1, default: 2, muted: 3, ok: 4 }
/** The worse of a light's tone and a finding's, where there is one. */
export const worseTone = (a: Tone, b: Tone | null): Tone => (b !== null && TONE_RANK[b] < TONE_RANK[a] ? b : a)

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

/**
 * A node's light on the map, the worst that holds (`LIGHTS` lists them
 * calmest first): blocked, an expired credential, not reporting (unlit), a
 * credential within 7 days (it blinks), and the rest online. A node not
 * reporting outranks a credential about to lapse, since it cannot renew it.
 * Its tag says the same in words over its block, with what its light leaves
 * out: silent, or its days left. A node commissioned with telemetry export
 * off is unlit too, since its state is not known, but it is not missed: its
 * tag never says silent.
 */
export function nodeLight(n: Pick<NodeView, "block" | "days" | "credTone">, t: NodeTelemetry): { light: Light; tag: string; silent: boolean } {
  const silent = t.silent && t.why !== "export off"
  const quiet = silent ? " · silent" : ""
  const days = `${n.days} d left`
  if (n.block) return { light: "blocked", tag: `blocked${quiet}`, silent }
  if (n.credTone === "bad") return { light: "expired", tag: `expired${quiet}`, silent }
  if (t.silent) return { light: "silent", tag: [silent ? "silent" : "", n.credTone === "warn" ? days : ""].filter(Boolean).join(" · "), silent }
  if (n.credTone === "warn") return { light: "expiring", tag: days, silent }
  return { light: "online", tag: "", silent }
}

/**
 * What a node says of its realm: its light, but for a node with telemetry off,
 * unlit though not missed, which says only its credential.
 */
const concern = (n: LayoutNode): Light => (n.light === "silent" && !n.silent ? (n.credTone === "warn" ? "expiring" : "online") : n.light)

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
  /**
   * Over its block when it needs someone: "expired", "5 d left", "silent",
   * "critical finding"; empty when it does not.
   */
  tag: string
  /** Its worst open finding's tone, for a role that reads findings; null with none. */
  finding: Tone | null
  /** Its credential's days left, "24 d", or "Expired", for its realm's card. */
  cred: string
  /** Its credential's tone (`toneForDays`): its mark beside the days. */
  credTone: Tone
  /** Not reporting though it exports: its tag, and its tower's, say so. */
  silent: boolean
  /** Reporting: its block pulses, and a genesis node's beacon is lit. */
  live: boolean
  /** Behind a symmetric NAT: its traffic is relayed through the genesis nodes. */
  relayed: boolean
  /** The relay circuits a genesis node carries. */
  relay: number
}

/** One of a realm's largest flows: the member that reported it, the peer's AnchorID, bytes both ways, and the AnchorID of the end that opened it, if known. */
export interface LayoutFlow {
  node: string
  peer: string
  bytes: number
  client: string | null
}

export interface LayoutInput {
  realms: LayoutRealm[]
  nodes: LayoutNode[]
  flows: LayoutFlow[]
  /** Realms shown as one tower rather than their nodes. */
  folded: string[]
  /** Realms archived, with when they were made: their colours stay taken. */
  gone?: { id: string; createdAt: string }[]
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
  /**
   * Its worst node's light (`worstLight`), a node with telemetry off counting
   * only its credential (`concern`); online when it has none.
   */
  light: Light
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
  /**
   * A node's own light; a tower's is its realm's (`Zone.light`), so a node
   * with telemetry off counts only its credential, as its storey does not.
   */
  light: Light
  tag: string
  /** The worst open finding's tone among its nodes, its tag's mark where that is worse than its light; null with none. */
  finding: Tone | null
  /** A tower's storeys, bottom first, one per node; a node's block has none. */
  storeys: Light[]
  /** It pulses: its node reports, or for a tower, any of its nodes. */
  live: boolean
  node: LayoutNode | null
}

export interface Wire {
  /** The realm the delegation is to, and its hue, which the line runs in unless its tone needs someone. */
  realm: string
  hue: number
  tone: Tone
  path: Cell[]
  label: string
  /** Where its label sits: the middle of its longest run. */
  at: Cell
}

export interface Trail {
  a: string
  b: string
  /** The realm of the end whose count it shows, and that realm's hue, which it runs in. */
  realm: string
  hue: number
  /**
   * The node that opened its flows, and the one serving them: it moves from
   * `from` to `to`. Where neither is known to have opened one, `a` and `b`.
   */
  from: string
  to: string
  /** Each end opened one: it moves both ways. */
  both: boolean
  /** From `from`'s middle to `to`'s: the scene draws it as an arc over the floor, block top to block top. */
  path: [Cell, Cell]
  bytes: number
  /** 10 MB and more: thicker and faster. */
  heavy: boolean
  /**
   * One of its realm's six largest, and which end opened it is known: it
   * moves; the rest are faint lines, claiming no direction.
   */
  moving: boolean
}

/** Two nodes' last hour together, whichever end reported it. */
export interface Pair {
  a: string
  b: string
  bytes: number
}

export interface NetworkModel {
  zones: Zone[]
  blocks: Block[]
  wires: Wire[]
  /** The pairs drawn: neither end in a folded realm. */
  flows: Trail[]
  /** Every pair, largest first, folded or not: a node's peers. */
  pairs: Pair[]
  /** Nodes in service, folded or not, by name. */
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
  [180, 250],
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

/** The zone a realm of `n` nodes needs: a square of slots, a cell around and between nodes. */
function size(n: number) {
  const k = Math.max(1, Math.ceil(Math.sqrt(n)))
  return { w: 2 * k + 1, h: 2 * k + 1 }
}

/**
 * The `i`th slot of a zone, as its column and row: slots fill a square shell
 * by shell (shell k adds column k from the top, then row k from the left), so
 * a node added moves only the nodes named after it, each by one slot, and a
 * zone grows only when its square is full.
 */
export function slot(i: number): Cell {
  const k = Math.floor(Math.sqrt(i))
  const j = i - k * k
  return j < k ? [k, j] : [j - k, k]
}

const inside = ([x, y]: Cell, z: { x0: number; y0: number; x1: number; y1: number }, strict = false) =>
  strict ? x > z.x0 && x < z.x1 && y > z.y0 && y < z.y1 : x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1

/** A right-angled route through some points, as unit steps along the grid. */
function route(...points: Cell[]): Cell[] {
  const out: Cell[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const [from, to] = [points[i - 1], points[i]]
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
export function networkLayout({ realms, nodes, flows, folded, gone = [] }: LayoutInput): NetworkModel {
  const fold = new Set(folded)
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1
  const members = new Map<string, LayoutNode[]>()
  for (const n of [...nodes].sort(byName)) {
    const own = members.get(n.realm)
    if (own) own.push(n)
    else members.set(n.realm, [n])
  }

  // Colours in the order the realms were made, archived ones included, so archiving one moves no other's.
  const hue = new Map(
    [...realms, ...gone]
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))
      .map((r, i) => [r.id, realmHue(i)])
  )

  // The tree: the guardian realm at its root, a realm whose parent is not here under the root.
  const ids = new Set(realms.map((r) => r.id))
  const root = realms.find((r) => r.depth === 0) ?? null
  const parentOf = (r: LayoutRealm) => (r === root ? null : r.parent && ids.has(r.parent) ? r.parent : root?.id ?? null)
  const children = new Map<string | null, LayoutRealm[]>()
  for (const r of [...realms].sort(byName)) {
    const kids = children.get(parentOf(r))
    if (kids) kids.push(r)
    else children.set(parentOf(r), [r])
  }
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
      light: worstLight(own.map(concern)),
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
    own.forEach((n, i) => {
      const [c, r] = slot(i)
      cellOf.set(n.id, [z.x0 + 1 + 2 * c, z.y0 + 1 + 2 * r])
    })
    if (z.folded) {
      if (!own.length) continue
      const storeys = own.map((n) => n.light).sort((a, b) => RANK[a] - RANK[b])
      // Its light, which marks its words and its pulse, is what they say; each storey keeps its node's own.
      const worst = worstLight(own.map(concern))
      const said = [...new Set(own.map(concern).sort((a, b) => RANK[b] - RANK[a]).filter((l) => l !== "online"))]
      // A node not reporting says so whatever its light, as its own tag does.
      if (own.some((n) => n.silent) && !said.includes("silent")) said.push("silent")
      // So does a node with an open finding: the tower is where its realm's nodes are.
      const found = own.flatMap((n) => (n.finding ? [n.finding] : []))
      const words: string[] = [...said]
      if (found.length) words.push(found.length === 1 ? "finding" : `${found.length} with findings`)
      blocks.push({
        id: `realm:${z.id}`,
        realm: z.id,
        kind: "tower",
        cell: centre(z),
        height: HEIGHT.base + Math.min(HEIGHT.storey * own.length, HEIGHT.tower),
        light: worst,
        tag: words.join(" · "),
        finding: found.reduce<Tone | null>((t, f) => (t === null ? f : worseTone(t, f)), null),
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
        finding: n.finding,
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
    // One turn if that crosses no other zone; else two, the middle leg anywhere between them. Each tried as it is made.
    function* routes() {
      yield route(a, [b[0], a[1]], b)
      yield route(a, [a[0], b[1]], b)
      for (let m = Math.min(a[1], b[1]) + 1; m < Math.max(a[1], b[1]); m++) yield route(a, [a[0], m], [b[0], m], b)
      for (let m = Math.min(a[0], b[0]) + 1; m < Math.max(a[0], b[0]); m++) yield route(a, [m, a[1]], [m, b[1]], b)
    }
    const others = zones.filter((z) => z !== from && z !== to)
    const clear = (path: Cell[]) => !path.some((c) => others.some((z) => inside(c, z, true)))
    let chosen: Cell[] | undefined
    for (const r of routes()) if (clear(r)) {
      chosen = r
      break
    }
    chosen ??= route(a, [b[0], a[1]], b)
    const start = chosen.findLastIndex((c) => inside(c, from))
    const end = chosen.findIndex((c) => inside(c, to))
    const path = corners(chosen.slice(start, end + 1))
    let at: Cell = path[0]
    let longest = -1
    for (let i = 1; i < path.length; i++) {
      const run = Math.abs(path[i][0] - path[i - 1][0]) + Math.abs(path[i][1] - path[i - 1][1])
      if (run > longest) [longest, at] = [run, [(path[i][0] + path[i - 1][0]) / 2, (path[i][1] + path[i - 1][1]) / 2]]
    }
    wires.push({ realm: r.id, hue: hue.get(r.id)!, tone: r.tone, path, label: r.delegation, at })
  }

  // A pair's flows as one, whichever end reported them, whatever port or protocol.
  const byAnchor = new Map(nodes.map((n) => [n.anchor, n]))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  // Each end that reported a pair counts its bytes both ways, so a pair across two realms, which both
  // realms' reads carry, is as large as the larger of its ends' counts, not their sum.
  // Which of the two opened flows: the end a flow's client names, if either.
  const pairs = new Map<string, { key: string; a: LayoutNode; b: LayoutNode; by: Map<string, number>; opened: Set<string> }>()
  for (const f of flows) {
    const from = byId.get(f.node)
    const to = byAnchor.get(f.peer)
    if (!from || !to || from === to || !cellOf.has(from.id) || !cellOf.has(to.id)) continue
    const [a, b] = from.id < to.id ? [from, to] : [to, from]
    const key = `${a.id}\u0000${b.id}`
    const held = pairs.get(key) ?? { key, a, b, by: new Map<string, number>(), opened: new Set<string>() }
    held.by.set(from.id, (held.by.get(from.id) ?? 0) + f.bytes)
    for (const end of [a, b]) if (f.client === end.anchor) held.opened.add(end.id)
    pairs.set(key, held)
  }
  const sorted = [...pairs.values()]
    .map((p) => {
      // The larger count, and the realm of the end that counted it, whose colour the trail runs in.
      // Both ends counting the same, the end first by id: the same whichever was read first.
      const [by, bytes] = [...p.by].reduce((t, e) => (e[1] > t[1] || (e[1] === t[1] && e[0] < t[0]) ? e : t))
      return { ...p, bytes, realm: byId.get(by)!.realm }
    })
    .sort((x, y) => y.bytes - x.bytes || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
  const moved = new Map<string, number>()
  // None drawn to or from a folded realm.
  const drawn = sorted.filter((p) => !fold.has(p.a.realm) && !fold.has(p.b.realm))
  const trails: Trail[] = drawn.map(({ a, b, bytes, realm, opened }) => {
    // From the end that opened it: b only where b alone did.
    const [from, to] = opened.size === 1 && opened.has(b.id) ? [b, a] : [a, b]
    const [cf, ct] = [cellOf.get(from.id)!, cellOf.get(to.id)!]
    const n = moved.get(realm) ?? 0
    moved.set(realm, n + 1)
    const path: [Cell, Cell] = [
      [cf[0] + 0.5, cf[1] + 0.5],
      [ct[0] + 0.5, ct[1] + 0.5],
    ]
    return {
      a: a.id,
      b: b.id,
      realm,
      hue: hue.get(realm)!,
      from: from.id,
      to: to.id,
      both: opened.size === 2,
      path,
      bytes,
      heavy: bytes >= HEAVY,
      moving: n < MOVING && opened.size > 0,
    }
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
    pairs: sorted.map(({ a, b, bytes }) => ({ a: a.id, b: b.id, bytes })),
    members: [...nodes].sort(byName).filter((n) => cellOf.has(n.id)),
    online: blocks.filter((b) => b.live).length,
    bounds,
  }
}

/** A point in the scene: x across, height up, y toward the front. */
export type Point3 = [number, number, number]

/**
 * A trail's lines, as segment ends: its arc from the top of `from`'s block to
 * the top of `to`'s, and the lines a light runs along, from the first point to
 * the last -- that arc where it moves, and the same arc from its far end too
 * where each end opened a flow; none where it is still.
 */
export function trailLines(f: Trail, heightOf: (id: string) => number): { route: number[]; moving: number[][] } {
  const route = arc([f.path[0][0], heightOf(f.from), f.path[0][1]], [f.path[1][0], heightOf(f.to), f.path[1][1]])
  return { route, moving: !f.moving ? [] : f.both ? [route, back(route)] : [route] }
}

/** Segment ends the other way round: the same line, from its far end. */
export function back(points: number[]): number[] {
  const out: number[] = []
  for (let i = points.length - 6; i >= 0; i -= 6) out.push(...points.slice(i + 3, i + 6), ...points.slice(i, i + 3))
  return out
}

/**
 * A flow's arc from one block's top to the other's, as segment ends (x,
 * height, y for each end of each piece): a quadratic curve whose control
 * point stands over the higher top by most of a cell and two fifths of its
 * length, up to five cells, so between two tops of one height the arc clears
 * them by half as much (0.4 of a cell and a fifth of its length, up to 2.5
 * cells) and less over a higher end; it never runs under a block or along
 * another line, and nearer pairs arc lower than farther ones. It is drawn in
 * a piece for each half cell of its length, 4 to 12: each piece of a fat line
 * is a quad of its own, so a finer curve costs a software renderer frames.
 */
export function arc(a: Point3, b: Point3): number[] {
  const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const steps = Math.min(12, Math.max(4, 2 * Math.ceil(length)))
  const c: Point3 = [(a[0] + b[0]) / 2, Math.max(a[1], b[1]) + Math.min(5, 0.8 + length * 0.4), (a[2] + b[2]) / 2]
  const point = (t: number) => {
    const u = 1 - t
    return [0, 1, 2].map((k) => u * u * a[k] + 2 * u * t * c[k] + t * t * b[k])
  }
  const out: number[] = []
  for (let i = 0; i < steps; i++) out.push(...point(i / steps), ...point((i + 1) / steps))
  return out
}
