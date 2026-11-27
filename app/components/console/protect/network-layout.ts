/**
 * Where Protect's network view puts each realm, node and line: a pure model
 * of the picture, with no three.js in it, which the scene draws as it is.
 *
 * Every place comes from a hash of the thing's own id, never from its index
 * in a sorted list, so commissioning or revoking one node moves no other, and
 * a poll that changes nothing about the fleet's shape gives the same model.
 * The genesis tree sits above the guardian realm's hub; the genesis nodes ring
 * that hub; each sub-realm's hub sits on an outer ring (a deeper realm out
 * beyond its parent, in its parent's direction), its members a disc around
 * it. Revoked nodes are not drawn: their realm's label counts them.
 */
import type { Tone } from "@/lib/guardian/tone"

export type Vec3 = [number, number, number]

/** A realm as the view draws it: its delegation's tone is the meter's (`meterTone`). */
export interface LayoutRealm {
  id: string
  parent: string | null
  depth: number
  name: string
  tone: Tone
  revoked: number
}

/** A node in service, with what its tooltip says. */
export interface LayoutNode {
  id: string
  realm: string
  name: string
  anchor: string
  genesis: boolean
  /** Its state's tone (`machineState`), the colour of its dot in the list. */
  tone: Tone
  /** Its state's word, and how it is reached and its credential, for the tooltip. */
  word: string
  meta: string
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
  cut: boolean
}

export interface Hub {
  id: string
  at: Vec3
  root: boolean
  tone: Tone
  /** "field · 1 revoked": its name, and its revoked nodes counted. */
  label: string
}

export interface PlacedNode extends LayoutNode {
  at: Vec3
  realmName: string
}

export type EdgeKind = "tree" | "delegation" | "member" | "relayed" | "flow"

export interface Edge {
  kind: EdgeKind
  from: Vec3
  to: Vec3
  /** A delegation's tone. */
  tone?: Tone
  /** A flow's weight, by the log of its bytes: 1 to 3. */
  weight?: 1 | 2 | 3
}

export interface NetworkModel {
  /** The genesis tree's point, above the guardian realm; none without that realm. */
  tree: { at: Vec3; label: string } | null
  hubs: Hub[]
  nodes: PlacedNode[]
  edges: Edge[]
  /** How many node pairs the flows join. */
  flows: number
}

/** The tree above the guardian realm's hub, which sits at the origin. */
const TREE: Vec3 = [0, 1.9, 0]
/** Genesis nodes: an annulus around the guardian hub. */
const GENESIS_RING = [0.9, 1.4] as const
/** Sub-realm hubs: their ring, how far each level drops, and the least angle between two. */
const HUB_RING = 3.2
const LEVEL = { out: 2.2, down: 0.8 }
const HUB_GAP = (48 * Math.PI) / 180
/** Members: a disc around their hub. */
const DISC = [0.45, 1.2] as const

/**
 * A number in [0, 1) from a string: FNV-1a, then murmur3's finaliser, since
 * FNV alone leaves ids that differ only in their last character close.
 */
function hash01(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** A flow's weight by the log of its bytes: under 10 MB is 1, under 100 MB 2, more 3. */
function flowWeight(bytes: number): 1 | 2 | 3 {
  const w = Math.floor(Math.log10(Math.max(1, bytes))) - 5
  return w >= 3 ? 3 : w <= 1 ? 1 : 2
}

const TAU = Math.PI * 2

/**
 * Angles on a ring, each wanted at its own hash, pushed apart until no two are
 * closer than `gap` (or an even share of the ring, when there are too many).
 * A push can carry on to the next realm along, so a new one may move several;
 * past seven, the share is the gap, and each new realm spaces the whole ring
 * again. A node never moves another node.
 */
function spread(wanted: { id: string; angle: number }[], gap: number): Map<string, number> {
  const ring = [...wanted].sort((a, b) => a.angle - b.angle || (a.id < b.id ? -1 : 1)).map((w) => ({ ...w }))
  const n = ring.length
  const g = n > 1 ? Math.min(gap, TAU / n) * 0.999 : 0
  for (let pass = 0; pass < 200 && n > 1; pass++) {
    let moved = false
    for (let i = 0; i < n; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % n]
      const d = i === n - 1 ? b.angle + TAU - a.angle : b.angle - a.angle
      if (d < g) {
        const push = (g - d) / 2
        a.angle -= push
        b.angle += push
        moved = true
      }
    }
    if (!moved) break
  }
  return new Map(ring.map((w) => [w.id, ((w.angle % TAU) + TAU) % TAU]))
}

