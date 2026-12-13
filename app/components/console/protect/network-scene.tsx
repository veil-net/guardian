"use client"

/**
 * Protect's network map in three.js: the model `network-layout.ts` made, drawn
 * in WebGL on an endless grid floor, seen from a fixed isometric camera
 * (45° around, about 35° down) without perspective. Loaded on its own
 * (`network-view.tsx` imports it with `next/dynamic`), so three is a chunk
 * only Protect's overview fetches.
 *
 * The camera never turns. A drag pans it, the wheel or a pinch zooms it about
 * the pointer, W A S D and the arrow keys pan it while it has the focus; a
 * click on a realm's zone or card, or on it in the minimap, flies it in to
 * the realm, eased, and Esc, a click on the open floor or Reset view flies it
 * back out to the whole network. Panned or zoomed well away, it is no longer
 * in the realm; while it is where it flew, a resize or a new model frames it
 * there again. A click on a block or its tag, or on its row in its realm's
 * card, selects its node: its block is lit brighter, edges and faces, the
 * camera flies in to its realm (showing its nodes if it was folded), and its
 * tag opens there into a panel beside the block that says its state,
 * credential, address, AnchorID, owner, path, last report and uptime,
 * connections and, where its realm's flows were read, last hour's peers,
 * with Open node for its sheet; flying away, or folding its realm, lets it
 * go. A tag is part of the map under the pointer: a drag from it pans, the
 * wheel over it zooms. On a phone the map opens flown in to the realm that
 * most needs someone, chips over it fly between realms, and the realm's
 * nodes, the selected node's panel, or over the whole network the realms,
 * fill its foot; one finger scrolls the page, and two pan and pinch.
 *
 * The floor is one plane that follows the camera, its grid drawn by a shader
 * and fading into the dark at the rim, so the view never reaches an edge.
 * Each realm is a lit zone in its own colour, its edges on grid lines; each
 * node a block on its cell in its light (online glows in the accent, expired
 * or blocked in the critical tone, a node not reporting unlit and grey, and an
 * expiring one in the accent with its edges blinking); a genesis node a stepped tower with a lit crown, a beam rising into
 * the sky and a halo over it, which go dark with it; each delegation a line
 * along the grid with its days in words; for an auditor and up, the last
 * hour's flows between nodes as light trails in their realm's colour, each an
 * arc from one block's top to the other's, each realm's six largest moving (thicker and faster from 10 MB)
 * from the node that opened it to the one serving it, both ways where each opened one,
 * and the rest, and any whose opener is not known, faint and still. Hovering a block lifts it, shows its tooltip and lights
 * its flows, dimming the rest. Each realm has a card beside its zone, joined
 * to it by a leader line, with how many of its nodes are online and how many
 * were revoked, which opens to list its nodes while the pointer is on it, its
 * zone or a block of it; each node a tag over its block, what needs someone (an open finding too)
 * where something does and its name where nothing does; no label is laid
 * over another, and no tag over another block, and they are laid again only when the view
 * or what lies over it changes. A realm can be folded into one tower, a
 * storey a node in its light, the calmest at the foot (a run of one light one
 * box, with seams between its storeys), with what needs
 * someone in words over it and no flows: Realms or Nodes over the view sets
 * every realm, the − or + on a card that one, and a click on a tower shows
 * its nodes. Labels are the page's own text laid over the
 * canvas, so no font loads. The map is dark in both console themes: the view sits in a
 * `.dark` box and reads its colours there.
 *
 * It moves all the time, whatever the system's reduced-motion setting, because
 * its motion is what it says: a ring pulses out from the base of every node
 * that reports, one after another, a light trail runs along each delegation, an
 * expiring node's edges blink to the critical tone, light rises up each
 * genesis beam and its halo turns. It stops drawing only while nobody can see
 * it: scrolled out of view, or the tab hidden.
 *
 * On unmount everything it made is disposed and its context released; a
 * context the browser takes away instead is the view's cue to show the list
 * alone.
 */
import * as React from "react"
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  DoubleSide,
  EdgesGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OrthographicCamera,
  PlaneGeometry,
  Raycaster,
  Vector2,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Material,
} from "three"
import { LineMaterial } from "three/addons/lines/LineMaterial.js"
import { LineSegments2 } from "three/addons/lines/LineSegments2.js"
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js"
import { cn } from "cn"

import { MinusIcon, PlusIcon, XIcon } from "lucide-react"

import { StatusDot, ToneMark } from "@/components/console/primitives"
import { Button } from "@/components/ui/button"
import {
  HEIGHT,
  LIGHT_TONE,
  LIGHTS,
  type Block,
  type Cell,
  type LayoutNode,
  type Light,
  type NetworkModel,
  type Zone,
  trailLines,
  worseTone,
} from "@/components/console/protect/network-layout"
import { cssRgb, mixRgb, realmCss, surfaceRgb, toneRgb, type Rgb } from "@/lib/guardian/canvas-colour"
import { plural } from "@/lib/guardian/format"
import { bytes } from "@/lib/guardian/metric-format"
import type { FlowsRead } from "@/hooks/use-telemetry"
import type { Tone } from "@/lib/guardian/tone"

/** What the buttons over the view do: a zoom step, or the flight back out to the whole network. */
export interface SceneControls {
  zoom: (dir: 1 | -1) => void
  reset: () => void
}

/**
 * Where the camera is: flown in to a realm (its id) or out over them all, and
 * whether a flight is under way; and whether the scene is moving, or stopped
 * because it is off screen or the tab is hidden. The floor cell under the
 * camera's middle changes with every frame of a pan, so it is written straight
 * onto the map's card as `data-floor` instead.
 */
export interface SceneView {
  camera: string | null
  flight: boolean
  motion: "running" | "off-screen" | "hidden"
  /** The node under the pointer or in the list's focus, and how many of its flows are lit. */
  focus: string | null
  lit: number
  /** The node selected, whose inspector is open. */
  selected: string | null
}

/** What the scene says of itself: drawn, with what it drew, or gone to the list. */
export type SceneReport = { state: "ready"; nodes: number; flows: number; online: number } | { state: "fallback" }

/** What a node's panel says of it beyond its block, in words ready to show. */
export interface NodeFacts {
  /** The public address for a genesis node, the overlay address for a member. */
  address: string | null
  anchor: string
  /** Its credential's last day. */
  until: string
  renewed: string
  owner: string | null
  desc: string
  /** When it last reported, or why it does not. */
  reported: string
  uptime: string | null
  /** Its connections and peers now, while it reports. */
  conn: number | null
  peers: number | null
  /** Its worst open finding, "High · Port scan from …", for a role that reads findings. */
  finding: string | null
}

interface SceneProps {
  model: NetworkModel
  /** The node the list has under the pointer or in focus. */
  focus: string | null
  /** What the picture shows, for a screen reader. */
  summary: string
  /**
   * How each realm's last hour of flows read stands, or null where the
   * operator may not read flows: an inspector says a node's traffic where its
   * realm's was read, "Reading" while it is on its way, and "Not read" where
   * it failed.
   */
  read: ReadonlyMap<string, FlowsRead> | null
  /** What each node's panel says beyond the model, by id. */
  facts: ReadonlyMap<string, NodeFacts>
  /** A phone's map: realm chips over it, the realm's nodes at its foot, and no cards beside the zones. */
  phone: boolean
  onOpen: (id: string) => void
  /** Show a realm folded into one tower, or its nodes. */
  onFold: (realm: string, folded: boolean) => void
  onReport: (report: SceneReport) => void
  onView: (view: SceneView) => void
  ref?: React.Ref<SceneControls>
}

/** The camera looks down isometrically: 45° around and about 35° down, from the front. */
const VIEW = new Vector3(1, 1, 1).normalize()
/** A step of the zoom buttons, and how near and far the zoom may go, in pixels per cell. */
const ZOOM = 1.25
const SCALE = { min: 6, max: 160 }
/** How much of the view the whole network fills when the camera frames it, and a realm when it flies in. */
const FILL = 0.86
const FILL_REALM = 0.5
/** A flight's length in ms, eased out. */
const FLIGHT = 700
/** How long an expiring node's edges hold each colour, and a pulse takes to spread, in seconds. */
const BLINK = 0.55
const PULSE = 2.2
/** How far a key pans, in pixels, and how far a press may move and still be a click. */
const KEY_PAN = 60
const SLOP = 4
/** The floor: how large its plane is, in cells, and where its grid is lit most. */
const FLOOR = 4000

/** The colours of the view, each over its dark floor. */
interface Palette {
  floor: Rgb
  tone: (t: Tone) => Rgb
  /** A light's colour: an expiring node is still online, lit in the accent (its edges blink to the critical). */
  light: (l: Light) => Rgb
  realm: (hue: number) => Rgb
}

function palette(host: HTMLElement): Palette {
  const floor = surfaceRgb(host)
  const tones = new Map<Tone, Rgb>()
  const realms = new Map<number, Rgb>()
  const tone = (t: Tone) => {
    let c = tones.get(t)
    if (!c) tones.set(t, (c = toneRgb(host, t, floor)))
    return c
  }
  return {
    floor,
    tone,
    light: (l) => tone(l === "expiring" ? "ok" : LIGHT_TONE[l]),
    realm: (hue) => {
      let c = realms.get(hue)
      if (!c) realms.set(hue, (c = cssRgb(host, realmCss(hue), floor)))
      return c
    },
  }
}

/** A theme colour, given in sRGB as the page uses it, into a three.js colour. */
const srgb = ([r, g, b]: Rgb, c = new Color()) => c.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace)

/** A floor cell's point in the scene: x across, height up, y toward the front. */
const at = ([x, y]: Cell, h = 0) => new Vector3(x, h, y)

/** The minimap's size in CSS pixels, and its margin. */
const MINI = { w: 156, h: 88, pad: 8 }
/** How a floor cell's axes lie on the screen from the camera's angle: across by cos 30°, down by sin 30°. */
const ISO = { across: 0.866, down: 0.5 }
/** A floor point seen from the camera's angle, flat: across and down. */
const flat = ([x, y]: Cell): Cell => [(x - y) * ISO.across, (x + y) * ISO.down]

/** The minimap's mapping of floor points into its box, and back, fitted to the zones. */
export function miniMap(zones: Pick<Zone, "x0" | "y0" | "x1" | "y1">[]) {
  const pts = zones.flatMap((z) => [flat([z.x0, z.y0]), flat([z.x1, z.y0]), flat([z.x1, z.y1]), flat([z.x0, z.y1])])
  const [u0, u1] = [Math.min(...pts.map((p) => p[0]), 0), Math.max(...pts.map((p) => p[0]), 1)]
  const [v0, v1] = [Math.min(...pts.map((p) => p[1]), 0), Math.max(...pts.map((p) => p[1]), 1)]
  const k = Math.min((MINI.w - 2 * MINI.pad) / (u1 - u0), (MINI.h - 2 * MINI.pad) / (v1 - v0))
  const [ou, ov] = [(MINI.w - (u1 - u0) * k) / 2 - u0 * k, (MINI.h - (v1 - v0) * k) / 2 - v0 * k]
  return {
    points: (cells: Cell[]) => cells.map((c) => miniPoint(c)).join(" "),
  }
  function miniPoint(c: Cell) {
    const [u, v] = flat(c)
    return `${(ou + u * k).toFixed(1)},${(ov + v * k).toFixed(1)}`
  }
}

