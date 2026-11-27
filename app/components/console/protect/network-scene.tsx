"use client"

/**
 * Protect's network view in three.js: the model `network-layout.ts` made,
 * drawn in WebGL. Loaded on its own (`network-view.tsx` imports it with
 * `next/dynamic`), so three is a chunk only Protect's overview fetches.
 *
 * It draws only when something changes: an input (a drag, Ctrl or ⌘ and the
 * wheel, two fingers, a button), the model, the theme, the node in focus or
 * the size. Nothing turns or eases on its own (no damping, no auto-rotation,
 * no tween), and a new model is drawn where the camera already is. Labels and
 * the tooltip are the page's own text laid over the canvas, so no font loads.
 * A plain wheel and one finger scroll the page, never the picture.
 *
 * On unmount everything it made is disposed and its context released; a
 * context the browser takes away instead is the view's cue to show the list
 * alone.
 */
import * as React from "react"
import {
  Box3,
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  RingGeometry,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  TOUCH,
  Vector3,
  WebGLRenderer,
  type Material,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { LineMaterial } from "three/addons/lines/LineMaterial.js"
import { LineSegments2 } from "three/addons/lines/LineSegments2.js"
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js"
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import type { NetworkModel, PlacedNode, Vec3 } from "@/components/console/protect/network-layout"
import { mixRgb, surfaceRgb, themeRgb, toneRgb, type Rgb } from "@/lib/guardian/canvas-colour"
import type { Tone } from "@/lib/guardian/tone"

/** What the buttons over the view do: a step each, at once. */
export interface SceneControls {
  turn: (dir: 1 | -1) => void
  zoom: (dir: 1 | -1) => void
  reset: () => void
}

/** What the scene says of itself: drawn, with what it drew, or gone to the list. */
export type SceneReport = { state: "ready"; nodes: number; edges: number; flows: number } | { state: "fallback" }

interface SceneProps {
  model: NetworkModel
  /** The node the list has under the pointer or in focus. */
  focus: string | null
  /** Light or dark: the colours are read again when it changes. */
  theme: string
  /** What the picture shows, for a screen reader. */
  summary: string
  onOpen: (id: string) => void
  onReport: (report: SceneReport) => void
  ref?: React.Ref<SceneControls>
}

/**
 * A step of the buttons: 15° of turn, and 15% of zoom. The controls' dolly
 * scales the camera's distance by what it is given either way (`dollyIn`
 * multiplies, `dollyOut` divides), so a step in is the distance over 1.15. A
 * wheel or a pinch zooms by its own size, as the controls measure it.
 */
const TURN = Math.PI / 12
const ZOOM = 1 / 1.15
/** How near the pointer must come to a node, in CSS pixels, to point at it. */
const REACH = 14
/** Node sizes in the model's units. */
const SIZE = { genesis: 0.11, member: 0.075, hub: 0.16, root: 0.2 }
/** A flow's line in CSS pixels, by its weight. */
const FLOW_WIDTH = { 1: 1.25, 2: 2, 3: 3 }
const FOV = 30
/** How far above the realms the camera starts, in radians. */
const TILT = 0.6

/** The colours of one theme, each laid over the view's own surface. */
interface Palette {
  tone: (t: Tone) => Rgb
  fg: Rgb
  muted: Rgb
  card: Rgb
  flow: Rgb
  faint: Rgb
  soft: Rgb
}

function palette(host: HTMLElement): Palette {
  const surface = surfaceRgb(host)
  const fg = themeRgb(host, "--foreground", [10, 10, 10])
  const cache = new Map<Tone, Rgb>()
  return {
    tone: (t) => {
      let c = cache.get(t)
      if (!c) cache.set(t, (c = toneRgb(host, t, surface)))
      return c
    },
    fg,
    muted: themeRgb(host, "--muted-foreground", [115, 115, 115]),
    card: themeRgb(host, "--card", [255, 255, 255]),
    flow: toneRgb(host, "ok", surface, { text: true }),
    faint: mixRgb(surface, fg, 0.2),
    soft: mixRgb(surface, fg, 0.45),
  }
}

/** A theme colour, given in sRGB as the page uses it, into a three.js colour. */
const srgb = (c: Color, [r, g, b]: Rgb) => c.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace)