const around = (c: Vec3, angle: number, r: number, dy: number): Vec3 => [c[0] + Math.cos(angle) * r, c[1] + dy, c[2] + Math.sin(angle) * r]

/** The picture of the realms, their nodes and the flows between them. */
export function networkLayout({ realms, nodes, flows, cut }: LayoutInput): NetworkModel {
  const root = realms.find((r) => r.depth === 0)
  const byId = new Map(realms.map((r) => [r.id, r]))
  const hubAt = new Map<string, Vec3>()
  const angleOf = new Map<string, number>()

  if (root) hubAt.set(root.id, [0, 0, 0])
  // The first level spread around the ring; a deeper realm out beyond its parent, in its direction.
  const first = spread(
    realms.filter((r) => r.depth === 1).map((r) => ({ id: r.id, angle: hash01(r.id) * TAU })),
    HUB_GAP
  )
  for (const [id, angle] of first) {
    angleOf.set(id, angle)
    hubAt.set(id, around([0, 0, 0], angle, HUB_RING, -0.9))
  }
  for (const r of [...realms].filter((r) => r.depth > 1).sort((a, b) => a.depth - b.depth)) {
    const base = angleOf.get(r.parent ?? "") ?? hash01(r.parent ?? r.id) * TAU
    const angle = base + (hash01(r.id) - 0.5) * (HUB_GAP / (r.depth - 1))
    angleOf.set(r.id, angle)
    hubAt.set(r.id, around([0, 0, 0], angle, HUB_RING + (r.depth - 1) * LEVEL.out, -0.9 - (r.depth - 1) * LEVEL.down))
  }

  const hubs: Hub[] = realms.flatMap((r) => {
    const at = hubAt.get(r.id)
    if (!at) return []
    return [{ id: r.id, at, root: r.depth === 0, tone: r.tone, label: r.revoked ? `${r.name} · ${r.revoked} revoked` : r.name }]
  })

  const placed: PlacedNode[] = nodes.flatMap((n) => {
    const hub = hubAt.get(n.realm)
    if (!hub) return []
    const angle = hash01(n.id) * TAU
    const at = n.genesis
      ? around(hub, angle, GENESIS_RING[0] + hash01(`${n.id}#`) * (GENESIS_RING[1] - GENESIS_RING[0]), 0.15 + (hash01(`${n.id}y`) - 0.5) * 0.3)
      : around(hub, angle, DISC[0] + Math.sqrt(hash01(`${n.id}#`)) * (DISC[1] - DISC[0]), (hash01(`${n.id}y`) - 0.5) * 0.5)
    return [{ ...n, at, realmName: byId.get(n.realm)?.name ?? n.realm }]
  })

  const edges: Edge[] = []
  const rootAt = root ? hubAt.get(root.id) : undefined
  if (rootAt) edges.push({ kind: "tree", from: TREE, to: rootAt })
  for (const r of realms) {
    const at = hubAt.get(r.id)
    const parent = r.parent ? hubAt.get(r.parent) : undefined
    if (at && parent && r.depth > 0) edges.push({ kind: "delegation", from: parent, to: at, tone: r.tone })
  }
  for (const n of placed) {
    edges.push({ kind: "member", from: hubAt.get(n.realm)!, to: n.at })
    if (n.relayed && !n.genesis && rootAt) edges.push({ kind: "relayed", from: n.at, to: rootAt })
  }

  // A pair's flows as one line, whichever end reported them, whatever port or protocol.
  const byAnchor = new Map(placed.map((n) => [n.anchor, n]))
  const byNode = new Map(placed.map((n) => [n.id, n]))
  const pairs = new Map<string, { a: PlacedNode; b: PlacedNode; bytes: number }>()
  for (const f of flows) {
    const a = byNode.get(f.node)
    const b = byAnchor.get(f.peer)
    if (!a || !b || a === b) continue
    const key = a.id < b.id ? `${a.id}\u0000${b.id}` : `${b.id}\u0000${a.id}`
    const held = pairs.get(key)
    if (held) held.bytes += f.bytes
    else pairs.set(key, { a, b, bytes: f.bytes })
  }
  for (const { a, b, bytes } of [...pairs.values()].sort((x, y) => (x.a.id + x.b.id < y.a.id + y.b.id ? -1 : 1)))
    edges.push({ kind: "flow", from: a.at, to: b.at, weight: flowWeight(bytes) })

  return {
    tree: rootAt ? { at: TREE, label: cut ? "genesis tree · cut" : "genesis tree" } : null,
    hubs,
    nodes: placed,
    edges,
    flows: pairs.size,
  }
}