/** A zone's four corners, round from the back. */
const corners4 = (z: Pick<Zone, "x0" | "y0" | "x1" | "y1">): Cell[] => [
  [z.x0, z.y0],
  [z.x1, z.y0],
  [z.x1, z.y1],
  [z.x0, z.y1],
]

const ease = (t: number) => 1 - (1 - t) ** 3

/** The grid floor: fine lines a cell apart and brighter ones every four, fading out away from where the camera looks. */
const floorShader = {
  vertexShader: /* glsl */ `
    varying vec2 vFloor;
    void main() {
      vec4 world = modelMatrix * vec4(position, 1.0);
      vFloor = world.xz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uColour;
    uniform vec2 uCentre;
    uniform float uReach;
    varying vec2 vFloor;
    float line(vec2 p) {
      vec2 d = abs(fract(p - 0.5) - 0.5) / fwidth(p);
      return 1.0 - min(min(d.x, d.y), 1.0);
    }
    void main() {
      float minor = line(vFloor);
      float major = line(vFloor / 4.0);
      float fade = 1.0 - smoothstep(uReach * 0.35, uReach, length(vFloor - uCentre));
      gl_FragColor = vec4(uColour, max(minor * 0.10, major * 0.24) * fade);
    }`,
}

/** A genesis node's beam: brightest where it leaves the crown, gone by the top. */
const beamShader = {
  vertexShader: /* glsl */ `
    varying float vUp;
    void main() {
      vUp = uv.y;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uColour;
    uniform float uStrength;
    varying float vUp;
    void main() {
      gl_FragColor = vec4(uColour, pow(1.0 - vUp, 1.6) * uStrength);
    }`,
}
/** How tall a beam rises over its crown, and how wide its haze and core are, in cells. */
const BEAM = { h: 5, haze: 0.5, core: 0.07 }
/** A block's inset in its cell, and a genesis tower's tiers: inset and top of each. */
const INSET = 0.15
const TOWER_INSET = 0.1
const TIERS: [number, number][] = [
  [0.04, 0.35],
  [0.18, 1.15],
  [0.32, HEIGHT.genesis],
]

/** Lines that glow: a wide faint halo under a sharp core, both added to what is behind them. */
function glowLines(
  points: number[],
  colour: Rgb,
  width: number,
  { halo = 4, opacity = 1, dash }: { halo?: number; opacity?: number; dash?: [number, number] } = {}
) {
  const group = new Group()
  const geometry = new LineSegmentsGeometry()
  geometry.setPositions(points)
  const materials: LineMaterial[] = []
  for (const [w, o] of [
    [width * halo, 0.16 * opacity],
    [width, opacity],
  ]) {
    const material = new LineMaterial({
      linewidth: w,
      transparent: true,
      opacity: o,
      blending: AdditiveBlending,
      depthWrite: false,
      dashed: !!dash,
      dashSize: dash?.[0] ?? 1,
      gapSize: dash?.[1] ?? 0,
    })
    srgb(colour, material.color)
    materials.push(material)
    const line = new LineSegments2(geometry, material)
    if (dash) line.computeLineDistances()
    group.add(line)
  }
  return { group, materials }
}

/**
 * A light trail running along a route: a fading streak with a bright head,
 * moving `speed` cells a second from the route's first point to its last (a
 * dash offset falling with time moves the dashes toward the line's far end).
 */
function lightTrail(points: number[], colour: Rgb, width: number, speed: number, lag: number) {
  const trail = glowLines(points, colour, width, { opacity: 0.45, dash: [1.2, 2.8] })
  const head = glowLines(points, colour, width, { dash: [0.25, 3.75] })
  const group = new Group().add(trail.group, head.group)
  const all = [...trail.materials, ...head.materials]
  // The head rides the front of its streak.
  for (const m of head.materials) m.dashOffset = -0.95
  const tick = (t: number) => {
    for (const m of trail.materials) m.dashOffset = -((t + lag) * speed) % 4
    for (const m of head.materials) m.dashOffset = (-((t + lag) * speed) % 4) - 0.95
  }
  return { group, materials: all, tick }
}

/** A route along the grid, as the segment ends `glowLines` takes, a little over the floor. */
const segments = (path: Cell[], h = 0.01) =>
  path.slice(1).flatMap((p, i) => [...at(path[i], h).toArray(), ...at(p, h).toArray()])

/** How a selected node's block is lit: its faces' colour this much stronger, its edges this much wider with a brighter glow. */
const SHINE = { fill: 1.9, edge: 1.8, halo: 0.45 }

/**
 * A block's faces over the floor: its top lit most, the side facing right
 * less, the one facing left least; a crown's top all lit. `shine` lights
 * them as a selected block's, stronger and never dimmed, or puts them back.
 */
function faces(colour: Rgb, floor: Rgb, { dim = 1, crown = false } = {}) {
  const mix = [0.22, crown ? 1 : 0.4, 0.12]
  const tint = (k: number, on: boolean, c = new Color()) => srgb(mixRgb(floor, colour, on ? Math.min(1, k * SHINE.fill) : k * dim), c)
  // The faces the camera never sees are not drawn.
  const [right, top, left] = mix.map((k) => new MeshBasicMaterial({ color: tint(k, false) }))
  const hidden = new MeshBasicMaterial({ visible: false })
  const shine = (on: boolean) => [right, top, left].forEach((m, i) => tint(mix[i], on, m.color))
  // BoxGeometry's groups: +x, -x, +y, -y, +z, -z.
  return { materials: [right, hidden, top, hidden, left, hidden], shine }
}

/** The twelve edges of a unit box standing on the floor, as segment ends. */
const BOX_EDGES = Array.from(new EdgesGeometry(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)).getAttribute("position").array)

/** A square on the floor around a cell's middle, `r` from it each way, at height `h`, as segment ends. */
const square = (x: number, y: number, r: number, h: number) =>
  segments(
    [
      [x - r, y - r],
      [x + r, y - r],
      [x + r, y + r],
      [x - r, y + r],
      [x - r, y - r],
    ],
    h
  )

/** A box on the screen, in CSS pixels from the view's top left. */
interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}
/** A leader line from a label's box to the point it names: from the box's nearest point. */
const lead = (b: Box, p: Pt): [number, number, number, number] => [Math.min(Math.max(p.x, b.x0), b.x1), Math.min(Math.max(p.y, b.y0), b.y1), p.x, p.y]

/** A place moved inside a view `W` by `H`, its leader line kept to what it names. */
function inView(o: Spot, W: number, H: number): Spot {
  const dx = Math.min(Math.max(o.box.x0, 2), Math.max(2, W - 2 - (o.box.x1 - o.box.x0))) - o.box.x0
  const dy = Math.min(Math.max(o.box.y0, 2), Math.max(2, H - 2 - (o.box.y1 - o.box.y0))) - o.box.y0
  const box = { x0: o.box.x0 + dx, y0: o.box.y0 + dy, x1: o.box.x1 + dx, y1: o.box.y1 + dy }
  return { box, lead: o.lead && lead(box, { x: o.lead[2], y: o.lead[3] }) }
}


/** A place a label may take, and its leader line: from the label to what it names. */
interface Spot {
  box: Box
  lead: [number, number, number, number] | null
}
/**
 * The order labels are laid in: an open node panel first, so it is always
 * shown; then each tag that says what needs someone, nearest its block; the
 * delegations' days; the realms' cards around them; and last the tags that
 * only name a node, where room is left.
 */
const RANKS: Record<string, number> = { panel: -1, tag: 0, wire: 1, card: 2, name: 3 }
/** How many places a label of each kind has a ring: the places of one ring are as near as each other. */
const RING: Record<string, number> = { panel: 4, tag: 3, wire: 4, card: 8, name: 3 }

/**
 * A realm's name lies on the floor outside its zone's front edge: its text
 * runs along the edge (the screen's direction of the floor's x) and down from
 * it (the floor's y), `NAME_GAP` pixels clear of the edge's glow, on a strip
 * of the floor's colour that hides a delegation or flow passing under it.
 */
const NAME_SKEW = `matrix(${ISO.across}, ${ISO.down}, ${-ISO.across}, ${ISO.down}, 0, 0)`
const NAME_GAP = 8
/** The strip a realm's name covers on the screen, from its point on the edge and its text's size. */
const nameStrip = (s: Pt, w: number, h: number): Pt[] =>
  [
    [0, NAME_GAP],
    [w, NAME_GAP],
    [w, NAME_GAP + h],
    [0, NAME_GAP + h],
  ].map(([u, v]) => ({ x: s.x + ISO.across * (u - v), y: s.y + ISO.down * (u + v) }))

const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

type Pt = { x: number; y: number }
/** The convex outline round some points, anticlockwise on the screen. */
function hull(points: Pt[]): Pt[] {
  const ps = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const turn = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const half = (list: Pt[]) => {
    const out: Pt[] = []
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop()
      out.push(p)
    }
    return out.slice(0, -1)
  }
  return [...half(ps), ...half([...ps].reverse())]
}

/** Whether a box and a convex outline overlap: no axis of either separates them. */
function crosses(b: Box, poly: Pt[]) {
  const corners: Pt[] = [
    { x: b.x0, y: b.y0 },
    { x: b.x1, y: b.y0 },
    { x: b.x1, y: b.y1 },
    { x: b.x0, y: b.y1 },
  ]
  const apart = (nx: number, ny: number) => {
    const a = poly.map((p) => nx * p.x + ny * p.y)
    const c = corners.map((p) => nx * p.x + ny * p.y)
    return Math.max(...a) <= Math.min(...c) || Math.max(...c) <= Math.min(...a)
  }
  if (apart(1, 0) || apart(0, 1)) return false
  return !poly.some((p, i) => {
    const q = poly[(i + 1) % poly.length]
    return apart(q.y - p.y, p.x - q.x)
  })
}

/** What is under the pointer: a block, or a realm's zone. */
type Hit = { block?: string; zone?: string }

interface Engine {
  setModel: (model: NetworkModel) => { nodes: number; flows: number; online: number }
  setFocus: (id: string | null) => void
  setSelected: (id: string | null) => void
  /** Lay the labels out again: what is over the canvas changed. */
  relabel: () => void
  /** Fly in to a realm, by id, or out to the whole network, letting go of a node selected elsewhere. */
  fly: (realm: string | null) => void
  controls: SceneControls
  dispose: () => void
}

/**
 * The renderer, camera and what they draw, on `gl`'s canvas in `host`, with
 * `overlay` holding the labels it places.
 */