/** The twelve edges of a cube of side `s` at `c`, as segment ends. */
function cubeEdges([x, y, z]: Vec3, s: number): number[] {
  const h = s / 2
  const out: number[] = []
  const corners = [-h, h]
  for (const a of corners)
    for (const b of corners) {
      out.push(x - h, y + a, z + b, x + h, y + a, z + b)
      out.push(x + a, y - h, z + b, x + a, y + h, z + b)
      out.push(x + a, y + b, z - h, x + a, y + b, z + h)
    }
  return out
}

interface Engine {
  setModel: (model: NetworkModel) => { nodes: number; edges: number; flows: number }
  setFocus: (id: string | null) => void
  controls: SceneControls
  dispose: () => void
}

/**
 * The renderer, camera, controls and what they draw, on `gl`'s canvas in
 * `host`, with `overlay` holding the labels and tooltip it places.
 */
function createEngine(
  host: HTMLDivElement,
  overlay: HTMLDivElement,
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  on: { hover: (id: string | null) => void; open: (id: string) => void; lost: () => void }
): Engine {
  const renderer = new WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true })
  renderer.setClearColor(0x000000, 0)
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 200)
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = false
  controls.enablePan = false
  controls.enableZoom = false
  controls.autoRotate = false
  // One finger is the page's, to scroll it; two turn and pinch the picture.
  controls.touches = { ONE: null, TWO: TOUCH.DOLLY_ROTATE }
  canvas.style.touchAction = "pan-x pan-y"
  canvas.style.cursor = "grab"

  const content = new Group()
  scene.add(content)
  const sphere = new SphereGeometry(1, 16, 12)
  const box = new BoxGeometry(1, 1, 1)
  const ring = new Mesh(new RingGeometry(1.35, 1.75, 32), new MeshBasicMaterial({ depthTest: false, depthWrite: false }))
  ring.renderOrder = 10
  ring.visible = false
  scene.add(ring)

  let model: NetworkModel | null = null
  let focus: string | null = null
  let fitted = false
  let raf = 0
  let disposing = false
  const w = () => host.clientWidth || 1
  const h = () => host.clientHeight || 1

  /** A point's place on the canvas in CSS pixels, or null behind the camera. */
  const v = new Vector3()
  const project = (p: Vec3) => {
    v.set(p[0], p[1], p[2]).project(camera)
    if (v.z < -1 || v.z > 1) return null
    return { x: ((v.x + 1) / 2) * w(), y: ((1 - v.y) / 2) * h() }
  }

  /** The labels and the tooltip, over the points they name. */
  const place = () => {
    if (!model) return
    camera.updateMatrixWorld()
    const at = new Map<string, Vec3>(model.hubs.map((hub) => [`hub:${hub.id}`, hub.at]))
    if (model.tree) at.set("tree", model.tree.at)
    const node = focus ? model.nodes.find((n) => n.id === focus) : undefined
    if (node) at.set("tip", node.at)
    for (const el of overlay.querySelectorAll<HTMLElement>("[data-at]")) {
      const p = at.get(el.dataset.at ?? "")
      const s = p && project(p)
      el.style.visibility = s ? "visible" : "hidden"
      if (s) el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`
    }
  }

  const draw = () => {
    raf = 0
    if (disposing) return
    ring.quaternion.copy(camera.quaternion)
    renderer.render(scene, camera)
    place()
  }
  const invalidate = () => {
    if (!raf && !disposing) raf = requestAnimationFrame(draw)
  }
  controls.addEventListener("change", invalidate)

  const resize = () => {
    renderer.setSize(w(), h(), false)
    camera.aspect = w() / h()
    camera.updateProjectionMatrix()
    invalidate()
  }
  const sized = new ResizeObserver(resize)
  sized.observe(host)
  resize()

  /**
   * The camera framing the whole model, once: from above, looking in across
   * the widest gap between the sub-realms, so none stands in front of the
   * guardian realm, and as near as keeps every point inside the frame.
   */
  const fit = (m: NetworkModel) => {
    const points = [...m.hubs.map((x) => x.at), ...m.nodes.map((x) => x.at), ...(m.tree ? [m.tree.at] : [])].map((p) => new Vector3(...p))
    if (!points.length) return
    const centre = new Box3().setFromPoints(points).getCenter(new Vector3())
    const around = m.hubs.filter((x) => !x.root).map((x) => Math.atan2(x.at[2], x.at[0])).sort((a, b) => a - b)
    let facing = 0.9
    let widest = -1
    around.forEach((a, i) => {
      const next = i === around.length - 1 ? around[0] + Math.PI * 2 : around[i + 1]
      if (next - a > widest) [widest, facing] = [next - a, (a + next) / 2]
    })
    const way = new Vector3(Math.cos(TILT) * Math.cos(facing), Math.sin(TILT), Math.cos(TILT) * Math.sin(facing))
    let distance = 8
    for (let i = 0; i < 4; i++) {
      camera.position.copy(centre).addScaledVector(way, distance)
      camera.lookAt(centre)
      camera.updateMatrixWorld()
      const reach = Math.max(...points.map((p) => p.clone().project(camera)).flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]))
      distance = Math.max(2, (distance * reach) / 0.8)
    }
    camera.position.copy(centre).addScaledVector(way, distance)
    controls.target.copy(centre)
    controls.minDistance = distance * 0.35
    controls.maxDistance = distance * 3
    controls.update()
    controls.saveState()
    fitted = true
  }

  const sizeOf = (n: PlacedNode) => (n.genesis ? SIZE.genesis : SIZE.member)

  /** Every geometry and material under `o` let go, but the shared sphere and box. */
  const release = (o: Object3D) => {
    o.traverse((x) => {
      const part = x as Partial<Mesh>
      if (part.geometry && part.geometry !== sphere && part.geometry !== box) part.geometry.dispose()
      const m = part.material as Material | Material[] | undefined
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) mat.dispose()
      if (x instanceof InstancedMesh) x.dispose()
    })
  }

  const setModel = (m: NetworkModel) => {
    model = m
    for (const child of [...content.children]) {
      release(child)
      content.remove(child)
    }
    const p = palette(host)
    const tmp = new Object3D()
    const colour = new Color()

    // The nodes, one instance each, in their state's colour.
    if (m.nodes.length) {
      const nodes = new InstancedMesh(sphere, new MeshBasicMaterial(), m.nodes.length)
      m.nodes.forEach((n, i) => {
        tmp.position.set(...n.at)
        tmp.scale.setScalar(sizeOf(n))
        tmp.updateMatrix()
        nodes.setMatrixAt(i, tmp.matrix)
        nodes.setColorAt(i, srgb(colour, p.tone(n.tone)))
      })
      content.add(nodes)
    }
    // A genesis node's halo grows with the relay circuits it carries.
    const genesis = m.nodes.filter((n) => n.genesis)
    if (genesis.length) {
      const halo = new MeshBasicMaterial({ transparent: true, opacity: 0.12, depthWrite: false })
      srgb(halo.color, p.tone("ok"))
      const halos = new InstancedMesh(sphere, halo, genesis.length)
      genesis.forEach((n, i) => {
        tmp.position.set(...n.at)
        tmp.scale.setScalar(SIZE.genesis * (1.8 + 0.35 * Math.log2(1 + n.relay)))
        tmp.updateMatrix()
        halos.setMatrixAt(i, tmp.matrix)
      })
      halos.renderOrder = 1
      content.add(halos)
    }
    // Realms: a box on the surface's card colour, outlined in its delegation's tone.
    if (m.hubs.length) {
      const fill = new MeshBasicMaterial()
      srgb(fill.color, p.card)
      const hubs = new InstancedMesh(box, fill, m.hubs.length)
      m.hubs.forEach((hub, i) => {
        tmp.position.set(...hub.at)
        tmp.scale.setScalar(hub.root ? SIZE.root : SIZE.hub)
        tmp.updateMatrix()
        hubs.setMatrixAt(i, tmp.matrix)
      })
      content.add(hubs)
    }

    // Lines, grouped by how they are drawn: one draw call per group.
    const groups = new Map<string, { colour: Rgb; width: number; dash?: [number, number]; points: number[] }>()
    const add = (key: string, style: { colour: Rgb; width: number; dash?: [number, number] }, points: number[]) => {
      let g = groups.get(key)
      if (!g) groups.set(key, (g = { ...style, points: [] }))
      g.points.push(...points)
    }
    for (const hub of m.hubs)
      add(hub.root ? "hub:root" : `hub:${hub.tone}`, { colour: hub.root ? p.fg : p.tone(hub.tone), width: 1.5 }, cubeEdges(hub.at, hub.root ? SIZE.root : SIZE.hub))
    for (const e of m.edges) {
      const ends = [...e.from, ...e.to]
      if (e.kind === "tree") add("tree", { colour: p.muted, width: 1.5, dash: [0.12, 0.1] }, ends)
      else if (e.kind === "delegation") add(`delegation:${e.tone}`, { colour: p.tone(e.tone ?? "ok"), width: 1.5 }, ends)
      else if (e.kind === "member") add("member", { colour: p.faint, width: 1 }, ends)
      else if (e.kind === "relayed") add("relayed", { colour: p.soft, width: 1, dash: [0.06, 0.08] }, ends)
      else add(`flow:${e.weight}`, { colour: p.flow, width: FLOW_WIDTH[e.weight ?? 1] }, ends)
    }
    for (const g of groups.values()) {
      const geometry = new LineSegmentsGeometry()
      geometry.setPositions(g.points)
      const material = new LineMaterial({ linewidth: g.width, dashed: !!g.dash, dashSize: g.dash?.[0] ?? 1, gapSize: g.dash?.[1] ?? 0 })
      srgb(material.color, g.colour)
      const lines = new LineSegments2(geometry, material)
      if (g.dash) lines.computeLineDistances()
      content.add(lines)
    }

    srgb((ring.material as MeshBasicMaterial).color, p.fg)
    if (!fitted) fit(m)
    setFocus(focus)
    invalidate()
    return { nodes: m.nodes.length, edges: m.edges.length, flows: m.flows }
  }

  function setFocus(id: string | null) {
    focus = id
    const node = id ? model?.nodes.find((n) => n.id === id) : undefined
    ring.visible = !!node
    if (node) {
      ring.position.set(...node.at)
      ring.scale.setScalar(sizeOf(node))
    }
    place()
    invalidate()
  }

  /** The node nearest the pointer, if one is within reach. */
  const hit = (e: PointerEvent) => {
    if (!model) return null
    const r = canvas.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    let best: { id: string; d: number } | null = null
    for (const n of model.nodes) {
      const s = project(n.at)
      if (!s) continue
      const d = Math.hypot(s.x - x, s.y - y)
      if (d <= REACH && (!best || d < best.d)) best = { id: n.id, d }
    }
    return best?.id ?? null
  }
  let down: { x: number; y: number } | null = null
  const onMove = (e: PointerEvent) => {
    const id = e.buttons ? null : hit(e)
    canvas.style.cursor = id ? "pointer" : "grab"
    on.hover(id)
  }
  const onDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY }
  }
  const onUp = (e: PointerEvent) => {
    const from = down
    down = null
    if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 5) return
    const id = hit(e)
    if (id) on.open(id)
  }
  const onLeave = () => on.hover(null)
  // The controls zoom for two fingers, and for a wheel with Ctrl or ⌘ held --
  // a trackpad's pinch is one -- by as much as it turned; a plain wheel is
  // left to scroll the page. Both are decided on the way down, before the
  // controls see the event.
  const onWheel = (e: WheelEvent) => {
    controls.enableZoom = e.ctrlKey || e.metaKey
  }
  const onPress = (e: PointerEvent) => {
    controls.enableZoom = e.pointerType === "touch"
  }
  // A context the browser takes away is not asked back: the list is the map.
  const onLost = () => {
    if (!disposing) on.lost()
  }
  canvas.addEventListener("pointermove", onMove)
  canvas.addEventListener("pointerdown", onDown)
  canvas.addEventListener("pointerup", onUp)
  canvas.addEventListener("pointerleave", onLeave)
  canvas.addEventListener("webglcontextlost", onLost)
  host.addEventListener("wheel", onWheel, { capture: true, passive: false })
  host.addEventListener("pointerdown", onPress, { capture: true })

  return {
    setModel,
    setFocus,
    controls: {
      turn: (dir) => controls.rotateLeft(dir * TURN),
      zoom: (dir) => (dir > 0 ? controls.dollyIn(ZOOM) : controls.dollyOut(ZOOM)),
      reset: () => controls.reset(),
    },
    dispose: () => {
      disposing = true
      cancelAnimationFrame(raf)
      sized.disconnect()
      canvas.removeEventListener("pointermove", onMove)
      canvas.removeEventListener("pointerdown", onDown)
      canvas.removeEventListener("pointerup", onUp)
      canvas.removeEventListener("pointerleave", onLeave)
      canvas.removeEventListener("webglcontextlost", onLost)
      host.removeEventListener("wheel", onWheel, { capture: true })
      host.removeEventListener("pointerdown", onPress, { capture: true })
      controls.dispose()
      release(scene)
      sphere.dispose()
      box.dispose()
      renderer.dispose()
      // One the browser took is gone already: asked again, three says it
      // has no extension to lose it with.
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss()
    },
  }
}

/** The canvas, its labels and the tooltip of the node pointed at or in focus. */
export function NetworkScene({ model, focus, theme, summary, onOpen, onReport, ref }: SceneProps) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const overlayRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const engineRef = React.useRef<Engine | null>(null)
  const [hover, setHover] = React.useState<string | null>(null)
  const shown = hover ?? focus
  const node = shown ? model.nodes.find((n) => n.id === shown) : undefined

  const hovered = React.useEffectEvent((id: string | null) => setHover(id))
  const open = React.useEffectEvent((id: string) => onOpen(id))
  const report = React.useEffectEvent((r: SceneReport) => onReport(r))

  // A canvas of its own each time, so a context released on unmount is never
  // asked for again. Made before paint, as each step below is, so the
  // labels and the tooltip are never shown where they were not placed.
  React.useLayoutEffect(() => {
    const host = hostRef.current
    const overlay = overlayRef.current
    if (!host || !overlay) return
    const canvas = document.createElement("canvas")
    canvas.className = "absolute inset-0 block size-full"
    canvas.setAttribute("role", "img")
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, powerPreference: "low-power" })
    if (!gl) {
      report({ state: "fallback" })
      return
    }
    host.prepend(canvas)
    canvasRef.current = canvas
    const engine = createEngine(host, overlay, canvas, gl, {
      hover: (id) => hovered(id),
      open: (id) => open(id),
      lost: () => report({ state: "fallback" }),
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
    engineRef.current?.setFocus(shown)
  }, [shown])

  React.useLayoutEffect(() => {
    const engine = engineRef.current
    if (engine) report({ state: "ready", ...engine.setModel(model) })
  }, [model, theme])

  React.useImperativeHandle(
    ref,
    () => ({
      turn: (dir) => engineRef.current?.controls.turn(dir),
      zoom: (dir) => engineRef.current?.controls.zoom(dir),
      reset: () => engineRef.current?.controls.reset(),
    }),
    []
  )

  return (
    <div ref={hostRef} className="absolute inset-0 overflow-hidden">
      <div ref={overlayRef} aria-hidden className="pointer-events-none absolute inset-0">
        {model.tree && (
          <span data-at="tree" className={cn(label, "-translate-y-full -mt-2")}>
            <span className={labelText}>{model.tree.label}</span>
          </span>
        )}
        {model.hubs.map((hub) => (
          <span key={hub.id} data-at={`hub:${hub.id}`} className={label}>
            <span className={cn(labelText, "mt-3")}>{hub.label}</span>
          </span>
        ))}
        {node && (
          <div data-at="tip" data-tip={node.id} className={cn(label, "z-10")}>
            <div
              role="tooltip"
              className="-mt-3.5 flex -translate-y-full flex-col gap-0.5 border bg-popover px-2.5 py-2 text-xs whitespace-nowrap text-popover-foreground"
            >
              <span className="font-semibold">
                <span className="font-mono">{node.name}</span> · {node.realmName}
              </span>
              <span className="flex items-center gap-1.5">
                <StatusDot tone={node.tone} className="size-2" />
                {node.word}
              </span>
              {node.meta && <span className="text-muted-foreground">{node.meta}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** A point on the canvas: placed by the scene, its content centred on it. */
const label = "invisible absolute top-0 left-0 flex w-0 flex-col items-center"
const labelText = "bg-background/80 px-1 text-xs font-medium whitespace-nowrap"