function createEngine(
  host: HTMLDivElement,
  overlay: HTMLDivElement,
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  on: {
    lost: () => void
    view: (view: SceneView) => void
    hover: (hit: Hit | null) => void
    select: (id: string | null) => void
    unfold: (realm: string) => void
  }
): Engine {
  const renderer = new WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true })
  renderer.setClearColor(0x000000, 0)
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const camera = new OrthographicCamera()
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)

  const floor = new Mesh(
    new PlaneGeometry(FLOOR, FLOOR).rotateX(-Math.PI / 2),
    new ShaderMaterial({
      ...floorShader,
      uniforms: { uColour: { value: new Color() }, uCentre: { value: [0, 0] }, uReach: { value: 60 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  )
  floor.renderOrder = -1
  scene.add(floor)
  const content = new Group()
  scene.add(content)
  /** What moves, frame by frame: each given the time in seconds. */
  let tickers: ((t: number) => void)[] = []
  /** The node in focus, the blocks that lift, and each flow's ends with what to light or dim. */
  let focus: string | null = null
  let lit = 0
  let lifts = new Map<string, Group>()
  let trails: { a: string; b: string; route: LineMaterial[]; moving: Group | null }[] = []

  /** What a click can land on: zones' floors and blocks' bodies. */
  let pickables: Object3D[] = []
  /** What the model drawn drew, to skip a model that draws the same. */
  let drawn = ""
  /** The node selected, and how each block is lit as the one selected or put back, by id. */
  let selected: string | null = null
  let shines = new Map<string, (on: boolean) => void>()

  let model: NetworkModel | null = null
  let raf = 0
  let disposing = false
  /** Where the camera looks on the floor, and how many pixels a cell is. */
  const view = { x: 0, y: 0, scale: 24 }
  let home = { ...view }
  /**
   * The realm it has flown in to, and a flight under way; whether the camera
   * is still where it last flew (no pan or zoom since), so a resize or a new
   * model frames it again, and the scale it flew to.
   */
  let flown: string | null = null
  let flight: { from: typeof view; to: typeof view; t0: number } | null = null
  let settled = true
  let framed = view.scale
  let told = ""
  let floorTold = ""
  const w = () => host.clientWidth || 1
  const h = () => host.clientHeight || 1

  const aim = () => {
    const [cw, ch] = [w() / view.scale / 2, h() / view.scale / 2]
    Object.assign(camera, { left: -cw, right: cw, top: ch, bottom: -ch, near: -500, far: 500 })
    camera.position.copy(at([view.x, view.y])).addScaledVector(VIEW, 100)
    camera.lookAt(at([view.x, view.y]))
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    // The floor follows the camera, a whole cell at a time, so its lines stay on the cells.
    floor.position.set(Math.round(view.x), 0, Math.round(view.y))
    const cell = `${Math.round(view.x)},${Math.round(view.y)}`
    if (cell !== floorTold) {
      floorTold = cell
      host.closest("[data-slot=card]")?.setAttribute("data-floor", cell)
    }
    const now = { camera: flown, flight: !!flight, motion, focus, lit, selected }
    const key = `${now.camera}|${now.flight}|${now.motion}|${now.focus}|${now.lit}|${now.selected}`
    if (key !== told) {
      told = key
      on.view(now)
    }
    const u = (floor.material as ShaderMaterial).uniforms
    u.uCentre.value = [view.x, view.y]
    u.uReach.value = Math.max(w(), h()) / view.scale
  }

  /** A point's place on the canvas in CSS pixels. */
  const v = new Vector3()
  const project = (p: Vector3) => {
    v.copy(p).project(camera)
    return { x: ((v.x + 1) / 2) * w(), y: ((1 - v.y) / 2) * h() }
  }

  /** Where each label's point is, by its `data-at` key. */
  let anchors = new Map<string, Vector3>()
  /** Each zone's outline on the screen, its blocks' height included, which a realm's card keeps off. */
  let tops = new Map<string, number>()
  /**
   * Each label's size, and each realm name's, read once a model (an open
   * panel's once each time what lies over the canvas changes, `gen`, since its
   * words come in as its reads do), and the place each label last took, kept
   * while no nearer place is free so it holds still.
   */
  let sizes = new WeakMap<HTMLElement, { w: number; h: number; gen?: number }>()
  const chosen = new Map<string, number>()
  /** Labels are laid out again only when the view moved or what lies over it changed (`gen`). */
  let gen = 0
  let placed = ""
  const place = () => {
    const key = `${view.x}|${view.y}|${view.scale}|${w()}|${h()}|${gen}`
    if (key === placed) return
    placed = key
    for (const el of overlay.querySelectorAll<HTMLElement>("[data-at]:not([data-label])")) {
      const p = anchors.get(el.dataset.at ?? "")
      el.style.visibility = p ? "visible" : "hidden"
      if (p) {
        const s = project(p)
        el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`
      }
    }
    placeLabels()
  }

  /** A block's outline on the screen from its top's middle, `p`, and the box round it: a genesis tower's at its widest tier. */
  const outlineAt = (p: Vector3, kind?: Block["kind"]) => {
    const r = 0.5 - (kind === "genesis" ? TIERS[0][0] : TOWER_INSET)
    const outline = hull(
      [
        [p.x - r, p.z - r],
        [p.x + r, p.z - r],
        [p.x + r, p.z + r],
        [p.x - r, p.z + r],
      ].flatMap((c) => [project(at(c as Cell)), project(at(c as Cell, p.y))])
    )
    const xs = outline.map((q) => q.x)
    const ys = outline.map((q) => q.y)
    return { outline, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } }
  }

  /**
   * An open panel's place where no place beside its block is free of the
   * realms' names: one beside it over a name, else one moved into the view,
   * the side of its block with room first, off what lies over the view and
   * clear of its block and the names, then over a name; failing those, clear
   * of its block and the names, then of its block, else the first.
   */
  const shown = (
    options: Spot[],
    fits: (o: Spot, offNames: boolean) => boolean,
    free: (o: Spot) => boolean,
    clear: (o: Spot, offNames: boolean) => boolean,
    s: Pt,
    W: number
  ) => {
    const over = options.find((o) => fits(o, false))
    if (over) return over
    const roomy = (o: Spot) => (s.x > W / 2 ? o.box.x1 <= s.x : o.box.x0 >= s.x)
    const moved = [...options.filter(roomy), ...options.filter((o) => !roomy(o))].map((o) => inView(o, W, h()))
    return (
      moved.find((o) => free(o) && clear(o, true)) ??
      moved.find((o) => free(o) && clear(o, false)) ??
      moved.find((o) => clear(o, true)) ??
      moved.find((o) => clear(o, false)) ??
      moved[0]
    )
  }

  /**
   * The labels, laid so that none covers another or a realm's name on the
   * floor: an open node panel beside its block, off it; each realm's card
   * beside its zone, off every zone, joined to its nearest corner by a leader
   * line; each tag over its block on a stem, raised or moved aside past the
   * labels placed before it and off every other block, so each block can
   * still be pointed at; each delegation's days beside its line. A label keeps
   * the place it took last while that is as near as the nearest place free,
   * so it does not jump as the view moves, and one with no room left is not
   * shown, but for the panel, which is moved into the view (`shown`).
   */
  const placeLabels = () => {
    const host = overlay.parentElement
    if (!host || !model) return
    const [W, H] = [w(), h()]
    const r0 = host.getBoundingClientRect()
    // What lies over the view, inside it or over it from the map around it: the minimap, a pinned panel, the list.
    const taken: Box[] = [...(host.closest("[data-slot=card]") ?? host).querySelectorAll<HTMLElement>("[data-obstacle]")].map((el) => {
      const r = el.getBoundingClientRect()
      return { x0: r.left - r0.left, y0: r.top - r0.top, x1: r.right - r0.left, y1: r.bottom - r0.top }
    })
    const hulls = model.zones.map((z) => {
      const top = tops.get(z.id) ?? 0
      return hull(corners4(z).flatMap((c) => [project(at(c)), project(at(c, top))]))
    })
    // Each realm's name on the floor, which no label covers.
    const names = [...overlay.querySelectorAll<HTMLElement>("[data-zone]")].flatMap((el) => {
      const p = anchors.get(el.dataset.at ?? "")
      const text = el.firstElementChild as HTMLElement | null
      if (!p || !text) return []
      let size = sizes.get(text)
      if (!size) sizes.set(text, (size = { w: text.offsetWidth, h: text.offsetHeight }))
      return [nameStrip(project(p), size.w, size.h)]
    })
    // Each block in view, as its outline on the screen and the box round that, which a tag keeps off but for its own.
    const solids = new Map(
      model.blocks.flatMap((b) => {
        const { outline, box } = outlineAt(at([b.cell[0] + 0.5, b.cell[1] + 0.5], b.height), b.kind)
        return box.x1 < 0 || box.y1 < 0 || box.x0 > W || box.y0 > H ? [] : [[`block:${b.id}` as string, { outline, box }] as const]
      })
    )
    const over = (o: Spot, b: { outline: Pt[]; box: Box }) => meets(b.box, o.box) && crosses(o.box, b.outline)
    const labels = [...overlay.querySelectorAll<HTMLElement>("[data-label]")].sort((a, b) => RANKS[a.dataset.kind ?? ""] - RANKS[b.dataset.kind ?? ""])
    const lines: string[] = []
    for (const el of labels) {
      const panel = el.dataset.kind === "panel"
      const tagLike = el.dataset.kind === "tag" || el.dataset.kind === "name"
      // A tag whose block is out of view has nowhere to go.
      const own = solids.get(el.dataset.at ?? "")
      if (tagLike && !own) {
        el.style.visibility = "hidden"
        continue
      }
      let size = sizes.get(el)
      if (!size || (panel && size.gen !== gen)) sizes.set(el, (size = { w: el.offsetWidth, h: el.offsetHeight, gen }))
      const options = candidates(el, size, own?.box)
      const id = el.dataset.label!
      // A tag keeps off every block but its own; the panel off its own.
      const clear = (o: Spot, offNames = true) =>
        (!offNames || !names.some((n) => crosses(o.box, n))) &&
        (tagLike ? ![...solids].some(([at, b]) => at !== el.dataset.at && over(o, b)) : !(panel && own && over(o, own)))
      const free = (o: Spot) => !taken.some((t) => meets(t, o.box))
      const fits = (o: Spot, offZones: boolean, offNames = true) =>
        o.box.x0 >= 2 && o.box.y0 >= 2 && o.box.x1 <= W - 2 && o.box.y1 <= H - 2 && free(o) && clear(o, offNames) && (!offZones || !hulls.some((z) => crosses(o.box, z)))
      const card = el.dataset.kind === "card"
      // The place it took last, while that is as near as the nearest place free now, so it holds still but never strays.
      const ring = (o: Spot) => Math.floor(options.indexOf(o) / (RING[el.dataset.kind ?? ""] ?? 1))
      const pick = (offZones: boolean) => {
        const best = options.find((o) => fits(o, offZones))
        const last = options[chosen.get(id) ?? -1]
        return last && best && fits(last, offZones) && ring(last) <= ring(best) ? last : best
      }
      const point = anchors.get(el.dataset.at ?? "")
      const spot = pick(card) ?? (card ? pick(false) : panel && point && options.length ? shown(options, (o, offNames) => fits(o, false, offNames), free, clear, project(point), W) : undefined)
      el.style.visibility = spot ? "visible" : "hidden"
      if (!spot) continue
      chosen.set(id, options.indexOf(spot))
      taken.push(spot.box)
      el.style.transform = `translate(${spot.box.x0.toFixed(1)}px, ${spot.box.y0.toFixed(1)}px)`
      if (spot.lead) lines.push(`M${spot.lead.map((n) => n.toFixed(1)).join(" ")}`)
      // A card low in the view opens its list upward.
      const drop = el.querySelector<HTMLElement>("[data-drop]")
      if (drop) {
        const up = spot.box.y0 > H / 2
        drop.style.top = up ? "auto" : "100%"
        drop.style.bottom = up ? "100%" : "auto"
      }
    }
    host.querySelector("[data-leaders]")?.setAttribute("d", lines.join(" "))
  }

  /** Where a label may go, best first, and the line that joins it to what it names. */
  const candidates = (el: HTMLElement, { w: lw, h: lh }: { w: number; h: number }, ownBox?: Box): Spot[] => {
    const box = (x0: number, y0: number): Box => ({ x0, y0, x1: x0 + lw, y1: y0 + lh })
    if (el.dataset.kind === "card") {
      const z = model?.zones.find((x) => x.id === el.dataset.card)
      if (!z) return []
      const [T, R, B, L] = corners4(z).map((c) => project(at(c)))
      const out: Spot[] = []
      for (const g of [14, 36, 72, 120]) {
        for (const [b, p] of [
          [box(L.x - g - lw, L.y - lh / 2), L],
          [box(R.x + g, R.y - lh / 2), R],
          [box(T.x - lw / 2, T.y - g - lh), T],
          [box(B.x - lw / 2, B.y + g), B],
          [box(L.x - g - lw, L.y - g - lh), L],
          [box(R.x + g, R.y - g - lh), R],
          [box(L.x - g - lw, L.y + g), L],
          [box(R.x + g, R.y + g), R],
        ] as const)
          out.push({ box: b, lead: lead(b, p) })
      }
      return out
    }
    const p = anchors.get(el.dataset.at ?? "")
    if (!p) return []
    const s = project(p)
    // Its own block's box on the screen, whatever the zoom: as the layout measured it where it is in view.
    const own = ownBox ?? outlineAt(p).box
    if (el.dataset.kind === "panel") {
      const out: Spot[] = []
      // Beside its block, level with its top, then above or below it.
      for (const g of [12, 60])
        for (const b of [
          box(own.x1 + g, s.y - lh / 2),
          box(own.x0 - g - lw, s.y - lh / 2),
          box(own.x1 + g, s.y - lh + 24),
          box(own.x0 - g - lw, s.y - lh + 24),
          box(own.x1 + g, s.y - 24),
          box(own.x0 - g - lw, s.y - 24),
        ])
          out.push({ box: b, lead: lead(b, s) })
      for (const g of [12, 60]) for (const b of [box(s.x - lw / 2, own.y0 - g - lh), box(s.x - lw / 2, own.y1 + g)]) out.push({ box: b, lead: lead(b, s) })
      return out
    }
    if (el.dataset.kind === "tag" || el.dataset.kind === "name") {
      const out: Spot[] = []
      for (const lift of [8, 26, 44, 62])
        for (const dx of [0, -(lw / 2 + 6), lw / 2 + 6]) {
          const b = box(s.x - lw / 2 + dx, s.y - lift - lh)
          out.push({ box: b, lead: lead(b, s) })
        }
      // Where the blocks behind fill the room over it: beside it, then on the floor in front of it.
      const mid = (s.y + own.y1) / 2
      for (const g of [8, 26]) {
        for (const b of [box(own.x1 + g, mid - lh / 2), box(own.x0 - g - lw, mid - lh / 2), box(s.x - lw / 2, own.y1 + g)]) out.push({ box: b, lead: lead(b, s) })
      }
      // A tag says what needs someone, so it always shows: higher on its stem, over the blocks behind, where it is long
      // ("silent · 3 d left · low finding") or its realm crowded. A plain name gives way instead.
      if (el.dataset.kind === "tag")
        for (const lift of [80, 98, 116, 134])
          for (const dx of [0, -(lw / 2 + 6), lw / 2 + 6]) {
            const b = box(s.x - lw / 2 + dx, s.y - lift - lh)
            out.push({ box: b, lead: lead(b, s) })
          }
      return out
    }
    const out: Spot[] = []
    for (const g of [8, 28]) {
      for (const b of [box(s.x + g, s.y - lh / 2), box(s.x - g - lw, s.y - lh / 2), box(s.x - lw / 2, s.y - g - lh), box(s.x - lw / 2, s.y + g)])
        out.push({ box: b, lead: g > 8 ? lead(b, s) : null })
    }
    return out
  }

  /** The screen's axes over the floor: how many pixels a cell along x and along y moves, and the middle's place. */
  const axes = () => {
    const o = project(at([view.x, view.y]))
    const ex = project(at([view.x + 1, view.y]))
    const ey = project(at([view.x, view.y + 1]))
    return { a: ex.x - o.x, b: ey.x - o.x, c: ex.y - o.y, d: ey.y - o.y, o }
  }
  /** The floor point under a point of the canvas. */
  const toFloor = (sx: number, sy: number): Cell => {
    const { a, b, c, d, o } = axes()
    const det = a * d - b * c
    const [dx, dy] = [sx - o.x, sy - o.y]
    return [view.x + (d * dx - b * dy) / det, view.y + (-c * dx + a * dy) / det]
  }
  /** Drag the floor by a move of the pointer: what was under it stays under it. */
  const panBy = (dx: number, dy: number) => {
    const { a, b, c, d } = axes()
    const det = a * d - b * c
    view.x -= (d * dx - b * dy) / det
    view.y -= (-c * dx + a * dy) / det
    moved()
  }
  /** Zoom by `k` about a point of the canvas, which stays where it is. */
  const zoomAt = (k: number, sx = w() / 2, sy = h() / 2) => {
    const [fx, fy] = toFloor(sx, sy)
    const next = Math.min(SCALE.max, Math.max(SCALE.min, view.scale * k))
    const r = view.scale / next
    view.x = fx - (fx - view.x) * r
    view.y = fy - (fy - view.y) * r
    view.scale = next
    moved()
  }
  /**
   * The camera moved by hand: no longer where it flew, and no longer in the
   * realm it flew to once that realm's middle leaves the view or it is zoomed
   * out to under half the scale it flew in at.
   */
  const moved = () => {
    aim()
    flight = null
    settled = false
    const z = flown ? zoneOf(flown) : undefined
    if (z) {
      const c = project(at([(z.x0 + z.x1) / 2, (z.y0 + z.y1) / 2]))
      if (c.x < 0 || c.y < 0 || c.x > w() || c.y > h() || view.scale < framed / 2) flown = null
    }
    if (motion === "running") invalidate()
    else still()
  }
  const zoneOf = (id: string) => model?.zones.find((x) => x.id === id)

  /**
   * The view that frames a box of the floor, filling `fill` of the canvas
   * between what lies over its top and its foot (a phone's realm chips and
   * node panel), the box's middle in the middle of what is left.
   */
  const framing = (b: { x0: number; y0: number; x1: number; y1: number }, fill: number, tall = 2) => {
    const keep = { ...view }
    const top = host.querySelector<HTMLElement>("[data-head]")?.offsetHeight ?? 0
    const foot = host.querySelector<HTMLElement>("[data-foot]")?.offsetHeight ?? 0
    const room = Math.max(1, h() - top - foot)
    Object.assign(view, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, scale: 1 })
    aim()
    const pts = [...corners4(b).map((c) => at(c)), at([b.x0, b.y0], tall), at([b.x1, b.y0], tall)].map(project)
    const sw = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x))
    const sh = Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y))
    view.scale = Math.min(SCALE.max, Math.max(SCALE.min, Math.min((w() * fill) / sw, (room * fill) / sh)))
    aim()
    const [x, y] = toFloor(w() / 2, h() / 2 + (foot - top) / 2)
    const out = { x, y, scale: view.scale }
    Object.assign(view, keep)
    aim()
    return out
  }

  const flyTo = (to: typeof view, realm: string | null) => {
    flown = realm
    settled = true
    framed = to.scale
    // Out of sight there is nothing to see it fly: it is there.
    if (motion !== "running") {
      flight = null
      Object.assign(view, to)
      still()
      return
    }
    flight = { from: { ...view }, to, t0: performance.now() }
    invalidate()
  }
  /** Where a flight to a realm, or out to the whole network, ends. */
  const target = (realm: string | null) => {
    const z = realm ? zoneOf(realm) : undefined
    return z ? { to: framing(z, FILL_REALM), realm: z.id } : { to: (home = model ? framing(model.bounds, FILL) : home), realm: null }
  }
  const fly = (realm: string | null) => {
    // A node selected is let go of when the camera leaves its realm.
    const b = selected ? model?.blocks.find((x) => x.id === selected) : undefined
    if (b && b.realm !== realm) on.select(null)
    const { to, realm: r } = target(realm)
    flyTo(to, r)
  }
  /**
   * The size of the view or of the network changed: while the camera is
   * where it last flew, it is there again, framed anew; a realm no longer
   * drawn sends it back out to the whole network.
   */
  const reframe = () => {
    if (!model) return
    if (flown && !zoneOf(flown)) flown = null
    const { to, realm } = target(flown)
    if (!settled) return
    framed = to.scale
    if (flight) flight.to = to
    else {
      Object.assign(view, to)
      flown = realm
      aim()
    }
    if (motion === "running") invalidate()
    else still()
  }

  /** The minimap's window: the floor the canvas shows, in the minimap's box. */
  let mini: ReturnType<typeof miniMap> | null = null
  const placeMini = () => {
    const el = overlay.parentElement?.querySelector<SVGPolygonElement>("[data-mini-view]")
    if (!el || !mini) return
    const m = mini
    el.setAttribute("points", m.points([toFloor(0, 0), toFloor(w(), 0), toFloor(w(), h()), toFloor(0, h())]))
  }

  // Always moving while it can be seen; nothing drawn while it cannot.
  let seen = false
  let motion: SceneView["motion"] = "off-screen"
  const draw = () => {
    raf = 0
    if (disposing || motion !== "running") return
    const t = performance.now() / 1000
    for (const tick of tickers) tick(t)
    if (flight) {
      const t = Math.min(1, (performance.now() - flight.t0) / FLIGHT)
      const e = ease(t)
      const { from, to } = flight
      view.x = from.x + (to.x - from.x) * e
      view.y = from.y + (to.y - from.y) * e
      view.scale = from.scale * (to.scale / from.scale) ** e
      if (t >= 1) flight = null
    }
    aim()
    renderer.render(scene, camera)
    place()
    placeMini()
    invalidate()
  }
  /** Out of sight nothing is drawn, but the camera and labels are kept where they are, so the page reads true. */
  const still = () => {
    aim()
    place()
    placeMini()
  }
  const invalidate = () => {
    if (!raf && !disposing && motion === "running") raf = requestAnimationFrame(draw)
  }
  const rerun = () => {
    const next = !seen ? "off-screen" : document.visibilityState === "hidden" ? "hidden" : "running"
    if (next === motion) return
    motion = next
    if (motion !== "running") {
      cancelAnimationFrame(raf)
      raf = 0
      still()
    } else invalidate()
  }
  const watch = new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1].isIntersecting
    rerun()
  })
  watch.observe(host)
  document.addEventListener("visibilitychange", rerun)

  const resize = () => {
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.setSize(w(), h(), false)
    sizes = new WeakMap()
    gen++
    reframe()
    invalidate()
  }
  const sized = new ResizeObserver(resize)
  sized.observe(host)
  // A window moved to a screen of another pixel ratio keeps its size: the ratio is watched on its own.
  let ratio: MediaQueryList | null = null
  const onRatio = () => {
    ratio?.removeEventListener("change", onRatio)
    ratio = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
    ratio.addEventListener("change", onRatio)
    resize()
  }
  onRatio()

  /** Every geometry and material under `o` let go, but the shared box. */
  const release = (o: Object3D) => {
    o.traverse((x) => {
      const part = x as Partial<Mesh>
      if (part.geometry && part.geometry !== box) part.geometry.dispose()
      const m = part.material as Material | Material[] | undefined
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) mat.dispose()
    })
  }

  const drawZone = (z: Zone, p: Palette) => {
    const colour = p.realm(z.hue)
    const [w, d] = [z.x1 - z.x0, z.y1 - z.y0]
    const fill = new Mesh(
      new PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ color: srgb(colour), transparent: true, opacity: 0.07, depthWrite: false })
    )
    fill.position.set(z.x0 + w / 2, 0.002, z.y0 + d / 2)
    fill.userData = { zone: z.id }
    content.add(fill)
    pickables.push(fill)
    const ring = corners4(z)
    content.add(glowLines(segments([...ring, ring[0]]), colour, 1.25).group)
    // A brighter tick along each corner, a cell each way.
    const ticks = ([cx, cy, sx, sy]: number[]): Cell[] => [
      [cx + sx, cy],
      [cx, cy],
      [cx, cy],
      [cx, cy + sy],
    ]
    const tick = [
      [z.x0, z.y0, 1, 1],
      [z.x1, z.y0, -1, 1],
      [z.x1, z.y1, -1, -1],
      [z.x0, z.y1, 1, -1],
    ].flatMap((c) => {
      const t = ticks(c)
      return [...at(t[0], 0.01).toArray(), ...at(t[1], 0.01).toArray(), ...at(t[2], 0.01).toArray(), ...at(t[3], 0.01).toArray()]
    })
    content.add(glowLines(tick, colour, 2.5).group)
  }

  /** A box of the block: its faces and its glowing edges, from `z0` up to `z1`, inset in its cell. */
  const tier = (group: Group, light: Light, p: Palette, inset: number, z0: number, z1: number, crown = false) => {
    const colour = p.light(light)
    const silent = light === "silent"
    const look = faces(colour, p.floor, { dim: silent ? 0.6 : 1, crown: crown && !silent })
    const body = new Mesh(box, look.materials)
    body.scale.set(1 - 2 * inset, z1 - z0, 1 - 2 * inset)
    body.position.y = z0
    group.add(body)
    const [width, halo, opacity] = [1.25, silent ? 1 : 4, silent ? 0.7 : 1]
    const edges = glowLines(BOX_EDGES, colour, width, { halo, opacity })
    edges.group.scale.copy(body.scale)
    edges.group.position.y = z0
    group.add(edges.group)
    // Selected, its faces stronger and its edges wider, lit full, in a wider, brighter glow; or as drawn.
    const [glow, core] = edges.materials
    const drawnAs = { glow: [glow.linewidth, glow.opacity], core: [core.linewidth, core.opacity] }
    const shine = (on: boolean) => {
      look.shine(on)
      ;[glow.linewidth, glow.opacity] = on ? [width * 4 * SHINE.edge, SHINE.halo] : drawnAs.glow
      ;[core.linewidth, core.opacity] = on ? [width * SHINE.edge, 1] : drawnAs.core
    }
    if (light === "expiring") {
      const [on, off] = [srgb(colour), srgb(p.tone("bad"))]
      tickers.push((t) => {
        for (const m of edges.materials) m.color.copy(Math.floor(t / BLINK) % 2 ? off : on)
      })
    }
    return { body, shine }
  }

  /** A genesis node's beam into the sky and the halo turning over its crown, lit only while it is online. */
  const beacon = (group: Group, p: Palette) => {
    const colour = srgb(p.tone("ok"))
    for (const [width, strength] of [
      [BEAM.haze, 0.35],
      [BEAM.core, 1],
    ]) {
      for (const turn of [Math.PI / 4, -Math.PI / 4]) {
        const plane = new Mesh(
          new PlaneGeometry(width, BEAM.h).translate(0, HEIGHT.genesis + BEAM.h / 2, 0),
          new ShaderMaterial({
            ...beamShader,
            uniforms: { uColour: { value: colour }, uStrength: { value: strength } },
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
            side: DoubleSide,
          })
        )
        plane.rotation.y = turn
        group.add(plane)
      }
    }
    // Light rising up the beam, and the halo's dashes turning.
    const rise = glowLines([0, HEIGHT.genesis, 0, 0, HEIGHT.genesis + BEAM.h, 0], p.tone("ok"), 2, { dash: [0.3, 1.2] })
    const halo = glowLines(square(0, 0, 0.55, HEIGHT.genesis + 0.55), p.tone("ok"), 1.4, { dash: [0.5, 0.2] })
    group.add(rise.group, halo.group)
    group.add(glowLines(square(0, 0, 0.62, HEIGHT.genesis + 0.55), p.tone("ok"), 1, { halo: 1, opacity: 0.35 }).group)
    const lag = Math.random()
    tickers.push((t) => {
      for (const m of rise.materials) m.dashOffset = -((t + lag) * 1.2) % 1.5
      for (const m of halo.materials) m.dashOffset = -((t + lag) * 0.6) % 0.7
    })
  }

  /** A ring on the floor growing out from a block's base and fading, the next block's a beat later. */
  let order = 0
  const pulse = (group: Group, p: Palette, light: Light, i: number) => {
    const ring = glowLines(square(0, 0, 0.5, 0.004), p.light(light), 1.25, { halo: 2 })
    group.add(ring.group)
    const lag = (i * 0.37) % PULSE
    tickers.push((t) => {
      const k = ((t + lag) % PULSE) / PULSE
      ring.group.scale.setScalar(0.6 + 1.3 * k)
      ring.materials[0].opacity = 0.16 * (1 - k)
      ring.materials[1].opacity = 0.9 * (1 - k)
    })
  }

  /**
   * A folded realm's tower: a storey a node, in its light, the calmest at the
   * foot. Each run of one light is one box, a seam round it between storeys,
   * so a tower of a hundred nodes is a few boxes.
   */
  const storeys = (group: Group, b: Block, p: Palette) => {
    const n = b.storeys.length
    const per = (b.height - HEIGHT.base) / n
    const top = (i: number) => HEIGHT.base + i * per
    const bodies: ReturnType<typeof tier>[] = []
    for (let i = 0; i < n; ) {
      let j = i + 1
      while (j < n && b.storeys[j] === b.storeys[i]) j++
      bodies.push(tier(group, b.storeys[i], p, TOWER_INSET, i ? top(i) : 0, top(j)))
      const r = 0.5 - TOWER_INSET + 0.002
      const seams = Array.from({ length: j - i - 1 }, (_, k) => square(0, 0, r, top(i + k + 1))).flat()
      if (seams.length) {
        // Dark lines in the floor's colour, drawn over the box rather than added to it.
        const geometry = new LineSegmentsGeometry()
        geometry.setPositions(seams)
        const material = new LineMaterial({ linewidth: 1.5 })
        srgb(p.floor, material.color)
        group.add(new LineSegments2(geometry, material))
      }
      i = j
    }
    return bodies
  }

  const drawBlock = (b: Block, p: Palette) => {
    const group = new Group()
    const bodies =
      b.kind === "genesis"
        ? TIERS.map(([inset, top], i) => tier(group, b.light, p, inset, i ? TIERS[i - 1][1] : 0, top, i === TIERS.length - 1))
        : b.kind === "tower"
          ? storeys(group, b, p)
          : [tier(group, b.light, p, INSET, 0, b.height)]
    for (const { body } of bodies) {
      body.userData = { block: b.id }
      pickables.push(body)
    }
    if (b.kind === "genesis" && b.live) beacon(group, p)
    if (b.live) pulse(group, p, b.light, order++)
    group.position.set(b.cell[0] + 0.5, 0, b.cell[1] + 0.5)
    content.add(group)
    lifts.set(b.id, group)
    shines.set(b.id, (on) => bodies.forEach((x) => x.shine(on)))
  }

  /** Light the focused node's flows and dim the rest; with no focus, all as drawn. */
  const light = () => {
    lit = 0
    for (const t of trails) {
      const mine = !!focus && (t.a === focus || t.b === focus)
      if (mine) lit++
      const k = !focus ? 1 : mine ? 3 : 0.25
      t.route[0].opacity = 0.05 * k
      t.route[1].opacity = Math.min(1, 0.35 * k)
      if (t.moving) t.moving.visible = !focus || mine
    }
  }

  /** The selected node's block lit as selected, every other as drawn. */
  const mark = () => {
    for (const [id, shine] of shines) shine(id === selected)
  }

  /** What a model draws, without the words its labels and tooltips say: a model that draws the same is not drawn again. */
  const drawing = (m: NetworkModel) =>
    JSON.stringify([m.zones, m.wires, m.flows, m.blocks.map((b) => ({ ...b, node: b.node && b.node.id }))])

  const setModel = (m: NetworkModel) => {
    const first = !model
    model = m
    const report = { nodes: m.members.length, flows: m.flows.length, online: m.online }
    gen++
    const sig = drawing(m)
    if (sig === drawn) {
      // Its words may have changed, and with them a label's size.
      sizes = new WeakMap()
      if (motion === "running") invalidate()
      else still()
      return report
    }
    drawn = sig
    for (const child of [...content.children]) {
      release(child)
      content.remove(child)
    }
    tickers = []
    order = 0
    lifts = new Map()
    shines = new Map()
    trails = []
    pickables = []
    const p = palette(host)
    srgb(p.tone("ok"), (floor.material as ShaderMaterial).uniforms.uColour.value)

    for (const z of m.zones) drawZone(z, p)
    m.wires.forEach((wire, i) => {
      const colour = wire.tone === "ok" ? p.realm(wire.hue) : p.tone(wire.tone)
      content.add(glowLines(segments(wire.path), colour, 1.5, { opacity: 0.6 }).group)
      const trail = lightTrail(segments(wire.path, 0.012), colour, 2, 2.2, i * 0.7)
      content.add(trail.group)
      tickers.push(trail.tick)
    })
    for (const b of m.blocks) drawBlock(b, p)
    const heightOf = new Map(m.blocks.map((b) => [b.id, b.height]))
    m.flows.forEach((f, i) => {
      const colour = p.realm(f.hue)
      // From the block of the node that opened it to the one serving it.
      const lines = trailLines(f, (id) => heightOf.get(id) ?? 0)
      const route = glowLines(lines.route, colour, f.heavy ? 2 : 1.25, { halo: 2 })
      content.add(route.group)
      let moving: Group | null = null
      if (lines.moving.length) {
        moving = new Group()
        // Where each opened one, the second runs the other way, offset from the first.
        lines.moving.forEach((line, k) => {
          const trail = lightTrail(line, colour, f.heavy ? 2.5 : 1.5, f.heavy ? 3.4 : 1.9, i * 0.53 + k * 0.9)
          moving!.add(trail.group)
          tickers.push(trail.tick)
        })
        content.add(moving)
      }
      trails.push({ a: f.a, b: f.b, route: route.materials, moving })
    })
    // A lifted block rises a little, eased.
    tickers.push(() => {
      for (const [id, g] of lifts) g.position.y += ((id === focus ? 0.25 : 0) - g.position.y) * 0.25
    })
    light()

    tops = new Map()
    for (const b of m.blocks) tops.set(b.realm, Math.max(tops.get(b.realm) ?? 0, b.height))
    sizes = new WeakMap()
    const next = new Map<string, Vector3>()
    for (const z of m.zones) next.set(`zone:${z.id}`, at([z.x0 + 0.5, z.y1]))
    for (const wire of m.wires) next.set(`wire:${wire.realm}`, at(wire.at))
    for (const b of m.blocks) next.set(`block:${b.id}`, at([b.cell[0] + 0.5, b.cell[1] + 0.5], b.height))
    anchors = next

    mini = miniMap(m.zones)
    mark()
    // The first model is framed whole; a later one frames the camera's realm, or the whole network, anew.
    if (first) {
      Object.assign(view, (home = framing(m.bounds, FILL)))
      framed = view.scale
    }
    reframe()
    if (motion === "running") invalidate()
    else still()
    return report
  }

  // What a click lands on: a block, else a zone, else the open floor.
  const ray = new Raycaster()
  const pick = (sx: number, sy: number) => {
    ray.setFromCamera(new Vector2((sx / w()) * 2 - 1, 1 - (sy / h()) * 2), camera)
    const hits = ray.intersectObjects(pickables, false).map((x) => x.object.userData as Hit)
    return hits.find((u) => u.block) ?? hits.find((u) => u.zone) ?? null
  }
  const click = (sx: number, sy: number) => {
    const hit = pick(sx, sy)
    if (hit?.block) {
      const b = model?.blocks.find((x) => x.id === hit.block)
      if (b?.node) on.select(b.id)
      else if (b) on.unfold(b.realm)
    } else if (hit?.zone) fly(hit.zone)
    else fly(null)
  }

  // A mouse or pen drags the floor; on a touch screen one finger is the
  // page's, to scroll it, and two pan and pinch. A press that hardly moved is
  // a click, a tap included.
  const pointers = new Map<number, { x: number; y: number }>()
  let press: { x: number; y: number; moved: boolean; tag?: string } | null = null
  const local = (e: PointerEvent | WheelEvent) => {
    const r = canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const onDown = (e: PointerEvent) => {
    // Only the main button: a right click opens the browser's menu and leaves the map be.
    if (e.pointerType === "mouse" && e.button !== 0) return
    const p = local(e)
    pointers.set(e.pointerId, p)
    press = pointers.size === 1 ? { ...p, moved: false } : null
    if (e.pointerType !== "touch") canvas.setPointerCapture(e.pointerId)
  }
  const onMove = (e: PointerEvent) => {
    const prev = pointers.get(e.pointerId)
    if (!prev) {
      // A mouse over the map, no button down: the block under it, if any.
      if (e.pointerType === "mouse") on.hover(pick(local(e).x, local(e).y))
      return
    }
    const p = local(e)
    if (e.pointerType === "touch" && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      const mid0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const d0 = Math.hypot(a.x - b.x, a.y - b.y)
      pointers.set(e.pointerId, p)
      const [c, d] = [...pointers.values()]
      const mid1 = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 }
      panBy(mid1.x - mid0.x, mid1.y - mid0.y)
      if (d0 > 0) zoomAt(Math.hypot(c.x - d.x, c.y - d.y) / d0, mid1.x, mid1.y)
      return
    }
    pointers.set(e.pointerId, p)
    if (!press) return
    if (!press.moved && Math.hypot(p.x - press.x, p.y - press.y) > SLOP) press.moved = true
    if (press.moved && e.pointerType !== "touch") panBy(p.x - prev.x, p.y - prev.y)
  }
  const onUp = (e: PointerEvent) => {
    const p = local(e)
    pointers.delete(e.pointerId)
    const was = press
    press = null
    if (was && !was.moved) {
      if (was.tag) on.select(was.tag)
      else click(p.x, p.y)
    }
  }
  /**
   * A node's tag is part of the map under the pointer: a press on it is the
   * canvas's, so a drag from it pans and a click selects its node; the wheel
   * over it zooms; and the pointer on it is on its block.
   */
  const tagOf = (e: Event) => (e.target as Element | null)?.closest?.<HTMLElement>("[data-select]")?.dataset.select
  const onTagDown = (e: PointerEvent) => {
    const tag = tagOf(e)
    if (!tag) return
    onDown(e)
    if (!pointers.has(e.pointerId)) return
    if (press) press.tag = tag
    // A drag from it pans, and selects none of the words over the map.
    if (e.pointerType === "mouse") e.preventDefault()
    canvas.setPointerCapture(e.pointerId)
  }
  const onTagOver = (e: PointerEvent) => {
    const tag = tagOf(e)
    if (tag && e.pointerType === "mouse" && !pointers.size) on.hover({ block: tag })
  }
  const onTagOut = (e: PointerEvent) => {
    // Onto the tag's own mark, or another part of it, is still on it.
    const into = (e.relatedTarget as Element | null)?.closest?.<HTMLElement>("[data-select]")?.dataset.select
    if (tagOf(e) && into !== tagOf(e) && !pointers.size) on.hover(null)
  }
  // Over a label on the map (a tag, a card, a delegation's days, the open panel) the wheel zooms the map too;
  // over a card's open list, the chips or the foot of a phone's map, it is the page's or theirs to scroll.
  const onLabelWheel = (e: WheelEvent) => {
    const at = e.target as Element | null
    if (at?.closest?.("[data-label]") && !at.closest("[data-drop],[data-head],[data-foot]")) onWheel(e)
  }
  const onLeave = () => on.hover(null)
  const onCancel = (e: PointerEvent) => {
    pointers.delete(e.pointerId)
    press = null
  }
  // Two fingers are the map's: the page neither scrolls nor zooms under them.
  const onTouch = (e: TouchEvent) => {
    if (e.touches.length > 1) e.preventDefault()
  }
  // The wheel zooms about the pointer by as much as it turned: a trackpad's pinch is a run of small ones.
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const p = local(e)
    zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), p.x, p.y)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const step: Record<string, [number, number]> = {
      w: [0, KEY_PAN],
      arrowup: [0, KEY_PAN],
      s: [0, -KEY_PAN],
      arrowdown: [0, -KEY_PAN],
      a: [KEY_PAN, 0],
      arrowleft: [KEY_PAN, 0],
      d: [-KEY_PAN, 0],
      arrowright: [-KEY_PAN, 0],
    }
    const k = e.key.toLowerCase()
    if (step[k]) panBy(...step[k])
    else if (k === "+" || k === "=") zoomAt(ZOOM)
    else if (k === "-") zoomAt(1 / ZOOM)
    else if (k === "escape") fly(null)
    else return
    e.preventDefault()
  }
  const onLost = () => {
    if (!disposing) on.lost()
  }
  canvas.tabIndex = 0
  canvas.style.touchAction = "pan-x pan-y"
  canvas.style.cursor = "grab"
  canvas.addEventListener("pointerdown", onDown)
  canvas.addEventListener("pointermove", onMove)
  canvas.addEventListener("pointerup", onUp)
  canvas.addEventListener("pointercancel", onCancel)
  canvas.addEventListener("lostpointercapture", onCancel)
  canvas.addEventListener("pointerleave", onLeave)
  canvas.addEventListener("touchmove", onTouch, { passive: false })
  canvas.addEventListener("wheel", onWheel, { passive: false })
  canvas.addEventListener("keydown", onKey)
  canvas.addEventListener("webglcontextlost", onLost)
  overlay.addEventListener("pointerdown", onTagDown)
  overlay.addEventListener("pointerover", onTagOver)
  overlay.addEventListener("pointerout", onTagOut)
  overlay.addEventListener("wheel", onLabelWheel, { passive: false })

  return {
    setModel,
    setFocus: (id) => {
      focus = id
      light()
      canvas.style.cursor = id ? "pointer" : "grab"
      gen++
      aim()
      invalidate()
    },
    setSelected: (id) => {
      selected = id
      mark()
      gen++
      aim()
      invalidate()
    },
    // Before paint, so a label that came is never shown where it was not placed.
    relabel: () => {
      gen++
      aim()
      place()
    },
    fly,
    controls: {
      zoom: (dir) => zoomAt(dir > 0 ? ZOOM : 1 / ZOOM),
      reset: () => fly(null),
    },
    dispose: () => {
      disposing = true
      cancelAnimationFrame(raf)
      sized.disconnect()
      ratio?.removeEventListener("change", onRatio)
      // The floor cell is the scene's to say: gone with it.
      host.closest("[data-slot=card]")?.removeAttribute("data-floor")
      watch.disconnect()
      document.removeEventListener("visibilitychange", rerun)
      canvas.removeEventListener("pointerdown", onDown)
      canvas.removeEventListener("pointermove", onMove)
      canvas.removeEventListener("pointerup", onUp)
      canvas.removeEventListener("pointercancel", onCancel)
      canvas.removeEventListener("lostpointercapture", onCancel)
      canvas.removeEventListener("pointerleave", onLeave)
      canvas.removeEventListener("touchmove", onTouch)
      canvas.removeEventListener("wheel", onWheel)
      canvas.removeEventListener("keydown", onKey)
      canvas.removeEventListener("webglcontextlost", onLost)
      overlay.removeEventListener("pointerdown", onTagDown)
      overlay.removeEventListener("pointerover", onTagOver)
      overlay.removeEventListener("pointerout", onTagOut)
      overlay.removeEventListener("wheel", onLabelWheel)
      release(scene)
      box.dispose()
      renderer.dispose()
      // One the browser took is gone already: asked again, three says it
      // has no extension to lose it with.
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss()
    },
  }
}

/** The canvas and the labels laid over it. */
export function NetworkScene({ model, focus, summary, read, facts, phone, onOpen, onFold, onReport, onView, ref }: SceneProps) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const overlayRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const engineRef = React.useRef<Engine | null>(null)

  const report = React.useEffectEvent((r: SceneReport) => onReport(r))
  const [camera, setCamera] = React.useState<string | null>(null)
  /** The block or zone under the pointer on the canvas, and the realm card or row under it over the canvas. */
  const [hit, setHit] = React.useState<Hit | null>(null)
  const [row, setRow] = React.useState<string | null>(null)
  const [card, setCard] = React.useState<string | null>(null)
  const hover = row ?? hit?.block ?? null
  const shown = hover ?? focus
  // A realm's card opens while the pointer is on it, its zone or one of its blocks.
  const open = card ?? (hit?.block ? model.blocks.find((b) => b.id === hit.block)?.realm : hit?.zone) ?? null
  const [picked, setPicked] = React.useState<string | null>(null)
  const zoneOf = new Map(model.zones.map((z) => [z.id, z]))
  const blockOf = new Map(model.blocks.map((b) => [b.id, b]))
  const selected = picked && blockOf.get(picked)?.node ? picked : null
  // A node whose block a fold took away is let go of, as flying away lets it go: showing its realm's nodes again does not bring it back.
  const [drawnModel, setDrawnModel] = React.useState(model)
  if (drawnModel !== model) {
    setDrawnModel(model)
    if (picked && !selected) setPicked(null)
  }
  /**
   * Select a node, flying in to its realm, which shows its nodes first if it
   * was folded; or let it go. The flight lets go of a node selected in
   * another realm, so it comes first.
   */
  const select = (id: string | null) => {
    setRow(null)
    setCard(null)
    const n = id ? model.members.find((x) => x.id === id) : undefined
    if (n) {
      if (zoneOf.get(n.realm)?.folded) onFold(n.realm, false)
      engineRef.current?.fly(n.realm)
    }
    setPicked(id)
  }
  const selectEvent = React.useEffectEvent((id: string | null) => select(id))
  const unfold = React.useEffectEvent((realm: string) => onFold(realm, false))
  const hovered = React.useEffectEvent((h: Hit | null) => setHit((was) => (was?.block === h?.block && was?.zone === h?.zone ? was : h)))
  const viewed = React.useEffectEvent((v: SceneView) => {
    setCamera(v.camera)
    onView(v)
  })

  // A canvas of its own each time, so a context released on unmount is never
  // asked for again. Made before paint, as each step below is, so the
  // labels are never shown where they were not placed.
  React.useLayoutEffect(() => {
    const host = hostRef.current
    const overlay = overlayRef.current
    if (!host || !overlay) return
    const canvas = document.createElement("canvas")
    canvas.className = "absolute inset-0 block size-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    canvas.setAttribute("role", "img")
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, powerPreference: "low-power" })
    if (!gl) {
      report({ state: "fallback" })
      return
    }
    host.prepend(canvas)
    canvasRef.current = canvas
    const engine = createEngine(host, overlay, canvas, gl, {
      lost: () => report({ state: "fallback" }),
      view: (v) => viewed(v),
      hover: (h) => hovered(h),
      select: (id) => selectEvent(id),
      unfold: (realm) => unfold(realm),
    })
    engineRef.current = engine
    return () => {
      engineRef.current = null
      canvasRef.current = null
      engine.dispose()
      canvas.remove()
    }
  }, [])

  React.useEffect(() => {
    canvasRef.current?.setAttribute("aria-label", summary)
  }, [summary])

  React.useLayoutEffect(() => {
    const engine = engineRef.current
    if (engine) report({ state: "ready", ...engine.setModel(model) })
  }, [model])

  React.useLayoutEffect(() => {
    engineRef.current?.setFocus(shown)
  }, [shown])

  React.useLayoutEffect(() => {
    engineRef.current?.setSelected(selected)
  }, [selected])

  // Whatever this commit changed over the canvas (a card opened, a tag or tooltip came) is laid out again.
  React.useLayoutEffect(() => {
    engineRef.current?.relabel()
  })

  // A phone opens flown in to the realm that most needs someone, once a scene.
  const opened = React.useRef<Engine | null>(null)
  React.useLayoutEffect(() => {
    if (!phone || !engineRef.current || opened.current === engineRef.current) return
    opened.current = engineRef.current
    const first = [...model.zones].sort((a, b) => LIGHTS.indexOf(b.light) - LIGHTS.indexOf(a.light))[0]
    if (first) engineRef.current.fly(first.id)
  }, [phone, model])

  React.useImperativeHandle(
    ref,
    () => ({
      zoom: (dir) => engineRef.current?.controls.zoom(dir),
      reset: () => engineRef.current?.controls.reset(),
    }),
    []
  )

  const flown = camera ? zoneOf.get(camera) : undefined
  const fly = React.useCallback((realm: string | null) => engineRef.current?.fly(realm), [])
  const cardOf = (z: Zone, pinned: boolean) => (
    <RealmCard
      key={z.id}
      model={model}
      zone={z}
      open={pinned || open === z.id}
      held={pinned || card === z.id}
      pinned={pinned}
      phone={phone}
      hot={hover}
      onHover={(on) => setCard(on ? z.id : null)}
      onRow={setRow}
      onPick={select}
      onFold={(folded) => onFold(z.id, folded)}
      onFly={() => fly(pinned ? null : z.id)}
    />
  )
  return (
    <div ref={hostRef} className="absolute inset-0 overflow-hidden">
      <div ref={overlayRef} className="pointer-events-none absolute inset-0">
        <svg aria-hidden className="absolute inset-0 size-full">
          <path data-leaders d="" className="fill-none stroke-foreground/30" />
        </svg>
        {model.zones.map((z) => (
          <span key={z.id} aria-hidden data-at={`zone:${z.id}`} data-zone={z.name} data-hue={z.hue} className={point}>
            {/* Its name on the floor outside its front edge, clear of the edge and its blocks, over the floor's own colour so no line crosses it. */}
            <span
              className="origin-top-left bg-background/90 px-1 py-0.5 font-mono text-xs tracking-widest whitespace-nowrap text-foreground/60 uppercase"
              style={{ transform: `${NAME_SKEW} translateY(${NAME_GAP}px)` }}
            >
              {z.name} · {z.cidr}
            </span>
          </span>
        ))}
        {!flown &&
          model.wires.map(
            (wire) =>
              wire.label && (
                <span
                  key={wire.realm}
                  aria-hidden
                  data-at={`wire:${wire.realm}`}
                  data-label={`wire:${wire.realm}`}
                  data-kind="wire"
                  data-wire={zoneOf.get(wire.realm)?.name}
                  data-tone={wire.tone}
                  className={cn(label, "flex items-center gap-1.5 border bg-card px-1.5 font-mono text-xs")}
                  style={wire.tone === "ok" ? { borderColor: realmCss(wire.hue) } : undefined}
                >
                  {/* A delegation that needs someone: its tone's mark, its words in the page's colour. */}
                  {wire.tone !== "ok" && <ToneMark tone={wire.tone} />}
                  {wire.label}
                </span>
              )
          )}
        {model.blocks.map((b) => (
          <span
            key={b.id}
            aria-hidden
            data-at={`block:${b.id}`}
            data-node={b.node?.id}
            data-light={b.light}
            data-beacon={b.kind === "genesis" ? (b.live ? "lit" : "dark") : undefined}
            data-pulse={b.live ? "on" : "still"}
            data-tower={b.kind === "tower" ? zoneOf.get(b.realm)?.name : undefined}
            data-storeys={b.kind === "tower" ? b.storeys.length : undefined}
            className={point}
          />
        ))}
        {/* A tag over each block: what needs someone, or the node's name. A click on a node's opens it, there, into its panel. */}
        {model.blocks.map((b) => {
          if (!phone && b.node && b.id === selected)
            return (
              <div key={b.id} data-at={`block:${b.id}`} data-label={`panel:${b.id}`} data-kind="panel" className={cn(label, "pointer-events-auto z-20 whitespace-normal")}>
                <Inspector model={model} id={b.id} read={read} facts={facts.get(b.id)} onOpen={onOpen} onClose={() => setPicked(null)} />
              </div>
            )
          const words = b.tag || b.node?.name
          if (!words) return null
          const tag = cn(label, "flex touch-pan-x touch-pan-y items-center gap-1.5 border bg-card px-1.5 font-mono text-xs select-none")
          // Its light's tone, or its finding's where that is worse: a medium finding's is the page's colour, still a mark.
          const mark = <StatusDot tone={worseTone(LIGHT_TONE[b.light], b.finding)} className="size-2 align-middle" />
          // The map is a picture to a screen reader, and its list the way to each node: a tag is for the pointer alone,
          // and the engine takes a press on it as one on its block (`data-select`).
          return b.node ? (
            <span
              key={b.id}
              aria-hidden
              data-at={`block:${b.id}`}
              data-label={`tag:${b.id}`}
              data-kind={b.tag ? "tag" : "name"}
              data-tag={b.tag ? b.id : undefined}
              data-name={b.tag ? undefined : b.id}
              data-select={b.id}
              className={cn(tag, "pointer-events-auto cursor-pointer hover:bg-muted", b.tag ? "" : "text-foreground/80")}
            >
              {mark}
              {words}
            </span>
          ) : (
            <span key={b.id} aria-hidden data-at={`block:${b.id}`} data-label={`tag:${b.id}`} data-kind="tag" data-tag={b.id} className={tag}>
              {mark}
              {words}
            </span>
          )
        })}
        {phone ? (
          <>
            <div
              data-head
              data-obstacle
              role="group"
              aria-label="Realms"
              className="pointer-events-auto absolute inset-x-0 top-0 z-10 flex gap-1.5 overflow-x-auto border-b bg-card/90 px-3 py-2"
            >
              {model.zones.map((z) => (
                <Button key={z.id} variant={camera === z.id ? "secondary" : "outline"} size="lg" aria-pressed={camera === z.id} onClick={() => fly(z.id)}>
                  <StatusDot tone={LIGHT_TONE[z.light]} className="size-2" />
                  {z.name}
                </Button>
              ))}
            </div>
            <div data-foot data-obstacle className="pointer-events-auto absolute inset-x-0 bottom-0 z-10 h-2/5 overflow-y-auto border-t bg-card/95">
              {selected ? (
                <Inspector model={model} id={selected} read={read} facts={facts.get(selected)} phone onOpen={onOpen} onClose={() => setPicked(null)} />
              ) : flown ? (
                cardOf(flown, true)
              ) : (
                <RealmList model={model} onFly={fly} />
              )}
            </div>
          </>
        ) : flown ? (
          <div data-obstacle className="pointer-events-auto absolute top-3 left-3 z-10">
            {cardOf(flown, true)}
          </div>
        ) : (
          model.zones.map((z) => cardOf(z, false))
        )}
        {shown && <Tip model={model} id={shown} />}
      </div>
      {!phone && <Minimap model={model} camera={camera} onFly={fly} />}
    </div>
  )
}

/**
 * A realm's card: its name, range and how many of its nodes are online, and
 * how many were revoked; open, it lists every node with its state and
 * credential. Beside its zone over the whole network, placed by the scene, or
 * pinned in the corner when the camera has flown in to it.
 */
function RealmCard({
  model,
  zone: z,
  open,
  held,
  pinned,
  phone,
  hot,
  onHover,
  onRow,
  onPick,
  onFold,
  onFly,
}: {
  model: NetworkModel
  zone: Zone
  open: boolean
  /** The pointer is on the card: its list takes the pointer, which it otherwise lets through to the map under it. */
  held: boolean
  pinned: boolean
  /** On a phone: the width of the map's foot, and rows a finger can tap. */
  phone: boolean
  hot: string | null
  onHover: (on: boolean) => void
  onRow: (id: string | null) => void
  onPick: (id: string) => void
  onFold: (folded: boolean) => void
  onFly: () => void
}) {
  const nodes = model.members.filter((n) => n.realm === z.id)
  const relays = z.root ? nodes.reduce((t, n) => t + n.relay, 0) : 0
  const tap = phone ? "icon-lg" : "icon-xs"
  return (
    <div
      data-realm-card={z.name}
      {...(pinned ? {} : { "data-label": `card:${z.id}`, "data-kind": "card", "data-card": z.id })}
      className={cn(
        phone ? "relative w-full border-0 border-l-4" : pinned ? "relative w-60 border" : cn(label, "w-60 border whitespace-normal"),
        "pointer-events-auto border-l-4 bg-card/90 text-xs",
        open && "z-20"
      )}
      style={{ borderLeftColor: realmCss(z.hue) }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => {
        onHover(false)
        onRow(null)
      }}
    >
      <Button
        variant="ghost"
        size={tap}
        tabIndex={-1}
        aria-label={`${z.folded ? "Show" : "Hide"} ${z.name}'s nodes`}
        className="absolute top-1.5 right-1.5"
        onClick={() => onFold(!z.folded)}
      >
        {z.folded ? <PlusIcon /> : <MinusIcon />}
      </Button>
      <button type="button" tabIndex={-1} className={cn("block w-full cursor-pointer py-2 pl-3 text-left", phone ? "pr-11" : "pr-9")} onClick={onFly}>
        <span className="flex items-baseline gap-2">
          <span className="text-sm font-semibold">{z.name}</span>
          <span className="font-mono text-foreground/60">{z.cidr}</span>
        </span>
        <span className="block text-foreground/60">
          <span className="font-mono text-foreground">
            {z.online} of {z.total}
          </span>{" "}
          online
          {relays > 0 && ` · ${plural(relays, "relay circuit")}`}
          {z.revoked > 0 && ` · ${z.revoked} revoked`}
        </span>
      </button>
      {open && (
        <ul
          data-drop={pinned ? undefined : ""}
          className={cn("border-t bg-card py-1", !pinned && "absolute top-full -right-px -left-1 border border-l-4", !held && "pointer-events-none")}
          style={pinned ? undefined : { borderLeftColor: realmCss(z.hue) }}
        >
          {nodes.map((n) => (
            <li
              key={n.id}
              className={cn("flex cursor-pointer items-center gap-2 px-3", phone ? "h-11 text-sm" : "h-6", hot === n.id && "bg-muted")}
              onPointerEnter={() => onRow(n.id)}
              onClick={() => onPick(n.id)}
            >
              <StatusDot tone={LIGHT_TONE[n.light]} className="size-2" />
              <span className="font-mono">{n.name}</span>
              <span className="text-foreground/60">{note(n)}</span>
              <span className="flex-1" />
              <Cred n={n} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** How a node is reached, in a word or two: not reporting (and why), relayed, or the circuits a genesis node relays. */
function note(n: LayoutNode) {
  if (!n.live) return n.word
  if (n.relayed) return "relayed"
  return n.genesis && n.relay ? `relays ${plural(n.relay, "circuit")}` : ""
}

/** A credential's days, in the page's colour, with its tone's mark when it needs someone. */
function Cred({ n, long = false }: { n: LayoutNode; long?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-mono", n.credTone === "default" && !long && "text-foreground/60")}>
      <ToneMark tone={n.credTone} />
      {long && n.cred !== "Expired" ? `${n.cred} left` : n.cred}
    </span>
  )
}

/** A phone's map over the whole network: each realm, its light and how many are online; a tap flies there. */
function RealmList({ model, onFly }: { model: NetworkModel; onFly: (realm: string) => void }) {
  return (
    <ul aria-label="Realms on the map" className="py-1">
      {model.zones.map((z) => (
        <li key={z.id}>
          <button type="button" className="flex h-11 w-full items-center gap-2 border-l-4 px-3 text-left text-sm" style={{ borderLeftColor: realmCss(z.hue) }} onClick={() => onFly(z.id)}>
            <StatusDot tone={LIGHT_TONE[z.light]} className="size-2" />
            <span className="font-semibold">{z.name}</span>
            <span className="flex-1" />
            <span className="text-foreground/60">
              <span className="font-mono text-foreground">
                {z.online} of {z.total}
              </span>{" "}
              online
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The whole network small in the corner, the camera's window over it; a click on a realm flies there. */
function Minimap({ model, camera, onFly }: { model: NetworkModel; camera: string | null; onFly: (realm: string | null) => void }) {
  const m = miniMap(model.zones)
  return (
    <svg
      aria-hidden
      width={MINI.w}
      height={MINI.h}
      viewBox={`0 0 ${MINI.w} ${MINI.h}`}
      data-obstacle
      className="absolute right-3 bottom-3 border bg-card/85"
    >
      {model.zones.map((z) => (
        <polygon
          key={z.id}
          data-mini={z.name}
          data-current={camera === z.id}
          points={m.points(corners4(z))}
          className="cursor-pointer"
          style={{ stroke: realmCss(z.hue), fill: camera === z.id ? realmCss(z.hue) : "transparent", fillOpacity: 0.35 }}
          onClick={() => onFly(z.id)}
        />
      ))}
      <polygon data-mini-view points="" className="pointer-events-none fill-none stroke-foreground" />
    </svg>
  )
}

/**
 * The selected node's panel, opened from its tag beside its block (at the
 * map's foot on a phone): its state, its credential and when it was renewed,
 * its address, AnchorID and owner, how it is reached, when it last reported
 * and what it holds now, and, where its realm's flows were read, its last
 * hour's traffic with its three largest peers (folded realms' included);
 * Open node opens its sheet.
 */
function Inspector({
  model,
  id,
  read,
  facts: f,
  phone = false,
  onOpen,
  onClose,
}: {
  model: NetworkModel
  id: string
  read: ReadonlyMap<string, FlowsRead> | null
  facts: NodeFacts | undefined
  phone?: boolean
  onOpen: (id: string) => void
  onClose: () => void
}) {
  const n = model.members.find((x) => x.id === id)
  if (!n) return null
  const zone = model.zones.find((z) => z.id === n.realm)
  const names = new Map(model.members.map((x) => [x.id, x.name]))
  const peers = model.pairs.filter((p) => p.a === n.id || p.b === n.id).map((p) => ({ id: p.a === n.id ? p.b : p.a, bytes: p.bytes }))
  const total = peers.reduce((t, p) => t + p.bytes, 0)
  const state = read?.get(n.realm) ?? "loading"
  const known = state === "read"
  const rows: [string, React.ReactNode, boolean?][] = [
    ["State", n.genesis ? `Genesis · ${n.word}` : n.word],
    ...(f?.finding ? ([["Finding", f.finding]] as [string, React.ReactNode][]) : []),
    [
      "Credential",
      <>
        <Cred n={n} long />
        {f && <span className="text-foreground/60"> · until {f.until}</span>}
      </>,
    ],
    ...(f
      ? ([
          ["Renewed", f.renewed],
          ["Address", f.address ?? "—", true],
          ["AnchorID", f.anchor, true],
          ...(f.owner ? [["Owner", f.owner] as [string, string]] : []),
        ] as [string, React.ReactNode, boolean?][])
      : []),
    ["Path", !n.live ? "Not known" : n.relayed ? "Relayed through the genesis nodes" : n.genesis && n.relay ? `Relays ${plural(n.relay, "circuit")}` : "Direct"],
    ...(f
      ? ([
          ["Reported", f.uptime ? `${f.reported} · up ${f.uptime}` : f.reported],
          ["Connections", f.conn === null ? "—" : `${f.conn} · ${plural(f.peers ?? 0, "peer")}`, true],
        ] as [string, React.ReactNode, boolean?][])
      : []),
    ...(read
      ? ([["Last hour", state === "failed" ? "Not read" : state === "loading" ? "Reading" : peers.length ? `${bytes(total)} with ${plural(peers.length, "peer")}` : "No flows", true]] as [
          string,
          React.ReactNode,
          boolean?,
        ][])
      : []),
  ]
  return (
    <section aria-label={n.name} data-inspector={n.id} className={cn("bg-card/95 text-xs", phone ? "w-full" : "w-76 border shadow-lg")}>
      <header className="flex items-center gap-2 border-b py-1 pr-1 pl-3">
        <StatusDot tone={LIGHT_TONE[n.light]} className="size-2.5" />
        <span className="font-mono text-sm font-semibold">{n.name}</span>
        <span className="text-foreground/60">{zone?.name}</span>
        <span className="flex-1" />
        <Button variant="ghost" size={phone ? "icon-lg" : "icon-sm"} aria-label="Close" onClick={onClose}>
          <XIcon />
        </Button>
      </header>
      {f?.desc && <p className="border-b px-3 py-1.5 text-foreground/80">{f.desc}</p>}
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 px-3 py-2">
        {rows.map(([k, v, mono]) => (
          <React.Fragment key={k}>
            <dt className="text-foreground/60">{k}</dt>
            <dd className={cn("min-w-0 wrap-anywhere", mono && "font-mono")}>{v}</dd>
          </React.Fragment>
        ))}
      </dl>
      {known && peers.length > 0 && (
        <ul aria-label="Top peers" className="px-3 pb-2">
          {peers.slice(0, 3).map((p) => (
            <li key={p.id} className="flex h-5 items-center gap-2">
              <span className="font-mono">{names.get(p.id) ?? p.id}</span>
              <span className="flex-1" />
              <span className="font-mono text-foreground/60">{bytes(p.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="border-t px-1 py-1">
        <Button variant="link" size={phone ? "lg" : "sm"} className="dark:text-sidebar-primary" onClick={() => onOpen(n.id)}>
          Open node
        </Button>
      </div>
    </section>
  )
}

/** The tooltip of the node in focus, over its block. */
function Tip({ model, id }: { model: NetworkModel; id: string }) {
  const b = model.blocks.find((x) => x.id === id)
  const n = b?.node
  if (!b || !n) return null
  const zone = model.zones.find((z) => z.id === b.realm)
  return (
    <div data-at={`block:${b.id}`} data-tip={n.id} className={cn(point, "z-30")}>
      <div role="tooltip" className="-mt-3.5 flex -translate-y-full flex-col gap-0.5 border bg-popover px-2.5 py-2 text-xs whitespace-nowrap text-popover-foreground">
        <span className="font-semibold">
          <span className="font-mono">{n.name}</span> · {zone?.name}
        </span>
        <span className="flex items-center gap-1.5">
          <StatusDot tone={LIGHT_TONE[n.light]} className="size-2" />
          {n.word}
        </span>
        {n.meta && <span className="text-muted-foreground">{n.meta}</span>}
      </div>
    </div>
  )
}

/** A point on the canvas: placed by the scene, its content hanging from it. */
const point = "invisible absolute top-0 left-0 flex w-0 flex-col items-start"
/** A label the scene places clear of the others: its box's top left at the place it chose. */
const label = "invisible absolute top-0 left-0 whitespace-nowrap"
